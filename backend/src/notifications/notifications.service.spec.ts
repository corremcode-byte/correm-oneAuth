import { Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { ApiError, ErrorCode } from '../common/errors.js';
import {
  type EmailJobData,
  emailPayloadAad,
  NotificationsService,
} from './notifications.service.js';
import { PayloadCipher } from './payload-crypto.js';
import { EMAIL_JOB_OPTIONS } from './queues.js';

const KEK = randomBytes(32).toString('base64');
const TO = 'alice.secret@example.com';

function setup() {
  const handlers: Record<string, (error: Error) => void> = {};
  const queue = {
    add: vi.fn().mockResolvedValue({ id: '1' }),
    on: vi.fn((event: string, handler: (error: Error) => void) => {
      handlers[event] = handler;
    }),
  };
  const values: Record<string, unknown> = { KEK };
  const config = { get: (k: string) => values[k] } as never;
  const service = new NotificationsService(queue as never, config);
  return { queue, service, handlers };
}

describe('emailPayloadAad', () => {
  it('binds the payload to the template name', () => {
    expect(emailPayloadAad('otp')).toBe('email:otp');
    expect(emailPayloadAad('invite')).not.toBe(emailPayloadAad('otp'));
  });
});

describe('NotificationsService', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    warnSpy = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sendEmail adds an encrypted job named after the template with retry options', async () => {
    const { queue, service } = setup();
    await service.sendEmail(TO, 'otp', {
      code: '482913',
      expiresInMinutes: 10,
      purpose: 'login',
    });

    expect(queue.add).toHaveBeenCalledTimes(1);
    const [name, job, options] = queue.add.mock.calls[0] as [
      string,
      EmailJobData,
      unknown,
    ];
    expect(name).toBe('otp');
    expect(options).toBe(EMAIL_JOB_OPTIONS);
    expect(job.template).toBe('otp');
    expect(Object.keys(job).sort()).toEqual(['payload', 'template']);

    const serialized = JSON.stringify(job);
    expect(serialized).not.toContain(TO);
    expect(serialized).not.toContain('alice');
    expect(serialized).not.toContain('482913');

    // the worker (same KEK) can decrypt it
    expect(service.decryptJob(job)).toEqual({
      to: TO,
      template: 'otp',
      data: { code: '482913', expiresInMinutes: 10, purpose: 'login' },
    });
    expect(
      new PayloadCipher(Buffer.from(KEK, 'base64')).decrypt(
        job.payload,
        'email:otp',
      ),
    ).toMatchObject({ to: TO });
  });

  it('job data does not contain links in plain text', async () => {
    const { queue, service } = setup();
    const inviteUrl =
      'https://auth.example.com/invite?token=SECRET_INVITE_TOKEN';
    await service.sendEmail(TO, 'invite', { inviteUrl, expiresInHours: 72 });
    const serialized = JSON.stringify(queue.add.mock.calls[0]?.[1]);
    expect(serialized).not.toContain('SECRET_INVITE_TOKEN');
    expect(serialized).not.toContain('auth.example.com');
  });

  it('a job cannot be decrypted under another template name (AAD)', async () => {
    const { queue, service } = setup();
    await service.sendEmail(TO, 'otp', {
      code: '1',
      expiresInMinutes: 1,
      purpose: 'login',
    });
    const job = queue.add.mock.calls[0]?.[1] as EmailJobData;
    expect(() => service.decryptJob({ ...job, template: 'invite' })).toThrow();
  });

  it('queue.add rejects -> 503 SERVICE_UNAVAILABLE, logged without recipient or code', async () => {
    const { queue, service } = setup();
    queue.add.mockRejectedValue(new Error('Connection is closed.'));
    const error = await service
      .sendEmail(TO, 'otp', {
        code: '482913',
        expiresInMinutes: 10,
        purpose: 'login',
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).getStatus()).toBe(503);
    expect((error as ApiError).code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    expect(errorSpy).toHaveBeenCalledWith(
      'Could not enqueue "otp" email: Connection is closed.',
    );
    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).not.toContain(TO);
    expect(logged).not.toContain('482913');
  });

  it('queue.add never settles -> times out after 3 s with 503', async () => {
    vi.useFakeTimers();
    const { queue, service } = setup();
    queue.add.mockReturnValue(new Promise(() => undefined));
    const settled = vi.fn();
    const promise = service
      .sendEmail(TO, 'lockout', { until: 'x' })
      .catch((e: unknown) => {
        settled();
        return e;
      });

    await vi.advanceTimersByTimeAsync(2_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const error = await promise;
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    expect(errorSpy).toHaveBeenCalledWith(
      'Could not enqueue "lockout" email: enqueue timeout',
    );
  });

  it('clears the timeout once the job was added', async () => {
    vi.useFakeTimers();
    const { service } = setup();
    await service.sendEmail(TO, 'lockout', { until: 'x' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('sendEmailBestEffort swallows errors', async () => {
    const { queue, service } = setup();
    queue.add.mockRejectedValue(new Error('down'));
    await expect(
      service.sendEmailBestEffort(TO, 'refresh_reuse', { at: 'now' }),
    ).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it('sendEmailBestEffort enqueues normally when the queue works', async () => {
    const { queue, service } = setup();
    await service.sendEmailBestEffort(TO, 'refresh_reuse', { at: 'now' });
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('logs queue "error" events at most once per minute, with the error name only', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
    const { handlers } = setup();
    const onError = handlers.error;
    expect(onError).toBeDefined();
    const error = Object.assign(
      new Error('connect ECONNREFUSED redis://:password@host'),
      { name: 'ConnectionError' },
    );

    onError?.(error);
    onError?.(error);
    vi.advanceTimersByTime(59_999);
    onError?.(error);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      'Email queue connection error: ConnectionError',
    );

    vi.advanceTimersByTime(1);
    onError?.(error);
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('password');
  });
});

import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { randomBytes } from 'node:crypto';
import { renderEmail } from './email-templates.js';
import { EmailProcessor } from './email.processor.js';
import { type EmailJobData, emailPayloadAad } from './notifications.service.js';
import { PayloadCipher } from './payload-crypto.js';

const KEK = randomBytes(32);
const TO = 'bob.private@example.com';

function setup() {
  const transport = { send: vi.fn().mockResolvedValue(undefined) };
  const handlers: Record<string, (error: Error) => void> = {};
  const queue = {
    on: vi.fn((event: string, handler: (error: Error) => void) => {
      handlers[event] = handler;
    }),
  };
  const config = {
    get: (k: string) => ({ KEK: KEK.toString('base64') })[k],
  } as never;
  const processor = new EmailProcessor(transport, config, queue as never);
  return { processor, transport, handlers };
}

function job(
  data: EmailJobData,
  extra: Record<string, unknown> = {},
): Job<EmailJobData> {
  return {
    id: '42',
    name: data.template,
    data,
    opts: { attempts: 5 },
    attemptsMade: 1,
    ...extra,
  } as unknown as Job<EmailJobData>;
}

function otpJob(): EmailJobData {
  const data = {
    code: '482913',
    expiresInMinutes: 10,
    purpose: 'login' as const,
  };
  return {
    template: 'otp',
    payload: new PayloadCipher(KEK).encrypt(
      { to: TO, template: 'otp', data },
      emailPayloadAad('otp'),
    ),
  };
}

describe('EmailProcessor', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    warnSpy = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    errorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('decrypts the job and sends the rendered email', async () => {
    const { processor, transport } = setup();
    await processor.process(job(otpJob()));
    const expected = renderEmail('otp', {
      code: '482913',
      expiresInMinutes: 10,
      purpose: 'login',
    });
    expect(transport.send).toHaveBeenCalledWith({ to: TO, ...expected });
  });

  it('unknown template -> throws without sending', async () => {
    const { processor, transport } = setup();
    const data = { ...otpJob(), template: 'evil' } as unknown as EmailJobData;
    await expect(processor.process(job(data))).rejects.toThrow(
      'Unknown email template "evil"',
    );
    expect(transport.send).not.toHaveBeenCalled();
  });

  it('payload encrypted for another template (AAD mismatch) -> throws without sending', async () => {
    const { processor, transport } = setup();
    const data = { ...otpJob(), template: 'invite' } as EmailJobData;
    await expect(processor.process(job(data))).rejects.toThrow();
    expect(transport.send).not.toHaveBeenCalled();
  });

  it('payload encrypted with another KEK -> throws', async () => {
    const { processor } = setup();
    const data: EmailJobData = {
      template: 'lockout',
      payload: new PayloadCipher(randomBytes(32)).encrypt(
        { to: TO, template: 'lockout', data: { until: 'x' } },
        'email:lockout',
      ),
    };
    await expect(processor.process(job(data))).rejects.toThrow();
  });

  it('propagates transport errors (so BullMQ retries)', async () => {
    const { processor, transport } = setup();
    transport.send.mockRejectedValue(new Error('SMTP down'));
    await expect(processor.process(job(otpJob()))).rejects.toThrow('SMTP down');
  });

  it('onCompleted logs only job id and name', () => {
    const { processor } = setup();
    processor.onCompleted(job(otpJob()));
    expect(logSpy).toHaveBeenCalledWith('email job 42 (otp) sent');
  });

  it('onFailed (not final) warns with attempt numbers but no recipient / payload', () => {
    const { processor } = setup();
    const data = otpJob();
    processor.onFailed(
      job(data),
      Object.assign(new Error(`could not deliver to ${TO}`), {
        name: 'SmtpError',
      }),
    );
    expect(warnSpy).toHaveBeenCalledWith(
      'email job 42 (otp) failed attempt 1/5: SmtpError',
    );
    expect(errorSpy).not.toHaveBeenCalled();
    const logged = JSON.stringify(warnSpy.mock.calls);
    expect(logged).not.toContain(TO);
    expect(logged).not.toContain(data.payload.ct);
    expect(logged).not.toContain('482913');
  });

  it('onFailed (final attempt) logs an error "giving up"', () => {
    const { processor } = setup();
    processor.onFailed(job(otpJob(), { attemptsMade: 5 }), new Error('x'));
    expect(errorSpy).toHaveBeenCalledWith(
      'email job 42 (otp) failed attempt 5/5 - giving up: Error',
    );
  });

  it('onFailed copes with an undefined job', () => {
    const { processor } = setup();
    processor.onFailed(undefined, new TypeError('x'));
    expect(warnSpy).toHaveBeenCalledWith(
      'email job ? (?) failed attempt 0/1: TypeError',
    );
  });

  it('worker and queue errors are logged at most once per minute (shared throttle)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
    const { processor, handlers } = setup();
    const error = Object.assign(new Error('redis://:pw@host'), {
      name: 'ConnectionError',
    });
    expect(handlers.error).toBeDefined();

    handlers.error?.(error);
    processor.onError(error);
    vi.advanceTimersByTime(30_000);
    processor.onError(error);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith('email worker error: ConnectionError');

    vi.advanceTimersByTime(30_000);
    processor.onError(error);
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('pw@host');
  });
});

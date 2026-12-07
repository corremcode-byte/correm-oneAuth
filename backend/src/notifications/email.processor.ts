import {
  InjectQueue,
  OnWorkerEvent,
  Processor,
  WorkerHost,
} from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Job, Queue } from 'bullmq';
import type { Env } from '../config/env.schema.js';
import { EMAIL_TEMPLATES, renderEmail } from './email-templates.js';
import { EMAIL_TRANSPORT, type EmailTransport } from './email-transport.js';
import {
  emailPayloadAad,
  type EmailJobData,
  type EmailJobPayload,
} from './notifications.service.js';
import { PayloadCipher } from './payload-crypto.js';
import { EMAIL_QUEUE } from './queues.js';

/**
 * Worker side of B6: decrypts the job, renders the template and sends it.
 * Logs only job id, template and attempt numbers - never recipients' codes,
 * links or message bodies.
 */
@Processor(EMAIL_QUEUE, { concurrency: 5 })
export class EmailProcessor extends WorkerHost {
  private readonly logger = new Logger(EmailProcessor.name);
  private readonly cipher: PayloadCipher;
  private lastErrorLog = 0;

  constructor(
    @Inject(EMAIL_TRANSPORT) private readonly transport: EmailTransport,
    config: ConfigService<Env, true>,
    @InjectQueue(EMAIL_QUEUE) queue: Queue,
  ) {
    super();
    queue.on('error', (error: Error) => this.onError(error));
    this.cipher = new PayloadCipher(
      Buffer.from(config.get('KEK', { infer: true }) ?? '', 'base64'),
    );
  }

  async process(job: Job<EmailJobData>): Promise<void> {
    const { template } = job.data;
    if (!EMAIL_TEMPLATES.includes(template)) {
      throw new Error(`Unknown email template "${String(template)}"`);
    }
    const payload = this.cipher.decrypt<EmailJobPayload>(
      job.data.payload,
      emailPayloadAad(template),
    );
    const rendered = renderEmail(template, payload.data);
    await this.transport.send({ to: payload.to, ...rendered });
  }

  @OnWorkerEvent('completed')
  onCompleted(job: Job<EmailJobData>): void {
    this.logger.log(`email job ${job.id} (${job.name}) sent`);
  }

  /** Connection errors: one short line per minute (BullMQ would dump them to stderr). */
  @OnWorkerEvent('error')
  onError(error: Error): void {
    const now = Date.now();
    if (now - this.lastErrorLog < 60_000) return;
    this.lastErrorLog = now;
    this.logger.warn(`email worker error: ${error.name}`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<EmailJobData> | undefined, error: Error): void {
    const attempts = job?.opts.attempts ?? 1;
    const made = job?.attemptsMade ?? 0;
    const final = made >= attempts;
    this.logger[final ? 'error' : 'warn'](
      `email job ${job?.id ?? '?'} (${job?.name ?? '?'}) failed attempt ${made}/${attempts}${final ? ' - giving up' : ''}: ${error.name}`,
    );
  }
}

import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import { ApiError } from '../common/errors.js';
import type { Env } from '../config/env.schema.js';
import type { EmailTemplate, EmailTemplateData } from './email-templates.js';
import { PayloadCipher, type EncryptedPayload } from './payload-crypto.js';
import { EMAIL_JOB_OPTIONS, EMAIL_QUEUE } from './queues.js';

export interface EmailJobPayload<T extends EmailTemplate = EmailTemplate> {
  to: string;
  template: T;
  data: EmailTemplateData[T];
}

export interface EmailJobData {
  template: EmailTemplate;
  payload: EncryptedPayload;
}

const ENQUEUE_TIMEOUT_MS = 3_000;

/** AAD binds an encrypted payload to its template name. */
export function emailPayloadAad(template: EmailTemplate): string {
  return `email:${template}`;
}

/**
 * Producer side of the Notification Service (B6): puts encrypted email jobs on
 * the BullMQ queue. The worker process (`npm run worker`) sends them.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly cipher: PayloadCipher;

  constructor(
    @InjectQueue(EMAIL_QUEUE) private readonly queue: Queue<EmailJobData>,
    config: ConfigService<Env, true>,
  ) {
    this.cipher = new PayloadCipher(
      Buffer.from(config.get('KEK', { infer: true }) ?? '', 'base64'),
    );
    // Without a listener BullMQ prints every connection error (full dump) to
    // stderr. Log one short line per minute instead; sendEmail reports 503.
    let lastLogged = 0;
    this.queue.on('error', (error: Error) => {
      const now = Date.now();
      if (now - lastLogged < 60_000) return;
      lastLogged = now;
      this.logger.warn(`Email queue connection error: ${error.name}`);
    });
  }

  /**
   * Enqueues an email. Throws 503 if the queue (Valkey) is unavailable, so
   * flows that depend on the email (OTP) fail visibly instead of silently.
   */
  async sendEmail<T extends EmailTemplate>(
    to: string,
    template: T,
    data: EmailTemplateData[T],
  ): Promise<void> {
    const payload: EmailJobPayload<T> = { to, template, data };
    const job: EmailJobData = {
      template,
      payload: this.cipher.encrypt(payload, emailPayloadAad(template)),
    };
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.queue.add(template, job, EMAIL_JOB_OPTIONS),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('enqueue timeout')),
            ENQUEUE_TIMEOUT_MS,
          );
        }),
      ]);
    } catch (error) {
      this.logger.error(
        `Could not enqueue "${template}" email: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      throw ApiError.serviceUnavailable();
    } finally {
      clearTimeout(timer);
    }
  }

  /** Best-effort variant for alerts: logs instead of failing the request. */
  async sendEmailBestEffort<T extends EmailTemplate>(
    to: string,
    template: T,
    data: EmailTemplateData[T],
  ): Promise<void> {
    try {
      await this.sendEmail(to, template, data);
    } catch {
      // already logged in sendEmail
    }
  }

  /** Test/worker helper: decrypts a job payload. */
  decryptJob(job: EmailJobData): EmailJobPayload {
    return this.cipher.decrypt<EmailJobPayload>(
      job.payload,
      emailPayloadAad(job.template),
    );
  }
}

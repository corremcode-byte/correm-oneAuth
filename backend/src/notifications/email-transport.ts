import { ConfigService } from '@nestjs/config';
import nodemailer, { type Transporter } from 'nodemailer';
import type { Env } from '../config/env.schema.js';

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Provider interface (doc 11.6 EMAIL_PROVIDER): swap SMTP for an API later. */
export interface EmailTransport {
  send(message: OutgoingEmail): Promise<void>;
}

export const EMAIL_TRANSPORT = Symbol('EMAIL_TRANSPORT');

export class SmtpEmailTransport implements EmailTransport {
  private readonly transporter: Transporter;
  private readonly from: string;

  constructor(config: ConfigService<Env, true>) {
    const user = config.get('EMAIL_SMTP_USER', { infer: true });
    const pass = config.get('EMAIL_SMTP_PASSWORD', { infer: true });
    this.from = config.get('EMAIL_FROM', { infer: true });
    this.transporter = nodemailer.createTransport({
      host: config.get('EMAIL_SMTP_HOST', { infer: true }),
      port: config.get('EMAIL_SMTP_PORT', { infer: true }),
      secure: config.get('EMAIL_SMTP_SECURE', { infer: true }),
      ...(user && pass ? { auth: { user, pass } } : {}),
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      // Never let nodemailer log message contents (OTP codes, links).
      logger: false,
      debug: false,
    });
  }

  async send(message: OutgoingEmail): Promise<void> {
    await this.transporter.sendMail({ from: this.from, ...message });
  }
}

export function createEmailTransport(
  config: ConfigService<Env, true>,
): EmailTransport {
  const provider = config.get('EMAIL_PROVIDER', { infer: true });
  switch (provider) {
    case 'smtp':
      return new SmtpEmailTransport(config);
    default:
      throw new Error(`Unsupported EMAIL_PROVIDER: ${String(provider)}`);
  }
}

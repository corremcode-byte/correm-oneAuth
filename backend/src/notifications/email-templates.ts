/**
 * Email templates (B6). Plain text + minimal HTML. All interpolated values are
 * HTML-escaped. OTP codes and links appear ONLY in the email body - never in
 * logs or audit metadata.
 */
export interface EmailTemplateData {
  invite: { inviteUrl: string; expiresInHours: number };
  otp: {
    code: string;
    expiresInMinutes: number;
    purpose: 'login' | 'register' | 'recovery';
  };
  password_reset: { resetUrl: string; expiresInMinutes: number };
  new_device: { deviceName: string; platform: string; at: string };
  refresh_reuse: { at: string };
  lockout: { until: string };
  signup_attempt: Record<string, never>;
}

export type EmailTemplate = keyof EmailTemplateData;

export const EMAIL_TEMPLATES: readonly EmailTemplate[] = [
  'invite',
  'otp',
  'password_reset',
  'new_device',
  'refresh_reuse',
  'lockout',
  'signup_attempt',
];

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const FOOTER =
  'If you did not expect this email, you can ignore it. Never share codes or links from OneAuth emails with anyone.';

function build(
  subject: string,
  lines: string[],
  link?: { label: string; url: string },
): RenderedEmail {
  const text = [
    ...lines,
    ...(link ? ['', `${link.label}: ${link.url}`] : []),
    '',
    FOOTER,
  ].join('\n');
  const html = [
    '<!doctype html><html><body style="font-family:Arial,sans-serif;line-height:1.5">',
    ...lines.map((line) => `<p>${escapeHtml(line)}</p>`),
    link
      ? `<p><a href="${escapeHtml(link.url)}">${escapeHtml(link.label)}</a></p>`
      : '',
    `<p style="color:#666;font-size:12px">${escapeHtml(FOOTER)}</p>`,
    '</body></html>',
  ].join('');
  return { subject, text, html };
}

const OTP_PURPOSE: Record<EmailTemplateData['otp']['purpose'], string> = {
  login: 'sign in to Correm OneAuth on a new device',
  register: 'verify your email for Correm OneAuth',
  recovery: 'recover access to your Correm OneAuth account',
};

export function renderEmail<T extends EmailTemplate>(
  template: T,
  data: EmailTemplateData[T],
): RenderedEmail {
  switch (template) {
    case 'invite': {
      const d = data as EmailTemplateData['invite'];
      return build(
        'You are invited to Correm OneAuth',
        [
          'You have been invited to Correm OneAuth.',
          `Open the link on your phone to set your password. The link expires in ${d.expiresInHours} hours and can be used once.`,
        ],
        { label: 'Accept invitation', url: d.inviteUrl },
      );
    }
    case 'otp': {
      const d = data as EmailTemplateData['otp'];
      // The code is in the body only (subjects show up on lock screens and in mail logs).
      return build('Your Correm OneAuth verification code', [
        `Use this code to ${OTP_PURPOSE[d.purpose]}:`,
        d.code,
        `The code expires in ${d.expiresInMinutes} minutes and works once.`,
      ]);
    }
    case 'password_reset': {
      const d = data as EmailTemplateData['password_reset'];
      return build(
        'Reset your Correm OneAuth password',
        [
          'Someone asked to reset the password of your Correm OneAuth account.',
          `The link expires in ${d.expiresInMinutes} minutes and can be used once. If this was not you, ignore this email: your password stays the same.`,
        ],
        { label: 'Reset password', url: d.resetUrl },
      );
    }
    case 'new_device': {
      const d = data as EmailTemplateData['new_device'];
      return build('New device added to your Correm OneAuth account', [
        `A new device was added to your account: ${d.deviceName} (${d.platform}) at ${d.at} (UTC).`,
        'If this was not you, contact your administrator immediately.',
      ]);
    }
    case 'refresh_reuse': {
      const d = data as EmailTemplateData['refresh_reuse'];
      return build('Security alert: Correm OneAuth session revoked', [
        `At ${d.at} (UTC) an old sign-in token of your account was used again. This can mean the token was stolen.`,
        'We signed that device out as a precaution. Sign in again on your phone. If you notice anything unusual, change your password and contact your administrator.',
      ]);
    }
    case 'lockout': {
      const d = data as EmailTemplateData['lockout'];
      return build('Correm OneAuth: sign-in temporarily paused', [
        `There were several failed sign-in attempts on your account. Sign-in is paused until ${d.until} (UTC).`,
        'If this was not you, consider changing your password after the pause.',
      ]);
    }
    case 'signup_attempt':
      return build('Correm OneAuth sign-up attempt', [
        'Someone tried to create a Correm OneAuth account with your email address, but you already have an account.',
        'If this was you, sign in instead (or reset your password). Otherwise you can ignore this email.',
      ]);
    default:
      throw new Error(`Unknown email template: ${String(template)}`);
  }
}

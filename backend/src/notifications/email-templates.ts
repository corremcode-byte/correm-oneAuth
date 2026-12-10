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
    purpose: 'login' | 'register' | 'recovery' | 'admin_login';
  };
  password_reset: { resetUrl: string; expiresInMinutes: number };
  new_device: { deviceName: string; platform: string; at: string };
  refresh_reuse: { at: string };
  lockout: { until: string };
  signup_attempt: Record<string, never>;
  /** To every active superadmin when a user answers "This wasn't me" (doc 4.6). */
  approval_not_me_admin: {
    userEmail: string;
    application: string;
    at: string;
    ip: string;
    location: string;
  };
  /** To the user when push denials / "not me" paused the account (doc 9.x). */
  approval_lock: { until: string; reason: 'denials' | 'not_me' };
  // ---- Phase 5: backups, recovery, devices ----
  /** All encrypted backups of the account were deleted. */
  backups_deleted: { at: string; deviceName: string; count: number };
  /** Lost phone recovered on a new device: every old device was revoked. */
  recovery_completed: {
    at: string;
    deviceName: string;
    revokedDevices: number;
    method: 'recovery_code' | 'assisted';
  };
  /** To the user: someone asked for superadmin-assisted recovery. */
  assisted_recovery_requested: {
    at: string;
    ip: string;
    approvableAfter: string;
    cancelUrl: string;
  };
  /** To every active superadmin: a request waits for an identity check. */
  assisted_recovery_admin: {
    userEmail: string;
    at: string;
    ip: string;
    approvableAfter: string;
  };
  /** To the user: approved; the one-time ticket is in the body only. */
  assisted_recovery_approved: { ticket: string; expiresAt: string };
  assisted_recovery_rejected: { at: string };
  assisted_recovery_cancelled: { at: string; by: 'user' | 'device' };
  /** A superadmin removed one of the user's devices. */
  device_revoked_admin: { deviceName: string; at: string };
  // ---- Phase 7: risk / abuse rules ----
  /** To every active superadmin when a risk rule fires (rate-limited per rule). */
  risk_alert_admin: { rule: string; summary: string; at: string; ip: string };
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
  'approval_not_me_admin',
  'approval_lock',
  'backups_deleted',
  'recovery_completed',
  'assisted_recovery_requested',
  'assisted_recovery_admin',
  'assisted_recovery_approved',
  'assisted_recovery_rejected',
  'assisted_recovery_cancelled',
  'device_revoked_admin',
  'risk_alert_admin',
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
  admin_login:
    'sign in to the Correm OneAuth admin console with a recovery code',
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
    case 'approval_not_me_admin': {
      const d = data as EmailTemplateData['approval_not_me_admin'];
      return build('Security alert: a sign-in request was reported', [
        `${d.userEmail} answered "This wasn't me" to a sign-in request for ${d.application} at ${d.at} (UTC).`,
        `Request came from IP ${d.ip} (${d.location}).`,
        'The account is locked for a while. Check the audit log and contact the user.',
      ]);
    }
    case 'approval_lock': {
      const d = data as EmailTemplateData['approval_lock'];
      return build('Correm OneAuth: sign-in temporarily paused', [
        d.reason === 'not_me'
          ? `You reported a sign-in request as "This wasn't me". Your administrator was alerted.`
          : 'Several sign-in requests on your account were denied.',
        `As a precaution, sign-in is paused until ${d.until} (UTC). If someone else knows your password, change it after the pause.`,
      ]);
    }
    case 'backups_deleted': {
      const d = data as EmailTemplateData['backups_deleted'];
      return build('Correm OneAuth: your encrypted backups were deleted', [
        `At ${d.at} (UTC) all ${d.count} encrypted backup(s) of your accounts were deleted from ${d.deviceName}.`,
        'Your accounts on your phone are not affected, but they can no longer be restored on a new phone until you turn backup on again.',
        'If this was not you, contact your administrator immediately.',
      ]);
    }
    case 'recovery_completed': {
      const d = data as EmailTemplateData['recovery_completed'];
      return build(
        'Security alert: your Correm OneAuth account was recovered',
        [
          `At ${d.at} (UTC) your account was recovered on a new device (${d.deviceName}) using ${d.method === 'assisted' ? 'an administrator-approved recovery ticket' : 'a recovery code'}.`,
          `${d.revokedDevices} older device(s) were signed out and can no longer approve sign-ins.`,
          'If this was not you, contact your administrator immediately.',
        ],
      );
    }
    case 'assisted_recovery_requested': {
      const d = data as EmailTemplateData['assisted_recovery_requested'];
      return build(
        'Security alert: account recovery was requested',
        [
          `At ${d.at} (UTC) someone asked an administrator to recover your Correm OneAuth account (request from IP ${d.ip}).`,
          `For your safety it cannot be approved before ${d.approvableAfter} (UTC). An administrator will check your identity first.`,
          'If this was not you, cancel the request now with the link below. Your phones also show this request and let you cancel it.',
        ],
        { label: 'This was not me - cancel the request', url: d.cancelUrl },
      );
    }
    case 'assisted_recovery_admin': {
      const d = data as EmailTemplateData['assisted_recovery_admin'];
      return build(
        'Correm OneAuth: a recovery request needs an identity check',
        [
          `${d.userEmail} asked for assisted account recovery at ${d.at} (UTC) from IP ${d.ip}.`,
          `Verify the person's identity through a trusted channel. The request can be approved after ${d.approvableAfter} (UTC).`,
        ],
      );
    }
    case 'assisted_recovery_approved': {
      const d = data as EmailTemplateData['assisted_recovery_approved'];
      // The ticket is in the body only, never in the subject or a link.
      return build('Correm OneAuth: your recovery request was approved', [
        'An administrator approved your account recovery. Your one-time recovery ticket:',
        d.ticket,
        `Open OneAuth on your new phone, choose "Lost your phone?" and sign in with your password, this ticket and the email code. The ticket works once and expires at ${d.expiresAt} (UTC).`,
        'Your other devices will be signed out. If you did not ask for this, cancel it with the link in our first email or from one of your phones, and contact your administrator.',
      ]);
    }
    case 'assisted_recovery_rejected': {
      const d = data as EmailTemplateData['assisted_recovery_rejected'];
      return build('Correm OneAuth: your recovery request was rejected', [
        `At ${d.at} (UTC) an administrator rejected the recovery request for your account.`,
        'Nothing changed on your account. If you still need help, contact your administrator directly.',
      ]);
    }
    case 'assisted_recovery_cancelled': {
      const d = data as EmailTemplateData['assisted_recovery_cancelled'];
      return build('Correm OneAuth: the recovery request was cancelled', [
        `At ${d.at} (UTC) the recovery request for your account was cancelled ${d.by === 'device' ? 'from one of your phones' : 'with the link in our email'}.`,
        'Nothing changed on your account.',
      ]);
    }
    case 'device_revoked_admin': {
      const d = data as EmailTemplateData['device_revoked_admin'];
      return build('Correm OneAuth: a device was removed by an administrator', [
        `At ${d.at} (UTC) an administrator removed ${d.deviceName} from your account. It can no longer approve sign-ins and its local data is erased when it next connects.`,
        'If you did not expect this, contact your administrator.',
      ]);
    }
    case 'risk_alert_admin': {
      const d = data as EmailTemplateData['risk_alert_admin'];
      return build(`Security alert: ${d.rule}`, [
        `${d.summary} (${d.at} UTC, IP ${d.ip}).`,
        'Check the audit log in the admin console. Similar alerts are grouped for a while, so more events may have happened.',
      ]);
    }
    default:
      throw new Error(`Unknown email template: ${String(template)}`);
  }
}

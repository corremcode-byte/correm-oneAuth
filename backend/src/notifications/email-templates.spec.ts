import {
  EMAIL_TEMPLATES,
  type EmailTemplate,
  type EmailTemplateData,
  escapeHtml,
  renderEmail,
} from './email-templates.js';

const SAMPLE: { [K in EmailTemplate]: EmailTemplateData[K] } = {
  invite: {
    inviteUrl: 'https://auth.example.com/invite?token=abc&x=1',
    expiresInHours: 72,
  },
  otp: { code: '482913', expiresInMinutes: 10, purpose: 'login' },
  password_reset: {
    resetUrl: 'https://auth.example.com/reset?token=def',
    expiresInMinutes: 30,
  },
  new_device: {
    deviceName: 'Pixel 9',
    platform: 'android',
    at: '2026-12-07 10:00',
  },
  refresh_reuse: { at: '2026-12-07 10:00' },
  lockout: { until: '2026-12-07 10:15' },
  signup_attempt: {},
  approval_not_me_admin: {
    userEmail: 'ana@example.com',
    application: 'oneauth-admin',
    at: '2026-12-08 10:00',
    ip: '203.0.113.7',
    location: 'Unknown location',
  },
  approval_lock: { until: '2026-12-08 10:30', reason: 'not_me' },
  backups_deleted: { at: '2026-12-09 10:00', deviceName: 'Pixel 9', count: 3 },
  recovery_completed: {
    at: '2026-12-09 10:00',
    deviceName: 'iPhone 17',
    revokedDevices: 2,
    method: 'recovery_code',
  },
  assisted_recovery_requested: {
    at: '2026-12-09 10:00',
    ip: '203.0.113.9',
    approvableAfter: '2026-12-10 10:00',
    cancelUrl: 'https://api.example.com/auth/recovery/cancel#token=c1',
  },
  assisted_recovery_admin: {
    userEmail: 'ana@example.com',
    at: '2026-12-09 10:00',
    ip: '203.0.113.9',
    approvableAfter: '2026-12-10 10:00',
  },
  assisted_recovery_approved: {
    ticket: 'ABCD-EFGH-JKLM-NPQR',
    expiresAt: '2026-12-12 10:00',
  },
  assisted_recovery_rejected: { at: '2026-12-10 11:00' },
  assisted_recovery_cancelled: { at: '2026-12-09 11:00', by: 'user' },
  device_revoked_admin: { deviceName: 'Pixel 9', at: '2026-12-09 12:00' },
  risk_alert_admin: {
    rule: 'credential_stuffing',
    summary: 'Failed sign-ins for 12 accounts from one IP',
    at: '2026-12-09 12:00',
    ip: '203.0.113.9',
  },
};

const FOOTER = 'Never share codes or links from OneAuth emails with anyone.';

describe('escapeHtml', () => {
  it('escapes the five HTML-significant characters', () => {
    expect(escapeHtml(`<a href="x">Tom & 'Jerry'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;',
    );
  });

  it('escapes & first (no double-escaping issues)', () => {
    expect(escapeHtml('&lt;')).toBe('&amp;lt;');
  });
});

describe('renderEmail', () => {
  it('EMAIL_TEMPLATES lists every template exactly once', () => {
    expect([...EMAIL_TEMPLATES].sort()).toEqual(Object.keys(SAMPLE).sort());
  });

  it.each(EMAIL_TEMPLATES.map((t) => [t]))(
    '%s renders subject, text and html with the footer',
    (template) => {
      const email = renderEmail(template, SAMPLE[template] as never);
      expect(email.subject.length).toBeGreaterThan(0);
      expect(email.subject).not.toMatch(/[\r\n]/);
      expect(email.text).toContain(FOOTER);
      expect(email.html.startsWith('<!doctype html>')).toBe(true);
      expect(email.html).toContain(FOOTER);
      expect(email.html.endsWith('</body></html>')).toBe(true);
    },
  );

  it('OTP: the code is in the body but NOT in the subject', () => {
    const email = renderEmail('otp', SAMPLE.otp);
    expect(email.subject).not.toContain('482913');
    expect(email.text).toContain('482913');
    expect(email.html).toContain('<p>482913</p>');
    expect(email.text).toContain('expires in 10 minutes');
  });

  it.each([
    ['login', 'sign in to Correm OneAuth on a new device'],
    ['register', 'verify your email for Correm OneAuth'],
    ['recovery', 'recover access to your Correm OneAuth account'],
  ] as const)('OTP purpose %s is explained', (purpose, sentence) => {
    expect(renderEmail('otp', { ...SAMPLE.otp, purpose }).text).toContain(
      sentence,
    );
  });

  it('invite: contains the link (escaped in html) and the expiry', () => {
    const email = renderEmail('invite', SAMPLE.invite);
    expect(email.text).toContain(
      'Accept invitation: https://auth.example.com/invite?token=abc&x=1',
    );
    expect(email.html).toContain(
      '<a href="https://auth.example.com/invite?token=abc&amp;x=1">Accept invitation</a>',
    );
    expect(email.text).toContain('72 hours');
    expect(email.subject).not.toContain('token=');
  });

  it('password_reset: contains the reset link and expiry', () => {
    const email = renderEmail('password_reset', SAMPLE.password_reset);
    expect(email.text).toContain(
      'Reset password: https://auth.example.com/reset?token=def',
    );
    expect(email.html).toContain(
      'href="https://auth.example.com/reset?token=def"',
    );
    expect(email.text).toContain('30 minutes');
    expect(email.subject).not.toContain('token=');
  });

  it('HTML-escapes user-controlled values (device name with <script>)', () => {
    const email = renderEmail('new_device', {
      deviceName: '<script>alert("x")</script>',
      platform: 'ios<img src=x onerror=1>',
      at: '2026-12-07 10:00',
    });
    expect(email.html).not.toContain('<script>');
    expect(email.html).not.toContain('<img');
    expect(email.html).toContain(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;',
    );
    // plain text stays readable (not escaped)
    expect(email.text).toContain('<script>alert("x")</script>');
  });

  it('escapes a malicious link so it cannot break out of the href attribute', () => {
    const email = renderEmail('invite', {
      inviteUrl: 'https://x.test/"><script>1</script>',
      expiresInHours: 1,
    });
    expect(email.html).not.toContain('"><script>');
    expect(email.html).toContain('&quot;&gt;&lt;script&gt;');
  });

  it('includes the event time for new_device, refresh_reuse and lockout', () => {
    expect(renderEmail('new_device', SAMPLE.new_device).text).toContain(
      'Pixel 9 (android) at 2026-12-07 10:00 (UTC)',
    );
    expect(renderEmail('refresh_reuse', SAMPLE.refresh_reuse).text).toContain(
      'At 2026-12-07 10:00 (UTC)',
    );
    expect(renderEmail('lockout', SAMPLE.lockout).text).toContain(
      'until 2026-12-07 10:15 (UTC)',
    );
  });

  it('templates without a link have no anchor', () => {
    for (const template of [
      'otp',
      'new_device',
      'refresh_reuse',
      'lockout',
      'signup_attempt',
    ] as const) {
      expect(
        renderEmail(template, SAMPLE[template] as never).html,
      ).not.toContain('<a ');
    }
  });

  it('throws on an unknown template', () => {
    expect(() => renderEmail('nope' as EmailTemplate, {})).toThrow(
      'Unknown email template: nope',
    );
  });
});

describe('approval templates (Phase 4)', () => {
  it('not-me admin alert names the user, app, IP and location (escaped in HTML)', () => {
    const email = renderEmail('approval_not_me_admin', {
      ...SAMPLE.approval_not_me_admin,
      userEmail: '<x>@example.com',
    });
    expect(email.text).toContain('<x>@example.com');
    expect(email.text).toContain('oneauth-admin');
    expect(email.text).toContain('203.0.113.7');
    expect(email.html).toContain('&lt;x&gt;@example.com');
    expect(email.html).not.toContain('<x>@example.com');
  });

  it('approval lock email explains the reason', () => {
    expect(
      renderEmail('approval_lock', { until: 'T', reason: 'not_me' }).text,
    ).toContain("wasn't me");
    expect(
      renderEmail('approval_lock', { until: 'T', reason: 'denials' }).text,
    ).toContain('were denied');
  });

  describe('Phase 5 templates', () => {
    it('assisted_recovery_approved: the ticket is in the body, never in the subject or a link', () => {
      const email = renderEmail(
        'assisted_recovery_approved',
        SAMPLE.assisted_recovery_approved,
      );
      expect(email.subject).not.toContain('ABCD');
      expect(email.text).toContain('ABCD-EFGH-JKLM-NPQR');
      expect(email.html).toContain('<p>ABCD-EFGH-JKLM-NPQR</p>');
      expect(email.html).not.toContain('<a ');
      expect(email.text).toContain('2026-12-12 10:00 (UTC)');
    });

    it('assisted_recovery_requested: delay + cancel link (fragment token) for the user', () => {
      const email = renderEmail(
        'assisted_recovery_requested',
        SAMPLE.assisted_recovery_requested,
      );
      expect(email.text).toContain('before 2026-12-10 10:00 (UTC)');
      expect(email.text).toContain('203.0.113.9');
      expect(email.html).toContain(
        'href="https://api.example.com/auth/recovery/cancel#token=c1"',
      );
      expect(email.subject).not.toContain('token');
    });

    it('assisted_recovery_admin has no link and names the user', () => {
      const email = renderEmail(
        'assisted_recovery_admin',
        SAMPLE.assisted_recovery_admin,
      );
      expect(email.text).toContain('ana@example.com');
      expect(email.html).not.toContain('<a ');
    });

    it.each([
      ['recovery_code', 'a recovery code'],
      ['assisted', 'an administrator-approved recovery ticket'],
    ] as const)('recovery_completed explains the method %s', (method, text) => {
      const email = renderEmail('recovery_completed', {
        ...SAMPLE.recovery_completed,
        method,
      });
      expect(email.text).toContain(text);
      expect(email.text).toContain('2 older device(s) were signed out');
    });

    it.each([
      ['user', 'with the link in our email'],
      ['device', 'from one of your phones'],
    ] as const)('assisted_recovery_cancelled by %s', (by, text) => {
      expect(
        renderEmail('assisted_recovery_cancelled', { at: 'x', by }).text,
      ).toContain(text);
    });

    it('risk_alert_admin: escaped rule + summary, no link', () => {
      const mail = renderEmail('risk_alert_admin', {
        ...SAMPLE.risk_alert_admin,
        summary: '<script>x</script>',
      });
      expect(mail.subject).toBe('Security alert: credential_stuffing');
      expect(mail.html).toContain('&lt;script&gt;x&lt;/script&gt;');
      expect(mail.html).not.toContain('<a ');
      expect(mail.text).toContain('203.0.113.9');
    });

    it('backups_deleted / device_revoked_admin / rejected: escaped, no link', () => {
      const deleted = renderEmail('backups_deleted', {
        ...SAMPLE.backups_deleted,
        deviceName: '<b>x</b>',
      });
      expect(deleted.html).toContain('&lt;b&gt;x&lt;/b&gt;');
      expect(deleted.text).toContain('all 3 encrypted backup(s)');
      for (const template of [
        'backups_deleted',
        'device_revoked_admin',
        'assisted_recovery_rejected',
      ] as const) {
        expect(
          renderEmail(template, SAMPLE[template] as never).html,
        ).not.toContain('<a ');
      }
    });
  });
});

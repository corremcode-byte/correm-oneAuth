import { X } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import type { EditablePolicies, SecurityPolicies } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import { ReauthCancelled } from '../auth/reauth-errors';
import { useReauth } from '../auth/ReauthProvider';
import { Button } from '../components/ui/Button';
import { Card, ErrorState, LoadingBlock, Notice, PageHeader } from '../components/ui/Display';
import { Switch, TextField } from '../components/ui/Field';
import { ConfirmDialog } from '../components/ui/Modal';
import { useToast } from '../components/ui/Toast';
import { useAsync } from '../hooks/useAsync';
import { errorMessage, fieldErrors } from '../lib/errors';
import {
  ALL_LIMITS,
  changedGroups,
  type LimitKey,
  normaliseDomain,
  readPath,
  validatePolicies,
} from './policies-validation';

function editable(p: SecurityPolicies): EditablePolicies {
  const { id: _id, ...rest } = p;
  return structuredClone(rest);
}

function setPath(p: EditablePolicies, path: string, value: unknown): EditablePolicies {
  const next = structuredClone(p) as unknown as Record<string, unknown>;
  const [group, key] = path.split('.') as [string, string | undefined];
  if (key === undefined) next[group] = value;
  else next[group] = { ...(next[group] as Record<string, unknown>), [key]: value };
  return next as unknown as EditablePolicies;
}

function Group({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  const id = title.replace(/\W+/g, '-').toLowerCase();
  return (
    <Card className="flex flex-col gap-5 p-6" aria-labelledby={id}>
      <div>
        <h2 id={id} className="text-title-lg">
          {title}
        </h2>
        <p className="text-body-sm text-on-surface-variant">{description}</p>
      </div>
      {children}
    </Card>
  );
}

function PolicyForm({ initial }: { initial: SecurityPolicies }) {
  const { api } = useAuth();
  const toast = useToast();
  const { runSensitive } = useReauth();
  const [baseline, setBaseline] = useState<EditablePolicies>(() => editable(initial));
  const [draft, setDraft] = useState<EditablePolicies>(() => editable(initial));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [domainInput, setDomainInput] = useState('');
  const [domainError, setDomainError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'save' | 'discard' | null>(null);
  const [busy, setBusy] = useState(false);
  const changes = changedGroups(baseline, draft);
  const dirty = changes.length > 0;

  const num = (path: LimitKey, label: string, hint?: string) => {
    const [min, max] = ALL_LIMITS[path];
    const value = readPath(draft, path) as number;
    return (
      <TextField
        label={label}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={Number.isNaN(value) ? '' : String(value)}
        hint={hint ?? `${min}–${max}`}
        error={errors[path]}
        onChange={(e) =>
          setDraft((d) =>
            setPath(d, path, e.target.value === '' ? Number.NaN : Number(e.target.value)),
          )
        }
      />
    );
  };

  const addDomain = () => {
    const { domain, error } = normaliseDomain(domainInput);
    setDomainError(error);
    if (!domain) return;
    if (draft.allowedEmailDomains.includes(domain)) {
      setDomainError('This domain is already in the list.');
      return;
    }
    setDraft((d) => ({ ...d, allowedEmailDomains: [...d.allowedEmailDomains, domain] }));
    setDomainInput('');
  };

  const askSave = () => {
    const found = validatePolicies(draft);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      toast.show('Fix the highlighted fields first.', 'error');
      return;
    }
    setConfirm('save');
  };

  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const saved = await runSensitive('Changing security policies', () => api.savePolicies(draft));
      setBaseline(editable(saved));
      setDraft(editable(saved));
      setConfirm(null);
      toast.show('Security policies saved. They apply to new requests at once.');
    } catch (error) {
      if (!(error instanceof ReauthCancelled)) {
        const fields = fieldErrors(error);
        if (Object.keys(fields).length > 0) setErrors(fields);
        toast.show(errorMessage(error), 'error');
      }
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6 pb-24">
      <Group
        title="Enrollment & domains"
        description="Who can create an account and how many phones each person may register."
      >
        <Switch
          label="Allow self sign-up"
          description="People with an allowed email domain can create an account without an invite."
          checked={draft.selfSignup}
          onChange={(v) => setDraft((d) => ({ ...d, selfSignup: v }))}
        />
        {draft.selfSignup && draft.allowedEmailDomains.length === 0 ? (
          <Notice tone="warning" title="Any email domain can sign up">
            With an empty domain list, self sign-up is open to every email address.
          </Notice>
        ) : null}
        <div className="flex flex-col gap-2">
          <span className="text-label-md">Allowed email domains</span>
          <ul aria-label="Allowed email domains" className="flex flex-wrap gap-2">
            {draft.allowedEmailDomains.map((d) => (
              <li
                key={d}
                className="inline-flex items-center gap-1 rounded-full bg-secondary-container px-3 py-1 text-label-md text-on-secondary-container"
              >
                {d}
                <button
                  type="button"
                  aria-label={`Remove ${d}`}
                  onClick={() =>
                    setDraft((p) => ({
                      ...p,
                      allowedEmailDomains: p.allowedEmailDomains.filter((x) => x !== d),
                    }))
                  }
                  className="rounded-full p-0.5 hover:bg-surface-low"
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              </li>
            ))}
            {draft.allowedEmailDomains.length === 0 ? (
              <li className="text-body-sm text-on-surface-variant">No domains (any domain).</li>
            ) : null}
          </ul>
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <TextField
                label="Add domain"
                labelHidden
                placeholder="+ Add domain (e.g. correm.com)"
                value={domainInput}
                error={domainError ?? errors.allowedEmailDomains}
                onChange={(e) => setDomainInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addDomain();
                  }
                }}
              />
            </div>
            <Button variant="secondary" onClick={addDomain}>
              Add
            </Button>
          </div>
        </div>
        <div className="max-w-xs">{num('maxDevices', 'Max registered phones per user')}</div>
      </Group>

      <Group
        title="Device attestation & app versions"
        description="How strictly phones must prove they run the genuine app, and the oldest app version allowed."
      >
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-label-md">Attestation mode</legend>
          {(
            [
              ['off', 'Off', 'No attestation checks.'],
              ['monitor', 'Monitor', 'Check and record results, never block (roll-out mode).'],
              ['enforce', 'Enforce', 'Block phones that fail attestation.'],
            ] as const
          ).map(([value, label, help]) => (
            <label
              key={value}
              className="flex cursor-pointer items-start gap-3 rounded-control border border-outline-variant p-3 has-[:checked]:border-primary"
            >
              <input
                type="radio"
                name="attestation"
                value={value}
                checked={draft.attestationMode === value}
                onChange={() => setDraft((d) => ({ ...d, attestationMode: value }))}
                className="mt-1 accent-[var(--oa-primary)]"
              />
              <span>
                <span className="text-label-lg">{label}</span>
                <span className="block text-body-sm text-on-surface-variant">{help}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="Minimum Android app version"
            value={draft.minAppVersion.android}
            error={errors['minAppVersion.android']}
            className="font-mono"
            onChange={(e) =>
              setDraft((d) => setPath(d, 'minAppVersion.android', e.target.value.trim()))
            }
          />
          <TextField
            label="Minimum iOS app version"
            value={draft.minAppVersion.ios}
            error={errors['minAppVersion.ios']}
            className="font-mono"
            onChange={(e) =>
              setDraft((d) => setPath(d, 'minAppVersion.ios', e.target.value.trim()))
            }
          />
        </div>
      </Group>

      <Group
        title="Passwords, lockouts & sessions"
        description="Password rules, automatic lockouts and how long sessions last."
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {num('passwordPolicy.minLength', 'Minimum password length')}
          {num('passwordPolicy.maxLength', 'Maximum password length')}
          <div className="flex items-end pb-6">
            <Switch
              label="Block breached / common passwords"
              checked={draft.passwordPolicy.blocklist}
              onChange={(v) => setDraft((d) => setPath(d, 'passwordPolicy.blocklist', v))}
            />
          </div>
          {num('lockoutPolicy.maxFailedAttempts', 'Lockout threshold (attempts)')}
          {num('lockoutPolicy.baseLockSeconds', 'First lock (seconds)')}
          {num('lockoutPolicy.maxLockSeconds', 'Longest lock (seconds)')}
          {num('lockoutPolicy.approvalMaxDenials', 'Denied approvals before lock')}
          {num('lockoutPolicy.notMeLockSeconds', '"This wasn\'t me" lock (seconds)')}
          {num(
            'sessionPolicy.adminIdleMinutes',
            'Admin console idle timeout (minutes)',
            '5–15 (NIST AAL3: 15 at most)',
          )}
          {num('sessionPolicy.adminAbsoluteHours', 'Admin console session limit (hours)', '1–12')}
          {num('sessionPolicy.refreshIdleDays', 'Phone session idle (days)')}
          {num('sessionPolicy.refreshAbsoluteDays', 'Phone session limit (days)')}
        </div>
      </Group>

      <Group
        title="Assisted recovery"
        description="Safety delay and lifetimes of superadmin-assisted recovery."
      >
        <div className="grid gap-4 sm:grid-cols-3">
          {num('recoveryPolicy.assistedDelayHours', 'Approval delay (hours)')}
          {num('recoveryPolicy.requestTtlHours', 'Request expires after (hours)')}
          {num('recoveryPolicy.ticketTtlHours', 'Recovery ticket valid (hours)')}
        </div>
      </Group>

      <Group
        title="Risk & abuse rules"
        description="Automatic detection of credential stuffing, approval spam, device bursts and unusual sign-ins. Every rule writes to the audit log and alerts superadmins."
      >
        {draft.riskPolicy ? (
          <>
            <Switch
              label="Risk rules on"
              description="Master switch for every rule below."
              checked={draft.riskPolicy.enabled}
              onChange={(v) => setDraft((d) => setPath(d, 'riskPolicy.enabled', v))}
            />
            {!draft.riskPolicy.enabled ? (
              <Notice tone="warning" title="Risk rules are off">
                Credential stuffing is not locked and no risk alerts are raised until you turn
                this back on.
              </Notice>
            ) : null}
            <fieldset className="flex flex-col gap-3" aria-label="Credential stuffing">
              <legend className="text-label-lg">Credential stuffing (locks)</legend>
              <p className="text-body-sm text-on-surface-variant">
                Many accounts failing from one network, or one account failing from many
                networks, locks that network / account for a while.
              </p>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {num('riskPolicy.stuffingAccountsPerIp', 'Accounts failing from one IP')}
                {num('riskPolicy.stuffingIpsPerAccount', 'IPs failing on one account')}
                {num('riskPolicy.stuffingWindowMinutes', 'Stuffing window (minutes)')}
                {num('riskPolicy.stuffingLockMinutes', 'Lock duration (minutes)')}
              </div>
            </fieldset>
            <fieldset className="flex flex-col gap-3" aria-label="Alerts">
              <legend className="text-label-lg">Alerts</legend>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {num('riskPolicy.denialAlertThreshold', 'Denied approvals before an alert')}
                {num('riskPolicy.denialWindowMinutes', 'Denial window (minutes)')}
                {num('riskPolicy.deviceBurstThreshold', 'New phones before an alert')}
                {num('riskPolicy.deviceBurstWindowMinutes', 'New-phone window (minutes)')}
              </div>
              <Switch
                label="Impossible travel alerts"
                description="A sign-in from a different network shortly after the previous one (no GeoIP: alert only, never blocks)."
                checked={draft.riskPolicy.impossibleTravelEnabled}
                onChange={(v) => setDraft((d) => setPath(d, 'riskPolicy.impossibleTravelEnabled', v))}
              />
              <div className="max-w-xs">
                {num('riskPolicy.impossibleTravelWindowMinutes', 'Travel window (minutes)')}
              </div>
              <Switch
                label="Email superadmins"
                description="Alert emails (including refresh-token reuse), at most one per rule per interval."
                checked={draft.riskPolicy.alertEmailEnabled}
                onChange={(v) => setDraft((d) => setPath(d, 'riskPolicy.alertEmailEnabled', v))}
              />
              <div className="max-w-xs">
                {num('riskPolicy.alertEmailIntervalMinutes', 'Email interval (minutes)')}
              </div>
            </fieldset>
          </>
        ) : (
          <Notice tone="neutral" title="Not available">
            This server does not report risk rules yet. Update the backend to edit them here.
          </Notice>
        )}
      </Group>

      {dirty ? (
        <div
          role="region"
          aria-label="Unsaved changes"
          className="fixed right-0 bottom-0 left-0 z-30 border-t border-outline-variant bg-surface-lowest px-6 py-4 shadow-lg lg:left-60 dark:bg-surface-low"
        >
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3">
            <p className="text-body-sm text-on-surface-variant">
              Unsaved changes: {changes.join(', ')}. Policies apply to new requests immediately.
            </p>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setConfirm('discard')}>
                Discard
              </Button>
              <Button onClick={askSave}>Save policy changes</Button>
            </div>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirm === 'save'}
        title="Save policy changes?"
        message={`Changed: ${changes.join(', ')}. This needs a fresh approval on your phone and applies to every new request.`}
        confirmLabel="Save policy changes"
        tone="primary"
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={save}
      />
      <ConfirmDialog
        open={confirm === 'discard'}
        title="Discard changes?"
        message="Your unsaved policy changes will be lost."
        confirmLabel="Discard"
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setDraft(baseline);
          setErrors({});
          setConfirm(null);
        }}
      />
    </div>
  );
}

export function PoliciesPage() {
  const { api } = useAuth();
  const load = useCallback((signal: AbortSignal) => api.policies(signal), [api]);
  const { data, error, reload } = useAsync(load, 'policies');
  return (
    <>
      <PageHeader
        title="Security policies"
        description="Organization-wide enrollment, attestation, password, lockout and session rules."
      />
      {error ? (
        <ErrorState
          title="Failed to load policies"
          message={errorMessage(error)}
          onRetry={reload}
        />
      ) : null}
      {!data && !error ? <LoadingBlock label="Loading policies" /> : null}
      {data ? <PolicyForm key={data.id ?? 'none'} initial={data} /> : null}
    </>
  );
}

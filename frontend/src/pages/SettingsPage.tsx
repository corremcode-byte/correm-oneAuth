import { LogOut, Monitor, Moon, Smartphone, Sun } from 'lucide-react';
import { useCallback, useState } from 'react';
import type { Device } from '../api/types';
import { useAuth, useSession } from '../auth/AuthProvider';
import { ReauthCancelled } from '../auth/reauth-errors';
import { useReauth } from '../auth/ReauthProvider';
import { Button } from '../components/ui/Button';
import { Badge, Card, ErrorState, LoadingBlock, PageHeader } from '../components/ui/Display';
import { ConfirmDialog } from '../components/ui/Modal';
import { useToast } from '../components/ui/Toast';
import { useAsync } from '../hooks/useAsync';
import { errorMessage } from '../lib/errors';
import {
  attestationLabel,
  formatDate,
  formatDateTime,
  hardwareLabel,
  platformLabel,
} from '../lib/format';
import { type ThemeChoice, useTheme } from '../theme/theme';

const THEMES: Array<{ value: ThemeChoice; label: string; help: string; icon: React.ReactNode }> = [
  {
    value: 'light',
    label: 'Light theme',
    help: 'High-clarity daylight workspace',
    icon: <Sun aria-hidden="true" className="size-5" />,
  },
  {
    value: 'dark',
    label: 'Dark theme',
    help: 'Low-glare console mode',
    icon: <Moon aria-hidden="true" className="size-5" />,
  },
  {
    value: 'system',
    label: 'System',
    help: 'Follow the operating system',
    icon: <Monitor aria-hidden="true" className="size-5" />,
  },
];

export function SettingsPage() {
  const session = useSession();
  const { api, signOut } = useAuth();
  const { choice, setChoice } = useTheme();
  const { runSensitive } = useReauth();
  const toast = useToast();
  const load = useCallback(
    (signal: AbortSignal) => api.userDevices(session.user.id, signal),
    [api, session.user.id],
  );
  const devices = useAsync(load, `my-devices-${session.user.id}`);
  const [target, setTarget] = useState<Device | null>(null);
  const [busy, setBusy] = useState(false);
  const active = (devices.data?.devices ?? []).filter((d) => d.status === 'active');

  const revoke = async () => {
    if (!target || busy) return;
    setBusy(true);
    try {
      await runSensitive('Revoking one of your phones', () => api.revokeDevice(target.id));
      toast.show('Phone revoked.');
      setTarget(null);
      devices.reload();
    } catch (error) {
      if (!(error instanceof ReauthCancelled)) toast.show(errorMessage(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Settings & profile"
        description="Your console session, approved phones and appearance."
      />
      <Card className="flex flex-col gap-4 p-6" aria-labelledby="profile-title">
        <h2 id="profile-title" className="text-title-lg">
          Profile
        </h2>
        <dl className="grid gap-3 sm:grid-cols-2">
          <div>
            <dt className="text-label-md text-on-surface-variant">Name</dt>
            <dd>{session.user.name ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-label-md text-on-surface-variant">Email</dt>
            <dd>{session.user.email}</dd>
          </div>
          <div>
            <dt className="text-label-md text-on-surface-variant">Signed in</dt>
            <dd className="tabular-nums">
              {formatDateTime(session.session.createdAt)} ·{' '}
              {session.session.authMethod === 'recovery_code'
                ? 'recovery code + email code'
                : 'phone approval'}
            </dd>
          </div>
          <div>
            <dt className="text-label-md text-on-surface-variant">Session ends at the latest</dt>
            <dd className="tabular-nums">{formatDateTime(session.session.absoluteExpiresAt)}</dd>
          </div>
        </dl>
        <div>
          <Button
            variant="secondary"
            icon={<LogOut aria-hidden="true" className="size-4" />}
            onClick={signOut}
          >
            Sign out
          </Button>
        </div>
      </Card>

      <Card className="flex flex-col gap-4 p-6" aria-labelledby="appearance-title">
        <h2 id="appearance-title" className="text-title-lg">
          Appearance
        </h2>
        <div
          role="radiogroup"
          aria-labelledby="appearance-title"
          className="grid gap-3 sm:grid-cols-3"
        >
          {THEMES.map((t) => (
            <button
              key={t.value}
              type="button"
              role="radio"
              aria-checked={choice === t.value}
              onClick={() => setChoice(t.value)}
              className={`flex items-start gap-3 rounded-control border p-4 text-left transition-colors duration-150 ${
                choice === t.value
                  ? 'border-primary bg-secondary-container'
                  : 'border-outline-variant hover:bg-surface-low'
              }`}
            >
              {t.icon}
              <span>
                <span className="block text-label-lg">{t.label}</span>
                <span className="block text-body-sm text-on-surface-variant">{t.help}</span>
              </span>
            </button>
          ))}
        </div>
      </Card>

      <Card className="flex flex-col gap-4 p-6" aria-labelledby="phones-title">
        <div>
          <h2 id="phones-title" className="text-title-lg">
            My approved phones
          </h2>
          <p className="text-body-sm text-on-surface-variant">
            Console sign-ins and sensitive actions are approved on these phones. Keep at least one.
          </p>
        </div>
        {devices.error ? (
          <ErrorState
            title="Failed to load your phones"
            message={errorMessage(devices.error)}
            onRetry={devices.reload}
          />
        ) : null}
        {!devices.data && !devices.error ? (
          <LoadingBlock label="Loading your phones" rows={2} />
        ) : null}
        {devices.data && active.length === 0 ? (
          <p className="text-body-md text-on-surface-variant">
            No registered phones. Register the OneAuth app to approve sign-ins.
          </p>
        ) : null}
        <ul className="flex flex-col gap-3">
          {active.map((d) => (
            <li
              key={d.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-outline-variant p-4"
            >
              <span className="flex items-center gap-3">
                <Smartphone aria-hidden="true" className="size-5 text-on-surface-variant" />
                <span>
                  <span className="block text-label-lg">
                    {d.displayName ?? d.model ?? 'Phone'} · {platformLabel(d.platform, d.osVersion)}
                  </span>
                  <span className="block text-body-sm text-on-surface-variant">
                    <Badge tone="primary">{hardwareLabel(d.keyHardwareLevel)}</Badge>{' '}
                    {attestationLabel(d.attestationStatus)} · Last used {formatDate(d.lastSeenAt)}
                  </span>
                </span>
              </span>
              <Button
                variant="link"
                size="sm"
                className="text-error"
                disabled={active.length <= 1}
                title={active.length <= 1 ? 'Your only phone cannot be revoked here' : undefined}
                onClick={() => setTarget(d)}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      </Card>
      <ConfirmDialog
        open={target !== null}
        title="Revoke this phone?"
        message={`${target?.displayName ?? target?.model ?? 'This phone'} can no longer approve sign-ins and erases its OneAuth data when it next connects.`}
        confirmLabel="Revoke phone"
        busy={busy}
        onCancel={() => setTarget(null)}
        onConfirm={revoke}
      />
    </>
  );
}

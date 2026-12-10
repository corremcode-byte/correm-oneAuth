import {
  ChevronDown,
  FileClock,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  MonitorSmartphone,
  ScrollText,
  Settings,
  ShieldCheck,
  ShieldEllipsis,
  Sun,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { useAuth, useSession } from '../../auth/AuthProvider';
import { SessionWatcher } from '../../auth/SessionWatcher';
import { useHealth } from '../../features/health/use-health';
import { useAsync } from '../../hooks/useAsync';
import { initials } from '../../lib/format';
import { useTheme } from '../../theme/theme';

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  badge?: number;
}

function navItems(pendingRecovery: number): NavItem[] {
  const icon = (node: ReactNode) => node;
  return [
    {
      to: '/',
      label: 'Dashboard',
      icon: icon(<LayoutDashboard aria-hidden="true" className="size-5" />),
    },
    { to: '/users', label: 'Users', icon: icon(<Users aria-hidden="true" className="size-5" />) },
    {
      to: '/devices',
      label: 'Devices',
      icon: icon(<MonitorSmartphone aria-hidden="true" className="size-5" />),
    },
    {
      to: '/recovery',
      label: 'Recovery',
      icon: icon(<ShieldEllipsis aria-hidden="true" className="size-5" />),
      badge: pendingRecovery,
    },
    {
      to: '/audit',
      label: 'Audit logs',
      icon: icon(<ScrollText aria-hidden="true" className="size-5" />),
    },
    {
      to: '/policies',
      label: 'Security policies',
      icon: icon(<FileClock aria-hidden="true" className="size-5" />),
    },
    {
      to: '/sessions',
      label: 'Admin sessions',
      icon: icon(<UserCog aria-hidden="true" className="size-5" />),
    },
    {
      to: '/settings',
      label: 'Settings',
      icon: icon(<Settings aria-hidden="true" className="size-5" />),
    },
  ];
}

function ApiStatus() {
  const { state } = useHealth();
  const ok = state.phase === 'ready' && state.report.status === 'ok';
  const text =
    state.phase === 'loading'
      ? 'Checking API…'
      : ok
        ? 'API operational'
        : 'API degraded or unreachable';
  return (
    <Link
      to="/status"
      className="flex items-center gap-2 text-label-md text-on-surface-variant hover:text-on-surface"
    >
      <span
        aria-hidden="true"
        className={`size-2 rounded-full ${state.phase === 'loading' ? 'bg-outline' : ok ? 'bg-success' : 'bg-error'}`}
      />
      <span>{text}</span>
    </Link>
  );
}

function Sidebar({
  open,
  onClose,
  pendingRecovery,
}: {
  open: boolean;
  onClose: () => void;
  pendingRecovery: number;
}) {
  return (
    <aside
      aria-label="Sidebar"
      className={`fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-outline-variant bg-surface-lowest transition-transform duration-200 dark:bg-surface-low lg:static lg:translate-x-0 ${
        open ? 'translate-x-0' : '-translate-x-full'
      }`}
    >
      <div className="flex h-16 items-center justify-between border-b border-outline-variant px-5">
        <Link to="/" className="flex items-center gap-2.5" onClick={onClose}>
          <span className="flex size-8 items-center justify-center rounded-badge bg-primary text-on-primary">
            <ShieldCheck aria-hidden="true" className="size-[18px]" />
          </span>
          <span className="text-title-md text-on-surface">Correm OneAuth</span>
        </Link>
        <button
          type="button"
          aria-label="Close navigation"
          onClick={onClose}
          className="rounded p-1 text-on-surface-variant lg:hidden"
        >
          <X aria-hidden="true" className="size-5" />
        </button>
      </div>
      <nav aria-label="Primary navigation" className="flex flex-1 flex-col gap-1 p-3">
        {navItems(pendingRecovery).map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center justify-between gap-3 rounded-control px-3 py-2 text-label-lg transition-colors duration-150 ${
                isActive
                  ? 'bg-secondary-container text-on-secondary-container'
                  : 'text-on-surface-variant hover:bg-surface-low dark:hover:bg-surface-container'
              }`
            }
          >
            <span className="flex items-center gap-3">
              {item.icon}
              <span>{item.label}</span>
            </span>
            {item.badge ? (
              <span
                aria-label={`${item.badge} pending`}
                className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-error px-1.5 text-label-sm text-on-error tabular-nums"
              >
                {item.badge > 99 ? '99+' : item.badge}
              </span>
            ) : null}
          </NavLink>
        ))}
      </nav>
      <div className="border-t border-outline-variant p-4">
        <ApiStatus />
      </div>
    </aside>
  );
}

function ProfileMenu() {
  const session = useSession();
  const { signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const name = session.user.name ?? session.user.email;

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2.5 rounded-control border border-outline-variant py-1.5 pr-3 pl-2 hover:bg-surface-low"
      >
        <span className="flex size-7 items-center justify-center rounded-full bg-primary text-label-md text-on-primary">
          {initials(session.user.name, session.user.email)}
        </span>
        <span className="hidden text-label-md text-on-surface sm:inline">{name}</span>
        <ChevronDown aria-hidden="true" className="size-4 text-on-surface-variant" />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label="Account"
          className="absolute right-0 z-50 mt-2 w-56 rounded-card border border-outline-variant bg-surface-lowest py-1 shadow-lg dark:bg-surface-low"
        >
          <div className="border-b border-outline-variant px-3 py-2">
            <p className="text-label-md text-on-surface">{name}</p>
            <p className="truncate text-body-sm text-on-surface-variant">{session.user.email}</p>
          </div>
          <Link
            role="menuitem"
            to="/settings"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2 px-3 py-2 text-body-sm text-on-surface hover:bg-surface-low"
          >
            <Settings aria-hidden="true" className="size-4" />
            Settings &amp; profile
          </Link>
          <button
            role="menuitem"
            type="button"
            onClick={() => void signOut()}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-body-sm text-error hover:bg-surface-low"
          >
            <LogOut aria-hidden="true" className="size-4" />
            Sign out
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Stitch fluid app shell: 240px sidebar (drawer below 1024px), 64px top bar,
 * main area max 1440px.
 */
export function AppShell() {
  const { api } = useAuth();
  const { resolved, toggle } = useTheme();
  const [drawer, setDrawer] = useState(false);
  const location = useLocation();
  const loadStats = useCallback((signal: AbortSignal) => api.stats(signal), [api]);
  // Refresh the pending-recovery badge when the page changes.
  const { data } = useAsync(loadStats, location.pathname);

  return (
    <div className="flex min-h-screen bg-surface text-on-surface">
      <a
        href="#main"
        className="sr-only z-50 rounded bg-primary px-3 py-2 text-on-primary focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to main content
      </a>
      <Sidebar
        open={drawer}
        onClose={() => setDrawer(false)}
        pendingRecovery={data?.pendingRecovery ?? 0}
      />
      {drawer ? (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-30 bg-scrim lg:hidden"
          onClick={() => setDrawer(false)}
        />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-outline-variant bg-surface-lowest px-6 dark:bg-surface-low">
          <button
            type="button"
            aria-label="Open navigation"
            onClick={() => setDrawer(true)}
            className="rounded-control border border-outline-variant p-2 text-on-surface-variant lg:hidden"
          >
            <Menu aria-hidden="true" className="size-5" />
          </button>
          <div className="flex-1" />
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-label={resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={toggle}
              className="inline-flex size-9 items-center justify-center rounded-control border border-outline-variant text-on-surface-variant hover:bg-surface-low"
            >
              {resolved === 'dark' ? (
                <Sun aria-hidden="true" className="size-5" />
              ) : (
                <Moon aria-hidden="true" className="size-5" />
              )}
            </button>
            <ProfileMenu />
          </div>
        </header>
        <main
          id="main"
          tabIndex={-1}
          className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-6 p-6"
        >
          <Outlet />
        </main>
      </div>
      <SessionWatcher />
    </div>
  );
}

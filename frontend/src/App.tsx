import { Route, Routes } from 'react-router';
import { AuthProvider } from './auth/AuthProvider';
import { ReauthProvider } from './auth/ReauthProvider';
import { RequireAuth } from './auth/RequireAuth';
import { AppShell } from './components/layout/AppShell';
import { ToastProvider } from './components/ui/Toast';
import { AuditPage } from './pages/AuditPage';
import { DashboardPage } from './pages/DashboardPage';
import { DevicesPage } from './pages/DevicesPage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { PoliciesPage } from './pages/PoliciesPage';
import { RecoveryPage } from './pages/RecoveryPage';
import { SessionsPage } from './pages/SessionsPage';
import { SettingsPage } from './pages/SettingsPage';
import { UserDetailPage } from './pages/UserDetailPage';
import { UsersPage } from './pages/UsersPage';
import { ThemeProvider } from './theme/theme';

/**
 * Superadmin console (doc 4.11 / 5.3 W1). Everything except /login and
 * /status needs an admin session (RequireAuth).
 */
export function App({ apiBaseUrl }: { apiBaseUrl: string }) {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <ReauthProvider>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route
                path="/status"
                element={
                  <div className="min-h-screen bg-surface p-6">
                    <div className="mx-auto max-w-4xl">
                      <h1 className="mb-6 text-headline-md text-on-surface">
                        Correm OneAuth Admin
                      </h1>
                      <HomePage apiBaseUrl={apiBaseUrl} />
                    </div>
                  </div>
                }
              />
              <Route
                element={
                  <RequireAuth>
                    <AppShell />
                  </RequireAuth>
                }
              >
                <Route index element={<DashboardPage />} />
                <Route path="users" element={<UsersPage />} />
                <Route path="users/:id" element={<UserDetailPage />} />
                <Route path="devices" element={<DevicesPage />} />
                <Route path="recovery" element={<RecoveryPage />} />
                <Route path="audit" element={<AuditPage />} />
                <Route path="policies" element={<PoliciesPage />} />
                <Route path="sessions" element={<SessionsPage />} />
                <Route path="settings" element={<SettingsPage />} />
                <Route path="*" element={<NotFoundPage />} />
              </Route>
            </Routes>
          </ReauthProvider>
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

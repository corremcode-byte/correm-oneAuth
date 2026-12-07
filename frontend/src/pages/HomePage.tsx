import { HealthStatus } from '../features/health/HealthStatus';

export function HomePage({ apiBaseUrl }: { apiBaseUrl: string }) {
  return (
    <div className="space-y-6">
      <p className="text-slate-600">
        Superadmin console. Users, devices, policies and audit logs arrive in Phase 6.
      </p>
      <HealthStatus apiBaseUrl={apiBaseUrl} />
    </div>
  );
}

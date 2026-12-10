import type { ApiClient, RequestOptions } from '../lib/api-client';
import type {
  AdminSessionInfo,
  AdminSessionView,
  AdminStats,
  AdminUser,
  AuditItem,
  DeviceWithUser,
  Device,
  EditablePolicies,
  LoginStarted,
  LoginStatus,
  Page,
  ReauthStarted,
  ReauthStatus,
  RecoveryRequest,
  SecurityPolicies,
  UserDetail,
  UserRole,
  UserStatus,
} from './types';

const CHALLENGE_HEADER = 'X-OneAuth-Challenge-Token';

/** Query string from defined, non-empty values only. */
export function query(
  params: Record<string, string | number | boolean | undefined | null>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/**
 * Typed admin endpoints. `client` is the session-aware client from
 * AuthProvider (adds X-CSRF-Token on unsafe methods, reacts to 401).
 */
export function adminApi(client: ApiClient) {
  const get = async <T>(path: string, signal?: AbortSignal): Promise<T> =>
    (await client.request<T>(path, signal ? { signal } : {})).data;
  const send = async <T>(
    method: NonNullable<RequestOptions['method']>,
    path: string,
    body?: unknown,
    extra: Partial<RequestOptions> = {},
  ): Promise<T> =>
    (await client.request<T>(path, { method, ...(body === undefined ? {} : { body }), ...extra }))
      .data;

  return {
    // ------------------------------------------------------- sign in ----
    login: (email: string, password: string) =>
      send<LoginStarted>('POST', '/admin/auth/login', { email, password }),
    loginStatus: (challengeId: string, token: string, signal?: AbortSignal) =>
      client
        .request<LoginStatus>(`/admin/auth/challenge-status/${challengeId}`, {
          headers: { [CHALLENGE_HEADER]: token },
          ...(signal ? { signal } : {}),
        })
        .then((r) => r.data),
    cancelLogin: (challengeId: string, token: string) =>
      send<{ status: string }>('DELETE', `/admin/auth/challenge-status/${challengeId}`, undefined, {
        headers: { [CHALLENGE_HEADER]: token },
      }),
    fallbackStart: (challengeId: string, token: string, recoveryCode: string) =>
      send<{ status: 'otp_required'; otpId: string; expiresIn: number }>(
        'POST',
        `/admin/auth/challenge-status/${challengeId}/fallback`,
        { recoveryCode },
        { headers: { [CHALLENGE_HEADER]: token } },
      ),
    fallbackVerify: (challengeId: string, token: string, otpId: string, code: string) =>
      send<{ status: 'approved'; session: AdminSessionInfo }>(
        'POST',
        `/admin/auth/challenge-status/${challengeId}/fallback/verify`,
        { otpId, code },
        { headers: { [CHALLENGE_HEADER]: token } },
      ),

    // ------------------------------------------------------- session ----
    me: (signal?: AbortSignal) => get<AdminSessionInfo>('/admin/me', signal),
    sessionPeek: () => get<AdminSessionInfo>('/admin/auth/session'),
    keepalive: () => send<AdminSessionInfo>('POST', '/admin/auth/keepalive'),
    logout: () => send<void>('POST', '/admin/auth/logout', undefined, { allowEmpty: true }),
    reauthStart: () => send<ReauthStarted>('POST', '/admin/auth/reauth'),
    reauthStatus: (id: string, signal?: AbortSignal) =>
      get<ReauthStatus>(`/admin/auth/reauth/${id}`, signal),

    // ---------------------------------------------------- dashboard ----
    stats: (signal?: AbortSignal) => get<AdminStats>('/admin/stats', signal),

    // -------------------------------------------------------- users ----
    users: (
      params: {
        q?: string;
        status?: UserStatus | '';
        role?: UserRole | '';
        cursor?: string;
        limit?: number;
      },
      signal?: AbortSignal,
    ) => get<Page<AdminUser>>(`/admin/users${query(params)}`, signal),
    user: (id: string, signal?: AbortSignal) => get<UserDetail>(`/admin/users/${id}`, signal),
    invite: (input: { email: string; name?: string; role: UserRole }) =>
      send<{ user: AdminUser; inviteExpiresAt: string }>('POST', '/admin/users/invite', input),
    setUserStatus: (id: string, action: 'disable' | 'enable' | 'unlock') =>
      send<AdminUser>('PATCH', `/admin/users/${id}/status`, { action }),
    forceSignout: (id: string, reason?: string) =>
      send<{ revokedAppSessions: number; revokedAdminSessions: number }>(
        'POST',
        `/admin/users/${id}/force-signout`,
        reason ? { reason } : {},
      ),

    // ------------------------------------------------------ devices ----
    userDevices: (userId: string, signal?: AbortSignal) =>
      get<{ devices: Device[] }>(`/admin/users/${userId}/devices`, signal),
    devices: (
      params: { status?: string; platform?: string; q?: string; cursor?: string; limit?: number },
      signal?: AbortSignal,
    ) => get<Page<DeviceWithUser>>(`/admin/devices${query(params)}`, signal),
    revokeDevice: (id: string, reason?: string) =>
      send<Device>('POST', `/admin/devices/${id}/revoke`, reason ? { reason } : {}),

    // ----------------------------------------------------- recovery ----
    recoveryRequests: (
      params: { status?: string; userId?: string; cursor?: string; limit?: number },
      signal?: AbortSignal,
    ) => get<Page<RecoveryRequest>>(`/admin/recovery-requests${query(params)}`, signal),
    approveRecovery: (id: string, notes?: string) =>
      send<RecoveryRequest>(
        'POST',
        `/admin/recovery-requests/${id}/approve`,
        notes ? { notes } : {},
      ),
    rejectRecovery: (id: string, notes?: string) =>
      send<RecoveryRequest>(
        'POST',
        `/admin/recovery-requests/${id}/reject`,
        notes ? { notes } : {},
      ),

    // -------------------------------------------------------- audit ----
    audit: (
      params: {
        eventType?: string;
        userId?: string;
        deviceId?: string;
        result?: string;
        ip?: string;
        from?: string;
        to?: string;
        cursor?: string;
        limit?: number;
      },
      signal?: AbortSignal,
    ) => get<Page<AuditItem>>(`/admin/audit${query(params)}`, signal),
    eventTypes: (signal?: AbortSignal) =>
      get<{ eventTypes: string[] }>('/admin/audit/event-types', signal),
    exportAudit: async (params: Record<string, string | undefined>) => {
      const res = await client.request<Blob>(`/admin/audit/export.csv${query(params)}`, {
        responseType: 'blob',
      });
      const disposition = res.headers?.get('content-disposition') ?? '';
      const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'oneauth-audit.csv';
      return { blob: res.data, filename: name };
    },

    // ----------------------------------------------------- policies ----
    policies: (signal?: AbortSignal) => get<SecurityPolicies>('/admin/policies', signal),
    savePolicies: (input: EditablePolicies) =>
      send<SecurityPolicies>('PUT', '/admin/policies', input),

    // ----------------------------------------------- admin sessions ----
    sessions: (signal?: AbortSignal) =>
      get<{ sessions: AdminSessionView[] }>('/admin/sessions', signal),
    revokeSession: (id: string) =>
      send<{ revoked: boolean }>('POST', `/admin/sessions/${id}/revoke`),
  };
}

export type AdminApi = ReturnType<typeof adminApi>;

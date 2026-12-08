/**
 * Invite / password-reset links from the backend emails:
 *   <APP_LINK_BASE_URL>/invite#token=<token>
 *   <APP_LINK_BASE_URL>/reset-password#token=<token>
 * The token is in the URL FRAGMENT (never sent to servers or logs). The app
 * accepts the custom scheme (oneauth://invite#token=…) and https universal
 * links. The token is moved into memory (pendingLinkStore) and the URL is
 * rewritten WITHOUT the fragment before routing (app/+native-intent.tsx), so
 * it never appears in navigation params / history.
 */
export type ActionLinkKind = 'invite' | 'reset';

export interface ActionLink {
  kind: ActionLinkKind;
  token: string;
}

/** Backend action tokens: 20..200 chars (base64url in practice). */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,200}$/;

const PATHS: Record<string, ActionLinkKind> = {
  invite: 'invite',
  'reset-password': 'reset',
};

export const ROUTE_FOR_KIND: Record<ActionLinkKind, '/invite' | '/reset-password'> =
  {
    invite: '/invite',
    reset: '/reset-password',
  };

/** Returns null for anything that is not a well-formed action link. */
export function parseActionLink(
  url: string,
  allowedSchemes: readonly string[] = ['oneauth', 'https'],
): ActionLink | null {
  const hashIndex = url.indexOf('#');
  if (hashIndex < 0) return null;
  const beforeHash = url.slice(0, hashIndex);
  const fragment = url.slice(hashIndex + 1);

  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(beforeHash);
  if (!schemeMatch) return null;
  const scheme = schemeMatch[1]!.toLowerCase();
  if (!allowedSchemes.includes(scheme)) return null;

  // oneauth://invite  -> host "invite", path ""
  // oneauth:///invite -> host "", path "/invite"
  // https://host/x/invite -> last path segment decides
  const rest = schemeMatch[2]!.split('?')[0]!;
  const segments = rest.split('/').filter((s) => s.length > 0);
  if (scheme === 'https' && segments.length < 2) return null; // host + path
  const last = segments[segments.length - 1];
  if (!last) return null;
  const kind = PATHS[last.toLowerCase()];
  if (!kind) return null;

  const params = new URLSearchParams(fragment);
  const token = params.get('token');
  if (!token || !TOKEN_PATTERN.test(token)) return null;
  return { kind, token };
}

/** Same URL without its fragment (safe to hand to the router / logs). */
export function stripFragment(url: string): string {
  const i = url.indexOf('#');
  return i < 0 ? url : url.slice(0, i);
}

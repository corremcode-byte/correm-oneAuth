import {
  parseActionLink,
  ROUTE_FOR_KIND,
  stripFragment,
} from '../src/features/links/deepLinks';
import { useAppStatusStore } from '../src/stores/appStatusStore';

/**
 * Rewrites incoming deep links BEFORE Expo Router sees them: an invite /
 * reset link's `#token=` fragment is moved into memory and the route gets a
 * clean path, so the token never lands in navigation state or params.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const link = parseActionLink(path);
    if (link) {
      useAppStatusStore.getState().setPendingLink(link);
      return ROUTE_FOR_KIND[link.kind];
    }
    return stripFragment(path);
  } catch {
    return '/';
  }
}

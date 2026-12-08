/**
 * Built-in account icons: a coloured circle with the issuer's initial.
 * No third-party logos are bundled (trademarks); the colour only helps the
 * user tell accounts apart. Keys are stored in the vault (`iconKey`).
 */
export interface IconChoice {
  key: string;
  label: string;
  color: string;
  /** Lower-case fragments of issuer names that suggest this icon. */
  match: string[];
}

export const ICONS: readonly IconChoice[] = [
  { key: 'generic', label: 'Default', color: '#5B6573', match: [] },
  { key: 'blue', label: 'Blue', color: '#1A5FD0', match: ['google', 'microsoft', 'azure', 'linkedin', 'facebook', 'meta'] },
  { key: 'dark', label: 'Dark', color: '#24292F', match: ['github', 'apple', 'x.com', 'twitter', 'notion'] },
  { key: 'orange', label: 'Orange', color: '#B35400', match: ['aws', 'amazon', 'gitlab', 'cloudflare'] },
  { key: 'purple', label: 'Purple', color: '#6A3FB8', match: ['discord', 'twitch', 'slack', 'stripe'] },
  { key: 'green', label: 'Green', color: '#1E7D3A', match: ['correm', 'nvidia', 'shopify', 'robinhood'] },
  { key: 'red', label: 'Red', color: '#B3261E', match: ['dropbox', 'reddit', 'pinterest', 'okta'] },
  { key: 'teal', label: 'Teal', color: '#00706B', match: ['digitalocean', 'atlassian', 'jira', 'bitbucket'] },
];

export const DEFAULT_ICON_KEY = 'generic';

export function iconFor(key: string): IconChoice {
  return ICONS.find((i) => i.key === key) ?? ICONS[0]!;
}

export function suggestIconKey(issuer: string): string {
  const name = issuer.toLowerCase();
  if (name === '') return DEFAULT_ICON_KEY;
  return ICONS.find((i) => i.match.some((m) => name.includes(m)))?.key ?? DEFAULT_ICON_KEY;
}

export function isIconKey(key: string): boolean {
  return ICONS.some((i) => i.key === key);
}

/** First visible character of the issuer (or account name) for the badge. */
export function initialOf(issuer: string, accountName: string): string {
  const source = issuer.trim() || accountName.trim() || '?';
  return [...source][0]!.toUpperCase();
}

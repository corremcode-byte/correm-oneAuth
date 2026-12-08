import { z } from 'zod';
import { create } from 'zustand';

/**
 * Local app settings (not secret). Persisted through a small adapter so the
 * store stays testable; the app wires it to secure storage.
 */
export const LOCK_TIMEOUT_OPTIONS = [0, 30, 60, 300, 900] as const;
export const DEFAULT_LOCK_TIMEOUT_SECONDS = 60; // doc 4.10: 1 min

export const settingsSchema = z.object({
  lockEnabled: z.boolean().default(true),
  lockTimeoutSeconds: z
    .number()
    .int()
    .min(0)
    .max(3600)
    .default(DEFAULT_LOCK_TIMEOUT_SECONDS),
  theme: z.enum(['system', 'light', 'dark']).default('system'),
  /** Phase 3: show the upcoming TOTP code under the current one. */
  showNextCode: z.boolean().default(false),
});
export type Settings = z.output<typeof settingsSchema>;

export interface SettingsPersistence {
  load(): Promise<string | null>;
  save(json: string): Promise<void>;
}

interface SettingsState extends Settings {
  hydrated: boolean;
  hydrate(persistence: SettingsPersistence): Promise<void>;
  update(patch: Partial<Settings>): Promise<void>;
}

export const DEFAULT_SETTINGS: Settings = settingsSchema.parse({});

let persistence: SettingsPersistence | null = null;

export function parseSettings(json: string | null): Settings {
  if (!json) return DEFAULT_SETTINGS;
  try {
    const parsed = settingsSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export const useSettingsStore = create<SettingsState>()((set, get) => ({
  ...DEFAULT_SETTINGS,
  hydrated: false,
  hydrate: async (p) => {
    persistence = p;
    const loaded = parseSettings(await p.load().catch(() => null));
    set({ ...loaded, hydrated: true });
  },
  update: async (patch) => {
    const next = settingsSchema.parse({ ...pick(get()), ...patch });
    set(next);
    await persistence?.save(JSON.stringify(next));
  },
}));

function pick(s: Settings): Settings {
  return {
    lockEnabled: s.lockEnabled,
    lockTimeoutSeconds: s.lockTimeoutSeconds,
    theme: s.theme,
    showNextCode: s.showNextCode,
  };
}

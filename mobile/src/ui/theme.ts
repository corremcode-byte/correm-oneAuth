import { useColorScheme } from 'react-native';
import { useSettingsStore } from '../stores/settingsStore';

/**
 * Design tokens (light / dark), from the Stitch design system
 * (docs/stitch_correm_oneauth_mobile_authenticator/correm_oneauth_design_system.md):
 * warm obsidian dark hero theme, warm alabaster light theme, slate-indigo
 * accent, Inter for UI text and Source Code Pro for codes.
 *
 * The original keys (background, surface, surfaceAlt, text, textMuted,
 * primary, border, ...) are kept as ALIASES mapped to the Stitch roles, so
 * every existing screen keeps working; new UI uses the Stitch role names.
 * Colours meet WCAG AA for text on their background (a few Stitch light
 * accents are darkened for text: see `textOn*` notes below). Touch targets
 * are at least 48 dp and text scales with the system font size.
 */
export interface Theme {
  dark: boolean;
  colors: {
    // ---- aliases (original names) ----
    background: string;
    /** Cards (Stitch surface-container-low). */
    surface: string;
    /** Secondary containers / tracks (Stitch surface-container). */
    surfaceAlt: string;
    /** Body text (Stitch on-surface). */
    text: string;
    /** Secondary text (Stitch on-surface-variant). */
    textMuted: string;
    primary: string;
    onPrimary: string;
    /** Input / control borders (Stitch outline, >= 3:1 non-text contrast). */
    border: string;
    danger: string;
    onDanger: string;
    /** Success text / icons (readable on the background). */
    success: string;
    /** Warning text / icons (readable on warningBg and background). */
    warning: string;
    warningBg: string;
    focus: string;
    // ---- Stitch roles (new) ----
    primaryContainer: string;
    onPrimaryContainer: string;
    /** Interactive containers (Stitch surface-container-high). */
    surfaceHigh: string;
    /** 1px card hairlines (Stitch outline-variant). */
    hairline: string;
    successBg: string;
    dangerBg: string;
    /** Brand gradient stops (primary actions, active rings). */
    brandStart: string;
    brandEnd: string;
    /** Semi-transparent tab bar (Stitch glass bar without blur). */
    tabBar: string;
    /** Modal / sheet backdrop. */
    scrim: string;
  };
  spacing: { xs: number; sm: number; md: number; lg: number; xl: number; page: number; gutter: number };
  radius: { sm: number; md: number; lg: number; button: number; card: number; xl: number; full: number };
  font: { small: number; body: number; title: number; heading: number; label: number; code: number; display: number };
  /** Font families (expo-font, bundled; system font until they are loaded). */
  family: { regular: string; medium: string; semibold: string; bold: string; code: string };
  motion: { stateChange: number; surfaceEnter: number };
  minTouch: number;
}

const base = {
  // Stitch: 4 px unit; 20 px page margin.
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, page: 20, gutter: 12 },
  // Stitch: inputs 12, buttons 14, cards 20, sheets 24.
  radius: { sm: 8, md: 12, lg: 20, button: 14, card: 20, xl: 24, full: 9999 },
  // Stitch: body 15, label 15/600, headline-sm 20, mobile headline 26, code 32.
  font: { small: 13, body: 15, title: 20, heading: 26, label: 15, code: 32, display: 40 },
  family: {
    regular: 'Inter_400Regular',
    medium: 'Inter_500Medium',
    semibold: 'Inter_600SemiBold',
    bold: 'Inter_700Bold',
    code: 'SourceCodePro_600SemiBold',
  },
  motion: { stateChange: 150, surfaceEnter: 240 },
  minTouch: 48,
};

export const lightTheme: Theme = {
  ...base,
  dark: false,
  colors: {
    background: '#F3F4F1',
    surface: '#FAFAF8',
    surfaceAlt: '#EAECE8',
    text: '#1E242B',
    textMuted: '#555E6B',
    primary: '#3F598A',
    onPrimary: '#FAFAF8',
    border: '#646E7B',
    danger: '#B84A4A',
    onDanger: '#FAFAF8',
    // textOnLight: Stitch sage #4CAF82 / ochre #D99B43 are too light for text
    // on alabaster (< 3:1); darker shades of the same hue are used for text.
    success: '#2F7A55',
    warning: '#7F5410',
    warningBg: '#F6EAD5',
    focus: '#3F598A',
    primaryContainer: '#E4EAF5',
    onPrimaryContainer: '#1F3052',
    surfaceHigh: '#E0E3DD',
    hairline: '#D9DDD7',
    successBg: '#DDEFE5',
    dangerBg: '#F6E1E0',
    brandStart: '#4B679B',
    brandEnd: '#5E78A8',
    tabBar: 'rgba(250,250,248,0.94)',
    scrim: 'rgba(17,20,24,0.45)',
  },
};

export const darkTheme: Theme = {
  ...base,
  dark: true,
  colors: {
    background: '#111418',
    surface: '#181C22',
    surfaceAlt: '#20252D',
    text: '#DCE1E8',
    textMuted: '#959EAD',
    primary: '#8FA8D6',
    onPrimary: '#131B29',
    border: '#6C7685',
    danger: '#E06C6C',
    onDanger: '#111418',
    success: '#4CAF82',
    warning: '#D99B43',
    warningBg: '#2B2418',
    focus: '#8FA8D6',
    primaryContainer: '#232F46',
    onPrimaryContainer: '#D6E2F7',
    surfaceHigh: '#282E38',
    hairline: '#272D37',
    successBg: '#16291F',
    dangerBg: '#2E1A1B',
    brandStart: '#4B679B',
    brandEnd: '#5E78A8',
    tabBar: 'rgba(24,28,34,0.94)',
    scrim: 'rgba(0,0,0,0.6)',
  },
};

export function useTheme(): Theme {
  const system = useColorScheme();
  const preference = useSettingsStore((s) => s.theme);
  // "system" follows the phone (unchanged behaviour); dark is the Stitch hero.
  const dark = preference === 'system' ? system === 'dark' : preference === 'dark';
  return dark ? darkTheme : lightTheme;
}

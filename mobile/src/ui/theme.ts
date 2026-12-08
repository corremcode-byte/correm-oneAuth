import { useColorScheme } from 'react-native';
import { useSettingsStore } from '../stores/settingsStore';

/**
 * Design tokens (light / dark). Colours meet WCAG AA contrast for text on
 * their background. Touch targets are at least 44pt (Apple HIG) / 48dp
 * (Material); sizes are in density-independent points and text scales with
 * the system font size (allowFontScaling is never disabled).
 */
export interface Theme {
  dark: boolean;
  colors: {
    background: string;
    surface: string;
    surfaceAlt: string;
    text: string;
    textMuted: string;
    primary: string;
    onPrimary: string;
    border: string;
    danger: string;
    onDanger: string;
    success: string;
    warning: string;
    warningBg: string;
    focus: string;
  };
  spacing: { xs: number; sm: number; md: number; lg: number; xl: number };
  radius: { sm: number; md: number; lg: number };
  font: { small: number; body: number; title: number; heading: number };
  minTouch: number;
}

const base = {
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
  radius: { sm: 6, md: 10, lg: 16 },
  font: { small: 13, body: 16, title: 20, heading: 28 },
  minTouch: 48,
};

export const lightTheme: Theme = {
  ...base,
  dark: false,
  colors: {
    background: '#FFFFFF',
    surface: '#F4F6F8',
    surfaceAlt: '#E8ECF0',
    text: '#111418',
    textMuted: '#4A5561',
    primary: '#1453B8',
    onPrimary: '#FFFFFF',
    border: '#C3CAD3',
    danger: '#B3261E',
    onDanger: '#FFFFFF',
    success: '#1E7D3A',
    warning: '#7A4D00',
    warningBg: '#FFF4D6',
    focus: '#1453B8',
  },
};

export const darkTheme: Theme = {
  ...base,
  dark: true,
  colors: {
    background: '#0E1116',
    surface: '#171B22',
    surfaceAlt: '#222833',
    text: '#F1F3F6',
    textMuted: '#AAB3BF',
    primary: '#8AB4FF',
    onPrimary: '#0A1A33',
    border: '#3A4350',
    danger: '#FFB4AB',
    onDanger: '#410002',
    success: '#7DD992',
    warning: '#FFD37A',
    warningBg: '#3A2E10',
    focus: '#8AB4FF',
  },
};

export function useTheme(): Theme {
  const system = useColorScheme();
  const preference = useSettingsStore((s) => s.theme);
  const dark = preference === 'system' ? system === 'dark' : preference === 'dark';
  return dark ? darkTheme : lightTheme;
}

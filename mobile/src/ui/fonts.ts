// Per-weight subpaths: only these 5 font files end up in the app bundle
// (the package root would pull in every weight and italic).
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { SourceCodePro_600SemiBold } from '@expo-google-fonts/source-code-pro/600SemiBold';
import { useFonts } from 'expo-font';

/**
 * Stitch typography: Inter (UI) + Source Code Pro (codes). The font files
 * ship inside the app bundle (expo-font + @expo-google-fonts packages): no
 * request to Google's CDN at runtime, on device or in the web preview.
 * Keys must match `Theme.family`.
 */
export const APP_FONTS = {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  SourceCodePro_600SemiBold,
};

/**
 * True once the fonts are ready, or failed to load (then the platform
 * falls back to the system font; the app must never stay on the splash).
 */
export function useAppFonts(): boolean {
  const [loaded, error] = useFonts(APP_FONTS);
  return loaded || (error !== null && error !== undefined);
}

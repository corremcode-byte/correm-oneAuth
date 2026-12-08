import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  authenticate,
  getLockCapability,
  type LockCapability,
} from '../security/biometrics';
import { useLockStore } from '../stores/lockStore';
import { AppText, Button } from '../ui/components';
import { useTheme } from '../ui/theme';

type State =
  | { kind: 'checking' }
  | { kind: 'prompting' }
  | { kind: 'failed'; message: string }
  | { kind: 'unavailable'; capability: LockCapability };

/**
 * Full-screen overlay while the app is locked (also hides content in the
 * app switcher snapshot). Prompts automatically once; "Unlock" retries.
 */
export function LockScreen() {
  const t = useTheme();
  const unlock = useLockStore((s) => s.unlock);
  const [state, setState] = useState<State>({ kind: 'checking' });
  const prompted = useRef(false);

  const tryUnlock = useCallback(async () => {
    const capability = await getLockCapability().catch(() => 'unsupported' as const);
    if (capability !== 'available') {
      setState({ kind: 'unavailable', capability });
      return;
    }
    setState({ kind: 'prompting' });
    const result = await authenticate('Unlock OneAuth');
    if (result.ok) {
      unlock();
      return;
    }
    setState({
      kind: 'failed',
      message:
        result.reason === 'lockout'
          ? 'Too many attempts. Unlock your phone first, then try again.'
          : result.reason === 'unavailable'
            ? 'Fingerprint, face or PIN is not available right now.'
            : 'OneAuth is still locked.',
    });
  }, [unlock]);

  useEffect(() => {
    if (prompted.current) return;
    prompted.current = true;
    void tryUnlock();
  }, [tryUnlock]);

  return (
    <View
      style={[StyleSheet.absoluteFill, styles.center, { backgroundColor: t.colors.background, padding: t.spacing.lg, gap: t.spacing.md }]}
      accessibilityViewIsModal
      testID="lock-screen"
    >
      <AppText variant="heading">OneAuth is locked</AppText>
      {state.kind === 'failed' ? (
        <AppText testID="lock-message" accessibilityLiveRegion="polite">
          {state.message}
        </AppText>
      ) : null}
      {state.kind === 'unavailable' ? (
        <AppText testID="lock-unavailable">
          {state.capability === 'not_enrolled'
            ? 'Set up a screen lock (PIN, fingerprint or face) in your phone settings to use OneAuth.'
            : 'This phone does not support a secure screen lock.'}
        </AppText>
      ) : null}
      <Button
        label="Unlock"
        onPress={tryUnlock}
        loading={state.kind === 'prompting' || state.kind === 'checking'}
        testID="lock-unlock"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center', zIndex: 1000 },
});

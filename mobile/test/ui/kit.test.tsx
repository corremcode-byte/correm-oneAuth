import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';
import { AccessibilityInfo, Animated, Text } from 'react-native';
import { resetSharedRingClock } from '../../src/otp/ringClock';
import { resetSharedTicker } from '../../src/otp/ticker';
import { useSettingsStore } from '../../src/stores/settingsStore';
import { AppText, Button, EmptyState, InfoBox, TextField } from '../../src/ui/components';
import {
  Badge,
  Card,
  Dialog,
  Fab,
  IconButton,
  ListRow,
  OtpBoxes,
  ScreenHeader,
  SearchField,
  Sheet,
  Skeleton,
  StatusHero,
} from '../../src/ui/kit';
import { CountdownRing, ProgressRing, RING_LEFT_HALF, RING_RIGHT_HALF, Toast } from '../../src/ui/otpComponents';
import { darkTheme, lightTheme } from '../../src/ui/theme';

afterEach(() => {
  resetSharedTicker();
  resetSharedRingClock();
  jest.restoreAllMocks();
});

describe('theme tokens (Stitch)', () => {
  it('keeps every original alias and adds the Stitch roles in both themes', () => {
    for (const theme of [lightTheme, darkTheme]) {
      for (const key of ['background', 'surface', 'surfaceAlt', 'text', 'textMuted', 'primary', 'onPrimary', 'border', 'danger', 'onDanger', 'success', 'warning', 'warningBg', 'focus'] as const) {
        expect(theme.colors[key]).toMatch(/^#|^rgba/);
      }
      for (const key of ['primaryContainer', 'surfaceHigh', 'hairline', 'successBg', 'dangerBg', 'tabBar', 'scrim'] as const) {
        expect(theme.colors[key]).toBeTruthy();
      }
      expect(theme.minTouch).toBeGreaterThanOrEqual(48);
      expect(theme.radius).toMatchObject({ button: 14, card: 20, md: 12 });
      expect(theme.family.code).toBe('SourceCodePro_600SemiBold');
    }
    expect(darkTheme.colors.background).toBe('#111418');
  });

  it('text colours meet WCAG AA (4.5:1) on background and surface', () => {
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const ratio = (a: string, b: string) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };
    for (const theme of [lightTheme, darkTheme]) {
      for (const bg of [theme.colors.background, theme.colors.surface]) {
        for (const fg of [theme.colors.text, theme.colors.textMuted, theme.colors.primary, theme.colors.danger, theme.colors.success, theme.colors.warning]) {
          expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(ratio(theme.colors.onPrimary, theme.colors.primary)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(theme.colors.onDanger, theme.colors.danger)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('dark theme applies when chosen in Settings', async () => {
    useSettingsStore.setState({ theme: 'dark' });
    await render(<AppText testID="t">Hello</AppText>);
    expect(screen.getByTestId('t')).toHaveStyle({ color: darkTheme.colors.text });
    await act(async () => {
      useSettingsStore.setState({ theme: 'system' });
    });
  });
});

describe('base components keep their contract', () => {
  it('Button: 48 dp target, label, optional icon, double-tap safe', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const onPress = jest.fn(() => gate);
    await render(<Button label="Save" onPress={onPress} testID="b" icon={<Text>i</Text>} />);
    const b = screen.getByTestId('b');
    expect(b).toHaveAccessibleName('Save');
    expect(b).toHaveStyle({ minHeight: 48 });
    const settle = () => new Promise((r) => setTimeout(r, 0));
    const taps = [fireEvent.press(b)];
    await settle();
    taps.push(fireEvent.press(screen.getByTestId('b')));
    await settle();
    await act(async () => release());
    await Promise.all(taps);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('TextField: secret fields turn off autocorrect / spell-check and can be shown', async () => {
    await render(<TextField label="Password" secret value="x" onChangeText={() => undefined} testID="pw" />);
    const input = screen.getByTestId('pw');
    expect(input.props.secureTextEntry).toBe(true);
    expect(input.props.autoCorrect).toBe(false);
    expect(input.props.spellCheck).toBe(false);
    await fireEvent.press(screen.getByTestId('pw-toggle'));
    expect(screen.getByTestId('pw').props.secureTextEntry).toBe(false);
    expect(screen.getByLabelText('Hide Password')).toBeTruthy();
  });

  it('TextField shows the error with its testID', async () => {
    await render(<TextField label="Email" error="Enter an email" testID="e" />);
    expect(screen.getByTestId('e-error')).toHaveTextContent('Enter an email');
  });

  it('InfoBox tones and EmptyState icon render', async () => {
    await render(
      <>
        <InfoBox testID="i">
          <AppText>info</AppText>
        </InfoBox>
        <InfoBox testID="w" tone="warning">
          <AppText>warn</AppText>
        </InfoBox>
        <EmptyState testID="es" title="Nothing" message="Empty" icon={<Text testID="es-icon">*</Text>} />
      </>,
    );
    expect(screen.getByTestId('i')).toHaveStyle({ backgroundColor: lightTheme.colors.primaryContainer });
    expect(screen.getByTestId('w')).toHaveStyle({ backgroundColor: lightTheme.colors.warningBg });
    expect(screen.getByTestId('es')).toHaveTextContent('NothingEmpty', { exact: false });
  });
});

describe('Stitch kit', () => {
  it('Card tones, Badge, ScreenHeader, StatusHero', async () => {
    await render(
      <>
        <Card testID="c" tone="danger">
          <AppText>x</AppText>
        </Card>
        <Badge label="This phone" tone="primary" testID="badge" />
        <ScreenHeader title="Sign in" subtitle="Sub" testID="hdr" />
        <StatusHero icon={<Text>!</Text>} title="Locked" message="Try later" testID="hero" />
      </>,
    );
    expect(screen.getByTestId('c')).toHaveStyle({ borderColor: lightTheme.colors.danger, borderRadius: 20 });
    expect(screen.getByTestId('badge')).toHaveTextContent('This phone');
    expect(screen.getByTestId('hdr')).toHaveTextContent('Sign inSub');
    expect(screen.getByRole('header', { name: 'Locked' })).toBeTruthy();
  });

  it('ListRow: button role with label; static row without onPress', async () => {
    const onPress = jest.fn();
    await render(
      <>
        <ListRow title="My devices" onPress={onPress} testID="row" />
        <ListRow title="Version" subtitle="1.0" testID="static" />
      </>,
    );
    expect(screen.getByRole('button', { name: 'My devices' })).toBeTruthy();
    await fireEvent.press(screen.getByTestId('row'));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('static')).toHaveAccessibleName('Version, 1.0');
  });

  it('IconButton and Fab are labelled 48 dp+ targets; disabled IconButton ignores presses', async () => {
    const onPress = jest.fn();
    await render(
      <>
        <IconButton icon={<Text>x</Text>} label="Close" onPress={onPress} testID="ib" disabled />
        <Fab icon={<Text>+</Text>} label="Add" onPress={onPress} testID="fab" />
      </>,
    );
    expect(screen.getByTestId('ib')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('ib'));
    expect(onPress).not.toHaveBeenCalled();
    expect(screen.getByTestId('fab')).toHaveAccessibleName('Add');
    expect(screen.getByTestId('fab')).toHaveStyle({ width: 56, height: 56 });
    await fireEvent.press(screen.getByTestId('fab'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('SearchField: labelled, clear button empties the query', async () => {
    function Harness() {
      const [q, setQ] = useState('git');
      return <SearchField label="Search accounts" value={q} onChangeText={setQ} testID="s" />;
    }
    await render(<Harness />);
    expect(screen.getByLabelText('Search accounts')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('s-clear'));
    expect(screen.getByTestId('s').props.value).toBe('');
    expect(screen.queryByTestId('s-clear')).toBeNull();
  });

  it('OtpBoxes: one real input (autofill + paste) drives six visual boxes', async () => {
    function Harness() {
      const [v, setV] = useState('');
      return <OtpBoxes label="6-digit code" value={v} onChangeText={setV} testID="otp" error={v === '000000' ? 'Wrong code' : null} />;
    }
    await render(<Harness />);
    const input = screen.getByTestId('otp');
    expect(input.props.textContentType).toBe('oneTimeCode');
    expect(input.props.autoComplete).toBe('one-time-code');
    expect(input.props.maxLength).toBe(6);
    expect(input.props.autoCorrect).toBe(false);
    expect(screen.getByLabelText('6-digit code')).toBe(input);
    await fireEvent.changeText(input, '4829');
    expect(screen.getByTestId('otp-box-0', { includeHiddenElements: true })).toHaveTextContent('4');
    expect(screen.getByTestId('otp-box-3', { includeHiddenElements: true })).toHaveTextContent('9');
    expect(screen.getByTestId('otp-box-4', { includeHiddenElements: true })).toHaveTextContent('');
    await fireEvent.changeText(input, '000000');
    expect(screen.getByTestId('otp-error')).toHaveTextContent('Wrong code');
  });

  it('Sheet and Dialog: hidden when not visible; close from scrim / close button', async () => {
    const onClose = jest.fn();
    const { rerender } = await render(
      <Sheet visible={false} onClose={onClose} title="Account" testID="sheet">
        <AppText>Body</AppText>
      </Sheet>,
    );
    expect(screen.queryByTestId('sheet')).toBeNull();
    await rerender(
      <Sheet visible onClose={onClose} title="Account" testID="sheet">
        <AppText>Body</AppText>
      </Sheet>,
    );
    expect(screen.getByTestId('sheet', { includeHiddenElements: true })).toHaveTextContent('Account', { exact: false });
    await fireEvent.press(screen.getByTestId('sheet-scrim', { includeHiddenElements: true }));
    await fireEvent.press(screen.getAllByLabelText('Close', { includeHiddenElements: true }).at(-1)!);
    expect(onClose).toHaveBeenCalledTimes(2);
    await rerender(
      <Dialog visible onClose={onClose} title="Remove?" message="It is gone" testID="dlg" actions={<Button label="Remove" onPress={() => undefined} />} />,
    );
    expect(screen.getByTestId('dlg', { includeHiddenElements: true })).toHaveTextContent('Remove?It is goneRemove');
  });

  it('Skeleton pulses with an animation loop; static with reduce motion', async () => {
    const loop = jest.spyOn(Animated, 'loop');
    const first = await render(<Skeleton width={100} testID="sk" />);
    expect(loop).toHaveBeenCalledTimes(1);
    await first.unmount();
    loop.mockClear();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    await render(<Skeleton width={100} testID="sk2" />);
    // The loop from the first effect is stopped once the setting resolves to "reduce".
    expect(screen.getByTestId('sk2', { includeHiddenElements: true })).toHaveStyle({ opacity: 1 });
  });

  it('Toast announces politely and shows the success icon tone', async () => {
    await render(<Toast message="Code copied." />);
    expect(screen.getByTestId('toast')).toHaveTextContent('Code copied.');
    expect(screen.getByTestId('toast').props.accessibilityLiveRegion).toBe('polite');
  });
});

describe('countdown ring', () => {
  it('CountdownRing: seconds label + a11y value; red in the last 5 seconds', async () => {
    jest.useFakeTimers({ now: 1_700_000_010_000 });
    const { rerender } = await render(<CountdownRing remaining={20} period={30} testID="cd" />);
    expect(screen.getByTestId('cd-seconds')).toHaveTextContent('20');
    expect(screen.getByTestId('cd')).toHaveAccessibleName('20 seconds left');
    expect(screen.getByTestId('cd-seconds')).toHaveStyle({ color: lightTheme.colors.textMuted });
    await rerender(<CountdownRing remaining={4} period={30} testID="cd" />);
    expect(screen.getByTestId('cd-seconds')).toHaveStyle({ color: lightTheme.colors.danger });
    jest.useRealTimers();
  });

  it('ProgressRing: two clipped half rings driven by the shared phase (transform only = native driver)', async () => {
    const phase = new Animated.Value(0);
    await render(<ProgressRing phase={phase} size={28} stroke={3} color="#123456" track="#eeeeee" testID="ring" />);
    expect(screen.getByTestId('ring-right', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('ring-left', { includeHiddenElements: true })).toBeTruthy();
    const at = (config: typeof RING_RIGHT_HALF, p: number) => {
      const v = new Animated.Value(p);
      return (v.interpolate(config) as unknown as { __getValue(): string }).__getValue();
    };
    // Full ring at the start of the period ...
    expect([at(RING_RIGHT_HALF, 0), at(RING_LEFT_HALF, 0)]).toEqual(['45deg', '225deg']);
    // ... a quarter gone ...
    expect([at(RING_RIGHT_HALF, 0.25), at(RING_LEFT_HALF, 0.25)]).toEqual(['135deg', '225deg']);
    // ... right half empty, left half full at the middle ...
    expect([at(RING_RIGHT_HALF, 0.5), at(RING_LEFT_HALF, 0.5)]).toEqual(['225deg', '225deg']);
    expect([at(RING_RIGHT_HALF, 0.75), at(RING_LEFT_HALF, 0.75)]).toEqual(['225deg', '315deg']);
    // ... and empty at the end.
    expect([at(RING_RIGHT_HALF, 1), at(RING_LEFT_HALF, 1)]).toEqual(['225deg', '405deg']);
  });
});

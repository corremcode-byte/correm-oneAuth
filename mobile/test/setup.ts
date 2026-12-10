/**
 * Global test setup. There is no emulator/device: every native module the
 * app touches is mocked here with an in-memory or controllable fake.
 */
import { configureLogger } from '../src/security/logger';

// Keep test output clean; individual tests capture logs when needed.
configureLogger({ sink: () => undefined });

process.env.EXPO_PUBLIC_API_BASE_URL ??= 'http://192.0.2.10:4710';
process.env.EXPO_PUBLIC_APP_ENV ??= 'development';

jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    __store: store,
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
    AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
    getItemAsync: jest.fn(async (key: string) => store.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    deleteItemAsync: jest.fn(async (key: string) => {
      store.delete(key);
    }),
  };
});

jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  hasHardwareAsync: jest.fn(async () => true),
  getEnrolledLevelAsync: jest.fn(async () => 3),
  authenticateAsync: jest.fn(async () => ({ success: true })),
}));

jest.mock('expo-screen-capture', () => ({
  usePreventScreenCapture: jest.fn(),
  enableAppSwitcherProtectionAsync: jest.fn(async () => undefined),
}));

// Phase 7 native modules (no device in tests).
jest.mock('@expo/app-integrity', () => ({
  isSupported: false,
  generateKeyAsync: jest.fn(async () => 'key-id'),
  attestKeyAsync: jest.fn(async () => 'attestation'),
  generateAssertionAsync: jest.fn(async () => 'assertion'),
  prepareIntegrityTokenProviderAsync: jest.fn(async () => undefined),
  requestIntegrityCheckAsync: jest.fn(async () => 'token'),
}));
jest.mock('react-native-ssl-public-key-pinning', () => ({
  isSslPinningAvailable: jest.fn(() => false),
  initializeSslPinning: jest.fn(async () => undefined),
  disableSslPinning: jest.fn(async () => undefined),
  addSslPinningErrorListener: jest.fn(() => ({ remove: jest.fn() })),
}));

jest.mock('expo-clipboard', () => {
  let value = '';
  return {
    setStringAsync: jest.fn(async (v: string) => {
      value = v;
      return true;
    }),
    getStringAsync: jest.fn(async () => value),
  };
});

jest.mock('expo-network', () => ({
  getNetworkStateAsync: jest.fn(async () => ({
    isConnected: true,
    isInternetReachable: true,
  })),
  addNetworkStateListener: jest.fn(() => ({ remove: jest.fn() })),
}));

// expo-crypto: random bytes + AES-256-GCM backed by node:crypto, with the
// same "combined" layout as the native module (iv | ciphertext | tag).
jest.mock('expo-crypto', () => {
  const nodeCrypto = require('node:crypto');
  class AESEncryptionKey {
    raw: Uint8Array;
    constructor(raw: Uint8Array) {
      this.raw = raw;
    }
    static async import(bytes: Uint8Array) {
      return new AESEncryptionKey(Uint8Array.from(bytes));
    }
  }
  class AESSealedData {
    ivBytes: Uint8Array;
    ct: Uint8Array;
    tagBytes: Uint8Array;
    constructor(ivBytes: Uint8Array, ct: Uint8Array, tagBytes: Uint8Array) {
      this.ivBytes = ivBytes;
      this.ct = ct;
      this.tagBytes = tagBytes;
    }
    static fromCombined(
      combined: Uint8Array,
      config: { ivLength?: number; tagLength?: number } = {},
    ) {
      const iv = config.ivLength ?? 12;
      const tag = config.tagLength ?? 16;
      if (combined.length < iv + tag) throw new Error('sealed data too short');
      return new AESSealedData(
        combined.slice(0, iv),
        combined.slice(iv, combined.length - tag),
        combined.slice(combined.length - tag),
      );
    }
    async combined() {
      return Uint8Array.from([...this.ivBytes, ...this.ct, ...this.tagBytes]);
    }
  }
  return {
    getRandomBytes: jest.fn((n: number) => Uint8Array.from(nodeCrypto.randomBytes(n))),
    AESEncryptionKey,
    AESSealedData,
    aesEncryptAsync: jest.fn(
      async (
        plaintext: Uint8Array,
        key: AESEncryptionKey,
        options: { nonce?: { length: number }; additionalData?: Uint8Array } = {},
      ) => {
        const iv = nodeCrypto.randomBytes(options.nonce?.length ?? 12);
        const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key.raw, iv);
        if (options.additionalData) cipher.setAAD(options.additionalData);
        const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
        return new AESSealedData(iv, ct, cipher.getAuthTag());
      },
    ),
    aesDecryptAsync: jest.fn(
      async (
        sealed: AESSealedData,
        key: AESEncryptionKey,
        options: { additionalData?: Uint8Array } = {},
      ) => {
        const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key.raw, sealed.ivBytes);
        if (options.additionalData) decipher.setAAD(options.additionalData);
        decipher.setAuthTag(sealed.tagBytes);
        return Uint8Array.from(Buffer.concat([decipher.update(sealed.ct), decipher.final()]));
      },
    ),
  };
});

// expo-file-system: an in-memory Documents directory.
jest.mock('expo-file-system', () => {
  const files = new Map<string, string>();
  class File {
    uri: string;
    constructor(dir: { uri: string }, name: string) {
      this.uri = `${dir.uri}/${name}`;
    }
    get exists() {
      return files.has(this.uri);
    }
    create() {
      files.set(this.uri, '');
    }
    async text() {
      const value = files.get(this.uri);
      if (value === undefined) throw new Error('file not found');
      return value;
    }
    async write(contents: string) {
      files.set(this.uri, contents);
    }
    async move(dest: File, options: { overwrite?: boolean } = {}) {
      if (files.has(dest.uri) && !options.overwrite) throw new Error('destination exists');
      files.set(dest.uri, files.get(this.uri) ?? '');
      files.delete(this.uri);
    }
    delete() {
      files.delete(this.uri);
    }
  }
  return { __files: files, File, Paths: { document: { uri: 'file:///documents' } } };
});

jest.mock('expo-haptics', () => ({
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
  notificationAsync: jest.fn(async () => undefined),
  impactAsync: jest.fn(async () => undefined),
  selectionAsync: jest.fn(async () => undefined),
}));

// expo-camera: tests drive permissions and scans through `__camera`.
type MockScanHandler = (scan: { data: string; type: string }) => void;
jest.mock('expo-camera', () => {
  const React = require('react');
  const { View } = require('react-native');
  const camera: {
    permission: { granted: boolean; canAskAgain: boolean; status: string } | null;
    requestResult: { granted: boolean; canAskAgain: boolean; status: string };
    onScan: MockScanHandler | null;
    lastProps: Record<string, unknown> | null;
  } = {
    permission: { granted: false, canAskAgain: true, status: 'undetermined' },
    requestResult: { granted: true, canAskAgain: true, status: 'granted' },
    onScan: null,
    lastProps: null,
  };
  const requestPermission = jest.fn(async () => {
    camera.permission = camera.requestResult;
    return camera.requestResult;
  });
  return {
    __camera: camera,
    useCameraPermissions: () => {
      const [, force] = React.useReducer((x: number) => x + 1, 0);
      return [
        camera.permission,
        async () => {
          const r = await requestPermission();
          force();
          return r;
        },
      ];
    },
    CameraView: (props: Record<string, unknown>) => {
      camera.lastProps = props;
      camera.onScan = (props.onBarcodeScanned as MockScanHandler | undefined) ?? null;
      return React.createElement(View, { testID: 'camera-view' });
    },
    __requestPermission: requestPermission,
  };
});

jest.mock('react-native-svg', () => {
  const React = require('react');
  const { View } = require('react-native');
  const make = (name: string) =>
    function SvgMock(props: { children?: unknown; testID?: string }) {
      return React.createElement(View, { testID: props.testID, accessibilityLabel: name }, props.children);
    };
  return { __esModule: true, default: make('svg'), Svg: make('svg'), Circle: make('circle') };
});

// lucide-react-native (Stitch icons) draws with react-native-svg paths; in
// tests every icon is a plain decorative View.
jest.mock('lucide-react-native', () => {
  const React = require('react');
  const { View } = require('react-native');
  const cache = new Map<string, unknown>();
  const icon = (name: string) => {
    if (!cache.has(name)) {
      const Icon = (props: { testID?: string }) =>
        React.createElement(View, { testID: props.testID, accessibilityElementsHidden: true });
      Icon.displayName = `Lucide${name}`;
      cache.set(name, Icon);
    }
    return cache.get(name);
  };
  return new Proxy(
    { __esModule: true },
    { get: (target: Record<string, unknown>, name) => (typeof name === 'string' && !(name in target) ? icon(name) : target[name as string]) },
  );
});

// Stitch fonts: loaded immediately in tests.
jest.mock('expo-font', () => ({
  useFonts: jest.fn(() => [true, null]),
  loadAsync: jest.fn(async () => undefined),
  isLoaded: jest.fn(() => true),
}));
jest.mock('@expo-google-fonts/inter/400Regular', () => ({ Inter_400Regular: 1 }));
jest.mock('@expo-google-fonts/inter/500Medium', () => ({ Inter_500Medium: 2 }));
jest.mock('@expo-google-fonts/inter/600SemiBold', () => ({ Inter_600SemiBold: 3 }));
jest.mock('@expo-google-fonts/inter/700Bold', () => ({ Inter_700Bold: 4 }));
jest.mock('@expo-google-fonts/source-code-pro/600SemiBold', () => ({ SourceCodePro_600SemiBold: 5 }));

jest.mock('expo-device', () => ({
  modelName: 'Test Phone',
  osVersion: '16',
  deviceName: 'Test Phone',
}));

jest.mock('expo-application', () => ({
  getInstallationTimeAsync: jest.fn(async () => new Date(1_700_000_000_000)),
}));

jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(async () => true),
  hideAsync: jest.fn(async () => true),
}));

// The hardware key module: tests use SoftwareDeviceKey through services();
// this mock only guards against accidental native calls.
jest.mock('../modules/device-key', () => ({
  generateKey: jest.fn(async () => {
    throw Object.assign(new Error('native module not available in tests'), {
      code: 'ERR_DEVICE_KEY_FAILED',
    });
  }),
  getPublicKey: jest.fn(async () => null),
  sign: jest.fn(async () => {
    throw Object.assign(new Error('native module not available in tests'), {
      code: 'ERR_DEVICE_KEY_FAILED',
    });
  }),
  deleteKey: jest.fn(async () => false),
  getHardwareLevel: jest.fn(async () => null),
  getAttestationChain: jest.fn(async () => []),
}));

jest.mock('expo-router', () => {
  const { mockRouter, mockParams } = require('./helpers/router');
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => mockParams,
    Redirect: ({ href }: { href: string }) => {
      const { Text } = require('react-native');
      return require('react').createElement(Text, { testID: 'redirect' }, String(href));
    },
  };
});

jest.mock('react-native-safe-area-context', () => {
  const React = require('react');
  const { View } = require('react-native');
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  return {
    SafeAreaProvider: ({ children }: { children: unknown }) => children,
    SafeAreaView: (props: object) => React.createElement(View, props),
    useSafeAreaInsets: () => insets,
  };
});

// expo-notifications (Phase 4): tests drive it through `__push`.
type MockPushListener = (payload: unknown) => void;
jest.mock('expo-notifications', () => {
  const push = {
    permission: 'undetermined' as string,
    requestResult: 'granted' as string,
    token: { type: 'android', data: 'fcm-token-'.padEnd(152, 'x') } as { type: string; data: unknown },
    lastResponse: null as unknown,
    tokenListeners: new Set<MockPushListener>(),
    responseListeners: new Set<MockPushListener>(),
    receivedListeners: new Set<MockPushListener>(),
    handler: null as unknown,
    channels: new Map<string, unknown>(),
  };
  const subscribe = (set: Set<MockPushListener>) => (listener: MockPushListener) => {
    set.add(listener);
    return { remove: () => set.delete(listener) };
  };
  return {
    __push: push,
    AndroidImportance: { DEFAULT: 3, HIGH: 4, MAX: 5 },
    AndroidNotificationVisibility: { PUBLIC: 1, PRIVATE: 0, SECRET: -1 },
    setNotificationHandler: jest.fn((h: unknown) => {
      push.handler = h;
    }),
    setNotificationChannelAsync: jest.fn(async (id: string, channel: unknown) => {
      push.channels.set(id, channel);
      return channel;
    }),
    getPermissionsAsync: jest.fn(async () => ({ status: push.permission })),
    requestPermissionsAsync: jest.fn(async () => {
      push.permission = push.requestResult;
      return { status: push.permission };
    }),
    getDevicePushTokenAsync: jest.fn(async () => push.token),
    addPushTokenListener: jest.fn(subscribe(push.tokenListeners)),
    addNotificationResponseReceivedListener: jest.fn(subscribe(push.responseListeners)),
    addNotificationReceivedListener: jest.fn(subscribe(push.receivedListeners)),
    getLastNotificationResponseAsync: jest.fn(async () => push.lastResponse),
  };
});

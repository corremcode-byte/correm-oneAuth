# device-key (local Expo module)

Hardware-bound **device key** for Correm OneAuth (research doc 3.21 / 5.1 A2 / 9.1 / 9.5).

The module creates one EC **P-256** key pair per app install inside secure hardware and
signs server challenges with it after a biometric / device-credential prompt. The private
key never leaves the Secure Enclave (iOS) or the Android Keystore; JavaScript only ever sees
the public key and signatures.

- Native module name: `DeviceKey` (`requireNativeModule('DeviceKey')`).
- Requires a **development build** (`expo-dev-client`); it does not exist in Expo Go.
- Built for Expo SDK 58 (`expo-modules-core` 58.2, React Native 0.88).

## Security properties

| Property | iOS | Android |
|---|---|---|
| Key type | EC P-256 (`kSecAttrKeyTypeECSECPrimeRandom`, 256 bits) | EC P-256 (`secp256r1`) |
| Where the private key lives | Secure Enclave (`kSecAttrTokenIDSecureEnclave`), non-exportable | AndroidKeyStore: StrongBox if available, else TEE; non-exportable |
| Identifier | Keychain application tag `com.correm.oneauth.devicekey.v1` | Keystore alias `oneauth.device-key.v1` |
| Accessibility | `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` (never in backups, never migrated) | Keystore keys are device-bound and not backed up |
| User authentication per signature | `.userPresence` or `.biometryCurrentSet` (+ `.privateKeyUsage`) | Per-use auth: API 30+ `setUserAuthenticationParameters(0, BIOMETRIC_STRONG or DEVICE_CREDENTIAL)`; API < 30 per-use biometric (`validity = -1`) |
| Invalidation on biometric enrolment change | `.biometryCurrentSet` | `setInvalidatedByBiometricEnrollment(true)` |
| Software fallback | Simulator only | Only if the device has no secure hardware at all (reported as `software`) |
| Key attestation | Not available (App Attest is a separate flow, Phase 7) | `setAttestationChallenge` + certificate chain |

The native code never logs key material, messages to sign or signatures.

## JavaScript API

Import from the module root (`modules/device-key/index.ts`), which fills in the option defaults.

| Function | Returns | Notes |
|---|---|---|
| `generateKey(options?)` | `{ publicKey, hardwareLevel }` | Deletes any previous key first. `publicKey` = SPKI DER, standard base64. Options: `requireUserAuthentication` (default `true`), `invalidateOnBiometricEnrollment` (default `true`), `attestationChallenge` (base64, Android only). |
| `getPublicKey()` | `string \| null` | SPKI DER base64; `null` when no key exists. |
| `sign(messageBase64, promptText)` | `string` | ECDSA P-256 / SHA-256 over the base64-**decoded** bytes; ASN.1 **DER** signature, standard base64. Shows the system prompt with `promptText` when the key requires authentication. Both arguments must be non-empty. Only one `sign` may run at a time (a second call is rejected with `ERR_DEVICE_KEY_FAILED`). |
| `deleteKey()` | `boolean` | `true` if a key was deleted, `false` if none existed. |
| `getHardwareLevel()` | `'secure_enclave' \| 'strongbox' \| 'tee' \| 'software' \| null` | `null` when no key exists. |
| `getAttestationChain()` | `string[]` | Android: certificate chain of the key (base64 DER, leaf first; empty when no key). iOS: always `[]`. |

The native functions take the options as a **plain JS object** (decoded into an Expo `Record`).

### Error codes (`error.code`)

| Code | Meaning | Typical app reaction |
|---|---|---|
| `ERR_DEVICE_KEY_NOT_FOUND` | No key exists | Register the device again |
| `ERR_DEVICE_KEY_INVALIDATED` | Key permanently unusable (biometrics added/removed, lock screen removed on Android, key unrecoverable) | Ask the user to sign in again, then `deleteKey()` + `generateKey()` + re-register |
| `ERR_DEVICE_KEY_USER_CANCELED` | User/system canceled the prompt | Do nothing; let the user retry |
| `ERR_DEVICE_KEY_AUTH_FAILED` | Authentication failed / locked out | Tell the user to try again later or unlock with the passcode |
| `ERR_DEVICE_KEY_AUTH_UNAVAILABLE` | No passcode/lock screen, no enrolled biometrics where needed, Face ID usage description missing | Ask the user to set up a screen lock / biometrics |
| `ERR_DEVICE_KEY_HARDWARE_UNAVAILABLE` | Secure hardware could not create the key (iOS device without usable SE, Android Keystore provider failure) | Device not supported |
| `ERR_DEVICE_KEY_INVALID_INPUT` | Bad base64 / empty message / empty prompt text | Programming error |
| `ERR_DEVICE_KEY_FAILED` | Anything else (no foreground activity, concurrent `sign`, unexpected keychain/keystore status) | Generic error |

## Platform notes

### iOS
- **Secure Enclave supports P-256 only**, which is why the whole system uses P-256.
- Access control: `.privateKeyUsage` + `.biometryCurrentSet` (if `invalidateOnBiometricEnrollment`) or
  `.userPresence` (biometrics **or** passcode) when `requireUserAuthentication`; only `.privateKeyUsage` otherwise.
- On a real device a Secure Enclave failure rejects `ERR_DEVICE_KEY_HARDWARE_UNAVAILABLE`; there is **no**
  silent software fallback. The iOS **simulator** has no Secure Enclave, so there a normal keychain EC key is
  created and reported as `software`.
- Biometric enrolment changes: the biometric domain state (`LAContext.evaluatedPolicyDomainState`) is stored
  in `UserDefaults` at generation and compared before every signature; a changed state, "no biometrics
  enrolled any more", a missing key item or `errSecAuthFailed` with a changed state give `ERR_DEVICE_KEY_INVALIDATED`.
- The app's `Info.plist` must contain `NSFaceIDUsageDescription` (Expo config `ios.infoPlist`), otherwise
  Face ID devices reject with `ERR_DEVICE_KEY_AUTH_UNAVAILABLE`.
- Keychain items **survive an app uninstall** on iOS. The app must wipe the device key on first launch after
  install (e.g. a "first run" flag in `UserDefaults`/AsyncStorage, which *is* removed on uninstall, then
  `deleteKey()`).
- All work runs on a private serial dispatch queue, never on the main thread.

### Android
- Tries **StrongBox** first (API 28+ and `FEATURE_STRONGBOX_KEYSTORE`), falls back to the **TEE** when StrongBox
  generation fails (`StrongBoxUnavailableException` or any other StrongBox-specific failure). The reported
  `hardwareLevel` always reflects where the key really is: API 31+ via `KeyInfo.securityLevel`, API 28–30 via
  `isInsideSecureHardware` plus whether the StrongBox generation succeeded.
- API 30+: the prompt allows strong biometrics **or** the device PIN/pattern/password. API < 30: strong
  biometrics only, with a "Cancel" button (device credential cannot be combined with a `CryptoObject` there).
- `KeyPermanentlyInvalidatedException` (and `UnrecoverableKeyException` when loading the key) →
  `ERR_DEVICE_KEY_INVALIDATED`. The key is **not** deleted automatically; JavaScript decides.
- The prompt needs a foreground `FragmentActivity` (Expo's `ReactActivity` is one).
- Uninstalling the app deletes the Keystore key.

### Why DER signatures
Both platforms produce ASN.1 DER ECDSA signatures natively (`.ecdsaSignatureMessageX962SHA256` on iOS,
`SHA256withECDSA` on Android), and the backend verifies with
`crypto.verify('sha256', msg, { key, dsaEncoding: 'der' }, sig)`. Using DER end to end avoids any r||s
conversion code on the device.

## Limitations
- One key per app install (fixed tag/alias). No key rotation API beyond `generateKey()` replacing the key.
- No iOS key attestation (App Attest comes in Phase 7).
- API < 30 Android devices without an enrolled fingerprint cannot create an auth-bound key
  (`ERR_DEVICE_KEY_AUTH_UNAVAILABLE`).
- The code was written without a Mac, an emulator or a phone: **nothing below has been run yet.**

## On-device test checklist

Status of every item: **PENDING (real device)**.

Setup:
- Android: phone with USB debugging → `npx expo run:android` (from `mobile/`).
- iOS: EAS development build (`eas build --profile development --platform ios`), install on an iPhone with
  Face ID or Touch ID, then `npx expo start --dev-client`.
- Backend running and reachable from the phone.

| # | Step | Expected | Status |
|---|---|---|---|
| 1 | Generate a key | `publicKey` is base64 SPKI (91 bytes decoded); `hardwareLevel` = `secure_enclave` (iPhone), `strongbox` (Pixel 3+ / other StrongBox phones), `tee` (others) | PENDING (real device) |
| 2 | `getPublicKey()` / `getHardwareLevel()` after generation | Same public key / level as step 1 | PENDING (real device) |
| 3 | Sign a challenge | System prompt shows `promptText`; after success the backend verifies the signature (POST /devices succeeds) | PENDING (real device) |
| 4 | Cancel the prompt | `ERR_DEVICE_KEY_USER_CANCELED` | PENDING (real device) |
| 5 | Wrong finger once, then right finger | No error after the wrong finger; success after the right one | PENDING (real device) |
| 6 | Too many wrong attempts | `ERR_DEVICE_KEY_AUTH_FAILED` | PENDING (real device) |
| 7 | Double-tap the action that calls `sign` | Exactly one prompt; the second call rejects `ERR_DEVICE_KEY_FAILED` | PENDING (real device) |
| 8 | Add a new fingerprint / re-enrol Face ID, then sign | `ERR_DEVICE_KEY_INVALIDATED`; the app asks the user to sign in again | PENDING (real device) |
| 9 | Remove the screen lock / passcode, then sign | `ERR_DEVICE_KEY_AUTH_UNAVAILABLE`. After setting a lock again, the next sign gives `ERR_DEVICE_KEY_INVALIDATED` (auth-bound keys do not survive lock removal); on some Android versions the key is deleted instead → `ERR_DEVICE_KEY_NOT_FOUND` | PENDING (real device) |
| 10 | No screen lock, generate a key | `ERR_DEVICE_KEY_AUTH_UNAVAILABLE` | PENDING (real device) |
| 11 | Reinstall the app | Android: key gone (`getPublicKey()` → `null`). iOS: key removed by the app's first-launch wipe | PENDING (real device) |
| 12 | StrongBox device vs non-StrongBox device | `strongbox` vs `tee`; both sign and verify | PENDING (real device) |
| 13 | Android: generate with `attestationChallenge`, call `getAttestationChain()` | Non-empty list, leaf first; the leaf's attestation extension contains the challenge | PENDING (real device) |
| 14 | `deleteKey()` twice | `true`, then `false`; `sign` afterwards → `ERR_DEVICE_KEY_NOT_FOUND` | PENDING (real device) |
| 15 | Invalid base64 / empty prompt | `ERR_DEVICE_KEY_INVALID_INPUT` | PENDING (real device) |
| 16 | Send the app to background while the prompt is open | Prompt closes; `ERR_DEVICE_KEY_USER_CANCELED`; next `sign` works | PENDING (real device) |
| 17 | iOS simulator: generate + sign | `hardwareLevel` = `software`; signature verifies | PENDING (simulator) |

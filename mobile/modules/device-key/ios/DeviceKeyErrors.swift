import ExpoModulesCore

/**
 Error codes shared with JavaScript (`src/DeviceKey.types.ts` -> `DeviceKeyErrorCode`).
 The raw values MUST stay identical to the TypeScript constants.
 */
enum DeviceKeyErrorCode: String {
  case keyNotFound = "ERR_DEVICE_KEY_NOT_FOUND"
  case keyInvalidated = "ERR_DEVICE_KEY_INVALIDATED"
  case userCanceled = "ERR_DEVICE_KEY_USER_CANCELED"
  case authFailed = "ERR_DEVICE_KEY_AUTH_FAILED"
  case authUnavailable = "ERR_DEVICE_KEY_AUTH_UNAVAILABLE"
  case hardwareUnavailable = "ERR_DEVICE_KEY_HARDWARE_UNAVAILABLE"
  case invalidInput = "ERR_DEVICE_KEY_INVALID_INPUT"
  case failed = "ERR_DEVICE_KEY_FAILED"
}

/**
 Builds an Expo `Exception` whose JavaScript `error.code` is exactly `code.rawValue`
 (`Exception(name:description:code:)` sets `customCode`, see
 expo-modules-core/ios/Core/Exceptions/Exception.swift).

 Messages must never contain key material, messages to sign or signatures.
 */
func deviceKeyError(_ code: DeviceKeyErrorCode, _ message: String) -> Exception {
  return Exception(name: "DeviceKeyException", description: message, code: code.rawValue)
}

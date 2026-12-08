package com.correm.oneauth.devicekey

import expo.modules.kotlin.exception.CodedException

/**
 * Error codes shared with JavaScript (`src/DeviceKey.types.ts` -> `DeviceKeyErrorCode`).
 * The values MUST stay identical to the TypeScript constants.
 */
internal object DeviceKeyErrorCodes {
  const val KEY_NOT_FOUND = "ERR_DEVICE_KEY_NOT_FOUND"
  const val KEY_INVALIDATED = "ERR_DEVICE_KEY_INVALIDATED"
  const val USER_CANCELED = "ERR_DEVICE_KEY_USER_CANCELED"
  const val AUTH_FAILED = "ERR_DEVICE_KEY_AUTH_FAILED"
  const val AUTH_UNAVAILABLE = "ERR_DEVICE_KEY_AUTH_UNAVAILABLE"
  const val HARDWARE_UNAVAILABLE = "ERR_DEVICE_KEY_HARDWARE_UNAVAILABLE"
  const val INVALID_INPUT = "ERR_DEVICE_KEY_INVALID_INPUT"
  const val FAILED = "ERR_DEVICE_KEY_FAILED"
}

/**
 * `CodedException(code, message, cause)` makes JS see `error.code == code`
 * (expo-modules-core/android/.../kotlin/exception/CodedException.kt; the
 * FunctionCallException decorator keeps `cause.code`).
 *
 * Messages must never contain key material, messages to sign or signatures.
 */
internal class DeviceKeyException(
  code: String,
  message: String,
  cause: Throwable? = null
) : CodedException(code, message, cause)

/** Wraps unexpected throwables as FAILED without leaking their (possibly verbose) messages. */
internal fun Throwable.toDeviceKeyException(): CodedException =
  this as? DeviceKeyException
    ?: DeviceKeyException(
      DeviceKeyErrorCodes.FAILED,
      "Device key operation failed (${this.javaClass.simpleName}).",
      this
    )

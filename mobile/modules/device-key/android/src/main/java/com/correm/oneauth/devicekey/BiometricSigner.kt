package com.correm.oneauth.devicekey

import android.os.Build
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.Promise
import java.security.Signature
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Settles a promise exactly once and runs [onSettled] (e.g. to clear the "sign in progress"
 * flag) the first time only. Late or duplicate callbacks are ignored.
 */
internal class SettleOnce(
  private val promise: Promise,
  private val onSettled: () -> Unit
) {
  private val settled = AtomicBoolean(false)

  fun resolve(value: String) {
    if (settled.compareAndSet(false, true)) {
      onSettled()
      promise.resolve(value)
    }
  }

  fun reject(error: Throwable) {
    if (settled.compareAndSet(false, true)) {
      onSettled()
      promise.reject(error.toDeviceKeyException())
    }
  }
}

/** Signs [message] with an initialised [signature]; returns the DER signature, base64 NO_WRAP. */
internal fun signNow(signature: Signature, message: ByteArray): String {
  try {
    signature.update(message)
    // SHA256withECDSA in the AndroidKeyStore already returns an ASN.1 DER signature.
    return Base64.encodeToString(signature.sign(), Base64.NO_WRAP)
  } catch (e: KeyPermanentlyInvalidatedException) {
    throw DeviceKeyException(
      DeviceKeyErrorCodes.KEY_INVALIDATED,
      "The device key was invalidated (biometric or lock screen change).",
      e
    )
  }
}

/**
 * Shows `androidx.biometric.BiometricPrompt` bound to a `CryptoObject(signature)` and signs after a
 * successful authentication.
 *
 * - API 30+: BIOMETRIC_STRONG or DEVICE_CREDENTIAL (PIN/pattern/password allowed).
 * - API < 30: BIOMETRIC_STRONG only with a "Cancel" negative button, because device credential
 *   cannot be combined with a CryptoObject there.
 */
internal class BiometricSigner(
  private val backgroundExecutor: Executor
) {
  companion object {
    // BiometricPrompt.ERROR_SECURITY_UPDATE_REQUIRED (androidx.biometric 1.1.0+), as a literal to
    // avoid depending on the exact constant being present in the resolved library version.
    private const val ERROR_SECURITY_UPDATE_REQUIRED = 15
  }

  fun authenticateAndSign(
    activity: FragmentActivity,
    signature: Signature,
    message: ByteArray,
    promptText: String,
    result: SettleOnce
  ) {
    Handler(Looper.getMainLooper()).post {
      try {
        showPrompt(activity, signature, message, promptText, result)
      } catch (e: Throwable) {
        result.reject(e)
      }
    }
  }

  private fun showPrompt(
    activity: FragmentActivity,
    signature: Signature,
    message: ByteArray,
    promptText: String,
    result: SettleOnce
  ) {
    if (activity.isFinishing || activity.isDestroyed) {
      throw DeviceKeyException(DeviceKeyErrorCodes.FAILED, "The app is not in the foreground.")
    }

    val allowDeviceCredential = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
    val authenticators = if (allowDeviceCredential) {
      BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL
    } else {
      BiometricManager.Authenticators.BIOMETRIC_STRONG
    }

    when (BiometricManager.from(activity).canAuthenticate(authenticators)) {
      BiometricManager.BIOMETRIC_SUCCESS, BiometricManager.BIOMETRIC_STATUS_UNKNOWN -> Unit
      else -> throw DeviceKeyException(
        DeviceKeyErrorCodes.AUTH_UNAVAILABLE,
        "No usable biometric or device credential is set up."
      )
    }

    val promptInfo = BiometricPrompt.PromptInfo.Builder()
      .setTitle(promptText)
      .setAllowedAuthenticators(authenticators)
      .apply {
        if (!allowDeviceCredential) {
          setNegativeButtonText(activity.getString(android.R.string.cancel))
        }
      }
      .build()

    val callback = object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(authResult: BiometricPrompt.AuthenticationResult) {
        val authenticatedSignature = authResult.cryptoObject?.signature
        if (authenticatedSignature == null) {
          result.reject(DeviceKeyException(DeviceKeyErrorCodes.FAILED, "Authentication returned no signature object."))
          return
        }
        // Signing can take a moment in StrongBox: keep it off the main thread.
        backgroundExecutor.execute {
          try {
            result.resolve(signNow(authenticatedSignature, message))
          } catch (e: Throwable) {
            result.reject(e)
          }
        }
      }

      override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
        result.reject(mapPromptError(errorCode))
      }

      override fun onAuthenticationFailed() {
        // One unrecognised finger/face: the prompt stays open and the user can retry.
      }
    }

    val prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback)
    prompt.authenticate(promptInfo, BiometricPrompt.CryptoObject(signature))
  }

  private fun mapPromptError(errorCode: Int): DeviceKeyException = when (errorCode) {
    BiometricPrompt.ERROR_USER_CANCELED,
    BiometricPrompt.ERROR_NEGATIVE_BUTTON,
    BiometricPrompt.ERROR_CANCELED ->
      DeviceKeyException(DeviceKeyErrorCodes.USER_CANCELED, "Authentication was canceled.")

    BiometricPrompt.ERROR_LOCKOUT,
    BiometricPrompt.ERROR_LOCKOUT_PERMANENT ->
      DeviceKeyException(DeviceKeyErrorCodes.AUTH_FAILED, "Too many failed attempts; authentication is locked.")

    BiometricPrompt.ERROR_NO_BIOMETRICS,
    BiometricPrompt.ERROR_HW_UNAVAILABLE,
    BiometricPrompt.ERROR_HW_NOT_PRESENT,
    BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL,
    ERROR_SECURITY_UPDATE_REQUIRED ->
      DeviceKeyException(DeviceKeyErrorCodes.AUTH_UNAVAILABLE, "Device authentication is not available.")

    else ->
      DeviceKeyException(DeviceKeyErrorCodes.FAILED, "Authentication error (code $errorCode).")
  }
}

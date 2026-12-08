package com.correm.oneauth.devicekey

import android.content.Context
import android.util.Base64
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native module `DeviceKey` (JS: `requireNativeModule('DeviceKey')`).
 * Contract: `src/DeviceKey.types.ts` -> `DeviceKeyNativeModule`.
 *
 * Async functions run on Expo's background modules queue (never the UI thread); the
 * BiometricPrompt is shown on the UI thread and the final `sign()` runs on [signExecutor].
 * Nothing here logs key material, messages or signatures.
 */
class DeviceKeyModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  private val keystore by lazy { AndroidKeystoreDeviceKey(context) }
  private val signExecutor: ExecutorService = Executors.newSingleThreadExecutor()
  private val biometricSigner by lazy { BiometricSigner(signExecutor) }
  private val signInProgress = AtomicBoolean(false)

  override fun definition() = ModuleDefinition {
    Name("DeviceKey")

    AsyncFunction("generateKey") { options: GenerateKeyOptions ->
      val challenge = options.attestationChallenge?.let { decodeBase64(it, "attestationChallenge") }
      try {
        val (publicKey, hardwareLevel) = keystore.generate(
          options.requireUserAuthentication,
          options.invalidateOnBiometricEnrollment,
          challenge
        )
        mapOf("publicKey" to publicKey, "hardwareLevel" to hardwareLevel)
      } catch (e: Throwable) {
        throw e.toDeviceKeyException()
      }
    }

    AsyncFunction<String?>("getPublicKey") {
      try {
        keystore.getPublicKey()
      } catch (e: Throwable) {
        throw e.toDeviceKeyException()
      }
    }

    AsyncFunction("sign") { messageBase64: String, promptText: String, promise: Promise ->
      val message = try {
        decodeBase64(messageBase64, "messageBase64")
      } catch (e: DeviceKeyException) {
        promise.reject(e)
        return@AsyncFunction
      }
      val prompt = promptText.trim()
      if (prompt.isEmpty()) {
        promise.reject(DeviceKeyException(DeviceKeyErrorCodes.INVALID_INPUT, "promptText must not be empty."))
        return@AsyncFunction
      }
      if (!signInProgress.compareAndSet(false, true)) {
        promise.reject(DeviceKeyException(DeviceKeyErrorCodes.FAILED, "A signing request is already in progress."))
        return@AsyncFunction
      }

      val result = SettleOnce(promise) { signInProgress.set(false) }
      try {
        val prepared = keystore.prepareSignature()
        if (!prepared.requiresUserAuthentication) {
          result.resolve(signNow(prepared.signature, message))
          return@AsyncFunction
        }
        val activity = appContext.currentActivity as? FragmentActivity
          ?: throw DeviceKeyException(
            DeviceKeyErrorCodes.FAILED,
            "No foreground activity to show the authentication prompt."
          )
        biometricSigner.authenticateAndSign(activity, prepared.signature, message, prompt, result)
      } catch (e: Throwable) {
        result.reject(e)
      }
    }

    AsyncFunction<Boolean>("deleteKey") {
      try {
        keystore.delete()
      } catch (e: Throwable) {
        throw e.toDeviceKeyException()
      }
    }

    AsyncFunction<String?>("getHardwareLevel") {
      try {
        keystore.getHardwareLevel()
      } catch (e: Throwable) {
        throw e.toDeviceKeyException()
      }
    }

    AsyncFunction<List<String>>("getAttestationChain") {
      try {
        keystore.getAttestationChain()
      } catch (e: Throwable) {
        throw e.toDeviceKeyException()
      }
    }

    OnDestroy {
      signExecutor.shutdown()
    }
  }

  private fun decodeBase64(value: String, name: String): ByteArray {
    val bytes = try {
      Base64.decode(value, Base64.DEFAULT)
    } catch (e: IllegalArgumentException) {
      throw DeviceKeyException(DeviceKeyErrorCodes.INVALID_INPUT, "$name must be standard base64.", e)
    }
    if (bytes.isEmpty()) {
      throw DeviceKeyException(DeviceKeyErrorCodes.INVALID_INPUT, "$name must not be empty.")
    }
    return bytes
  }
}

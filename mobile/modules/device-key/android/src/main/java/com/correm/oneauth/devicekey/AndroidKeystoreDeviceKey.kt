package com.correm.oneauth.devicekey

import android.app.KeyguardManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.InvalidAlgorithmParameterException
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.ProviderException
import java.security.Signature
import java.security.UnrecoverableKeyException
import java.security.spec.ECGenParameterSpec

/** A `Signature` initialised for signing, plus whether using it needs a user authentication. */
internal class PreparedSignature(
  val signature: Signature,
  val requiresUserAuthentication: Boolean
)

/**
 * Hardware-bound EC P-256 device key in the AndroidKeyStore.
 *
 * - The private key is generated inside the Keystore (StrongBox if available, else TEE) and is
 *   non-exportable; only the public key / certificate chain ever leaves it.
 * - Methods are blocking; call them off the main thread.
 * - Nothing in this class logs anything.
 */
internal class AndroidKeystoreDeviceKey(private val context: Context) {
  companion object {
    const val ALIAS = "oneauth.device-key.v1"
    private const val PROVIDER = "AndroidKeyStore"
    private const val PREFS_NAME = "com.correm.oneauth.devicekey"
    private const val PREF_STRONGBOX = "strongBoxBacked.v1"
    private const val SIGNATURE_ALGORITHM = "SHA256withECDSA"
  }

  private val lock = Any()

  private val prefs by lazy { context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE) }

  private fun keyStore(): KeyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }

  // region Public operations

  /** Returns (SPKI DER public key base64, hardware level). Replaces any existing key. */
  fun generate(
    requireUserAuthentication: Boolean,
    invalidateOnBiometricEnrollment: Boolean,
    attestationChallenge: ByteArray?
  ): Pair<String, String> = synchronized(lock) {
    if (requireUserAuthentication && !isDeviceSecure()) {
      throw DeviceKeyException(
        DeviceKeyErrorCodes.AUTH_UNAVAILABLE,
        "A secure lock screen is required to protect the device key."
      )
    }

    val keyStore = keyStore()
    deleteEntry(keyStore)

    var strongBoxBacked = false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
      context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
    ) {
      try {
        generateKeyPair(requireUserAuthentication, invalidateOnBiometricEnrollment, attestationChallenge, strongBox = true)
        strongBoxBacked = true
      } catch (e: Exception) {
        // StrongBoxUnavailableException extends ProviderException; some StrongBox implementations
        // also reject parameter combinations (e.g. attestation) with other exceptions. Fall back to
        // the TEE: a genuine problem (e.g. no lock screen / no biometric) fails the same way there
        // and is mapped below. The reported hardwareLevel stays truthful ("tee").
        deleteEntry(keyStore)
      }
    }

    if (!strongBoxBacked) {
      try {
        generateKeyPair(requireUserAuthentication, invalidateOnBiometricEnrollment, attestationChallenge, strongBox = false)
      } catch (e: Exception) {
        deleteEntry(keyStore)
        throw mapGenerationError(e, requireUserAuthentication)
      }
    }

    prefs.edit().putBoolean(PREF_STRONGBOX, strongBoxBacked).apply()

    val reloaded = keyStore()
    val publicKey = publicKeyOf(reloaded)
      ?: throw DeviceKeyException(DeviceKeyErrorCodes.FAILED, "The generated key has no certificate.")
    val privateKey = loadPrivateKey(reloaded)
      ?: throw DeviceKeyException(DeviceKeyErrorCodes.FAILED, "The generated key could not be loaded.")
    Pair(publicKey, hardwareLevelOf(privateKey))
  }

  /** SPKI DER, standard base64 (no line breaks); null when no key exists. */
  fun getPublicKey(): String? = synchronized(lock) {
    publicKeyOf(keyStore())
  }

  fun getHardwareLevel(): String? = synchronized(lock) {
    val privateKey = loadPrivateKey(keyStore()) ?: return@synchronized null
    hardwareLevelOf(privateKey)
  }

  /** Certificate chain of the key (leaf first), base64 DER; empty when no key exists. */
  fun getAttestationChain(): List<String> = synchronized(lock) {
    val chain = keyStore().getCertificateChain(ALIAS) ?: return@synchronized emptyList()
    chain.map { Base64.encodeToString(it.encoded, Base64.NO_WRAP) }
  }

  /** true when a key was deleted, false when none existed. */
  fun delete(): Boolean = synchronized(lock) {
    val keyStore = keyStore()
    val existed = keyStore.containsAlias(ALIAS)
    deleteEntry(keyStore)
    existed
  }

  /**
   * Loads the key and initialises a `Signature` for it. A key invalidated by a biometric
   * enrolment change (or by removing the lock screen) throws KEY_INVALIDATED here.
   * The key is NOT deleted automatically; JavaScript decides what to do.
   */
  fun prepareSignature(): PreparedSignature = synchronized(lock) {
    try {
      val privateKey = loadPrivateKey(keyStore())
        ?: throw DeviceKeyException(DeviceKeyErrorCodes.KEY_NOT_FOUND, "No device key exists.")

      val signature = Signature.getInstance(SIGNATURE_ALGORITHM)
      try {
        signature.initSign(privateKey)
      } catch (e: KeyPermanentlyInvalidatedException) {
        throw invalidated(e)
      }

      PreparedSignature(signature, keyInfoOf(privateKey).isUserAuthenticationRequired)
    } catch (e: DeviceKeyException) {
      // Removing the lock screen invalidates auth-bound keys. Report the actionable cause first
      // ("set up a screen lock"); once it is back, the next attempt reports KEY_INVALIDATED.
      if (e.code == DeviceKeyErrorCodes.KEY_INVALIDATED && !isDeviceSecure()) {
        throw DeviceKeyException(
          DeviceKeyErrorCodes.AUTH_UNAVAILABLE,
          "A secure lock screen is required to use the device key.",
          e
        )
      }
      throw e
    }
  }

  // endregion

  // region Helpers

  private fun generateKeyPair(
    requireUserAuthentication: Boolean,
    invalidateOnBiometricEnrollment: Boolean,
    attestationChallenge: ByteArray?,
    strongBox: Boolean
  ) {
    val builder = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
      .setUserAuthenticationRequired(requireUserAuthentication)

    if (requireUserAuthentication) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        // Timeout 0 = every use needs its own authentication (via BiometricPrompt + CryptoObject).
        builder.setUserAuthenticationParameters(
          0,
          KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL
        )
      } else {
        // -1 = authentication required for every use (biometric only on API < 30).
        @Suppress("DEPRECATION")
        builder.setUserAuthenticationValidityDurationSeconds(-1)
      }
      builder.setInvalidatedByBiometricEnrollment(invalidateOnBiometricEnrollment)
    }

    if (attestationChallenge != null) {
      builder.setAttestationChallenge(attestationChallenge)
    }

    if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      builder.setIsStrongBoxBacked(true)
    }

    val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER)
    generator.initialize(builder.build())
    generator.generateKeyPair()
  }

  private fun mapGenerationError(e: Exception, requireUserAuthentication: Boolean): DeviceKeyException {
    if (e is DeviceKeyException) {
      return e
    }
    // No secure lock screen / no enrolled biometric (API < 30, per-use auth) makes the
    // generator throw InvalidAlgorithmParameterException or IllegalStateException.
    if (requireUserAuthentication && (e is InvalidAlgorithmParameterException || e is IllegalStateException)) {
      return DeviceKeyException(
        DeviceKeyErrorCodes.AUTH_UNAVAILABLE,
        "Device authentication is not set up (lock screen or biometrics).",
        e
      )
    }
    if (e is ProviderException) {
      return DeviceKeyException(
        DeviceKeyErrorCodes.HARDWARE_UNAVAILABLE,
        "The Android Keystore could not create the device key.",
        e
      )
    }
    return DeviceKeyException(DeviceKeyErrorCodes.FAILED, "Could not create the device key.", e)
  }

  private fun deleteEntry(keyStore: KeyStore) {
    if (keyStore.containsAlias(ALIAS)) {
      keyStore.deleteEntry(ALIAS)
    }
    prefs.edit().remove(PREF_STRONGBOX).apply()
  }

  private fun publicKeyOf(keyStore: KeyStore): String? {
    val certificate = keyStore.getCertificate(ALIAS) ?: return null
    // X.509 SubjectPublicKeyInfo DER.
    return Base64.encodeToString(certificate.publicKey.encoded, Base64.NO_WRAP)
  }

  /**
   * null when no key exists. A key that exists but cannot be loaded any more is treated as
   * invalidated (Keystore 2 / Android 12+ can fail here after the lock screen or biometrics change).
   */
  private fun loadPrivateKey(keyStore: KeyStore): PrivateKey? {
    if (!keyStore.containsAlias(ALIAS)) {
      return null
    }
    return try {
      keyStore.getKey(ALIAS, null) as? PrivateKey
        ?: throw DeviceKeyException(DeviceKeyErrorCodes.FAILED, "The device key entry is not a private key.")
    } catch (e: UnrecoverableKeyException) {
      throw invalidated(e)
    } catch (e: KeyPermanentlyInvalidatedException) {
      throw invalidated(e)
    }
  }

  private fun keyInfoOf(privateKey: PrivateKey): KeyInfo {
    val factory = KeyFactory.getInstance(privateKey.algorithm, PROVIDER)
    return factory.getKeySpec(privateKey, KeyInfo::class.java)
  }

  private fun hardwareLevelOf(privateKey: PrivateKey): String {
    val info = keyInfoOf(privateKey)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      return when (info.securityLevel) {
        KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongbox"
        // UNKNOWN_SECURE = inside secure hardware of an unknown kind.
        KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT, KeyProperties.SECURITY_LEVEL_UNKNOWN_SECURE -> "tee"
        else -> "software"
      }
    }
    @Suppress("DEPRECATION")
    val insideSecureHardware = info.isInsideSecureHardware
    if (!insideSecureHardware) {
      return "software"
    }
    // API 28-30 cannot tell StrongBox from TEE through KeyInfo; a successful
    // setIsStrongBoxBacked(true) generation guarantees StrongBox.
    return if (prefs.getBoolean(PREF_STRONGBOX, false)) "strongbox" else "tee"
  }

  private fun isDeviceSecure(): Boolean {
    val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    return keyguard?.isDeviceSecure == true
  }

  private fun invalidated(cause: Throwable) = DeviceKeyException(
    DeviceKeyErrorCodes.KEY_INVALIDATED,
    "The device key was invalidated (biometric or lock screen change).",
    cause
  )

  // endregion
}

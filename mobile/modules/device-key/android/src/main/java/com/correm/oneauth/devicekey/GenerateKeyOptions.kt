package com.correm.oneauth.devicekey

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/**
 * Options of `generateKey` (JS: `GenerateKeyOptions`). The JS wrapper always passes
 * both booleans; the defaults only matter if the native function is called directly.
 */
class GenerateKeyOptions : Record {
  @Field
  val requireUserAuthentication: Boolean = true

  @Field
  val invalidateOnBiometricEnrollment: Boolean = true

  /** Standard base64 challenge for Keystore key attestation; null = no attestation challenge. */
  @Field
  val attestationChallenge: String? = null
}

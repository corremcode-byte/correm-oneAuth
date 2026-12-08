import ExpoModulesCore

/**
 Options of `generateKey` (JS: `GenerateKeyOptions`). The JS wrapper always passes both booleans;
 the defaults here only matter if the native function is called directly.
 */
struct GenerateKeyOptions: Record {
  @Field
  var requireUserAuthentication: Bool = true

  @Field
  var invalidateOnBiometricEnrollment: Bool = true

  /// Android only (Keystore attestation). Accepted and ignored on iOS.
  @Field
  var attestationChallenge: String?
}

/// Result of `generateKey` (JS: `GeneratedKey`).
struct GeneratedKeyResult: Record {
  @Field
  var publicKey: String = ""

  @Field
  var hardwareLevel: String = ""
}

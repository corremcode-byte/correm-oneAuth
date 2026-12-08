import ExpoModulesCore
import Foundation
import LocalAuthentication
import Security

/**
 Hardware-bound EC P-256 device key in the Secure Enclave.

 - The private key is created inside the Secure Enclave (`kSecAttrTokenIDSecureEnclave`) and can never be
   exported; only a reference to it is ever returned by the keychain.
 - The simulator has no Secure Enclave: there (and only there) a normal keychain EC key is created and
   reported as `software`. On a real device a failure to create the SE key is an error, never a silent
   software fallback.
 - All methods are blocking and must be called off the main thread (the module runs them on its own
   serial queue). `sign` may block while the system authentication UI is visible.
 - Nothing in this file logs anything.
 */
final class SecureEnclaveKeyStore {
  static let applicationTag = "com.correm.oneauth.devicekey.v1"

  /// Non-secret metadata about the current key (flags + biometric domain state), kept in UserDefaults.
  private static let metadataDefaultsKey = "com.correm.oneauth.devicekey.v1.metadata"
  private static let metaRequireAuth = "requireUserAuthentication"
  private static let metaInvalidateOnEnrollment = "invalidateOnBiometricEnrollment"
  private static let metaDomainState = "biometryDomainState"

  /// DER prefix of a P-256 SubjectPublicKeyInfo:
  /// SEQUENCE { SEQUENCE { OID ecPublicKey, OID prime256v1 }, BIT STRING (66 bytes, 0 unused bits) }.
  /// Followed by the 65-byte uncompressed point 0x04 || X || Y -> 91 bytes total.
  private static let p256SpkiHeader: [UInt8] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
    0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00
  ]

  private struct Metadata {
    let requireUserAuthentication: Bool
    let invalidateOnBiometricEnrollment: Bool
    let biometryDomainState: Data?

    var isBiometryBound: Bool {
      requireUserAuthentication && invalidateOnBiometricEnrollment
    }
  }

  private var tagData: Data {
    Data(Self.applicationTag.utf8)
  }

  /// The level every key created by this class has on the current build target.
  static var hardwareLevel: String {
    #if targetEnvironment(simulator)
    return "software"
    #else
    return "secure_enclave"
    #endif
  }

  // MARK: - Public operations

  func generateKey(requireUserAuthentication: Bool, invalidateOnBiometricEnrollment: Bool) throws -> GeneratedKeyResult {
    var domainState: Data?
    if requireUserAuthentication {
      domainState = try assertAuthenticationAvailable(biometryRequired: invalidateOnBiometricEnrollment)
    }

    // Replace any previous key with the same tag.
    _ = try deleteKey()

    var flags: SecAccessControlCreateFlags = []
    #if !targetEnvironment(simulator)
    // `.privateKeyUsage` is only valid for Secure Enclave keys.
    flags.insert(.privateKeyUsage)
    #endif
    if requireUserAuthentication {
      flags.insert(invalidateOnBiometricEnrollment ? .biometryCurrentSet : .userPresence)
    }

    var accessError: Unmanaged<CFError>?
    guard let accessControl = SecAccessControlCreateWithFlags(
      kCFAllocatorDefault,
      kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
      flags,
      &accessError
    ) else {
      _ = accessError?.takeRetainedValue()
      throw deviceKeyError(.failed, "Could not create the key access control.")
    }

    let privateKeyAttributes: [String: Any] = [
      kSecAttrIsPermanent as String: true,
      kSecAttrApplicationTag as String: tagData,
      kSecAttrAccessControl as String: accessControl
    ]
    var attributes: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String: 256,
      kSecPrivateKeyAttrs as String: privateKeyAttributes
    ]
    #if !targetEnvironment(simulator)
    attributes[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave
    #endif

    var createError: Unmanaged<CFError>?
    guard let privateKey = SecKeyCreateRandomKey(attributes as CFDictionary, &createError) else {
      _ = createError?.takeRetainedValue()
      #if targetEnvironment(simulator)
      throw deviceKeyError(.failed, "Could not create the device key.")
      #else
      throw deviceKeyError(.hardwareUnavailable, "Could not create the device key in the Secure Enclave.")
      #endif
    }

    let publicKey: String
    do {
      publicKey = try exportPublicKey(of: privateKey)
    } catch {
      _ = try? deleteKey()
      throw error
    }

    saveMetadata(Metadata(
      requireUserAuthentication: requireUserAuthentication,
      invalidateOnBiometricEnrollment: invalidateOnBiometricEnrollment,
      biometryDomainState: domainState
    ))

    var result = GeneratedKeyResult()
    result.publicKey = publicKey
    result.hardwareLevel = Self.hardwareLevel
    return result
  }

  func getPublicKey() throws -> String? {
    guard let privateKey = try findPrivateKey(context: nonInteractiveContext()) else {
      return nil
    }
    return try exportPublicKey(of: privateKey)
  }

  func getHardwareLevel() throws -> String? {
    guard try findPrivateKey(context: nonInteractiveContext()) != nil else {
      return nil
    }
    // Keys are only ever created in the Secure Enclave on a device (no software fallback),
    // and only as software keys on the simulator.
    return Self.hardwareLevel
  }

  /// Returns true when a key was deleted, false when none existed.
  func deleteKey() throws -> Bool {
    let status = SecItemDelete(baseKeyQuery() as CFDictionary)
    clearMetadata()
    switch status {
    case errSecSuccess:
      return true
    case errSecItemNotFound:
      return false
    default:
      throw deviceKeyError(.failed, "Could not delete the device key (status \(status)).")
    }
  }

  /// ECDSA P-256 / SHA-256 over `message`; returns the ASN.1 DER signature, standard base64.
  func sign(message: Data, promptText: String) throws -> String {
    let metadata = loadMetadata()
    if let metadata, metadata.requireUserAuthentication {
      try preflightAuthentication(metadata)
    }

    // The context carries the prompt text; the keychain shows the system UI when the key is used.
    let context = LAContext()
    context.localizedReason = promptText

    guard let privateKey = try findPrivateKey(context: context) else {
      if metadata?.isBiometryBound == true {
        // We created a biometry-bound key and it is gone: the enrolment changed.
        throw deviceKeyError(.keyInvalidated, "The device key was invalidated by a biometric change.")
      }
      throw deviceKeyError(.keyNotFound, "No device key exists.")
    }

    let algorithm = SecKeyAlgorithm.ecdsaSignatureMessageX962SHA256
    guard SecKeyIsAlgorithmSupported(privateKey, .sign, algorithm) else {
      throw deviceKeyError(.failed, "The device key does not support ECDSA P-256 / SHA-256.")
    }

    var signError: Unmanaged<CFError>?
    guard let signature = SecKeyCreateSignature(privateKey, algorithm, message as CFData, &signError) as Data? else {
      let error = signError?.takeRetainedValue()
      throw mapSignError(error, metadata: metadata)
    }
    // `.ecdsaSignatureMessageX962SHA256` already produces an ASN.1 DER (X9.62) signature.
    return signature.base64EncodedString()
  }

  // MARK: - Keychain helpers

  private func baseKeyQuery() -> [String: Any] {
    return [
      kSecClass as String: kSecClassKey,
      kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrApplicationTag as String: tagData
    ]
  }

  /// A context that never shows UI (getting a key reference does not need authentication).
  private func nonInteractiveContext() -> LAContext {
    let context = LAContext()
    context.interactionNotAllowed = true
    return context
  }

  private func findPrivateKey(context: LAContext) throws -> SecKey? {
    var query = baseKeyQuery()
    query[kSecReturnRef as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    query[kSecUseAuthenticationContext as String] = context

    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    switch status {
    case errSecSuccess:
      guard let item, CFGetTypeID(item) == SecKeyGetTypeID() else {
        throw deviceKeyError(.failed, "The keychain returned an unexpected item.")
      }
      return (item as! SecKey) // swiftlint:disable:this force_cast
    case errSecItemNotFound:
      return nil
    case errSecInteractionNotAllowed:
      throw deviceKeyError(.failed, "The keychain is not available (is the device locked?).")
    default:
      throw deviceKeyError(.failed, "Could not read the device key (status \(status)).")
    }
  }

  private func exportPublicKey(of privateKey: SecKey) throws -> String {
    guard let publicKey = SecKeyCopyPublicKey(privateKey) else {
      throw deviceKeyError(.failed, "Could not derive the public key.")
    }
    var exportError: Unmanaged<CFError>?
    guard let raw = SecKeyCopyExternalRepresentation(publicKey, &exportError) as Data? else {
      _ = exportError?.takeRetainedValue()
      throw deviceKeyError(.failed, "Could not export the public key.")
    }
    // X9.63 uncompressed point: 0x04 || X (32) || Y (32).
    guard raw.count == 65, raw.first == 0x04 else {
      throw deviceKeyError(.failed, "Unexpected public key format.")
    }
    var spki = Data(Self.p256SpkiHeader)
    spki.append(raw)
    return spki.base64EncodedString()
  }

  // MARK: - Authentication checks

  /**
   Throws AUTH_UNAVAILABLE when the key cannot be protected as requested (no passcode, no enrolled
   biometrics for `.biometryCurrentSet`, Face ID without `NSFaceIDUsageDescription`).
   Returns the current biometric domain state (to detect enrolment changes later), if any.
   */
  private func assertAuthenticationAvailable(biometryRequired: Bool) throws -> Data? {
    let context = LAContext()
    var error: NSError?

    if !context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) {
      throw deviceKeyError(.authUnavailable, "A device passcode is required to protect the device key.")
    }

    error = nil
    let biometryUsable = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
    let biometryLockedOut = error?.code == LAError.Code.biometryLockout.rawValue

    if biometryRequired && !biometryUsable && !biometryLockedOut {
      throw deviceKeyError(.authUnavailable, "Biometrics are not available or not enrolled on this device.")
    }

    // `biometryType` is only meaningful after `canEvaluatePolicy`. Face ID without the usage
    // description cannot be used by this app.
    if context.biometryType == .faceID && Bundle.main.object(forInfoDictionaryKey: "NSFaceIDUsageDescription") == nil {
      throw deviceKeyError(.authUnavailable, "NSFaceIDUsageDescription is missing from Info.plist.")
    }

    return biometryRequired ? context.evaluatedPolicyDomainState : nil
  }

  /**
   Checks before signing, so the common failure cases give precise error codes:
   - no passcode any more -> AUTH_UNAVAILABLE
   - biometry-bound key and the enrolled biometrics changed (or were all removed) -> KEY_INVALIDATED
   */
  private func preflightAuthentication(_ metadata: Metadata) throws {
    let context = LAContext()
    var error: NSError?

    if !context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) {
      throw deviceKeyError(.authUnavailable, "A device passcode is required to use the device key.")
    }

    guard metadata.isBiometryBound else {
      return
    }

    error = nil
    if context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) {
      if let stored = metadata.biometryDomainState,
         let current = context.evaluatedPolicyDomainState,
         stored != current {
        throw deviceKeyError(.keyInvalidated, "The device key was invalidated by a biometric change.")
      }
      return
    }

    switch LAError.Code(rawValue: error?.code ?? 0) {
    case .biometryNotEnrolled?:
      // All biometrics were removed: a `.biometryCurrentSet` key can never be used again.
      throw deviceKeyError(.keyInvalidated, "The device key was invalidated by a biometric change.")
    case .biometryLockout?:
      throw deviceKeyError(.authFailed, "Biometrics are locked out. Unlock the device with the passcode and try again.")
    default:
      throw deviceKeyError(.authUnavailable, "Biometrics are not available on this device.")
    }
  }

  private func mapSignError(_ error: CFError?, metadata: Metadata?) -> Exception {
    guard let error else {
      return deviceKeyError(.failed, "Signing failed.")
    }
    let nsError = error as Error as NSError

    if nsError.domain == LAErrorDomain {
      switch LAError.Code(rawValue: nsError.code) {
      case .userCancel?, .appCancel?, .systemCancel?, .userFallback?:
        return deviceKeyError(.userCanceled, "Authentication was canceled.")
      case .authenticationFailed?, .biometryLockout?:
        return deviceKeyError(.authFailed, "Authentication failed.")
      case .biometryNotAvailable?, .biometryNotEnrolled?, .passcodeNotSet?:
        return deviceKeyError(.authUnavailable, "Device authentication is not available.")
      default:
        return deviceKeyError(.failed, "Signing failed (LocalAuthentication \(nsError.code)).")
      }
    }

    if nsError.domain == NSOSStatusErrorDomain {
      switch OSStatus(truncatingIfNeeded: nsError.code) {
      case errSecUserCanceled:
        return deviceKeyError(.userCanceled, "Authentication was canceled.")
      case errSecAuthFailed:
        // -25293 is also what a biometry-bound key returns after an enrolment change.
        if metadata?.isBiometryBound == true && biometryDomainStateChanged(metadata) {
          return deviceKeyError(.keyInvalidated, "The device key was invalidated by a biometric change.")
        }
        return deviceKeyError(.authFailed, "Authentication failed.")
      case errSecItemNotFound:
        if metadata?.isBiometryBound == true {
          return deviceKeyError(.keyInvalidated, "The device key was invalidated by a biometric change.")
        }
        return deviceKeyError(.keyNotFound, "No device key exists.")
      default:
        return deviceKeyError(.failed, "Signing failed (status \(nsError.code)).")
      }
    }

    return deviceKeyError(.failed, "Signing failed.")
  }

  private func biometryDomainStateChanged(_ metadata: Metadata?) -> Bool {
    guard let stored = metadata?.biometryDomainState else {
      return false
    }
    let context = LAContext()
    var error: NSError?
    guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
      return error?.code == LAError.Code.biometryNotEnrolled.rawValue
    }
    guard let current = context.evaluatedPolicyDomainState else {
      return false
    }
    return current != stored
  }

  // MARK: - Metadata (non-secret)

  private func saveMetadata(_ metadata: Metadata) {
    var dict: [String: Any] = [
      Self.metaRequireAuth: metadata.requireUserAuthentication,
      Self.metaInvalidateOnEnrollment: metadata.invalidateOnBiometricEnrollment
    ]
    if let state = metadata.biometryDomainState {
      dict[Self.metaDomainState] = state
    }
    UserDefaults.standard.set(dict, forKey: Self.metadataDefaultsKey)
  }

  private func loadMetadata() -> Metadata? {
    guard let dict = UserDefaults.standard.dictionary(forKey: Self.metadataDefaultsKey),
          let requireAuth = dict[Self.metaRequireAuth] as? Bool,
          let invalidate = dict[Self.metaInvalidateOnEnrollment] as? Bool else {
      return nil
    }
    return Metadata(
      requireUserAuthentication: requireAuth,
      invalidateOnBiometricEnrollment: invalidate,
      biometryDomainState: dict[Self.metaDomainState] as? Data
    )
  }

  private func clearMetadata() {
    UserDefaults.standard.removeObject(forKey: Self.metadataDefaultsKey)
  }
}

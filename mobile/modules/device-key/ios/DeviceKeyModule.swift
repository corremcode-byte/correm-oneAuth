import ExpoModulesCore
import Foundation

/**
 Native module `DeviceKey` (JS: `requireNativeModule('DeviceKey')`).
 Contract: `src/DeviceKey.types.ts` -> `DeviceKeyNativeModule`.

 Every function runs on `keyQueue` (a private serial queue, never the main thread), so key
 operations never race each other. `sign` is dispatched there manually so that a second `sign`
 call while a prompt is visible is rejected immediately instead of queueing a second prompt.
 */
public class DeviceKeyModule: Module {
  private let keyQueue = DispatchQueue(label: "com.correm.oneauth.devicekey", qos: .userInitiated)
  private let store = SecureEnclaveKeyStore()
  private let signLock = NSLock()
  private var signInProgress = false

  public func definition() -> ModuleDefinition {
    Name("DeviceKey")

    AsyncFunction("generateKey") { (options: GenerateKeyOptions) -> GeneratedKeyResult in
      return try store.generateKey(
        requireUserAuthentication: options.requireUserAuthentication,
        invalidateOnBiometricEnrollment: options.invalidateOnBiometricEnrollment
      )
    }
    .runOnQueue(keyQueue)

    AsyncFunction("getPublicKey") { () -> String? in
      return try store.getPublicKey()
    }
    .runOnQueue(keyQueue)

    AsyncFunction("sign") { (messageBase64: String, promptText: String, promise: Promise) in
      guard let message = Data(base64Encoded: messageBase64), !message.isEmpty else {
        promise.reject(deviceKeyError(.invalidInput, "messageBase64 must be non-empty standard base64."))
        return
      }
      let prompt = promptText.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !prompt.isEmpty else {
        promise.reject(deviceKeyError(.invalidInput, "promptText must not be empty."))
        return
      }
      guard beginSign() else {
        promise.reject(deviceKeyError(.failed, "A signing request is already in progress."))
        return
      }

      keyQueue.async { [weak self] in
        guard let self else {
          promise.reject(deviceKeyError(.failed, "The module was released."))
          return
        }
        defer { self.endSign() }
        do {
          let signature = try self.store.sign(message: message, promptText: prompt)
          promise.resolve(signature)
        } catch {
          promise.reject(error)
        }
      }
    }

    AsyncFunction("deleteKey") { () -> Bool in
      return try store.deleteKey()
    }
    .runOnQueue(keyQueue)

    AsyncFunction("getHardwareLevel") { () -> String? in
      return try store.getHardwareLevel()
    }
    .runOnQueue(keyQueue)

    AsyncFunction("getAttestationChain") { () -> [String] in
      // Keystore-style key attestation does not exist on iOS; App Attest is a separate flow (Phase 7).
      return []
    }
  }

  private func beginSign() -> Bool {
    signLock.lock()
    defer { signLock.unlock() }
    if signInProgress {
      return false
    }
    signInProgress = true
    return true
  }

  private func endSign() {
    signLock.lock()
    signInProgress = false
    signLock.unlock()
  }
}

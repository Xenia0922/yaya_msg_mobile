import CryptoKit
import Foundation
import React
import Security

@objc(SecureVault)
final class SecureVaultModule: NSObject {
  private static let service = "com.yk1z.yayamsg.vault"
  private static let account = "master_aes256_gcm_v1"
  private let lock = NSLock()

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  private func loadOrCreateKey() throws -> SymmetricKey {
    lock.lock()
    defer { lock.unlock() }

    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: Self.service,
      kSecAttrAccount as String: Self.account,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecSuccess, let data = item as? Data, data.count == 32 {
      return SymmetricKey(data: data)
    }

    var raw = Data(count: 32)
    let rndStatus = raw.withUnsafeMutableBytes { ptr -> OSStatus in
      guard let base = ptr.baseAddress else { return errSecParam }
      return SecRandomCopyBytes(kSecRandomDefault, 32, base)
    }
    guard rndStatus == errSecSuccess else {
      throw NSError(domain: "SecureVault", code: Int(rndStatus), userInfo: [NSLocalizedDescriptionKey: "Failed to generate vault key"])
    }

    let deleteQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: Self.service,
      kSecAttrAccount as String: Self.account,
    ]
    SecItemDelete(deleteQuery as CFDictionary)

    let addQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: Self.service,
      kSecAttrAccount as String: Self.account,
      kSecValueData as String: raw,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
    guard addStatus == errSecSuccess else {
      throw NSError(domain: "SecureVault", code: Int(addStatus), userInfo: [NSLocalizedDescriptionKey: "Keychain store failed (\(addStatus))"])
    }
    return SymmetricKey(data: raw)
  }

  @objc(encrypt:resolver:rejecter:)
  func encrypt(
    _ plain: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.global(qos: .userInitiated).async {
      do {
        let key = try self.loadOrCreateKey()
        let plainData = Data(plain.utf8)
        let sealed = try AES.GCM.seal(plainData, using: key)
        guard let combined = sealed.combined else {
          reject("E_VAULT", "AES-GCM combined payload unavailable", nil)
          return
        }
        resolve(combined.base64EncodedString())
      } catch {
        reject("E_VAULT", error.localizedDescription, error)
      }
    }
  }

  @objc(decrypt:resolver:rejecter:)
  func decrypt(
    _ payload: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.global(qos: .userInitiated).async {
      guard let data = Data(base64Encoded: payload), data.count > 28 else {
        resolve(NSNull())
        return
      }
      do {
        let key = try self.loadOrCreateKey()
        let box = try AES.GCM.SealedBox(combined: data)
        let opened = try AES.GCM.open(box, using: key)
        resolve(String(data: opened, encoding: .utf8) ?? "")
      } catch {
        resolve(NSNull())
      }
    }
  }
}

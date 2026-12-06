import Foundation
import Security

struct NativeTokenPair: Equatable {
    var accessToken: String
    var refreshToken: String
    var expiresAt: Date?
    var refreshExpiresAt: Date?

    var accessLooksValid: Bool {
        accessToken.hasPrefix("nxa.") && accessToken.count > 4
    }

    var refreshLooksValid: Bool {
        refreshToken.hasPrefix("nxr.") && refreshToken.count > 4
    }

    /// Safe to print: prefixes and lengths only, never the secret.
    var redacted: String {
        "access=\(Self.redact(accessToken)) refresh=\(Self.redact(refreshToken))"
    }

    static func redact(_ value: String) -> String {
        let prefix = String(value.prefix(4))
        return "\(prefix)…(len \(value.count))"
    }
}

protocol TokenStore: AnyObject {
    func load() -> NativeTokenPair?
    func save(_ pair: NativeTokenPair) throws
    func clear()
}

/// In-memory store for tests. Not used by the app target at runtime.
final class MemoryTokenStore: TokenStore {
    private var pair: NativeTokenPair?

    func load() -> NativeTokenPair? { pair }

    func save(_ pair: NativeTokenPair) throws {
        self.pair = pair
    }

    func clear() {
        pair = nil
    }
}

/// Access and refresh tokens live only in the Keychain. Never UserDefaults.
final class KeychainTokenStore: TokenStore {
    private let service = Bundle.main.bundleIdentifier ?? "org.example.AgentX"
    private let account = "native-session"

    func load() -> NativeTokenPair? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(Stored.self, from: data).pair
    }

    func save(_ pair: NativeTokenPair) throws {
        let data = try JSONEncoder().encode(Stored(pair: pair))
        clear()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: data
        ]
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw APIError.network("无法保存会话")
        }
    }

    func clear() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        SecItemDelete(query as CFDictionary)
    }

    private struct Stored: Codable {
        var accessToken: String
        var refreshToken: String
        var expiresAt: Date?
        var refreshExpiresAt: Date?

        var pair: NativeTokenPair {
            NativeTokenPair(
                accessToken: accessToken,
                refreshToken: refreshToken,
                expiresAt: expiresAt,
                refreshExpiresAt: refreshExpiresAt
            )
        }

        init(pair: NativeTokenPair) {
            accessToken = pair.accessToken
            refreshToken = pair.refreshToken
            expiresAt = pair.expiresAt
            refreshExpiresAt = pair.refreshExpiresAt
        }
    }
}

import Foundation
import Security

struct Credential: Codable, Equatable {
    let origin: String
    let token: String
    var pending: ReceiptMarker?

    func validated() throws -> Credential {
        guard token.isHex(count: 64), pending?.valid != false,
              try Origin(origin).url.absoluteString == origin else { throw Issue.malformed }
        return self
    }
}

protocol SessionVault: Actor {
    func load() async throws -> Credential?
    func save(_ credential: Credential?) async throws
}

actor KeychainVault: SessionVault {
    private let flag = "allowSessionResume"
    private let removal = "sessionRemovalPending"
    private let error = Issue("无法使用系统安全存储。本次仅临时登录，下次请重新登录。")

    private var key: [String: Any] {
        let service = (Bundle.main.bundleIdentifier ?? "org.goldledger.native") + ".session"
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "active",
            kSecAttrSynchronizable as String: false
        ]
        #if os(macOS)
        query[kSecUseDataProtectionKeychain as String] = true
        #endif
        return query
    }

    func load() throws -> Credential? {
        // An old Keychain item surviving uninstall or a failed deletion is not enough to log in.
        guard UserDefaults.standard.bool(forKey: flag) else {
            if UserDefaults.standard.bool(forKey: removal) { try save(nil) }
            return nil
        }
        var query = key
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let bytes = result as? Data,
              let credential = try? JSONDecoder().decode(Credential.self, from: bytes).validated() else {
            throw error
        }
        return credential
    }

    func save(_ credential: Credential?) throws {
        let preferences = UserDefaults.standard
        if preferences.bool(forKey: flag) { preferences.set(true, forKey: removal) }
        preferences.set(false, forKey: flag)
        let query = key
        guard let value = credential else {
            // An installation with no saved login needs no keychain access for a one-time session.
            guard preferences.bool(forKey: removal) else { return }
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw error }
            preferences.removeObject(forKey: removal)
            return
        }
        let attributes: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(value.validated()),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(attributes) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw error }
        preferences.set(true, forKey: flag)
        preferences.removeObject(forKey: removal)
    }
}

enum LoginMode: Int, CaseIterable, Identifiable {
    case join, password
    var id: Int { rawValue }
    var title: String { self == .join ? "用加入码" : "用账号密码" }
}

struct LoginInput {
    var mode: LoginMode = .join
    var address = ""
    var code = ""
    var username = ""
    var password = ""
    #if os(macOS)
    var remember = false
    #else
    var remember = true
    #endif

    mutating func changeAddress(_ next: String) -> Bool {
        guard next != address else { return false }
        let cleared = !code.isEmpty || !username.isEmpty || !password.isEmpty
        code = ""
        username = ""
        password = ""
        address = next
        return cleared
    }

    static func memberName(_ value: String, label: String = "账号") throws -> String {
        let name = value.cleaned
        guard name.unicodeScalars.count <= 48, !name.isEmpty,
              name.range(of: #"^[\p{L}\p{N}_.-]+$"#, options: .regularExpression) != nil else {
            throw Issue("\(label)限 1 至 48 个汉字、字母、数字、点、短横线或下划线。", .username)
        }
        return name
    }

    static func checkPassword(_ value: String, field: InputField = .password) throws {
        guard !value.cleaned.isEmpty, (12...256).contains(value.utf16.count) else {
            throw Issue("密码需要 12 至 256 个字符。", field)
        }
    }

    func request() throws -> (Origin, [String: String]) {
        let origin = try Origin(address)
        #if os(iOS)
        let platform = "iOS"
        #else
        let platform = "macOS"
        #endif
        if mode == .join {
            let normalized = code.halfWidth.filter { !$0.isWhitespace }
            guard normalized.utf8.count == 10, normalized.asciiDigits else {
                throw Issue("请填写 10 位加入码，开头的 0 也要输。", .code)
            }
            return (origin, ["code": normalized, "device": platform])
        }
        let name = try Self.memberName(username)
        try Self.checkPassword(password)
        return (origin, ["username": name, "password": password, "device": platform])
    }
}

import Capacitor
import Security
import Foundation

@objc(GoldSessionPlugin)
final class GoldSessionPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "GoldSessionPlugin"
    let jsName = "GoldSession"
    let pluginMethods = [
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "write", returnType: CAPPluginReturnPromise)
    ]

    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "goldledger") + ".session",
            kSecAttrAccount as String: "current"
        ]
    }

    @objc func read(_ call: CAPPluginCall) {
        var request = query
        request[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound {
            call.resolve(["value": ""])
        } else if status == errSecSuccess, let data = result as? Data,
                  let value = String(data: data, encoding: .utf8) {
            call.resolve(["value": value])
        } else {
            call.reject("无法读取登录状态，请重新登录。")
        }
    }

    @objc func write(_ call: CAPPluginCall) {
        let value = call.getString("value") ?? ""
        var status: OSStatus
        if value.isEmpty {
            status = SecItemDelete(query as CFDictionary)
            if status == errSecItemNotFound { status = errSecSuccess }
        } else {
            let changes: [String: Any] = [
                kSecValueData as String: Data(value.utf8),
                kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            ]
            status = SecItemUpdate(query as CFDictionary, changes as CFDictionary)
            if status == errSecItemNotFound {
                status = SecItemAdd(query.merging(changes) { _, value in value } as CFDictionary, nil)
            }
        }
        if status == errSecSuccess { call.resolve() }
        else { call.reject("系统凭据存储不可用。") }
    }
}

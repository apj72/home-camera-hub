import Foundation
import Security

// File-based login Keychain: only this application's own generic-password item.
// No browser, other application, or iCloud Keychain entries are queried.
let service = "local.home-camera-hub"
let account = "connections-v1"
func fail(_ code: Int32) -> Never {
    FileHandle.standardError.write(Data("Home Camera Hub Keychain operation failed.\n".utf8))
    exit(code)
}
guard CommandLine.arguments.count == 2 else { fail(2) }
let action = CommandLine.arguments[1]
if action == "--self-test" {
    print("Home Camera Hub Keychain helper ready; no Keychain operations performed.")
    exit(0)
}
let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service, kSecAttrAccount as String: account]
if action == "read" {
    var lookup = query
    lookup[kSecReturnData as String] = true
    lookup[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(lookup as CFDictionary, &result)
    if status == errSecItemNotFound { exit(44) }
    guard status == errSecSuccess, let data = result as? Data else { fail(1) }
    FileHandle.standardOutput.write(data)
} else if action == "write" {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard data.count < 1048576,
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          object["schema"] as? Int == 1 else { fail(2) }
    let changes = [kSecValueData as String: data]
    var status = SecItemUpdate(query as CFDictionary, changes as CFDictionary)
    if status == errSecItemNotFound {
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrLabel as String] = "Home Camera Hub connections"
        // The creating, signed helper receives the normal Keychain application
        // access control. Do not grant access to all applications.
        status = SecItemAdd(item as CFDictionary, nil)
    }
    guard status == errSecSuccess else { fail(1) }
} else { fail(2) }

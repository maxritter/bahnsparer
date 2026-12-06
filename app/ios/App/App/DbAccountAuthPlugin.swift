import AuthenticationServices
import Capacitor
import Foundation
import Security
import UIKit

private let dbAuthorizationHost = "accounts.bahn.de"
private let dbAuthorizationPath = "/auth/realms/db/protocol/openid-connect/auth"
private let dbCallbackScheme = "dbnav"
private let dbCallbackHost = "dbnavigator.bahn.de"
private let dbSuccessPath = "/login/success"
private let dbCancelPath = "/login/back"
private let dbRefreshTokenKey = "db-account.refresh-token"
private let keychainService = "de.bahnsparer.app.db-account"

private enum DbAccountAuthError: LocalizedError {
    case authenticationAlreadyOpen
    case authenticationCancelled
    case authenticationCouldNotStart
    case invalidAuthorizationRequest
    case invalidCallback
    case invalidSecret
    case keychain(OSStatus)
    case unsupportedSecretKey

    var errorDescription: String? {
        switch self {
        case .authenticationAlreadyOpen:
            return "A DB account login is already open."
        case .authenticationCancelled:
            return "DB account authorization was cancelled."
        case .authenticationCouldNotStart:
            return "DB account authorization could not be started."
        case .invalidAuthorizationRequest:
            return "The DB account authorization request is invalid."
        case .invalidCallback:
            return "The DB account authorization callback is invalid."
        case .invalidSecret:
            return "The DB account secret is invalid."
        case .keychain(let status):
            return "The secure DB account storage is unavailable (\(status))."
        case .unsupportedSecretKey:
            return "The requested DB account secret is not supported."
        }
    }

    var code: String {
        switch self {
        case .authenticationAlreadyOpen:
            return "DB_AUTH_ALREADY_OPEN"
        case .authenticationCancelled:
            return "DB_AUTH_CANCELLED"
        case .authenticationCouldNotStart:
            return "DB_AUTH_START_FAILED"
        case .invalidAuthorizationRequest:
            return "DB_AUTH_INVALID_REQUEST"
        case .invalidCallback:
            return "DB_AUTH_INVALID_CALLBACK"
        case .invalidSecret:
            return "DB_AUTH_INVALID_SECRET"
        case .keychain:
            return "DB_AUTH_SECURE_STORAGE_FAILED"
        case .unsupportedSecretKey:
            return "DB_AUTH_UNSUPPORTED_SECRET"
        }
    }
}

private final class DbAccountKeychain {
    func read(_ key: String) throws -> String? {
        try requireSupported(key)
        var result: CFTypeRef?
        var query = baseQuery(key)
        query[kSecReturnData as String] = kCFBooleanTrue
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw DbAccountAuthError.keychain(status) }
        guard let data = result as? Data, let value = String(data: data, encoding: .utf8) else {
            throw DbAccountAuthError.invalidSecret
        }
        return value
    }

    func write(_ key: String, value: String) throws {
        try requireSupported(key)
        guard !value.isEmpty, let data = value.data(using: .utf8) else {
            throw DbAccountAuthError.invalidSecret
        }

        let query = baseQuery(key)
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let updateStatus = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if updateStatus == errSecSuccess { return }
        guard updateStatus == errSecItemNotFound else {
            throw DbAccountAuthError.keychain(updateStatus)
        }

        var item = query
        item.merge(attributes) { _, new in new }
        let addStatus = SecItemAdd(item as CFDictionary, nil)
        guard addStatus == errSecSuccess else { throw DbAccountAuthError.keychain(addStatus) }
    }

    func delete(_ key: String) throws {
        try requireSupported(key)
        let status = SecItemDelete(baseQuery(key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw DbAccountAuthError.keychain(status)
        }
    }

    private func requireSupported(_ key: String) throws {
        guard key == dbRefreshTokenKey else { throw DbAccountAuthError.unsupportedSecretKey }
    }

    private func baseQuery(_ key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: key,
            // The refresh token is local to this installation. It must not be
            // copied into iCloud Keychain or a device backup.
            kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
        ]
    }
}

@objc(DbAccountAuthPlugin)
final class DbAccountAuthPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    let identifier = "DbAccountAuthPlugin"
    let jsName = "DbAccountAuth"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "authorize", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readSecret", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeSecret", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteSecrets", returnType: CAPPluginReturnPromise),
    ]

    private let keychain = DbAccountKeychain()
    private var authenticationSession: ASWebAuthenticationSession?

    @objc func authorize(_ call: CAPPluginCall) {
        guard
            let urlString = call.getString("url"),
            let callbackScheme = call.getString("callbackScheme"),
            callbackScheme == dbCallbackScheme,
            let url = URL(string: urlString),
            isAuthorizationURL(url)
        else {
            reject(call, with: DbAccountAuthError.invalidAuthorizationRequest)
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard self.authenticationSession == nil else {
                self.reject(call, with: DbAccountAuthError.authenticationAlreadyOpen)
                return
            }

            let session = ASWebAuthenticationSession(
                url: url,
                callbackURLScheme: callbackScheme
            ) { [weak self] callbackURL, error in
                DispatchQueue.main.async {
                    self?.authenticationSession = nil
                    if let authError = error as? ASWebAuthenticationSessionError,
                        authError.code == .canceledLogin {
                        self?.reject(call, with: DbAccountAuthError.authenticationCancelled)
                        return
                    }
                    guard error == nil, let callbackURL, self?.isCallbackURL(callbackURL) == true else {
                        self?.reject(call, with: DbAccountAuthError.invalidCallback)
                        return
                    }
                    call.resolve(["url": callbackURL.absoluteString])
                }
            }
            session.presentationContextProvider = self
            // Reuse the user's DB web session so password managers and an existing
            // sign-in work as expected. Bahnsparer never receives the password.
            session.prefersEphemeralWebBrowserSession = false
            self.authenticationSession = session
            guard session.start() else {
                self.authenticationSession = nil
                self.reject(call, with: DbAccountAuthError.authenticationCouldNotStart)
                return
            }
        }
    }

    @objc func readSecret(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else {
            reject(call, with: DbAccountAuthError.unsupportedSecretKey)
            return
        }
        do {
            guard let value = try keychain.read(key) else {
                call.resolve([:])
                return
            }
            call.resolve(["value": value])
        } catch {
            reject(call, with: error)
        }
    }

    @objc func writeSecret(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), let value = call.getString("value") else {
            reject(call, with: DbAccountAuthError.invalidSecret)
            return
        }
        do {
            try keychain.write(key, value: value)
            call.resolve()
        } catch {
            reject(call, with: error)
        }
    }

    @objc func deleteSecrets(_ call: CAPPluginCall) {
        guard let keys = call.getArray("keys", String.self) else {
            reject(call, with: DbAccountAuthError.unsupportedSecretKey)
            return
        }
        do {
            for key in Set(keys) { try keychain.delete(key) }
            call.resolve()
        } catch {
            reject(call, with: error)
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        if let window = bridge?.viewController?.view.window { return window }
        for case let windowScene as UIWindowScene in UIApplication.shared.connectedScenes {
            if let window = windowScene.windows.first(where: \.isKeyWindow) { return window }
        }
        return ASPresentationAnchor()
    }

    private func isAuthorizationURL(_ url: URL) -> Bool {
        guard
            let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
            components.scheme?.lowercased() == "https",
            components.host?.lowercased() == dbAuthorizationHost,
            components.path == dbAuthorizationPath
        else { return false }
        let redirect = components.queryItems?.first(where: { $0.name == "redirect_uri" })?.value
        return redirect == "\(dbCallbackScheme)://\(dbCallbackHost)\(dbSuccessPath)"
    }

    private func isCallbackURL(_ url: URL) -> Bool {
        guard
            url.scheme?.lowercased() == dbCallbackScheme,
            url.host?.lowercased() == dbCallbackHost
        else { return false }
        return url.path == dbSuccessPath || url.path == dbCancelPath
    }

    private func reject(_ call: CAPPluginCall, with error: Error) {
        if let authError = error as? DbAccountAuthError {
            call.reject(authError.localizedDescription, authError.code, authError)
            return
        }
        call.reject(error.localizedDescription, "DB_AUTH_FAILED", error)
    }
}

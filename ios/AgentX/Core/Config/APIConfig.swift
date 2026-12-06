import Foundation

enum APIConfig {
    /// Placeholder relay origin used when no local override is present.
    /// For device/simulator installs, copy `ios/AgentX/Config/Local.example.xcconfig`
    /// to gitignored `ios/AgentX/Config/Local.xcconfig`, set `AXRelayBaseURL` in
    /// gitignored `ios/AgentX/Info.local.plist`, or launch with `AGENTX_RELAY_URL`.
    /// Native requests must not send Origin, Referer, Cookie, or x-csrf-token.
    static let defaultBaseURL = "http://relay.example.xxx:47831"

    static let baseURL: URL = {
        let env = ProcessInfo.processInfo.environment["AGENTX_RELAY_URL"]
        let plist = Bundle.main.object(forInfoDictionaryKey: "AXRelayBaseURL") as? String
        for candidate in [env, plist] {
            if let candidate, !candidate.isEmpty, let url = URL(string: candidate) {
                return url
            }
        }
        return URL(string: defaultBaseURL)!
    }()

    static let nativeClient = "agentx-ios"

    static func supportsNativeAuth(_ version: String?) -> Bool {
        guard let version, !version.isEmpty else { return false }
        let parts = version.split(separator: ".").compactMap { Int($0) }
        guard parts.count >= 2 else { return version.hasPrefix("0.1.8") }
        if parts[0] > 0 { return true }
        if parts[1] > 1 { return true }
        if parts[1] == 1 {
            let patch = parts.count >= 3 ? parts[2] : 0
            return patch >= 8
        }
        return false
    }
}

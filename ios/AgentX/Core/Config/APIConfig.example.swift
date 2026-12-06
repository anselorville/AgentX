import Foundation

// Example / documentation only — do not add this file to the Xcode target.
//
// Tracked `APIConfig.swift` already resolves the relay URL from:
//   1. process environment `AGENTX_RELAY_URL`
//   2. Info.plist key `AXRelayBaseURL`
//   3. placeholder default `http://relay.example.xxx:47831`
//
// For a local iPhone install:
//   cp ios/AgentX/Config/Local.example.xcconfig ios/AgentX/Config/Local.xcconfig
//   cp ios/AgentX/Info.example.plist ios/AgentX/Info.local.plist
//   then set DEVELOPMENT_TEAM / AX_APP_BUNDLE_ID in Local.xcconfig and
//   AXRelayBaseURL + matching ATS exception in Info.local.plist.
// Never commit Local.xcconfig, Info.local.plist, tokens, or credentials.

enum APIConfigExample {
    static let placeholderRelay = "http://relay.example.xxx:47831"
}

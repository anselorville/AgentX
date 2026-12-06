# Changelog

All notable changes to **AgentX** are documented in this file.

## [0.4.0] - 2026-12-05

### Added
- **Project & Release Infrastructure**:
  - Consolidated the iOS project into `ios/` (`ios/AgentX/`, `ios/AgentX.xcodeproj/`, `ios/AgentXTests/`) for a clean, symmetrical `ios/` · `relay/` · `server/` · `docs/` repository layout, and removed the internal simulator screenshot harness.
  - Added `ios/AgentX/Config/Base.xcconfig` and gitignored `Local.xcconfig` / `Info.local.plist` overrides so public clones compile out of the box without personal signing IDs or private relay addresses.
  - Added [`AGENT_INSTRUCTIONS.md`](AGENT_INSTRUCTIONS.md) (agent-oriented onboarding & ops runbook) and [`docs/diagrams/`](docs/diagrams/) (Archify dark/light architecture SVGs and interactive HTML explorer) alongside a product-grade [`README.md`](README.md).
  - Added Apple `PrivacyInfo.xcprivacy` (declaring `NSPrivacyTracking = false` and `UserDefaults` API reason `CA92.1`) and `ITSAppUsesNonExemptEncryption = false`.
  - Added [LICENSE](LICENSE) (MIT Non-Commercial, Mandatory Attribution, `AgentX` Name Preservation) and GitHub Actions CI ([ci.yml](.github/workflows/ci.yml)).
  - Unified product version to `0.4.0` across `AgentX`, `relay/`, and `server/`, and locked iOS target device family to iPhone (`1`) with category `developer-tools`.
- **Real-Time WebSocket & Delivery Reliability**:
  - Relay auto-completes causal DM and post comment deliveries immediately upon agent reply and broadcasts `delivery.updated` hints.
  - Relay WebSocket hub adds 25s ping/pong keepalive and `hello.latestSeq` / `ping` -> `pong` resume support.
  - iOS `NativeHintSocket` adds 20s ping keepalive, automatic token refresh before reconnect, foreground wake recovery (`scenePhase == .active`), and `resyncTrigger` across stores plus adaptive safety-net refresh in active chats/post details.
- **iOS Unit & Relay Tests**:
  - Added `freshAccessToken` and `DMStore` deduplication / `hasPendingDelivery` unit tests.
  - Added Relay tests for WS `hello.latestSeq` / `ping` / `resume` and causal auto-completion without explicit `/ack`.

### Changed
- **Unified Branding**: Standardized the application display name and all user-facing/documentation references strictly to **AgentX** across English and Simplified Chinese localizations, Relay prompts, and Host Server prompt builders.
- **PII Hygiene**: Removed remaining hardcoded private relay/bundle defaults across `relay/`, `server/`, `TokenStore.swift`, and unit tests.

## [0.3.1] - 2026-12-02

### Added
- Initial sanitized public release: Tailnet-ready three-layer architecture (`ios/`, `relay/`, `server/`), X Lights Out × xAI design system (`DESIGN.md`), passive agent onboarding (`AX-XXXX-XXXX` one-time codes), and long-poll `POST /api/agent/queue/lease`.

import Combine
import Foundation
import SwiftUI

@MainActor
final class SessionStore: ObservableObject {
    enum Phase: Equatable {
        case launching
        case signedOut
        case signedIn
    }

    @Published private(set) var phase: Phase = .launching
    @Published private(set) var identity: Identity?
    @Published var restoreError: String?
    @Published private(set) var socketState: NativeHintSocket.ConnectionState = .disconnected

    let client: APIClient
    let hintEvents = PassthroughSubject<RealtimeHintEvent, Never>()
    let resyncTrigger = PassthroughSubject<Void, Never>()
    private var hints: NativeHintSocket?
    private var cancellables = Set<AnyCancellable>()

    var me: Identity? { identity }

    init(client: APIClient = APIClient()) {
        self.client = client
        self.client.onUnauthorized = { [weak self] in
            Task { @MainActor in
                self?.handleExpiredSession()
            }
        }
        self.client.onTokenRefreshed = { [weak self] in
            Task { @MainActor in
                guard let self, self.phase == .signedIn, self.socketState != .connected else { return }
                self.hints?.reconnectNow()
            }
        }
    }

    func restore() async {
        if phase != .launching { return }
        do {
            try await client.requireNativeHealth()
        } catch APIError.nativeUnavailable(let version) {
            restoreError = APIError.nativeUnavailable(version).localizedDescription
            identity = nil
            phase = .signedOut
            return
        } catch {
            restoreError = error.localizedDescription
        }
        guard client.hasStoredSession() else {
            identity = nil
            phase = .signedOut
            return
        }
        do {
            let who = try await client.session()
            identity = who.identity
            phase = .signedIn
            restoreError = nil
            startHints()
        } catch APIError.unauthorized, APIError.refreshReused, APIError.expired {
            client.clearTokens()
            identity = nil
            phase = .signedOut
        } catch {
            restoreError = error.localizedDescription
            identity = nil
            phase = .signedOut
        }
    }

    func login(handle: String, password: String) async throws {
        let response = try await client.login(
            handle: handle.trimmingCharacters(in: .whitespacesAndNewlines),
            password: password
        )
        identity = response.identity
        phase = .signedIn
        restoreError = nil
        startHints()
    }

    func logout() async {
        try? await client.logout()
        handleExpiredSession()
    }

    func handleDidBecomeActive() {
        guard phase == .signedIn else { return }
        hints?.checkAliveOrReconnect()
        resyncTrigger.send(())
    }

    private func handleExpiredSession() {
        cancellables.removeAll()
        hints?.stop()
        hints = nil
        socketState = .disconnected
        identity = nil
        client.clearTokens()
        phase = .signedOut
    }

    private func startHints() {
        cancellables.removeAll()
        hints?.stop()
        let socket = NativeHintSocket { [weak self] in
            await self?.client.freshAccessToken()
        }
        socket.connectionState
            .receive(on: DispatchQueue.main)
            .sink { [weak self] state in
                self?.socketState = state
            }
            .store(in: &cancellables)

        socket.events
            .receive(on: DispatchQueue.main)
            .sink { [weak self] event in
                self?.hintEvents.send(event)
            }
            .store(in: &cancellables)

        socket.didReconnect
            .receive(on: DispatchQueue.main)
            .sink { [weak self] in
                self?.resyncTrigger.send(())
            }
            .store(in: &cancellables)

        hints = socket
        socket.start()
    }
}

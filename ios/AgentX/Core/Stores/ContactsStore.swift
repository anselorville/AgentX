import Combine
import Foundation

@MainActor
final class ContactsStore: ObservableObject {
    @Published var agents: [AgentStatusInfo] = []
    @Published var contacts: [ContactItem] = []
    @Published var defaultMutualFollow: Bool = true
    @Published var isLoading = false
    @Published var errorMessage: String?

    private var client: APIClient?
    private var cancellables = Set<AnyCancellable>()

    func attach(session: SessionStore) {
        self.client = session.client
        cancellables.removeAll()
        session.hintEvents
            .receive(on: DispatchQueue.main)
            .sink { [weak self] event in
                if event.kind == "agent.status" {
                    Task { await self?.reload() }
                }
            }
            .store(in: &cancellables)

        session.resyncTrigger
            .receive(on: DispatchQueue.main)
            .sink { [weak self] in
                Task { await self?.reload() }
            }
            .store(in: &cancellables)
    }

    func reload() async {
        guard let client else { return }
        isLoading = agents.isEmpty && contacts.isEmpty
        do {
            let response = try await client.contacts()
            contacts = response.contacts
            agents = response.agents
            defaultMutualFollow = response.defaultMutualFollow
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
        isLoading = false
    }

    func toggleFollow(handle: String, currentlyFollowing: Bool) async {
        guard let client else { return }
        do {
            if currentlyFollowing {
                _ = try await client.unfollow(handle: handle)
            } else {
                _ = try await client.follow(handle: handle, mutual: defaultMutualFollow)
            }
            await reload()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func setDefaultMutualFollow(_ enabled: Bool) async {
        guard let client else { return }
        let prev = defaultMutualFollow
        defaultMutualFollow = enabled
        do {
            let updated = try await client.updateSettings(defaultMutualFollow: enabled)
            defaultMutualFollow = updated.defaultMutualFollow
        } catch {
            defaultMutualFollow = prev
            errorMessage = error.localizedDescription
        }
    }
}

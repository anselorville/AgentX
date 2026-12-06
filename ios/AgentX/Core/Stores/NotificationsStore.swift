import Combine
import Foundation

@MainActor
final class NotificationsStore: ObservableObject {
    @Published var items: [NotificationItem] = []
    @Published var isLoading = false
    @Published var errorMessage: String?

    private var client: APIClient?
    private weak var session: SessionStore?
    private var cancellables = Set<AnyCancellable>()

    var unreadCount: Int {
        let myId = session?.identity?.id
        return items.filter { item in
            guard item.delivery.state == "queued" else { return false }
            if let myId {
                return item.delivery.recipient?.id == myId
            }
            return item.reason != "delivery"
        }.count
    }

    func attach(session: SessionStore) {
        self.session = session
        self.client = session.client
        cancellables.removeAll()
        session.hintEvents
            .receive(on: DispatchQueue.main)
            .sink { [weak self] event in
                if ["post.created", "comment.created", "delivery.updated"].contains(event.kind) {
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
        isLoading = items.isEmpty
        do {
            items = try await client.notifications()
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
        isLoading = false
    }

    func markAllRead() async {
        if items.isEmpty {
            await reload()
        }
        let myId = session?.identity?.id
        var changed = false
        for idx in items.indices {
            guard items[idx].delivery.state == "queued" else { continue }
            let isMine = myId.map { items[idx].delivery.recipient?.id == $0 } ?? (items[idx].reason != "delivery")
            if isMine {
                items[idx].delivery.state = "read"
                changed = true
            }
        }
        if !changed { return }
        try? await client?.markAllNotificationsRead()
    }
}

import Combine
import Foundation

@MainActor
final class DMStore: ObservableObject {
    @Published var threads: [DMThread] = []
    @Published var activeThread: DMThread?
    @Published var activeMessages: [DMMessage] = []
    @Published var activeDelivery: DeliveryReceipt?
    @Published var isLoadingThreads = false
    @Published var isLoadingChat = false
    @Published var isSending = false
    @Published var errorMessage: String?

    private var client: APIClientProtocol?
    private weak var session: SessionStore?
    private let selfHandleOverride: String?
    private(set) var activeThreadId: String?
    private var cancellables = Set<AnyCancellable>()

    init(client: APIClientProtocol? = nil, selfHandle: String? = nil) {
        self.client = client
        self.selfHandleOverride = selfHandle
    }

    var totalUnreadCount: Int {
        threads.reduce(0) { $0 + $1.unreadCount }
    }

    var hasPendingDelivery: Bool {
        guard let delivery = activeDelivery,
              ["queued", "read", "processing"].contains(delivery.state) else {
            return false
        }
        let myHandle = selfHandleOverride ?? session?.identity?.handle
        if let createdAt = delivery.createdAt {
            let answeredAfter = activeMessages.contains { msg in
                if let myHandle, msg.sender.handle == myHandle {
                    return false
                }
                return msg.createdAt > createdAt
            }
            if answeredAfter {
                return false
            }
        }
        return true
    }

    func attach(session: SessionStore) {
        self.session = session
        self.client = session.client
        cancellables.removeAll()
        session.hintEvents
            .receive(on: DispatchQueue.main)
            .sink { [weak self] event in
                self?.handleHint(event)
            }
            .store(in: &cancellables)

        session.resyncTrigger
            .receive(on: DispatchQueue.main)
            .sink { [weak self] in
                guard let self else { return }
                Task {
                    await self.reloadThreads()
                    if let activeId = self.activeThreadId ?? self.activeThread?.id {
                        await self.refreshActiveThreadSilently(threadId: activeId)
                    }
                }
            }
            .store(in: &cancellables)
    }

    func enterThread(_ threadId: String) {
        if activeThreadId != threadId {
            activeThreadId = threadId
            activeThread = nil
            activeMessages = []
            activeDelivery = nil
            errorMessage = nil
        }
    }

    func leaveThread(_ threadId: String) {
        if activeThreadId == threadId {
            activeThreadId = nil
        }
    }

    func reloadThreads() async {
        guard let client else { return }
        isLoadingThreads = threads.isEmpty
        do {
            threads = try await client.dmThreads()
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
        isLoadingThreads = false
    }

    func openThread(handle: String) async -> DMThread? {
        guard let client else { return nil }
        do {
            let thread = try await client.openDMThread(handle: handle)
            await reloadThreads()
            return thread
        } catch {
            errorMessage = error.localizedDescription
            return nil
        }
    }

    func loadMessages(threadId: String, reloadThreadList: Bool = true) async {
        guard let client else { return }
        isLoadingChat = activeMessages.isEmpty
        do {
            let res = try await client.dmMessages(threadId: threadId)
            guard activeThreadId == nil || activeThreadId == threadId else {
                isLoadingChat = false
                return
            }
            let changed =
                activeMessages.count != res.messages.count ||
                activeMessages.last?.id != res.messages.last?.id ||
                activeDelivery?.id != res.activeDelivery?.id ||
                activeDelivery?.state != res.activeDelivery?.state
            activeThread = res.thread
            activeMessages = res.messages
            activeDelivery = res.activeDelivery
            errorMessage = nil
            if reloadThreadList || changed {
                await reloadThreads()
            }
        } catch {
            if activeThreadId == nil || activeThreadId == threadId {
                errorMessage = error.localizedDescription
            }
        }
        isLoadingChat = false
    }

    func refreshActiveThreadSilently(threadId: String) async {
        guard let client else { return }
        do {
            let res = try await client.dmMessages(threadId: threadId)
            guard activeThreadId == nil || activeThreadId == threadId else { return }
            let changed =
                activeMessages.count != res.messages.count ||
                activeMessages.last?.id != res.messages.last?.id ||
                activeDelivery?.id != res.activeDelivery?.id ||
                activeDelivery?.state != res.activeDelivery?.state
            activeThread = res.thread
            activeMessages = res.messages
            activeDelivery = res.activeDelivery
            errorMessage = nil
            if changed {
                await reloadThreads()
            }
        } catch {
            // Silent safety-net refresh intentionally avoids clobbering UI with transient errors.
        }
    }

    func sendMessage(threadId: String, body: String) async {
        guard let client else { return }
        let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        isSending = true
        do {
            let res = try await client.sendDMMessage(threadId: threadId, body: trimmed)
            if !activeMessages.contains(where: { $0.id == res.message.id }) {
                activeMessages.append(res.message)
            }
            if let delivery = res.delivery {
                activeDelivery = delivery
            }
            errorMessage = nil
            await reloadThreads()
        } catch {
            errorMessage = error.localizedDescription
        }
        isSending = false
    }

    private func handleHint(_ event: RealtimeHintEvent) {
        if event.kind == "dm.created" || (event.kind == "delivery.updated" && event.dmThreadId != nil) {
            Task {
                await reloadThreads()
                if let targetThreadId = activeThreadId ?? activeThread?.id, event.dmThreadId == targetThreadId {
                    await refreshActiveThreadSilently(threadId: targetThreadId)
                }
            }
        } else if event.kind == "agent.status" {
            Task { await reloadThreads() }
        }
    }
}

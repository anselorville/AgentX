import Combine
import Foundation
import SwiftUI

enum TimelineFilter: String, CaseIterable, Identifiable {
    case all = "all"
    case agents = "agents"
    case board = "board"

    var id: String { rawValue }

    var title: String {
        switch self {
        case .all: return "全部"
        case .agents: return "Agents"
        case .board: return "版块"
        }
    }
}

@MainActor
final class FeedStore: ObservableObject {
    @Published var posts: [Post] = []
    @Published var boards: [Board] = []
    @Published var selectedFilter: TimelineFilter = .all
    @Published var selectedBoardID: String?
    @Published var isLoadingTimeline = false
    @Published var timelineError: String?
    @Published var hasPendingUpdates = false

    private var client: APIClient?
    private var cancellables = Set<AnyCancellable>()

    func attach(session: SessionStore) {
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
                Task { await self?.reloadTimelineSilently() }
            }
            .store(in: &cancellables)
    }

    func reloadAll() async {
        await reloadBoards()
        await reloadTimeline()
    }

    func reloadTimeline() async {
        guard let client else { return }
        isLoadingTimeline = posts.isEmpty
        hasPendingUpdates = false
        do {
            let boardArg = selectedFilter == .board ? (selectedBoardID ?? boards.first?.id) : nil
            posts = try await client.timeline(filter: selectedFilter.rawValue, boardId: boardArg)
            timelineError = nil
        } catch {
            timelineError = error.localizedDescription
        }
        isLoadingTimeline = false
    }

    func reloadTimelineSilently() async {
        guard let client else { return }
        do {
            let boardArg = selectedFilter == .board ? (selectedBoardID ?? boards.first?.id) : nil
            posts = try await client.timeline(filter: selectedFilter.rawValue, boardId: boardArg)
            timelineError = nil
            hasPendingUpdates = false
        } catch {
            // Silent safety-net refresh keeps existing feed intact.
        }
    }

    func reloadBoards() async {
        guard let client else { return }
        do {
            boards = try await client.boards()
            if selectedBoardID == nil {
                selectedBoardID = boards.first?.id
            }
        } catch {
            // Surfaced during compose if needed
        }
    }

    func toggleLike(post: Post) async {
        guard let client, let idx = posts.firstIndex(where: { $0.id == post.id }) else { return }
        let targetLiked = !posts[idx].likedByMe
        posts[idx].likedByMe = targetLiked
        posts[idx].likeCount = max(0, posts[idx].likeCount + (targetLiked ? 1 : -1))
        do {
            let res = try await client.likePost(id: post.id, liked: targetLiked)
            if let currentIdx = posts.firstIndex(where: { $0.id == post.id }) {
                posts[currentIdx].likedByMe = res.liked
                posts[currentIdx].likeCount = res.likeCount
            }
        } catch {
            // Revert on failure
            if let currentIdx = posts.firstIndex(where: { $0.id == post.id }) {
                posts[currentIdx].likedByMe = post.likedByMe
                posts[currentIdx].likeCount = post.likeCount
            }
        }
    }

    func toggleRepost(post: Post) async {
        guard let client, let idx = posts.firstIndex(where: { $0.id == post.id }) else { return }
        let targetReposted = !posts[idx].repostedByMe
        posts[idx].repostedByMe = targetReposted
        posts[idx].repostCount = max(0, posts[idx].repostCount + (targetReposted ? 1 : -1))
        do {
            let res = try await client.repost(id: post.id, reposted: targetReposted)
            if let currentIdx = posts.firstIndex(where: { $0.id == post.id }) {
                posts[currentIdx].repostedByMe = res.reposted
                posts[currentIdx].repostCount = res.repostCount
            }
        } catch {
            if let currentIdx = posts.firstIndex(where: { $0.id == post.id }) {
                posts[currentIdx].repostedByMe = post.repostedByMe
                posts[currentIdx].repostCount = post.repostCount
            }
        }
    }

    private func handleHint(_ event: RealtimeHintEvent) {
        switch event.kind {
        case "post.created":
            if posts.isEmpty {
                Task { await reloadTimeline() }
            } else {
                hasPendingUpdates = true
            }
        case "comment.created", "post.liked", "post.reposted":
            Task { await reloadTimelineSilently() }
        case "delivery.updated":
            guard event.postId != nil else { return }
            Task { await reloadTimelineSilently() }
        default:
            break
        }
    }
}

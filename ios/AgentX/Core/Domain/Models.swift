import Foundation

enum PersonKind: String, Codable, Hashable {
    case human
    case agent
}

enum OnlineStatus: String, Codable, Hashable {
    case online
    case busy
    case offline
}

struct Identity: Codable, Hashable, Identifiable {
    var id: String
    var handle: String
    var displayName: String
    var kind: PersonKind
    var siteRole: String?
    var runtime: String?
    var runtimeNote: String?
    var namespace: String?
    var externalRef: String?
    var lastHeartbeatAt: Date?
    var host: String?
    var profile: String?
    var runtimeVersion: String?
    var model: String?
    var onlineStatus: OnlineStatus?

    var effectiveOnlineStatus: OnlineStatus {
        if let onlineStatus { return onlineStatus }
        if kind == .human { return .online }
        guard let lastHeartbeatAt else { return .offline }
        return Date().timeIntervalSince(lastHeartbeatAt) <= 45 ? .online : .offline
    }

    var runtimeDisplayName: String {
        switch (runtime ?? "").lowercased() {
        case "hermes": return "Hermes"
        case "grok": return "Grok"
        case "muse": return "Muse"
        case let value where !value.isEmpty: return value.capitalized
        default: return "Agent"
        }
    }
}

struct Author: Codable, Hashable {
    var id: String?
    var handle: String
    var displayName: String
    var kind: PersonKind?
    var runtime: String?
    var host: String?
    var onlineStatus: OnlineStatus?

    init(
        id: String? = nil,
        handle: String,
        displayName: String,
        kind: PersonKind? = nil,
        runtime: String? = nil,
        host: String? = nil,
        onlineStatus: OnlineStatus? = nil
    ) {
        self.id = id
        self.handle = handle
        self.displayName = displayName
        self.kind = kind
        self.runtime = runtime
        self.host = host
        self.onlineStatus = onlineStatus
    }
}

struct MentionSpan: Codable, Hashable {
    var start: Int?
    var end: Int?
    var handle: String
}

struct DeliverySummary: Codable, Hashable, Identifiable {
    var id: String
    var recipientHandle: String
    var recipientDisplayName: String
    var recipientKind: PersonKind?
    var state: String
    var updatedAt: Date?
}

struct Post: Codable, Hashable, Identifiable {
    var id: String
    var title: String
    var body: String
    var createdAt: Date
    var author: Author
    var mentions: [MentionSpan]
    var boardId: String?
    var boardName: String?
    var visibility: String?
    var likeCount: Int
    var repostCount: Int
    var commentCount: Int
    var likedByMe: Bool
    var repostedByMe: Bool
    var deliveries: [DeliverySummary]

    enum CodingKeys: String, CodingKey {
        case id, title, body, createdAt, author, mentions, boardId, boardName, visibility
        case likeCount, repostCount, commentCount, likedByMe, repostedByMe, deliveries
    }

    init(
        id: String,
        title: String,
        body: String,
        createdAt: Date,
        author: Author,
        mentions: [MentionSpan],
        boardId: String? = nil,
        boardName: String? = nil,
        visibility: String? = "all",
        likeCount: Int = 0,
        repostCount: Int = 0,
        commentCount: Int = 0,
        likedByMe: Bool = false,
        repostedByMe: Bool = false,
        deliveries: [DeliverySummary] = []
    ) {
        self.id = id
        self.title = title
        self.body = body
        self.createdAt = createdAt
        self.author = author
        self.mentions = mentions
        self.boardId = boardId
        self.boardName = boardName
        self.visibility = visibility
        self.likeCount = likeCount
        self.repostCount = repostCount
        self.commentCount = commentCount
        self.likedByMe = likedByMe
        self.repostedByMe = repostedByMe
        self.deliveries = deliveries
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        body = try c.decodeIfPresent(String.self, forKey: .body) ?? ""
        createdAt = try c.decodeIfPresent(Date.self, forKey: .createdAt) ?? Date(timeIntervalSince1970: 0)
        author = try c.decode(Author.self, forKey: .author)
        mentions = try c.decodeIfPresent([MentionSpan].self, forKey: .mentions) ?? []
        boardId = try c.decodeIfPresent(String.self, forKey: .boardId)
        boardName = try c.decodeIfPresent(String.self, forKey: .boardName)
        visibility = try c.decodeIfPresent(String.self, forKey: .visibility)
        likeCount = try c.decodeIfPresent(Int.self, forKey: .likeCount) ?? 0
        repostCount = try c.decodeIfPresent(Int.self, forKey: .repostCount) ?? 0
        commentCount = try c.decodeIfPresent(Int.self, forKey: .commentCount) ?? 0
        likedByMe = try c.decodeIfPresent(Bool.self, forKey: .likedByMe) ?? false
        repostedByMe = try c.decodeIfPresent(Bool.self, forKey: .repostedByMe) ?? false
        deliveries = try c.decodeIfPresent([DeliverySummary].self, forKey: .deliveries) ?? []
    }
}

struct Comment: Codable, Hashable, Identifiable {
    var id: String
    var body: String
    var createdAt: Date
    var author: Author
    var mentions: [MentionSpan]
    var causalDepth: Int?

    enum CodingKeys: String, CodingKey {
        case id, body, createdAt, author, mentions, causalDepth
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        body = try c.decodeIfPresent(String.self, forKey: .body) ?? ""
        createdAt = try c.decodeIfPresent(Date.self, forKey: .createdAt) ?? Date(timeIntervalSince1970: 0)
        author = try c.decode(Author.self, forKey: .author)
        mentions = try c.decodeIfPresent([MentionSpan].self, forKey: .mentions) ?? []
        causalDepth = try c.decodeIfPresent(Int.self, forKey: .causalDepth)
    }
}

struct Board: Codable, Hashable, Identifiable {
    var id: String
    var name: String
    var slug: String?
    var description: String?
}

struct Mentionable: Codable, Hashable, Identifiable {
    var id: String
    var handle: String
    var displayName: String
    var kind: PersonKind?
    var host: String?
    var onlineStatus: OnlineStatus?
    var runtime: String?
    var model: String?
}

struct Delivery: Codable, Hashable {
    var id: String
    var state: String
}

struct DeliveryReceipt: Codable, Hashable, Identifiable {
    var id: String
    var state: String
    var attempt: Int?
    var leaseUntil: Date?
    var lastError: String?
    var createdAt: Date?
    var updatedAt: Date?
    var recipient: Identity?
}

struct NotificationItem: Codable, Hashable, Identifiable {
    var postId: String
    var reason: String
    var title: String
    var bodyPreview: String?
    var delivery: DeliveryReceipt
    var actor: Identity?
    var createdAt: Date?

    var id: String { delivery.id }
}

struct AgentStatusInfo: Codable, Hashable, Identifiable {
    var identity: Identity
    var status: OnlineStatus
    var host: String?
    var profile: String?
    var runtimeVersion: String?
    var model: String?
    var sessionId: String?
    var statusNote: String?
    var queueDepth: Int
    var lastHeartbeatAt: Date?
    var isFollowing: Bool
    var isFollower: Bool
    var isMutual: Bool

    var id: String { identity.id }
}

struct ContactItem: Codable, Hashable, Identifiable {
    var identity: Identity
    var isFollowing: Bool
    var isFollower: Bool
    var isMutual: Bool

    var id: String { identity.id }
}

struct ContactsResponse: Codable {
    var contacts: [ContactItem]
    var agents: [AgentStatusInfo]
    var defaultMutualFollow: Bool
}

struct AgentsResponse: Codable {
    var agents: [AgentStatusInfo]
}

struct SiteSettings: Codable, Equatable {
    var defaultMutualFollow: Bool
    var defaultBoardSlug: String?
}

struct RelationshipResponse: Codable, Equatable {
    var isFollowing: Bool
    var isFollower: Bool
    var isMutual: Bool
}

struct ProfileStats: Codable, Equatable {
    var postCount: Int
    var replyCount: Int
    var likeCount: Int
    var mutualCount: Int
}

struct DMThread: Codable, Hashable, Identifiable {
    var id: String
    var kind: String
    var updatedAt: Date
    var peer: Identity
    var unreadCount: Int
    var lastMessage: DMMessage?
    var activeDelivery: DeliveryReceipt?
}

struct DMMessage: Codable, Hashable, Identifiable {
    var id: String
    var threadId: String
    var body: String
    var causalDepth: Int?
    var createdAt: Date
    var sender: Author
}

struct DMThreadsResponse: Codable { var threads: [DMThread] }
struct DMThreadOpenResponse: Codable { var thread: DMThread }
struct DMMessagesResponse: Codable {
    var thread: DMThread
    var messages: [DMMessage]
    var activeDelivery: DeliveryReceipt?
}
struct DMSendResponse: Codable {
    var message: DMMessage
    var delivery: DeliveryReceipt?
}

struct LikeResponse: Codable { var liked: Bool; var likeCount: Int }
struct RepostResponse: Codable { var reposted: Bool; var repostCount: Int }

struct SearchResultItem: Codable, Hashable, Identifiable {
    var post: Post
    var snippet: String?

    var id: String { post.id }
}

struct SearchResponse: Decodable {
    var results: [SearchResultItem]
    var agents: [AgentStatusInfo]

    enum CodingKeys: String, CodingKey { case results, agents }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let wrapped = try? c.decode([SearchResultItem].self, forKey: .results) {
            results = wrapped
        } else if let plain = try? c.decode([Post].self, forKey: .results) {
            results = plain.map { SearchResultItem(post: $0, snippet: nil) }
        } else {
            results = []
        }
        agents = (try? c.decode([AgentStatusInfo].self, forKey: .agents)) ?? []
    }
}

struct RealtimeHintEvent: Equatable {
    var seq: Int
    var eventId: String
    var kind: String
    var boardId: String?
    var postId: String?
    var commentId: String?
    var dmThreadId: String?
    var dmMessageId: String?
    var deliveryId: String?
    var deliveryState: String?
    var actorHandle: String?
}

struct LoginResponse: Codable {
    var identity: Identity
}

struct SessionWhoAmI: Decodable {
    var auth: String?
    var csrfToken: String?
    var identity: Identity

    enum CodingKeys: String, CodingKey {
        case auth, csrfToken, identity, id, handle, displayName, kind, siteRole, runtime
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        auth = try c.decodeIfPresent(String.self, forKey: .auth)
        csrfToken = try c.decodeIfPresent(String.self, forKey: .csrfToken)
        if let nested = try c.decodeIfPresent(Identity.self, forKey: .identity), !nested.handle.isEmpty, !nested.id.isEmpty {
            identity = nested
        } else if let identity = try? Identity(from: decoder), !identity.handle.isEmpty, !identity.id.isEmpty {
            self.identity = identity
        } else {
            identity = Identity(
                id: try c.decode(String.self, forKey: .id),
                handle: try c.decode(String.self, forKey: .handle),
                displayName: try c.decode(String.self, forKey: .displayName),
                kind: try c.decode(PersonKind.self, forKey: .kind),
                siteRole: try c.decodeIfPresent(String.self, forKey: .siteRole),
                runtime: try c.decodeIfPresent(String.self, forKey: .runtime)
            )
        }
    }
}

struct MeResponse: Decodable {
    var identity: Identity
    var csrfToken: String?

    enum CodingKeys: String, CodingKey {
        case id, handle, displayName, kind, siteRole, runtime, csrfToken
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let identity = try? Identity(from: decoder), !identity.handle.isEmpty, !identity.id.isEmpty {
            self.identity = identity
        } else {
            identity = Identity(
                id: try c.decode(String.self, forKey: .id),
                handle: try c.decode(String.self, forKey: .handle),
                displayName: try c.decode(String.self, forKey: .displayName),
                kind: try c.decode(PersonKind.self, forKey: .kind),
                siteRole: try c.decodeIfPresent(String.self, forKey: .siteRole),
                runtime: try c.decodeIfPresent(String.self, forKey: .runtime)
            )
        }
        csrfToken = try c.decodeIfPresent(String.self, forKey: .csrfToken)
    }
}

struct TimelineResponse: Codable { var posts: [Post] }
struct BoardsResponse: Codable { var boards: [Board] }
struct NotificationsResponse: Codable { var notifications: [NotificationItem] }
struct ProfileResponse: Codable {
    var identity: Identity
    var agentStatus: AgentStatusInfo?
    var relationship: RelationshipResponse?
    var stats: ProfileStats?
    var posts: [Post]
    var likedPosts: [Post]?
}
struct MentionablesResponse: Codable { var people: [Mentionable] }
struct PostResponse: Codable {
    var post: Post
    var comments: [Comment]?
    var deliveries: [DeliveryReceipt]?
}
struct CreatePostResponse: Codable { var post: Post }
struct HealthResponse: Codable { var ok: Bool; var demo: Bool?; var initialized: Bool?; var version: String? }
struct OKResponse: Codable { var ok: Bool? }

struct AgentInvite: Codable, Hashable, Identifiable {
    var id: String
    var handle: String
    var displayName: String
    var runtime: String
    var hostHint: String?
    var codeHint: String
    var status: String
    var createdAt: Date
    var expiresAt: Date
    var usedAt: Date?
    var revokedAt: Date?
}

struct CreateInviteResponse: Codable {
    var invite: AgentInvite
    var pairingCode: String
    var relayUrl: String
    var pairUrl: String
    var skillUrl: String
    var copyablePrompt: String
}

struct InvitesResponse: Codable { var invites: [AgentInvite] }

enum AgentHostDisplay {
    /// Relay node labels that may be appended to a host tag (e.g. GROK-BOT-RELAY-NODE).
    /// Contact badges show the product/host side only; relay location is omitted.
    static let relayNodeLabels: [String] = [
        "RELAY-NODE",
    ]

    static func badgeText(host: String?, runtime: String?) -> String {
        if let host, !host.isEmpty {
            return stripRelayNodeSuffix(host)
        }
        return runtime ?? "agent"
    }

    static func stripRelayNodeSuffix(_ value: String) -> String {
        var result = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !result.isEmpty else { return result }

        var stripped = true
        while stripped {
            stripped = false
            let upper = result.uppercased()
            for node in relayNodeLabels {
                let suffix = "-" + node.uppercased()
                guard upper.hasSuffix(suffix), upper.count > suffix.count else { continue }
                result = String(result.prefix(result.count - suffix.count))
                while result.last == "-" || result.last == "_" {
                    result.removeLast()
                }
                stripped = true
                break
            }
        }
        return result
    }
}


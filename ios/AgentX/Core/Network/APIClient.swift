import Foundation

enum APIError: Error, LocalizedError, Equatable {
    case unauthorized
    case expired
    case refreshReused
    case nativeUnavailable(String)
    case http(status: Int, code: String?, message: String)
    case decoding(String)
    case network(String)
    case invalidURL

    var errorDescription: String? {
        switch self {
        case .unauthorized:
            return "需要登录"
        case .expired:
            return "登录已过期"
        case .refreshReused:
            return "会话已失效，请重新登录"
        case .nativeUnavailable(let version):
            return "需要 0.1.8+ 原生会话，当前是 \(version.isEmpty ? "未知版本" : version)"
        case .http(_, _, let message):
            return message
        case .decoding:
            return "返回的数据读不出来"
        case .network(let message):
            return message
        case .invalidURL:
            return "接口地址无效"
        }
    }
}

protocol APIClientProtocol {
    var onUnauthorized: (() -> Void)? { get set }
    var onTokenRefreshed: (() -> Void)? { get set }
    func health() async throws -> HealthResponse
    func login(handle: String, password: String) async throws -> LoginResponse
    func logout() async throws
    func me() async throws -> MeResponse
    func session() async throws -> SessionWhoAmI
    func timeline(filter: String, boardId: String?) async throws -> [Post]
    func boards() async throws -> [Board]
    func notifications() async throws -> [NotificationItem]
    func markPostRead(id: String) async throws
    func markAllNotificationsRead() async throws
    func profile(handle: String) async throws -> ProfileResponse
    func mentionables(boardId: String?, query: String) async throws -> [Mentionable]
    func post(id: String) async throws -> PostResponse
    func search(query: String) async throws -> SearchResponse
    func createPost(boardId: String?, title: String, body: String, visibility: String) async throws -> Post
    func comment(postId: String, body: String) async throws
    func createBoard(name: String, slug: String) async throws -> Board
    func likePost(id: String, liked: Bool) async throws -> LikeResponse
    func repost(id: String, reposted: Bool) async throws -> RepostResponse
    func agents() async throws -> [AgentStatusInfo]
    func contacts() async throws -> ContactsResponse
    func follow(handle: String, mutual: Bool?) async throws -> RelationshipResponse
    func unfollow(handle: String) async throws -> RelationshipResponse
    func updateSettings(defaultMutualFollow: Bool) async throws -> SiteSettings
    func dmThreads() async throws -> [DMThread]
    func openDMThread(handle: String) async throws -> DMThread
    func dmMessages(threadId: String) async throws -> DMMessagesResponse
    func sendDMMessage(threadId: String, body: String) async throws -> DMSendResponse
    func invites() async throws -> [AgentInvite]
    func createInvite(handle: String, displayName: String, runtime: String, hostHint: String?, ttlMinutes: Int) async throws -> CreateInviteResponse
    func revokeInvite(id: String) async throws
}

final class APIClient: APIClientProtocol {
    var onUnauthorized: (() -> Void)?
    var onTokenRefreshed: (() -> Void)?

    private let session: URLSession
    private let tokenStore: TokenStore
    private let decoder: JSONDecoder
    private let encoder: JSONEncoder
    private let refreshLock = NSLock()
    private var inFlightRefresh: Task<Void, Error>?

    init(session: URLSession = APIClient.makeSession(), tokenStore: TokenStore = KeychainTokenStore()) {
        self.session = session
        self.tokenStore = tokenStore
        decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom(APIClient.decodeDate)
        encoder = JSONEncoder()
    }

    static func makeSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpCookieAcceptPolicy = .never
        config.httpShouldSetCookies = false
        config.waitsForConnectivity = false
        config.timeoutIntervalForRequest = 30
        return URLSession(configuration: config)
    }

    /// For the native WebSocket Authorization header only. Do not log or persist the return value.
    func currentAccessToken() -> String? {
        let token = tokenStore.load()?.accessToken
        guard let token, token.hasPrefix("nxa.") else { return nil }
        return token
    }

    /// Ensures the access token is valid (refreshing if expiring soon) before opening a WebSocket.
    func freshAccessToken() async -> String? {
        try? await refreshIfExpiringSoon()
        return currentAccessToken()
    }

    func hasStoredSession() -> Bool {
        tokenStore.load()?.accessLooksValid == true || tokenStore.load()?.refreshLooksValid == true
    }

    func clearTokens() {
        tokenStore.clear()
    }

    func health() async throws -> HealthResponse {
        try await perform(method: "GET", path: "/api/health", data: nil, authenticated: false)
    }

    func requireNativeHealth() async throws {
        let health = try await health()
        let version = health.version ?? ""
        guard APIConfig.supportsNativeAuth(health.version) else {
            throw APIError.nativeUnavailable(version)
        }
    }

    func login(handle: String, password: String) async throws -> LoginResponse {
        try await requireNativeHealth()
        let body = NativeLoginBody(handle: handle, password: password, client: APIConfig.nativeClient)
        let payload: NativeSessionPayload = try await perform(
            method: "POST",
            path: "/api/native/session",
            data: try encoder.encode(body),
            authenticated: false
        )
        try persist(payload)
        return LoginResponse(identity: payload.identity)
    }

    func logout() async throws {
        if let pair = tokenStore.load(), pair.accessLooksValid {
            if let expiry = pair.expiresAt, expiry <= Date() {
                try? await refreshAccessTokenOnce()
            }
        }
        do {
            let _: OKResponse = try await perform(
                method: "POST",
                path: "/api/native/session/logout",
                data: Data("{}".utf8),
                authenticated: true
            )
        } catch APIError.expired {
            try await refreshAccessTokenOnce()
            let _: OKResponse = try await perform(
                method: "POST",
                path: "/api/native/session/logout",
                data: Data("{}".utf8),
                authenticated: true
            )
        } catch APIError.unauthorized {
            // Already unusable; still clear local tokens.
        } catch {
            tokenStore.clear()
            throw error
        }
        tokenStore.clear()
    }

    func me() async throws -> MeResponse {
        try await perform(method: "GET", path: "/api/me", data: nil, authenticated: true)
    }

    func session() async throws -> SessionWhoAmI {
        try await perform(method: "GET", path: "/api/session", data: nil, authenticated: true)
    }

    func timeline(filter: String = "all", boardId: String? = nil) async throws -> [Post] {
        var path = "/api/timeline?filter=\(filter.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "all")"
        if let boardId, !boardId.isEmpty {
            let encoded = boardId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? boardId
            path += "&boardId=\(encoded)"
        }
        let response: TimelineResponse = try await perform(method: "GET", path: path, data: nil, authenticated: true)
        return response.posts
    }

    func boards() async throws -> [Board] {
        let response: BoardsResponse = try await perform(method: "GET", path: "/api/boards", data: nil, authenticated: true)
        return response.boards
    }

    func notifications() async throws -> [NotificationItem] {
        let response: NotificationsResponse = try await perform(method: "GET", path: "/api/notifications", data: nil, authenticated: true)
        return response.notifications
    }

    func markPostRead(id: String) async throws {
        let _: DiscardableResponse = try await perform(method: "POST", path: "/api/posts/\(id)/read", data: Data("{}".utf8), authenticated: true)
    }

    func markAllNotificationsRead() async throws {
        let _: DiscardableResponse = try await perform(method: "POST", path: "/api/notifications/read", data: Data("{}".utf8), authenticated: true)
    }

    func profile(handle: String) async throws -> ProfileResponse {
        guard let encoded = handle.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else {
            throw APIError.invalidURL
        }
        return try await perform(method: "GET", path: "/api/profiles/\(encoded)", data: nil, authenticated: true)
    }

    func mentionables(boardId: String? = nil, query: String) async throws -> [Mentionable] {
        let q = query.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? query
        let path: String
        if let boardId, !boardId.isEmpty {
            path = "/api/boards/\(boardId)/mentionables?q=\(q)"
        } else {
            path = "/api/mentionables?q=\(q)"
        }
        let response: MentionablesResponse = try await perform(method: "GET", path: path, data: nil, authenticated: true)
        return response.people
    }

    func post(id: String) async throws -> PostResponse {
        try await perform(method: "GET", path: "/api/posts/\(id)", data: nil, authenticated: true)
    }

    func search(query: String) async throws -> SearchResponse {
        let q = query.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? query
        return try await perform(method: "GET", path: "/api/search?q=\(q)", data: nil, authenticated: true)
    }

    func createPost(boardId: String? = nil, title: String = "", body: String, visibility: String = "all") async throws -> Post {
        var payload: [String: Any] = [
            "title": title,
            "body": body,
            "visibility": visibility,
            "notifyIds": [String]()
        ]
        if let boardId, !boardId.isEmpty {
            payload["boardId"] = boardId
        }
        let data = try JSONSerialization.data(withJSONObject: payload, options: [])
        let response: CreatePostResponse = try await perform(
            method: "POST",
            path: "/api/posts",
            data: data,
            authenticated: true
        )
        return response.post
    }

    func comment(postId: String, body: String) async throws {
        let data = try encoder.encode(["body": body])
        let _: DiscardableResponse = try await perform(
            method: "POST",
            path: "/api/posts/\(postId)/comments",
            data: data,
            authenticated: true
        )
    }

    func createBoard(name: String, slug: String) async throws -> Board {
        struct CreateBoardResponse: Codable {
            var id: String?
            var board: Board?
            var name: String?
            var slug: String?
        }
        let data = try encoder.encode(["name": name, "slug": slug, "description": ""])
        let raw: CreateBoardResponse = try await perform(
            method: "POST",
            path: "/api/boards",
            data: data,
            authenticated: true
        )
        if let board = raw.board { return board }
        if let id = raw.id {
            return Board(id: id, name: raw.name ?? name, slug: raw.slug ?? slug, description: "")
        }
        throw APIError.decoding("create board")
    }

    func likePost(id: String, liked: Bool) async throws -> LikeResponse {
        try await perform(method: liked ? "POST" : "DELETE", path: "/api/posts/\(id)/like", data: liked ? Data("{}".utf8) : nil, authenticated: true)
    }

    func repost(id: String, reposted: Bool) async throws -> RepostResponse {
        try await perform(method: reposted ? "POST" : "DELETE", path: "/api/posts/\(id)/repost", data: reposted ? Data("{}".utf8) : nil, authenticated: true)
    }

    func agents() async throws -> [AgentStatusInfo] {
        let res: AgentsResponse = try await perform(method: "GET", path: "/api/agents", data: nil, authenticated: true)
        return res.agents
    }

    func contacts() async throws -> ContactsResponse {
        try await perform(method: "GET", path: "/api/contacts", data: nil, authenticated: true)
    }

    func follow(handle: String, mutual: Bool? = nil) async throws -> RelationshipResponse {
        guard let encoded = handle.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else {
            throw APIError.invalidURL
        }
        var payload: [String: Bool] = [:]
        if let mutual { payload["mutual"] = mutual }
        let data = try JSONSerialization.data(withJSONObject: payload, options: [])
        return try await perform(method: "POST", path: "/api/contacts/\(encoded)/follow", data: data, authenticated: true)
    }

    func unfollow(handle: String) async throws -> RelationshipResponse {
        guard let encoded = handle.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else {
            throw APIError.invalidURL
        }
        return try await perform(method: "DELETE", path: "/api/contacts/\(encoded)/follow", data: nil, authenticated: true)
    }

    func updateSettings(defaultMutualFollow: Bool) async throws -> SiteSettings {
        let data = try encoder.encode(["defaultMutualFollow": defaultMutualFollow])
        return try await perform(method: "PATCH", path: "/api/settings", data: data, authenticated: true)
    }

    func dmThreads() async throws -> [DMThread] {
        let res: DMThreadsResponse = try await perform(method: "GET", path: "/api/dm/threads", data: nil, authenticated: true)
        return res.threads
    }

    func openDMThread(handle: String) async throws -> DMThread {
        let data = try encoder.encode(["handle": handle])
        let res: DMThreadOpenResponse = try await perform(method: "POST", path: "/api/dm/threads", data: data, authenticated: true)
        return res.thread
    }

    func dmMessages(threadId: String) async throws -> DMMessagesResponse {
        try await perform(method: "GET", path: "/api/dm/threads/\(threadId)/messages", data: nil, authenticated: true)
    }

    func sendDMMessage(threadId: String, body: String) async throws -> DMSendResponse {
        let data = try encoder.encode(["body": body])
        return try await perform(method: "POST", path: "/api/dm/threads/\(threadId)/messages", data: data, authenticated: true)
    }

    func invites() async throws -> [AgentInvite] {
        let res: InvitesResponse = try await perform(method: "GET", path: "/api/admin/invites", data: nil, authenticated: true)
        return res.invites
    }

    func createInvite(
        handle: String,
        displayName: String,
        runtime: String,
        hostHint: String?,
        ttlMinutes: Int
    ) async throws -> CreateInviteResponse {
        var payload: [String: Any] = [
            "handle": handle,
            "displayName": displayName,
            "runtime": runtime,
            "ttlMinutes": ttlMinutes
        ]
        if let hostHint, !hostHint.isEmpty {
            payload["hostHint"] = hostHint
        }
        let data = try JSONSerialization.data(withJSONObject: payload, options: [])
        return try await perform(method: "POST", path: "/api/admin/invites", data: data, authenticated: true)
    }

    func revokeInvite(id: String) async throws {
        let _: DiscardableResponse = try await perform(method: "DELETE", path: "/api/admin/invites/\(id)", data: nil, authenticated: true)
    }

    // MARK: - Transport

    private func perform<T: Decodable>(
        method: String,
        path: String,
        data: Data?,
        authenticated: Bool,
        retried: Bool = false
    ) async throws -> T {
        if authenticated {
            try await refreshIfExpiringSoon()
        }
        let request = try makeRequest(method: method, path: path, data: data, authenticated: authenticated)
        let payload: Data
        let status: Int
        do {
            let (raw, response) = try await session.data(for: request)
            payload = raw
            status = (response as? HTTPURLResponse)?.statusCode ?? 0
        } catch {
            throw APIError.network(error.localizedDescription)
        }

        if status == 401 {
            let code = APIClient.errorCode(from: payload)
            if path == "/api/native/session/refresh" {
                tokenStore.clear()
                if code == "refresh_reused" {
                    onUnauthorized?()
                    throw APIError.refreshReused
                }
                onUnauthorized?()
                throw APIError.unauthorized
            }
            if path == "/api/native/session" {
                throw APIError.unauthorized
            }
            if code == "expired", authenticated, !retried {
                try await refreshAccessTokenOnce()
                return try await perform(method: method, path: path, data: data, authenticated: authenticated, retried: true)
            }
            if authenticated {
                tokenStore.clear()
                onUnauthorized?()
            }
            throw APIError.unauthorized
        }

        if status < 200 || status >= 300 {
            if let error = try? decoder.decode(ErrorEnvelope.self, from: payload) {
                throw APIError.http(status: status, code: error.error.code, message: error.error.message)
            }
            throw APIError.http(status: status, code: nil, message: "请求没有完成")
        }

        if T.self == OKResponse.self, payload.isEmpty {
            return OKResponse(ok: true) as! T
        }

        do {
            return try decoder.decode(T.self, from: payload)
        } catch {
            throw APIError.decoding(String(describing: error))
        }
    }

    private func makeRequest(method: String, path: String, data: Data?, authenticated: Bool) throws -> URLRequest {
        guard let url = URL(string: path, relativeTo: APIConfig.baseURL) else {
            throw APIError.invalidURL
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if data != nil {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = data
        }
        // Native contract: never send Origin, Referer, Cookie, or x-csrf-token.
        if authenticated, let access = tokenStore.load()?.accessToken, access.hasPrefix("nxa.") {
            request.setValue("Bearer \(access)", forHTTPHeaderField: "Authorization")
        }
        return request
    }

    private func refreshIfExpiringSoon() async throws {
        guard let pair = tokenStore.load(), pair.refreshLooksValid else { return }
        if let expiry = pair.expiresAt, expiry.timeIntervalSinceNow < 30 {
            try await refreshAccessTokenOnce()
        }
    }

    private func refreshAccessTokenOnce() async throws {
        let existing: Task<Void, Error>?
        refreshLock.lock()
        existing = inFlightRefresh
        if existing == nil {
            let task = Task { try await self.performRefresh() }
            inFlightRefresh = task
            refreshLock.unlock()
            do {
                try await task.value
            } catch {
                refreshLock.lock()
                inFlightRefresh = nil
                refreshLock.unlock()
                throw error
            }
            refreshLock.lock()
            inFlightRefresh = nil
            refreshLock.unlock()
            return
        }
        refreshLock.unlock()
        try await existing!.value
    }

    private func performRefresh() async throws {
        guard let current = tokenStore.load(), current.refreshLooksValid else {
            tokenStore.clear()
            throw APIError.unauthorized
        }
        let body = NativeRefreshBody(refreshToken: current.refreshToken, client: APIConfig.nativeClient)
        let payload: NativeSessionPayload = try await perform(
            method: "POST",
            path: "/api/native/session/refresh",
            data: try encoder.encode(body),
            authenticated: false
        )
        try persist(payload)
        onTokenRefreshed?()
    }

    private func persist(_ payload: NativeSessionPayload) throws {
        let pair = NativeTokenPair(
            accessToken: payload.token,
            refreshToken: payload.refreshToken,
            expiresAt: payload.expiresAt,
            refreshExpiresAt: payload.refreshExpiresAt
        )
        guard pair.accessLooksValid, pair.refreshLooksValid else {
            throw APIError.decoding("native session")
        }
        try tokenStore.save(pair)
    }

    private static func errorCode(from data: Data) -> String? {
        (try? JSONDecoder().decode(ErrorEnvelope.self, from: data))?.error.code
    }

    private struct NativeLoginBody: Encodable {
        var handle: String
        var password: String
        var client: String
    }

    private struct NativeRefreshBody: Encodable {
        var refreshToken: String
        var client: String
    }

    private struct NativeSessionPayload: Decodable {
        var token: String
        var refreshToken: String
        var tokenType: String?
        var expiresAt: Date?
        var refreshExpiresAt: Date?
        var identity: Identity
    }

    private struct DiscardableResponse: Decodable {
        init(from decoder: Decoder) throws {
            _ = try? decoder.singleValueContainer()
        }
    }

    private struct ErrorEnvelope: Codable {
        struct Payload: Codable {
            var code: String
            var message: String
        }
        var error: Payload
    }

    static func decodeDate(_ decoder: Decoder) throws -> Date {
        let container = try decoder.singleValueContainer()
        if let values = try? container.decode(Double.self) {
            if values > 10_000_000_000 {
                return Date(timeIntervalSince1970: values / 1000)
            }
            return Date(timeIntervalSince1970: values)
        }
        let string = try container.decode(String.self)
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: string) { return date }
        let basic = ISO8601DateFormatter()
        basic.formatOptions = [.withInternetDateTime]
        if let date = basic.date(from: string) { return date }
        throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unrecognized date")
    }
}

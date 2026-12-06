import XCTest
@testable import AgentX

final class NativeAuthClientTests: XCTestCase {
    override func tearDown() {
        StubURLProtocol.handler = nil
        super.tearDown()
    }

    func testSupportsNativeAuthFrom018() {
        XCTAssertFalse(APIConfig.supportsNativeAuth(nil))
        XCTAssertFalse(APIConfig.supportsNativeAuth("0.1.7"))
        XCTAssertTrue(APIConfig.supportsNativeAuth("0.1.8"))
        XCTAssertTrue(APIConfig.supportsNativeAuth("0.1.9"))
        XCTAssertTrue(APIConfig.supportsNativeAuth("0.2.0"))
    }

    func testLoginUsesNativePathWithoutCookieOriginOrCSRF() async throws {
        let store = MemoryTokenStore()
        let client = APIClient(session: Self.stubSession(), tokenStore: store)
        var seenLogin = false
        StubURLProtocol.handler = { request in
            let path = request.url?.path ?? ""
            Self.assertNativeHeaders(request, allowAuth: path != "/api/health" && path != "/api/native/session")
            if path == "/api/health" {
                return Self.json(200, ["ok": true, "version": "0.1.8"])
            }
            if path == "/api/native/session" {
                seenLogin = true
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
                let body = Self.bodyObject(request)
                XCTAssertEqual(body["handle"] as? String, "owner")
                XCTAssertEqual(body["client"] as? String, "agentx-ios")
                XCTAssertEqual(body["password"] as? String, "secret")
                return Self.json(200, Self.sessionPayload())
            }
            return Self.json(500, ["error": ["code": "unexpected", "message": path]])
        }
        let response = try await client.login(handle: "owner", password: "secret")
        XCTAssertTrue(seenLogin)
        XCTAssertEqual(response.identity.handle, "owner")
        let pair = store.load()
        XCTAssertEqual(pair?.accessToken, "nxa.test-access")
        XCTAssertEqual(pair?.refreshToken, "nxr.test-refresh")
    }

    func testAuthenticatedCallSendsBearerAndRefreshesExpiredOnce() async throws {
        let store = MemoryTokenStore()
        try store.save(NativeTokenPair(accessToken: "nxa.old", refreshToken: "nxr.old", expiresAt: nil, refreshExpiresAt: nil))
        let client = APIClient(session: Self.stubSession(), tokenStore: store)
        var refreshCount = 0
        var timelineAuth: String?
        StubURLProtocol.handler = { request in
            let path = request.url?.path ?? ""
            Self.assertNativeHeaders(request, allowAuth: true)
            if path == "/api/timeline" {
                let auth = request.value(forHTTPHeaderField: "Authorization")
                if auth == "Bearer nxa.old" {
                    return Self.json(401, ["error": ["code": "expired", "message": "expired"]], headers: [:])
                }
                timelineAuth = auth
                return Self.json(200, ["posts": []])
            }
            if path == "/api/native/session/refresh" {
                refreshCount += 1
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
                let body = Self.bodyObject(request)
                XCTAssertEqual(body["refreshToken"] as? String, "nxr.old")
                XCTAssertEqual(body["client"] as? String, "agentx-ios")
                return Self.json(200, Self.sessionPayload(access: "nxa.new", refresh: "nxr.new"))
            }
            return Self.json(500, ["error": ["code": "unexpected", "message": path]])
        }
        let posts = try await client.timeline()
        XCTAssertEqual(posts.count, 0)
        XCTAssertEqual(refreshCount, 1)
        XCTAssertEqual(timelineAuth, "Bearer nxa.new")
        XCTAssertEqual(store.load()?.accessToken, "nxa.new")
        XCTAssertEqual(store.load()?.refreshToken, "nxr.new")
    }

    func testV020EndpointsUseNativeBearerWithoutOriginOrCSRF() async throws {
        let store = MemoryTokenStore()
        try store.save(NativeTokenPair(accessToken: "nxa.valid", refreshToken: "nxr.valid", expiresAt: Date().addingTimeInterval(3600), refreshExpiresAt: nil))
        let client = APIClient(session: Self.stubSession(), tokenStore: store)

        StubURLProtocol.handler = { request in
            let path = request.url?.path ?? ""
            Self.assertNativeHeaders(request, allowAuth: true)
            switch (request.httpMethod ?? "GET", path) {
            case ("GET", "/api/agents"):
                return Self.json(200, ["agents": [[
                    "identity": [
                        "id": "a1", "handle": "hermes-host-a-alpha", "displayName": "Alpha", "kind": "agent", "runtime": "hermes", "host": "Mac"
                    ],
                    "status": "online",
                    "host": "Mac",
                    "runtimeVersion": "0.23.3",
                    "model": "glm-5.3-flash",
                    "queueDepth": 0,
                    "isFollowing": true,
                    "isFollower": true,
                    "isMutual": true
                ]]])
            case ("POST", "/api/posts"):
                let body = Self.bodyObject(request)
                XCTAssertEqual(body["title"] as? String, "")
                XCTAssertEqual(body["body"] as? String, "hello @hermes-host-a-alpha")
                return Self.json(201, ["post": [
                    "id": "p1", "title": "", "body": "hello @hermes-host-a-alpha",
                    "createdAt": "2026-11-28T12:00:00Z",
                    "author": ["id": "h1", "handle": "admin", "displayName": "Owner", "kind": "human"],
                    "mentions": [], "likeCount": 0, "repostCount": 0, "commentCount": 0, "likedByMe": false, "repostedByMe": false, "deliveries": []
                ]])
            case ("POST", "/api/posts/p1/like"):
                return Self.json(200, ["liked": true, "likeCount": 1])
            case ("POST", "/api/dm/threads"):
                return Self.json(200, ["thread": [
                    "id": "t1", "kind": "direct", "updatedAt": "2026-11-28T12:00:00Z",
                    "peer": ["id": "a1", "handle": "hermes-host-a-alpha", "displayName": "Alpha", "kind": "agent"],
                    "unreadCount": 0
                ]])
            default:
                return Self.json(404, ["error": ["code": "not_found", "message": path]])
            }
        }

        let agents = try await client.agents()
        XCTAssertEqual(agents.count, 1)
        XCTAssertEqual(agents.first?.identity.handle, "hermes-host-a-alpha")
        XCTAssertEqual(agents.first?.isMutual, true)

        let post = try await client.createPost(title: "", body: "hello @hermes-host-a-alpha")
        XCTAssertEqual(post.id, "p1")
        XCTAssertEqual(post.title, "")

        let like = try await client.likePost(id: "p1", liked: true)
        XCTAssertTrue(like.liked)
        XCTAssertEqual(like.likeCount, 1)

        let dm = try await client.openDMThread(handle: "hermes-host-a-alpha")
        XCTAssertEqual(dm.id, "t1")
    }

    func testRefreshReusedClearsSessionAndDoesNotRetry() async throws {
        let store = MemoryTokenStore()
        try store.save(NativeTokenPair(accessToken: "nxa.old", refreshToken: "nxr.used", expiresAt: Date().addingTimeInterval(-60), refreshExpiresAt: nil))
        let client = APIClient(session: Self.stubSession(), tokenStore: store)
        var refreshCount = 0
        var signedOut = false
        client.onUnauthorized = { signedOut = true }
        StubURLProtocol.handler = { request in
            let path = request.url?.path ?? ""
            Self.assertNativeHeaders(request, allowAuth: true)
            if path == "/api/native/session/refresh" {
                refreshCount += 1
                return Self.json(401, ["error": ["code": "refresh_reused", "message": "reused"]])
            }
            if path == "/api/timeline" {
                // Should not keep retrying after refresh_reused.
                return Self.json(401, ["error": ["code": "expired", "message": "expired"]])
            }
            return Self.json(500, ["error": ["code": "unexpected", "message": path]])
        }
        do {
            _ = try await client.timeline()
            XCTFail("expected refresh failure")
        } catch APIError.refreshReused {
            // expected
        } catch APIError.unauthorized {
            // also acceptable if classified after clear
        } catch {
            XCTFail("unexpected \(error)")
        }
        XCTAssertEqual(refreshCount, 1)
        XCTAssertNil(store.load())
        XCTAssertTrue(signedOut)
    }

    func testRejectsNonNativeHealthWithoutFallingBack() async {
        let store = MemoryTokenStore()
        let client = APIClient(session: Self.stubSession(), tokenStore: store)
        StubURLProtocol.handler = { request in
            XCTAssertEqual(request.url?.path, "/api/health")
            Self.assertNativeHeaders(request, allowAuth: false)
            return Self.json(200, ["ok": true, "version": "0.1.7"])
        }
        do {
            _ = try await client.login(handle: "owner", password: "secret")
            XCTFail("login should not proceed on 0.1.7")
        } catch APIError.nativeUnavailable(let version) {
            XCTAssertEqual(version, "0.1.7")
        } catch {
            XCTFail("unexpected \(error)")
        }
        XCTAssertNil(store.load())
    }

    func testFreshAccessTokenRefreshesWhenExpiringSoonAndFiresCallback() async throws {
        let store = MemoryTokenStore()
        try store.save(
            NativeTokenPair(
                accessToken: "nxa.soon-expired",
                refreshToken: "nxr.valid",
                expiresAt: Date().addingTimeInterval(5),
                refreshExpiresAt: Date().addingTimeInterval(3600)
            )
        )
        let client = APIClient(session: Self.stubSession(), tokenStore: store)
        var refreshedNotified = false
        client.onTokenRefreshed = {
            refreshedNotified = true
        }
        StubURLProtocol.handler = { request in
            XCTAssertEqual(request.url?.path, "/api/native/session/refresh")
            Self.assertNativeHeaders(request, allowAuth: false)
            return Self.json(200, Self.sessionPayload(access: "nxa.fresh-token", refresh: "nxr.fresh-refresh"))
        }

        let token = await client.freshAccessToken()
        XCTAssertEqual(token, "nxa.fresh-token")
        XCTAssertTrue(refreshedNotified)
        XCTAssertEqual(store.load()?.accessToken, "nxa.fresh-token")
    }

    @MainActor
    func testDMStoreDeduplicatesSendAndClearsPendingOncePeerReplies() async throws {
        let store = MemoryTokenStore()
        try store.save(
            NativeTokenPair(
                accessToken: "nxa.valid",
                refreshToken: "nxr.valid",
                expiresAt: Date().addingTimeInterval(3600),
                refreshExpiresAt: Date().addingTimeInterval(7200)
            )
        )
        let client = APIClient(session: Self.stubSession(), tokenStore: store)
        let dmStore = DMStore(client: client, selfHandle: "tester")
        dmStore.enterThread("t1")

        let t0 = "2026-12-05T10:00:00Z"
        let t1 = "2026-12-05T10:00:05Z"
        let t2 = "2026-12-05T10:00:20Z"

        let peerDict: [String: Any] = [
            "id": "a1",
            "handle": "grok-bot",
            "displayName": "Grok Bot",
            "kind": "agent",
            "runtime": "grok",
            "status": "online"
        ]
        let humanDict: [String: Any] = [
            "id": "h1",
            "handle": "tester",
            "displayName": "Tester",
            "kind": "human"
        ]
        let threadDict: [String: Any] = [
            "id": "t1",
            "kind": "direct",
            "updatedAt": t1,
            "peer": peerDict,
            "unreadCount": 0
        ]

        var phase = 0
        StubURLProtocol.handler = { request in
            let path = request.url?.path ?? ""
            let method = request.httpMethod ?? "GET"
            if path == "/api/dm/threads" && method == "GET" {
                return Self.json(200, ["threads": [threadDict]])
            }
            if path == "/api/dm/threads/t1/messages" && method == "POST" {
                return Self.json(201, [
                    "message": [
                        "id": "m1",
                        "threadId": "t1",
                        "body": "在吗",
                        "createdAt": t1,
                        "sender": humanDict
                    ],
                    "delivery": [
                        "id": "d1",
                        "state": "queued",
                        "createdAt": t1,
                        "updatedAt": t1,
                        "recipient": peerDict
                    ]
                ])
            }
            if path == "/api/dm/threads/t1/messages" && method == "GET" {
                if phase == 1 {
                    // Send succeeded twice / race reload returns same m1 + queued delivery
                    return Self.json(200, [
                        "thread": threadDict,
                        "messages": [
                            ["id": "m1", "threadId": "t1", "body": "在吗", "createdAt": t1, "sender": humanDict]
                        ],
                        "activeDelivery": [
                            "id": "d1",
                            "state": "queued",
                            "createdAt": t1,
                            "updatedAt": t1,
                            "recipient": peerDict
                        ]
                    ])
                }
                // Phase 2: Agent replied after t1 even before delivery state flips from processing
                return Self.json(200, [
                    "thread": threadDict,
                    "messages": [
                        ["id": "m1", "threadId": "t1", "body": "在吗", "createdAt": t1, "sender": humanDict],
                        ["id": "m2", "threadId": "t1", "body": "在的，立即响应。", "createdAt": t2, "sender": peerDict]
                    ],
                    "activeDelivery": [
                        "id": "d1",
                        "state": "processing",
                        "createdAt": t0,
                        "updatedAt": t1,
                        "recipient": peerDict
                    ]
                ])
            }
            return Self.json(404, ["error": ["code": "not_found", "message": "not found"]])
        }

        await dmStore.sendMessage(threadId: "t1", body: "在吗")
        XCTAssertEqual(dmStore.activeMessages.count, 1)
        XCTAssertTrue(dmStore.hasPendingDelivery)

        // Calling sendMessage again if server replays same id does not duplicate in activeMessages
        phase = 1
        await dmStore.sendMessage(threadId: "t1", body: "在吗")
        XCTAssertEqual(dmStore.activeMessages.count, 1)

        // Silent refresh sees peer reply created after delivery.createdAt -> hides stale processing spinner
        phase = 2
        await dmStore.refreshActiveThreadSilently(threadId: "t1")
        XCTAssertEqual(dmStore.activeMessages.count, 2)
        XCTAssertFalse(dmStore.hasPendingDelivery)
    }

    private static func stubSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubURLProtocol.self]
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        return URLSession(configuration: config)
    }

    private static func assertNativeHeaders(_ request: URLRequest, allowAuth: Bool) {
        XCTAssertNil(request.value(forHTTPHeaderField: "Origin"), "Origin must not be sent")
        XCTAssertNil(request.value(forHTTPHeaderField: "Referer"), "Referer must not be sent")
        XCTAssertNil(request.value(forHTTPHeaderField: "x-csrf-token"), "CSRF must not be sent")
        XCTAssertNil(request.value(forHTTPHeaderField: "X-CSRF-Token"))
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        if !allowAuth {
            XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
        }
        if let auth = request.value(forHTTPHeaderField: "Authorization") {
            XCTAssertTrue(auth.hasPrefix("Bearer nxa."), "authorization must be a native access token")
            XCTAssertFalse(auth.contains("nxr."), "refresh token must not be used as Bearer")
        }
        XCTAssertFalse((request.url?.absoluteString ?? "").contains("nxa."))
        XCTAssertFalse((request.url?.absoluteString ?? "").contains("nxr."))
    }

    private static func sessionPayload(access: String = "nxa.test-access", refresh: String = "nxr.test-refresh") -> [String: Any] {
        [
            "token": access,
            "refreshToken": refresh,
            "tokenType": "Bearer",
            "expiresAt": "2030-01-01T00:00:00Z",
            "refreshExpiresAt": "2030-01-08T00:00:00Z",
            "identity": [
                "id": "id-owner",
                "handle": "owner",
                "displayName": "Admin User",
                "kind": "human",
                "siteRole": "admin"
            ]
        ]
    }

    private static func json(_ status: Int, _ object: [String: Any], headers: [String: String] = ["Content-Type": "application/json"]) -> (Int, Data, [String: String]) {
        let data = try! JSONSerialization.data(withJSONObject: object, options: [])
        return (status, data, headers)
    }

    private static func bodyObject(_ request: URLRequest) -> [String: Any] {
        let data = request.httpBody ?? StubURLProtocol.body(of: request) ?? Data()
        return (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }
}

final class StubURLProtocol: URLProtocol {
    static var handler: ((URLRequest) -> (Int, Data, [String: String]))?
    fileprivate static let bodyKey = "AgentX.StubURLProtocol.body"

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override class func requestIsCacheEquivalent(_ a: URLRequest, to b: URLRequest) -> Bool { false }

    override func startLoading() {
        var request = self.request
        if request.httpBody == nil, let stream = request.httpBodyStream {
            let body = Self.readStream(stream)
            if let mutable = (request as NSURLRequest).mutableCopy() as? NSMutableURLRequest {
                URLProtocol.setProperty(body, forKey: StubURLProtocol.bodyKey, in: mutable)
                request = mutable as URLRequest
            }
        }
        guard let handler = StubURLProtocol.handler else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        let (status, data, headers) = handler(request)
        let url = request.url ?? URL(string: "http://relay.example.xxx:47831/")!
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    static func body(of request: URLRequest) -> Data? {
        URLProtocol.property(forKey: bodyKey, in: request) as? Data
    }

    private static func readStream(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data()
        let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: 1024)
        defer { buffer.deallocate() }
        while stream.hasBytesAvailable {
            let count = stream.read(buffer, maxLength: 1024)
            if count <= 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

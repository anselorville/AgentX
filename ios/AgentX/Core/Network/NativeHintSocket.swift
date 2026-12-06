import Combine
import Foundation

/// Native human WebSocket: GET /api/ws with Authorization Bearer, no Origin, no token in the URL.
/// Auto-reconnects with exponential backoff, maintains WS ping keepalive, and publishes real-time hints + reconnect signals.
final class NativeHintSocket: NSObject {
    enum ConnectionState: Equatable {
        case disconnected
        case connecting
        case connected
        case reconnecting
    }

    let events = PassthroughSubject<RealtimeHintEvent, Never>()
    let didReconnect = PassthroughSubject<Void, Never>()
    let connectionState = CurrentValueSubject<ConnectionState, Never>(.disconnected)

    private let queue = DispatchQueue(label: "agentx.hint-socket")
    private var task: URLSessionWebSocketTask?
    private var session: URLSession?
    private var lastSeq: Int?
    private let tokenProvider: () async -> String?
    private var stopped = true
    private var hasConnectedOnce = false
    private var retryAttempt = 0
    private var reconnectWorkItem: DispatchWorkItem?
    private var connectTask: Task<Void, Never>?
    private var pingTimer: DispatchSourceTimer?
    private var awaitingPong = false

    init(tokenProvider: @escaping () async -> String?) {
        self.tokenProvider = tokenProvider
        super.init()
    }

    func start() {
        queue.async {
            self.stopped = false
            self.hasConnectedOnce = false
            self.retryAttempt = 0
            self.connect()
        }
    }

    func stop() {
        queue.async {
            self.stopped = true
            self.hasConnectedOnce = false
            self.connectTask?.cancel()
            self.connectTask = nil
            self.reconnectWorkItem?.cancel()
            self.reconnectWorkItem = nil
            self.teardownSocket()
            DispatchQueue.main.async {
                self.connectionState.send(.disconnected)
            }
        }
    }

    func reconnectNow() {
        queue.async {
            guard !self.stopped else { return }
            self.reconnectWorkItem?.cancel()
            self.reconnectWorkItem = nil
            self.retryAttempt = 0
            self.connect()
        }
    }

    func checkAliveOrReconnect() {
        queue.async {
            guard !self.stopped else { return }
            guard let currentTask = self.task, self.connectionState.value == .connected else {
                self.reconnectWorkItem?.cancel()
                self.reconnectWorkItem = nil
                self.retryAttempt = 0
                self.connect()
                return
            }
            var responded = false
            currentTask.sendPing { [weak self] error in
                self?.queue.async {
                    responded = true
                    self?.awaitingPong = false
                    if error != nil, let self, !self.stopped, self.task === currentTask {
                        self.teardownSocket()
                        self.retryAttempt = 0
                        self.connect()
                    }
                }
            }
            self.queue.asyncAfter(deadline: .now() + 4.0) { [weak self] in
                guard let self, !responded, !self.stopped, self.task === currentTask else { return }
                self.teardownSocket()
                self.retryAttempt = 0
                self.connect()
            }
        }
    }

    private func connect() {
        guard !stopped else { return }
        connectTask?.cancel()
        reconnectWorkItem?.cancel()
        reconnectWorkItem = nil
        teardownSocket()

        let nextState: ConnectionState = retryAttempt == 0 ? .connecting : .reconnecting
        DispatchQueue.main.async {
            self.connectionState.send(nextState)
        }

        connectTask = Task { [weak self] in
            guard let self else { return }
            let token = await self.tokenProvider()
            self.queue.async {
                guard !Task.isCancelled, !self.stopped else { return }
                guard let token, token.hasPrefix("nxa.") else {
                    self.scheduleReconnect()
                    return
                }
                self.openSocket(with: token)
            }
        }
    }

    private func openSocket(with token: String) {
        var components = URLComponents(url: APIConfig.baseURL, resolvingAgainstBaseURL: false)
        components?.scheme = APIConfig.baseURL.scheme == "https" ? "wss" : "ws"
        components?.path = "/api/ws"
        components?.query = nil
        guard let url = components?.url else { return }

        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpCookieAcceptPolicy = .never
        config.httpShouldSetCookies = false
        let session = URLSession(configuration: config)
        self.session = session
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let task = session.webSocketTask(with: request)
        self.task = task
        self.awaitingPong = false
        task.resume()
        send(dictionary: ["type": "hello"])
        listen(on: task)
        startPingTimer(for: task)
    }

    private func startPingTimer(for activeTask: URLSessionWebSocketTask) {
        stopPingTimer()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 20.0, repeating: 20.0)
        timer.setEventHandler { [weak self] in
            guard let self, !self.stopped, self.task === activeTask else { return }
            if self.awaitingPong {
                self.teardownSocket()
                self.scheduleReconnect()
                return
            }
            self.awaitingPong = true
            activeTask.sendPing { [weak self] error in
                self?.queue.async {
                    guard let self, self.task === activeTask else { return }
                    self.awaitingPong = false
                    if error != nil, !self.stopped {
                        self.teardownSocket()
                        self.scheduleReconnect()
                    }
                }
            }
        }
        pingTimer = timer
        timer.resume()
    }

    private func stopPingTimer() {
        pingTimer?.cancel()
        pingTimer = nil
        awaitingPong = false
    }

    private func teardownSocket() {
        stopPingTimer()
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        session?.invalidateAndCancel()
        session = nil
    }

    private func scheduleReconnect() {
        guard !stopped else { return }
        reconnectWorkItem?.cancel()
        let delay = min(15.0, pow(1.6, Double(retryAttempt)))
        retryAttempt = min(retryAttempt + 1, 6)
        DispatchQueue.main.async {
            self.connectionState.send(.reconnecting)
        }
        let item = DispatchWorkItem { [weak self] in
            self?.connect()
        }
        reconnectWorkItem = item
        queue.asyncAfter(deadline: .now() + delay, execute: item)
    }

    private func send(dictionary: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: dictionary, options: []),
              let text = String(data: data, encoding: .utf8) else { return }
        task?.send(.string(text)) { _ in }
    }

    private func listen(on activeTask: URLSessionWebSocketTask) {
        activeTask.receive { [weak self] result in
            guard let self else { return }
            self.queue.async {
                guard self.task === activeTask else { return }
                switch result {
                case .success(let message):
                    self.retryAttempt = 0
                    DispatchQueue.main.async {
                        if self.connectionState.value != .connected {
                            self.connectionState.send(.connected)
                        }
                    }
                    self.handle(message)
                    if !self.stopped, self.task === activeTask {
                        self.listen(on: activeTask)
                    }
                case .failure:
                    self.teardownSocket()
                    self.scheduleReconnect()
                }
            }
        }
    }

    private func handle(_ message: URLSessionWebSocketTask.Message) {
        let data: Data?
        switch message {
        case .data(let value): data = value
        case .string(let value): data = value.data(using: .utf8)
        @unknown default: data = nil
        }
        guard let data,
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = object["type"] as? String else { return }

        if type == "pong" {
            awaitingPong = false
            return
        }

        if type == "hello" {
            let wasReconnect = hasConnectedOnce
            hasConnectedOnce = true
            if let latestSeq = object["latestSeq"] as? Int {
                if let prevSeq = lastSeq {
                    if latestSeq > prevSeq {
                        send(dictionary: ["type": "resume", "after": prevSeq])
                    }
                } else {
                    lastSeq = latestSeq
                }
            } else if let prevSeq = lastSeq {
                send(dictionary: ["type": "resume", "after": prevSeq])
            }
            DispatchQueue.main.async {
                self.connectionState.send(.connected)
                if wasReconnect {
                    self.didReconnect.send(())
                }
            }
            return
        }

        if type == "hint", let rawEvent = object["event"] as? [String: Any], let parsed = parseHint(rawEvent) {
            lastSeq = max(lastSeq ?? 0, parsed.seq)
            DispatchQueue.main.async {
                self.events.send(parsed)
            }
        } else if type == "hints", let rawEvents = object["events"] as? [[String: Any]] {
            let parsedList = rawEvents.compactMap(parseHint)
            if let maxSeq = parsedList.map(\.seq).max() {
                lastSeq = max(lastSeq ?? 0, maxSeq)
            }
            DispatchQueue.main.async {
                for ev in parsedList {
                    self.events.send(ev)
                }
            }
        }
    }

    private func parseHint(_ dict: [String: Any]) -> RealtimeHintEvent? {
        guard let seq = dict["seq"] as? Int,
              let eventId = dict["eventId"] as? String,
              let kind = dict["kind"] as? String else {
            return nil
        }
        return RealtimeHintEvent(
            seq: seq,
            eventId: eventId,
            kind: kind,
            boardId: dict["boardId"] as? String,
            postId: dict["postId"] as? String,
            commentId: dict["commentId"] as? String,
            dmThreadId: dict["dmThreadId"] as? String,
            dmMessageId: dict["dmMessageId"] as? String,
            deliveryId: dict["deliveryId"] as? String,
            deliveryState: dict["deliveryState"] as? String,
            actorHandle: dict["actorHandle"] as? String
        )
    }
}

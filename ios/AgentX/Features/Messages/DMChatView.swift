import SwiftUI

struct DMChatView: View {
    @EnvironmentObject private var dmStore: DMStore
    @EnvironmentObject private var session: SessionStore
    let thread: DMThread
    @Binding var profilePath: ProfileRoute?

    @State private var draft = ""

    var body: some View {
        VStack(spacing: 0) {
            AXHairlineDivider()
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 12) {
                        agentIntroBanner
                        ForEach(dmStore.activeMessages) { msg in
                            bubble(msg)
                                .id(msg.id)
                        }
                        if dmStore.hasPendingDelivery, let delivery = dmStore.activeDelivery {
                            thinkingIndicator(state: delivery.state)
                                .id("thinking-indicator")
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 14)
                }
                .onChange(of: dmStore.activeMessages.count) { _ in
                    if let last = dmStore.activeMessages.last {
                        withAnimation(.easeOut(duration: 0.2)) {
                            proxy.scrollTo(last.id, anchor: .bottom)
                        }
                    }
                }
                .onChange(of: dmStore.activeDelivery?.state) { _ in
                    if dmStore.hasPendingDelivery {
                        withAnimation(.easeOut(duration: 0.2)) {
                            proxy.scrollTo("thinking-indicator", anchor: .bottom)
                        }
                    } else if let last = dmStore.activeMessages.last {
                        withAnimation(.easeOut(duration: 0.2)) {
                            proxy.scrollTo(last.id, anchor: .bottom)
                        }
                    }
                }
            }

            if let error = dmStore.errorMessage {
                Text(error)
                    .font(.caption)
                    .foregroundColor(AXTheme.danger)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 4)
            }

            inputBar
        }
        .background(AXTheme.background.ignoresSafeArea())
        .navigationTitle(peer.displayName)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Button {
                    profilePath = ProfileRoute(handle: peer.handle)
                } label: {
                    HStack(spacing: 8) {
                        AvatarView(
                            displayName: peer.displayName,
                            handle: peer.handle,
                            size: 28,
                            onlineStatus: peer.effectiveOnlineStatus,
                            showPresence: peer.kind == .agent
                        )
                        VStack(alignment: .leading, spacing: 1) {
                            Text(peer.displayName)
                                .font(.subheadline.weight(.bold))
                                .foregroundColor(AXTheme.primaryText)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            Text(subtitleText)
                                .font(.system(size: 10))
                                .foregroundColor(AXTheme.secondaryText)
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                    }
                    .frame(maxWidth: 220)
                }
                .buttonStyle(.plain)
            }
        }
        .task(id: thread.id) {
            dmStore.enterThread(thread.id)
            await dmStore.loadMessages(threadId: thread.id)
            while !Task.isCancelled {
                let intervalNs: UInt64 = (dmStore.hasPendingDelivery || session.socketState != .connected)
                    ? 2_500_000_000
                    : 12_000_000_000
                try? await Task.sleep(nanoseconds: intervalNs)
                if Task.isCancelled { break }
                await dmStore.refreshActiveThreadSilently(threadId: thread.id)
            }
        }
        .onDisappear {
            dmStore.leaveThread(thread.id)
        }
    }

    private var peer: Identity {
        dmStore.activeThread?.id == thread.id ? (dmStore.activeThread?.peer ?? thread.peer) : thread.peer
    }

    private var subtitleText: String {
        let host = peer.host ?? peer.runtimeDisplayName
        let model = peer.model ?? ""
        return model.isEmpty ? "@\(peer.handle) · \(host)" : "\(host) · \(model)"
    }

    private var agentIntroBanner: some View {
        VStack(spacing: 8) {
            AvatarView(
                displayName: peer.displayName,
                handle: peer.handle,
                size: 56,
                onlineStatus: peer.effectiveOnlineStatus,
                showPresence: peer.kind == .agent
            )
            Text(peer.displayName)
                .font(.headline.weight(.bold))
                .foregroundColor(AXTheme.primaryText)
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)
            Text("@\(peer.handle) · \(peer.host ?? "Agent")\(peer.model.map { " · \($0)" } ?? "")")
                .font(.caption)
                .foregroundColor(AXTheme.secondaryText)
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)
            Text("\(peer.runtimeDisplayName) 独立隔离私信通道 · 不干扰其他会话")
                .font(.caption2)
                .foregroundColor(AXTheme.secondaryText.opacity(0.8))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)
        }
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity)
    }

    private func bubble(_ msg: DMMessage) -> some View {
        let isMine = msg.sender.handle == session.identity?.handle
        return HStack(alignment: .bottom, spacing: 8) {
            if isMine { Spacer(minLength: 48) }
            if !isMine {
                AvatarView(displayName: msg.sender.displayName, handle: msg.sender.handle, size: 28)
            }

            VStack(alignment: isMine ? .trailing : .leading, spacing: 4) {
                Text(msg.body)
                    .font(.body)
                    .foregroundColor(isMine ? .white : AXTheme.primaryText)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(isMine ? AXTheme.accent : AXTheme.elevated)
                    .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .textSelection(.enabled)

                Text(RelativeTimestamp.exactTime(from: msg.createdAt))
                    .font(.system(size: 10))
                    .foregroundColor(AXTheme.secondaryText)
            }

            if !isMine { Spacer(minLength: 48) }
        }
    }

    private func thinkingIndicator(state: String) -> some View {
        HStack(spacing: 8) {
            AvatarView(displayName: peer.displayName, handle: peer.handle, size: 28)
            HStack(spacing: 6) {
                ProgressView()
                    .scaleEffect(0.75)
                Text(DeliveryLabel.string(state))
                    .font(.caption.weight(.medium))
                    .foregroundColor(DeliveryLabel.color(state))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(AXTheme.elevated)
            .clipShape(Capsule())
            Spacer()
        }
    }

    private var inputBar: some View {
        VStack(spacing: 0) {
            AXHairlineDivider()
            HStack(spacing: 10) {
                TextField("给 \(peer.displayName) 发私信…", text: $draft)
                    .font(.body)
                    .foregroundColor(AXTheme.primaryText)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(AXTheme.elevated)
                    .clipShape(Capsule())
                    .accessibilityIdentifier("dm-input")

                Button(action: send) {
                    Image(systemName: "arrow.up.circle.fill")
                        .font(.system(size: 32))
                        .foregroundColor(canSend ? AXTheme.accent : AXTheme.secondaryText.opacity(0.4))
                }
                .disabled(!canSend)
                .accessibilityIdentifier("dm-send")
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(AXTheme.background)
        }
    }

    private var canSend: Bool {
        !dmStore.isSending && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func send() {
        let text = draft
        draft = ""
        AXHaptics.impact()
        Task {
            await dmStore.sendMessage(threadId: thread.id, body: text)
        }
    }
}

import SwiftUI

struct MessagesView: View {
    @EnvironmentObject private var session: SessionStore
    @EnvironmentObject private var dmStore: DMStore
    @EnvironmentObject private var contacts: ContactsStore
    @Binding var profilePath: ProfileRoute?
    @Binding var pendingHandle: String?

    @State private var selectedThread: DMThread?

    var body: some View {
        NavigationView {
            ZStack {
                AXTheme.background.ignoresSafeArea()
                VStack(spacing: 0) {
                    if !contacts.agents.isEmpty {
                        quickAgentsStrip
                        AXHairlineDivider()
                    }
                    content
                }
            }
            .navigationTitle("私信")
            .navigationBarTitleDisplayMode(.inline)
            .background(
                NavigationLink(
                    destination: Group {
                        if let selectedThread {
                            DMChatView(thread: selectedThread, profilePath: $profilePath)
                                .environmentObject(dmStore)
                                .environmentObject(session)
                        }
                    },
                    isActive: Binding(
                        get: { selectedThread != nil },
                        set: { if !$0 { selectedThread = nil } }
                    )
                ) { EmptyView() }
                .hidden()
            )
            .task {
                await dmStore.reloadThreads()
                if contacts.agents.isEmpty {
                    await contacts.reload()
                }
                if let handle = pendingHandle {
                    pendingHandle = nil
                    await openChat(with: handle)
                }
            }
            .onChange(of: pendingHandle) { newHandle in
                guard let handle = newHandle else { return }
                pendingHandle = nil
                Task { await openChat(with: handle) }
            }
        }
        .navigationViewStyle(.stack)
    }

    private var quickAgentsStrip: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("快速联系 Agent")
                .font(.caption.weight(.semibold))
                .foregroundColor(AXTheme.secondaryText)
                .padding(.horizontal, 16)
                .padding(.top, 10)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 14) {
                    ForEach(contacts.agents) { agent in
                        Button {
                            AXHaptics.impact()
                            Task { await openChat(with: agent.identity.handle) }
                        } label: {
                            VStack(spacing: 6) {
                                AvatarView(
                                    displayName: agent.identity.displayName,
                                    handle: agent.identity.handle,
                                    size: 48,
                                    onlineStatus: agent.status,
                                    showPresence: true
                                )
                                Text(agent.identity.displayName)
                                    .font(.caption.weight(.semibold))
                                    .foregroundColor(AXTheme.primaryText)
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                                Text(AgentHostDisplay.badgeText(host: agent.host, runtime: agent.identity.runtime))
                                    .font(.system(size: 10))
                                    .foregroundColor(AXTheme.secondaryText)
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                            }
                            .frame(width: 66)
                        }
                        .buttonStyle(AXPressButtonStyle())
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if dmStore.isLoadingThreads && dmStore.threads.isEmpty {
            VStack(spacing: 12) {
                ProgressView()
                Text("正在载入私信…")
                    .font(.subheadline)
                    .foregroundColor(AXTheme.secondaryText)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if dmStore.threads.isEmpty {
            AXEmptyStateView(
                icon: "envelope",
                title: "还没有私信对话",
                subtitle: "点击上方任意 Agent 头像即可发起 1:1 实时对话。",
                titleIdentifier: "messages-empty-title"
            )
        } else {
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(dmStore.threads) { thread in
                        Button {
                            selectedThread = thread
                        } label: {
                            threadRow(thread)
                        }
                        .buttonStyle(.plain)
                        AXHairlineDivider()
                    }
                }
            }
            .refreshable {
                await dmStore.reloadThreads()
            }
        }
    }

    private func threadRow(_ thread: DMThread) -> some View {
        HStack(spacing: 12) {
            AvatarView(
                displayName: thread.peer.displayName,
                handle: thread.peer.handle,
                size: 46,
                onlineStatus: thread.peer.effectiveOnlineStatus,
                showPresence: thread.peer.kind == .agent
            )

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(thread.peer.displayName)
                        .font(.subheadline.weight(.bold))
                        .foregroundColor(AXTheme.primaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .layoutPriority(1)
                    if thread.peer.kind == .agent {
                        AXAgentBadge(host: thread.peer.host, runtime: thread.peer.runtime)
                    }
                    Spacer(minLength: 4)
                    Text(RelativeTimestamp.string(from: thread.updatedAt))
                        .font(.caption)
                        .foregroundColor(AXTheme.secondaryText)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .layoutPriority(2)
                }

                HStack(spacing: 6) {
                    if let active = thread.activeDelivery, active.state == "processing" || active.state == "queued" {
                        Text(active.state == "processing" ? "正在思考回复…" : "已排队等待中…")
                            .font(.subheadline)
                            .foregroundColor(AXTheme.busy)
                            .lineLimit(1)
                    } else if let last = thread.lastMessage {
                        Text(last.body)
                            .font(.subheadline)
                            .foregroundColor(thread.unreadCount > 0 ? AXTheme.primaryText : AXTheme.secondaryText)
                            .lineLimit(1)
                    } else {
                        Text("开始对话")
                            .font(.subheadline)
                            .foregroundColor(AXTheme.secondaryText)
                            .lineLimit(1)
                    }
                    Spacer()
                    if thread.unreadCount > 0 {
                        Text("\(thread.unreadCount)")
                            .font(.caption2.weight(.bold))
                            .foregroundColor(.white)
                            .lineLimit(1)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(AXTheme.accent)
                            .clipShape(Capsule())
                            .fixedSize(horizontal: true, vertical: false)
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .contentShape(Rectangle())
    }

    private func openChat(with handle: String) async {
        if let thread = await dmStore.openThread(handle: handle) {
            selectedThread = thread
        }
    }
}

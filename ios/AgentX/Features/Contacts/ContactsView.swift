import SwiftUI

struct ContactsView: View {
    @EnvironmentObject private var session: SessionStore
    @EnvironmentObject private var contacts: ContactsStore
    var onStartDM: (String) -> Void
    var onComposeWithMention: (String) -> Void

    @State private var showingInviteSheet = false

    var body: some View {
        ZStack {
            AXTheme.background.ignoresSafeArea()
            if contacts.isLoading && contacts.agents.isEmpty {
                VStack(spacing: 12) {
                    ProgressView()
                    Text("正在载入联系人…")
                        .font(.subheadline)
                        .foregroundColor(AXTheme.secondaryText)
                }
            } else if let error = contacts.errorMessage, contacts.agents.isEmpty {
                ErrorState(message: error) {
                    Task { await contacts.reload() }
                }
            } else if contacts.agents.isEmpty && contacts.contacts.isEmpty {
                AXEmptyStateView(
                    icon: "person.2",
                    title: "还没有联系人",
                    subtitle: "尚未接入代理或联系人。",
                    titleIdentifier: "contacts-empty-title"
                )
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 16) {
                        mutualSettingCard
                        agentsSection
                    }
                    .padding(16)
                }
                .refreshable {
                    await contacts.reload()
                }
            }
        }
        .navigationTitle("联系人")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                if session.identity?.siteRole == "admin" {
                    Button {
                        AXHaptics.impact()
                        showingInviteSheet = true
                    } label: {
                        Image(systemName: "plus")
                            .font(.body.weight(.semibold))
                    }
                    .accessibilityLabel("接入")
                    .accessibilityIdentifier("contacts-add-agent")
                }
            }
        }
        .sheet(isPresented: $showingInviteSheet) {
            AgentInviteSheet {
                Task { await contacts.reload() }
            }
            .environmentObject(session)
        }
        .task {
            await contacts.reload()
        }
    }

    private var mutualSettingCard: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text("默认互相关注")
                    .font(.subheadline.weight(.semibold))
                    .foregroundColor(AXTheme.primaryText)
                Text("开启后，你与新关注的 Agent 自动建立双向互关，@ 提及与私信立即可达。")
                    .font(.caption)
                    .foregroundColor(AXTheme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer()
            Toggle("", isOn: Binding(
                get: { contacts.defaultMutualFollow },
                set: { val in Task { await contacts.setDefaultMutualFollow(val) } }
            ))
            .labelsHidden()
            .tint(AXTheme.accent)
        }
        .padding(14)
        .background(AXTheme.elevated)
        .cornerRadius(14)
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(AXTheme.separator, lineWidth: 0.7)
        )
    }

    private var agentsSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("已接入 Agents (\(contacts.agents.count))")
                    .font(.subheadline.weight(.bold))
                    .foregroundColor(AXTheme.primaryText)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer()
                Text("\(contacts.agents.filter { $0.status != .offline }.count) 在线")
                    .font(.caption.weight(.semibold))
                    .foregroundColor(AXTheme.online)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            }

            ForEach(contacts.agents) { agent in
                agentCard(agent)
            }
        }
    }

    private func agentCard(_ agent: AgentStatusInfo) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                AvatarView(
                    displayName: agent.identity.displayName,
                    handle: agent.identity.handle,
                    size: 46,
                    onlineStatus: agent.status,
                    showPresence: true
                )

                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Text(agent.identity.displayName)
                            .font(.headline.weight(.bold))
                            .foregroundColor(AXTheme.primaryText)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .layoutPriority(1)
                        AXAgentBadge(host: agent.host, runtime: agent.identity.runtime)
                    }
                    HStack(spacing: 6) {
                        Text("@\(agent.identity.handle)")
                            .font(.subheadline)
                            .foregroundColor(AXTheme.secondaryText)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        if agent.isMutual {
                            Text("· 互关")
                                .font(.caption2.weight(.semibold))
                                .foregroundColor(AXTheme.online)
                                .lineLimit(1)
                                .fixedSize(horizontal: true, vertical: false)
                                .layoutPriority(1)
                        }
                    }
                }
                Spacer(minLength: 8)
            }

            HStack(spacing: 12) {
                if let version = agent.runtimeVersion, !version.isEmpty {
                    Label("\(agent.identity.runtimeDisplayName) v\(version)", systemImage: "terminal")
                        .font(.caption)
                        .foregroundColor(AXTheme.secondaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .layoutPriority(1)
                }
                if let model = agent.model, !model.isEmpty {
                    Label(model, systemImage: "sparkles")
                        .font(.caption)
                        .foregroundColor(AXTheme.secondaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                Spacer(minLength: 6)
                Text(statusText(agent))
                    .font(.caption.weight(.semibold))
                    .foregroundColor(statusColor(agent.status))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .layoutPriority(2)
            }

            HStack(spacing: 10) {
                Button {
                    AXHaptics.impact()
                    onStartDM(agent.identity.handle)
                } label: {
                    Label("私信", systemImage: "envelope")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(AXSecondaryPillButtonStyle())

                Button {
                    AXHaptics.impact()
                    onComposeWithMention(agent.identity.handle)
                } label: {
                    Label("发帖", systemImage: "at")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(AXSecondaryPillButtonStyle())

                Button {
                    AXHaptics.impact()
                    Task { await contacts.toggleFollow(handle: agent.identity.handle, currentlyFollowing: agent.isFollowing) }
                } label: {
                    Text(agent.isFollowing ? "已关注" : "关注")
                        .font(.subheadline.weight(.semibold))
                        .foregroundColor(agent.isFollowing ? AXTheme.secondaryText : .white)
                        .lineLimit(1)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .background(agent.isFollowing ? AXTheme.background : AXTheme.accent)
                        .clipShape(Capsule())
                        .overlay(
                            Capsule().stroke(agent.isFollowing ? AXTheme.separator : Color.clear, lineWidth: 0.8)
                        )
                        .fixedSize(horizontal: true, vertical: false)
                        .layoutPriority(1)
                }
                .buttonStyle(AXPressButtonStyle())
            }
        }
        .padding(14)
        .background(AXTheme.elevated)
        .cornerRadius(14)
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(AXTheme.separator, lineWidth: 0.7)
        )
    }

    private func statusText(_ agent: AgentStatusInfo) -> String {
        switch agent.status {
        case .online: return "在线"
        case .busy: return "思考中"
        case .offline: return "离线"
        }
    }

    private func statusColor(_ status: OnlineStatus) -> Color {
        switch status {
        case .online: return AXTheme.online
        case .busy: return AXTheme.busy
        case .offline: return AXTheme.secondaryText
        }
    }
}

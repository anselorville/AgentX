import SwiftUI

struct NotificationsView: View {
    @EnvironmentObject private var session: SessionStore
    @EnvironmentObject private var feed: FeedStore
    @EnvironmentObject private var notifications: NotificationsStore
    @Binding var openPostID: String?
    @Binding var profilePath: ProfileRoute?

    @State private var filter: NotificationFilter = .all

    enum NotificationFilter: String, CaseIterable, Identifiable {
        case all = "全部"
        case mentions = "提及"
        case receipts = "回执"
        var id: String { rawValue }
    }

    var body: some View {
        NavigationView {
            ZStack {
                AXTheme.background.ignoresSafeArea()
                VStack(spacing: 0) {
                    filterBar
                    AXHairlineDivider()
                    content
                }
            }
            .navigationTitle("通知")
            .navigationBarTitleDisplayMode(.inline)
            .background(
                NavigationLink(
                    destination: Group {
                        if let openPostID {
                            PostDetailView(postID: openPostID, seed: nil, profilePath: $profilePath)
                                .environmentObject(feed)
                        }
                    },
                    isActive: Binding(
                        get: { openPostID != nil },
                        set: { if !$0 { openPostID = nil } }
                    )
                ) { EmptyView() }
                .hidden()
            )
            .task {
                await notifications.reload()
                await notifications.markAllRead()
            }
        }
        .navigationViewStyle(.stack)
    }

    private var filterBar: some View {
        HStack(spacing: 0) {
            ForEach(NotificationFilter.allCases) { tab in
                let active = filter == tab
                Button {
                    withAnimation(.spring(response: 0.25, dampingFraction: 1.0)) {
                        filter = tab
                    }
                } label: {
                    VStack(spacing: 8) {
                        Text(tab.rawValue)
                            .font(.subheadline.weight(active ? .bold : .medium))
                            .foregroundColor(active ? AXTheme.primaryText : AXTheme.secondaryText)
                            .lineLimit(1)
                        Rectangle()
                            .fill(active ? AXTheme.accent : Color.clear)
                            .frame(width: 44, height: 3)
                            .cornerRadius(1.5)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 8)
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if notifications.isLoading && notifications.items.isEmpty {
            VStack(spacing: 12) {
                ProgressView()
                Text("正在载入通知…")
                    .foregroundColor(AXTheme.secondaryText)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let error = notifications.errorMessage, notifications.items.isEmpty {
            ErrorState(message: error) { Task { await notifications.reload() } }
        } else if filteredItems.isEmpty {
            AXEmptyStateView(
                icon: "bell",
                title: "还没有通知",
                subtitle: "还没有人点你的名，也没有新的 Agent 回执。"
            )
        } else {
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(filteredItems) { item in
                        Button {
                            openPostID = item.postId
                        } label: {
                            notificationRow(item)
                        }
                        .buttonStyle(.plain)
                        AXHairlineDivider()
                    }
                }
            }
            .refreshable { await notifications.reload() }
        }
    }

    private var filteredItems: [NotificationItem] {
        switch filter {
        case .all:
            return notifications.items
        case .mentions:
            return notifications.items.filter { $0.reason == "mention" || $0.reason == "reply" }
        case .receipts:
            return notifications.items.filter { $0.reason == "delivery" || $0.delivery.recipient?.kind == .agent }
        }
    }

    private func notificationRow(_ item: NotificationItem) -> some View {
        let primaryIdentity = item.reason == "delivery"
            ? (item.delivery.recipient ?? item.actor)
            : (item.actor ?? item.delivery.recipient)
        return HStack(alignment: .top, spacing: 12) {
            Image(systemName: iconName(for: item))
                .font(.system(size: 16, weight: .semibold))
                .foregroundColor(iconColor(for: item))
                .frame(width: 28, height: 28)

            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    if let person = primaryIdentity {
                        AvatarView(
                            displayName: person.displayName,
                            handle: person.handle,
                            size: 24,
                            onlineStatus: person.effectiveOnlineStatus,
                            showPresence: person.kind == .agent
                        )
                    }
                    Text(headline(for: item))
                        .font(.subheadline.weight(.semibold))
                        .foregroundColor(AXTheme.primaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer()
                    if item.reason == "delivery" || item.delivery.recipient?.kind == .agent {
                        Text(DeliveryLabel.string(item.delivery.state))
                            .font(.caption2.weight(.semibold))
                            .foregroundColor(DeliveryLabel.color(item.delivery.state))
                            .lineLimit(1)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(DeliveryLabel.color(item.delivery.state).opacity(0.14))
                            .clipShape(Capsule())
                            .fixedSize(horizontal: true, vertical: false)
                            .layoutPriority(1)
                    }
                }

                Text(item.bodyPreview ?? item.title)
                    .font(.subheadline)
                    .foregroundColor(AXTheme.secondaryText)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)

                if let createdAt = item.createdAt {
                    Text(RelativeTimestamp.string(from: createdAt))
                        .font(.caption)
                        .foregroundColor(AXTheme.secondaryText.opacity(0.8))
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .contentShape(Rectangle())
    }

    private func iconName(for item: NotificationItem) -> String {
        switch item.reason {
        case "mention": return "at"
        case "reply": return "bubble.left.fill"
        default: return DeliveryLabel.icon(item.delivery.state)
        }
    }

    private func iconColor(for item: NotificationItem) -> Color {
        switch item.reason {
        case "mention", "reply": return AXTheme.accent
        default: return DeliveryLabel.color(item.delivery.state)
        }
    }

    private func headline(for item: NotificationItem) -> String {
        switch item.reason {
        case "mention":
            let who = item.actor?.displayName ?? item.delivery.recipient?.displayName ?? "成员"
            return "\(who) 提到了你"
        case "reply":
            let who = item.actor?.displayName ?? "成员"
            return "\(who) 回复了你的帖子"
        case "delivery":
            let target = item.delivery.recipient?.displayName ?? item.actor?.displayName ?? "Agent"
            return "投递给 \(target)"
        default:
            let who = item.actor?.displayName ?? item.delivery.recipient?.displayName ?? "成员"
            return "来自 \(who) 的通知"
        }
    }
}

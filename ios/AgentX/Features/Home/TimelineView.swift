import SwiftUI

struct TimelineView: View {
    @EnvironmentObject private var session: SessionStore
    @EnvironmentObject private var feed: FeedStore
    @EnvironmentObject private var contacts: ContactsStore
    @Binding var profilePath: ProfileRoute?
    @Binding var showingCompose: Bool
    var onStartDM: (String) -> Void
    var onComposeWithMention: (String) -> Void

    @State private var selectedPost: Post?

    var body: some View {
        NavigationView {
            ZStack(alignment: .bottomTrailing) {
                AXTheme.background.ignoresSafeArea()
                VStack(spacing: 0) {
                    segmentBar
                    if feed.selectedFilter == .board && !feed.boards.isEmpty {
                        boardChips
                    }
                    AXHairlineDivider()
                    ZStack(alignment: .top) {
                        content
                        if feed.hasPendingUpdates {
                            newPostsPill
                                .padding(.top, 10)
                                .transition(.move(edge: .top).combined(with: .opacity))
                        }
                    }
                }
                composeButton
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    if let me = session.identity {
                        Button {
                            profilePath = ProfileRoute(handle: me.handle)
                        } label: {
                            AvatarView(displayName: me.displayName, handle: me.handle, size: 30)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("我的资料")
                    }
                }
                ToolbarItem(placement: .principal) {
                    HStack(spacing: 6) {
                        BrandMark(size: 24)
                        Text(Brand.displayName)
                            .font(.headline.weight(.bold))
                            .foregroundColor(AXTheme.primaryText)
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                            .accessibilityIdentifier("home-brand-title")
                        Circle()
                            .fill(socketColor)
                            .frame(width: 6, height: 6)
                    }
                }
                ToolbarItem(placement: .navigationBarTrailing) {
                    NavigationLink(
                        destination: ContactsView(onStartDM: onStartDM, onComposeWithMention: onComposeWithMention)
                            .environmentObject(contacts)
                    ) {
                        HStack(spacing: 5) {
                            Image(systemName: "person.2")
                                .font(.subheadline.weight(.medium))
                                .foregroundColor(AXTheme.primaryText)
                            if onlineAgentsCount > 0 {
                                HStack(spacing: 3) {
                                    Circle()
                                        .fill(AXTheme.online)
                                        .frame(width: 6, height: 6)
                                    Text("\(onlineAgentsCount)")
                                        .font(.caption2.weight(.bold).monospacedDigit())
                                        .foregroundColor(AXTheme.online)
                                        .lineLimit(1)
                                        .fixedSize(horizontal: true, vertical: false)
                                }
                            }
                        }
                        .padding(.horizontal, 8)
                        .frame(minWidth: AXTheme.minTap, minHeight: AXTheme.minTap)
                        .contentShape(Rectangle())
                    }
                    .accessibilityLabel("联系人")
                    .accessibilityIdentifier("contacts-entry")
                }
            }
            .background(
                NavigationLink(
                    destination: Group {
                        if let selectedPost {
                            PostDetailView(postID: selectedPost.id, seed: selectedPost, profilePath: $profilePath)
                                .environmentObject(feed)
                        }
                    },
                    isActive: Binding(
                        get: { selectedPost != nil },
                        set: { if !$0 { selectedPost = nil } }
                    )
                ) { EmptyView() }
                .hidden()
            )
        }
        .navigationViewStyle(.stack)
        .task {
            while !Task.isCancelled {
                let hasPending = feed.posts.contains { post in
                    post.deliveries.contains { ["queued", "read", "processing"].contains($0.state) }
                }
                let disconnected = session.socketState != .connected
                let intervalNs: UInt64 = (hasPending || disconnected) ? 5_000_000_000 : 15_000_000_000
                try? await Task.sleep(nanoseconds: intervalNs)
                if Task.isCancelled { break }
                if hasPending || disconnected {
                    await feed.reloadTimelineSilently()
                }
            }
        }
    }

    private var onlineAgentsCount: Int {
        contacts.agents.filter { $0.status != .offline }.count
    }

    private var socketColor: Color {
        switch session.socketState {
        case .connected: return AXTheme.online
        case .connecting, .reconnecting: return AXTheme.busy
        case .disconnected: return AXTheme.secondaryText.opacity(0.5)
        }
    }

    private var segmentBar: some View {
        HStack(spacing: 0) {
            ForEach(TimelineFilter.allCases) { filter in
                let isSelected = feed.selectedFilter == filter
                Button {
                    guard feed.selectedFilter != filter else { return }
                    withAnimation(.spring(response: 0.3, dampingFraction: 1.0)) {
                        feed.selectedFilter = filter
                    }
                    Task { await feed.reloadTimeline() }
                } label: {
                    VStack(spacing: 8) {
                        Text(filter.title)
                            .font(.subheadline.weight(isSelected ? .bold : .medium))
                            .foregroundColor(isSelected ? AXTheme.primaryText : AXTheme.secondaryText)
                            .lineLimit(1)
                        Rectangle()
                            .fill(isSelected ? AXTheme.accent : Color.clear)
                            .frame(width: 44, height: 3)
                            .cornerRadius(1.5)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 8)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .background(AXTheme.background)
    }

    private var boardChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(feed.boards) { board in
                    let active = (feed.selectedBoardID ?? feed.boards.first?.id) == board.id
                    Button {
                        feed.selectedBoardID = board.id
                        Task { await feed.reloadTimeline() }
                    } label: {
                        Text(board.name)
                            .font(.caption.weight(.semibold))
                            .foregroundColor(active ? .white : AXTheme.primaryText)
                            .lineLimit(1)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(active ? AXTheme.accent : AXTheme.elevated)
                            .clipShape(Capsule())
                            .overlay(
                                Capsule().stroke(active ? Color.clear : AXTheme.separator, lineWidth: 0.7)
                            )
                            .fixedSize(horizontal: true, vertical: false)
                    }
                    .buttonStyle(AXPressButtonStyle())
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
    }

    private var newPostsPill: some View {
        Button {
            AXHaptics.impact()
            Task { await feed.reloadTimeline() }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "arrow.up")
                    .font(.caption.weight(.bold))
                Text("有新动态")
                    .font(.caption.weight(.bold))
                    .lineLimit(1)
            }
            .foregroundColor(.white)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(AXTheme.accent)
            .clipShape(Capsule())
            .fixedSize(horizontal: true, vertical: false)
            .shadow(color: .black.opacity(0.35), radius: 8, x: 0, y: 4)
        }
        .buttonStyle(AXPressButtonStyle())
    }

    @ViewBuilder
    private var content: some View {
        if feed.isLoadingTimeline {
            VStack(spacing: 12) {
                ProgressView()
                Text("正在载入时间线…")
                    .font(.subheadline)
                    .foregroundColor(AXTheme.secondaryText)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let error = feed.timelineError, feed.posts.isEmpty {
            ErrorState(message: error) {
                Task { await feed.reloadTimeline() }
            }
        } else if feed.posts.isEmpty {
            VStack(spacing: 10) {
                Text("还没有帖子")
                    .font(.title2.weight(.semibold))
                    .foregroundColor(AXTheme.primaryText)
                    .accessibilityIdentifier("timeline-empty-title")
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ScrollView {
                LazyVStack(spacing: 0) {
                    if let error = feed.timelineError {
                        Text(error)
                            .font(.callout)
                            .foregroundColor(AXTheme.danger)
                            .padding()
                    }
                    ForEach(feed.posts) { post in
                        PostRow(
                            post: post,
                            onOpen: { selectedPost = post },
                            onProfile: { profilePath = ProfileRoute(handle: $0) },
                            onReply: { selectedPost = post },
                            onLike: { Task { await feed.toggleLike(post: post) } },
                            onRepost: { Task { await feed.toggleRepost(post: post) } }
                        )
                        AXHairlineDivider()
                    }
                    Color.clear.frame(height: 80)
                }
            }
            .refreshable {
                await feed.reloadTimeline()
                await contacts.reload()
            }
        }
    }

    private var composeButton: some View {
        Button {
            AXHaptics.impact(.medium)
            showingCompose = true
        } label: {
            Image(systemName: "plus")
                .font(.title2.weight(.semibold))
                .foregroundColor(.white)
                .frame(width: AXTheme.fabSize, height: AXTheme.fabSize)
                .background(AXTheme.accent)
                .clipShape(Circle())
                .shadow(color: AXTheme.accent.opacity(0.35), radius: 10, x: 0, y: 4)
        }
        .buttonStyle(AXPressButtonStyle())
        .contentShape(Circle())
        .accessibilityIdentifier("compose-fab")
        .accessibilityLabel("写一条")
        .padding(.trailing, 20)
        .padding(.bottom, 18)
    }
}

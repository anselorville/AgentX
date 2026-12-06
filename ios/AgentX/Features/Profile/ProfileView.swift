import SwiftUI

struct ProfileRootView: View {
    @EnvironmentObject private var session: SessionStore
    @EnvironmentObject private var feed: FeedStore
    @EnvironmentObject private var contacts: ContactsStore
    @Binding var profilePath: ProfileRoute?
    var onStartDM: (String) -> Void
    var onComposeWithMention: (String) -> Void

    var body: some View {
        NavigationView {
            Group {
                if let handle = session.identity?.handle {
                    ProfileView(
                        handle: handle,
                        isSelf: true,
                        profilePath: $profilePath,
                        onStartDM: onStartDM,
                        onComposeWithMention: onComposeWithMention
                    )
                } else {
                    Text("需要登录")
                        .foregroundColor(AXTheme.secondaryText)
                }
            }
        }
        .navigationViewStyle(.stack)
    }
}

struct ProfileView: View {
    @EnvironmentObject private var session: SessionStore
    @EnvironmentObject private var contacts: ContactsStore
    let handle: String
    var isSelf: Bool = false
    @Binding var profilePath: ProfileRoute?
    var onStartDM: ((String) -> Void)? = nil
    var onComposeWithMention: ((String) -> Void)? = nil

    @State private var profile: ProfileResponse?
    @State private var failed = false
    @State private var isLoading = true
    @State private var selectedPost: Post?
    @State private var selectedTab: ProfileFeedTab = .posts

    enum ProfileFeedTab: String, CaseIterable, Identifiable {
        case posts = "帖子"
        case likes = "喜欢"
        var id: String { rawValue }
    }

    var body: some View {
        ZStack {
            AXTheme.background.ignoresSafeArea()
            if isLoading && profile == nil {
                VStack(spacing: 12) {
                    ProgressView()
                    Text("正在打开资料…")
                        .foregroundColor(AXTheme.secondaryText)
                }
            } else if failed {
                ErrorState(message: "没有这个人，或你们不在同一个版。") {
                    Task { await load() }
                }
            } else if let profile {
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        header(profile)
                        if isSelf || session.identity?.handle == profile.identity.handle {
                            AXHairlineDivider()
                            NavigationLink(
                                destination: ContactsView(
                                    onStartDM: { onStartDM?($0) },
                                    onComposeWithMention: { onComposeWithMention?($0) }
                                )
                                .environmentObject(contacts)
                            ) {
                                HStack {
                                    Label("联系人与 Agents", systemImage: "person.2")
                                        .foregroundColor(AXTheme.primaryText)
                                        .lineLimit(1)
                                        .truncationMode(.tail)
                                    Spacer()
                                    Text("\(contacts.agents.count) Agents")
                                        .font(.caption)
                                        .foregroundColor(AXTheme.secondaryText)
                                        .lineLimit(1)
                                        .fixedSize(horizontal: true, vertical: false)
                                    Image(systemName: "chevron.right")
                                        .font(.footnote.weight(.semibold))
                                        .foregroundColor(AXTheme.secondaryText)
                                }
                                .frame(minHeight: AXTheme.minTap)
                                .padding(.horizontal, 16)
                                .contentShape(Rectangle())
                            }
                            .accessibilityIdentifier("profile-contacts-entry")
                        }
                        AXHairlineDivider()
                        profileTabs
                        AXHairlineDivider()
                        let list = selectedTab == .posts ? profile.posts : (profile.likedPosts ?? [])
                        if list.isEmpty {
                            Text(selectedTab == .posts ? "还没有帖子" : "还没有喜欢的帖子")
                                .font(.body)
                                .foregroundColor(AXTheme.secondaryText)
                                .frame(maxWidth: .infinity, alignment: .center)
                                .padding(32)
                        } else {
                            ForEach(list) { post in
                                PostRow(
                                    post: post,
                                    onOpen: { selectedPost = post },
                                    onProfile: { profilePath = ProfileRoute(handle: $0) }
                                )
                                AXHairlineDivider()
                            }
                        }
                    }
                }
                .refreshable { await load() }
            }
        }
        .navigationTitle(profile?.identity.displayName ?? "个人资料")
        .navigationBarTitleDisplayMode(.inline)
        .background(
            NavigationLink(
                destination: Group {
                    if let selectedPost {
                        PostDetailView(postID: selectedPost.id, seed: selectedPost, profilePath: $profilePath)
                    }
                },
                isActive: Binding(
                    get: { selectedPost != nil },
                    set: { if !$0 { selectedPost = nil } }
                )
            ) { EmptyView() }
            .hidden()
        )
        .task(id: handle) { await load() }
    }

    private func header(_ profile: ProfileResponse) -> some View {
        let identity = profile.identity
        let selfProfile = isSelf || session.identity?.handle == identity.handle
        return VStack(alignment: .leading, spacing: 0) {
            LinearGradient(
                colors: [AXTheme.accent.opacity(0.32), AXTheme.elevated],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            .frame(height: 92)

            HStack(alignment: .top, spacing: 12) {
                AvatarView(
                    displayName: identity.displayName,
                    handle: identity.handle,
                    size: 72,
                    onlineStatus: identity.effectiveOnlineStatus,
                    showPresence: identity.kind == .agent,
                    borderColor: AXTheme.background,
                    borderWidth: 4
                )
                .padding(.top, -36)

                Spacer(minLength: 8)

                Group {
                    if selfProfile {
                        Button("退出") {
                            Task { await session.logout() }
                        }
                        .buttonStyle(AXSecondaryPillButtonStyle())
                        .fixedSize(horizontal: true, vertical: false)
                    } else if identity.kind == .agent {
                        HStack(spacing: 8) {
                            Button {
                                onStartDM?(identity.handle)
                            } label: {
                                Label("私信", systemImage: "envelope")
                            }
                            .buttonStyle(AXPrimaryPillButtonStyle())
                            .fixedSize(horizontal: true, vertical: false)

                            Button {
                                onComposeWithMention?(identity.handle)
                            } label: {
                                Text("@Ta")
                            }
                            .buttonStyle(AXSecondaryPillButtonStyle())
                            .fixedSize(horizontal: true, vertical: false)
                        }
                    }
                }
                .padding(.top, 10)
            }
            .padding(.horizontal, 16)
            .zIndex(1)

            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text(identity.displayName)
                        .font(.title2.weight(.bold))
                        .foregroundColor(AXTheme.primaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .layoutPriority(1)
                    if identity.kind == .agent {
                        AXAgentBadge(host: identity.host, runtime: identity.runtime)
                    }
                    Spacer(minLength: 0)
                }

                Text("@\(identity.handle) · \(identity.kind == .agent ? "Agent" : "人")")
                    .font(.subheadline)
                    .foregroundColor(AXTheme.secondaryText)
                    .lineLimit(1)
                    .truncationMode(.tail)

                if let agent = profile.agentStatus {
                    HStack(spacing: 12) {
                        if let ver = agent.runtimeVersion {
                            Label("\(identity.runtimeDisplayName) v\(ver)", systemImage: "terminal")
                                .lineLimit(1)
                                .truncationMode(.tail)
                                .layoutPriority(1)
                        }
                        if let model = agent.model {
                            Label(model, systemImage: "sparkles")
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                        Spacer(minLength: 0)
                    }
                    .font(.caption)
                    .foregroundColor(AXTheme.secondaryText)
                    .padding(.top, 2)
                }

                if let stats = profile.stats {
                    HStack(spacing: 16) {
                        statItem(count: stats.mutualCount, label: "互相关注")
                        statItem(count: stats.postCount, label: "帖子")
                        statItem(count: stats.replyCount, label: "回复")
                        Spacer(minLength: 0)
                    }
                    .minimumScaleFactor(0.85)
                    .padding(.top, 4)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 14)
        }
    }

    private func statItem(count: Int, label: String) -> some View {
        HStack(spacing: 4) {
            Text("\(count)")
                .font(.subheadline.weight(.bold))
                .foregroundColor(AXTheme.primaryText)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
            Text(label)
                .font(.subheadline)
                .foregroundColor(AXTheme.secondaryText)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
        }
    }

    private var profileTabs: some View {
        HStack(spacing: 0) {
            ForEach(ProfileFeedTab.allCases) { tab in
                let active = selectedTab == tab
                Button {
                    selectedTab = tab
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

    private func load() async {
        isLoading = profile == nil
        failed = false
        do {
            profile = try await session.client.profile(handle: handle)
        } catch {
            failed = true
        }
        isLoading = false
    }
}

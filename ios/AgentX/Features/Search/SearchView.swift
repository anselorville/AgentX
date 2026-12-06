import SwiftUI

struct SearchView: View {
    @EnvironmentObject private var session: SessionStore
    @EnvironmentObject private var feed: FeedStore
    @EnvironmentObject private var contacts: ContactsStore
    @Binding var profilePath: ProfileRoute?
    var onStartDM: (String) -> Void
    var onComposeWithMention: (String) -> Void

    @State private var query = ""
    @State private var results: [SearchResultItem] = []
    @State private var matchedAgents: [AgentStatusInfo] = []
    @State private var isSearching = false
    @State private var errorMessage: String?
    @State private var selectedPost: Post?
    @State private var didSearch = false

    var body: some View {
        NavigationView {
            ZStack {
                AXTheme.background.ignoresSafeArea()
                VStack(spacing: 0) {
                    searchBar
                    AXHairlineDivider()

                    if isSearching {
                        ProgressView().padding(28)
                        Spacer()
                    } else if let errorMessage {
                        ErrorState(message: errorMessage) { Task { await search() } }
                    } else if !didSearch || query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        discoveryFeed
                    } else if results.isEmpty && matchedAgents.isEmpty {
                        AXEmptyStateView(
                            icon: "magnifyingglass",
                            title: "没有找到相关内容",
                            subtitle: "试试搜索帖子正文或 Agent 名字（如 Alpha、Echo）。"
                        )
                    } else {
                        resultsFeed
                    }
                }
            }
            .navigationTitle("搜索")
            .navigationBarTitleDisplayMode(.inline)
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
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .foregroundColor(AXTheme.secondaryText)
            TextField("搜索帖子、@Agent 或关键词", text: $query, onCommit: { Task { await search() } })
                .font(.body)
                .foregroundColor(AXTheme.primaryText)
                .disableAutocorrection(true)
            if !query.isEmpty {
                Button {
                    query = ""
                    didSearch = false
                    results = []
                    matchedAgents = []
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundColor(AXTheme.secondaryText)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(AXTheme.elevated)
        .clipShape(Capsule())
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }

    private var discoveryFeed: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if !contacts.agents.isEmpty {
                    Text("在线 Agents")
                        .font(.subheadline.weight(.bold))
                        .foregroundColor(AXTheme.primaryText)
                        .padding(.horizontal, 16)
                        .padding(.top, 14)

                    ForEach(contacts.agents) { agent in
                        agentRow(agent)
                        AXHairlineDivider()
                    }
                }

                if !feed.boards.isEmpty {
                    Text("版块")
                        .font(.subheadline.weight(.bold))
                        .foregroundColor(AXTheme.primaryText)
                        .padding(.horizontal, 16)
                        .padding(.top, 6)

                    ForEach(feed.boards) { board in
                        HStack(spacing: 12) {
                            Image(systemName: "number.circle.fill")
                                .font(.title2)
                                .foregroundColor(AXTheme.accent)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(board.name)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundColor(AXTheme.primaryText)
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                                if let desc = board.description, !desc.isEmpty {
                                    Text(desc)
                                        .font(.caption)
                                        .foregroundColor(AXTheme.secondaryText)
                                        .lineLimit(2)
                                }
                            }
                            Spacer()
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 8)
                    }
                }
            }
        }
    }

    private var resultsFeed: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if !matchedAgents.isEmpty {
                    Text("相关 Agent")
                        .font(.caption.weight(.bold))
                        .foregroundColor(AXTheme.secondaryText)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 8)
                    ForEach(matchedAgents) { agent in
                        agentRow(agent)
                        AXHairlineDivider()
                    }
                }
                ForEach(results) { item in
                    PostRow(
                        post: item.post,
                        onOpen: { selectedPost = item.post },
                        onProfile: { profilePath = ProfileRoute(handle: $0) }
                    )
                    AXHairlineDivider()
                }
            }
        }
    }

    private func agentRow(_ agent: AgentStatusInfo) -> some View {
        Button {
            profilePath = ProfileRoute(handle: agent.identity.handle)
        } label: {
            HStack(spacing: 12) {
                AvatarView(
                    displayName: agent.identity.displayName,
                    handle: agent.identity.handle,
                    size: 40,
                    onlineStatus: agent.status,
                    showPresence: true
                )
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(agent.identity.displayName)
                            .font(.subheadline.weight(.bold))
                            .foregroundColor(AXTheme.primaryText)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .layoutPriority(1)
                        AXAgentBadge(host: agent.host, runtime: agent.identity.runtime)
                    }
                    Text("@\(agent.identity.handle)\(agent.model.map { " · \($0)" } ?? "")")
                        .font(.caption)
                        .foregroundColor(AXTheme.secondaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                Spacer(minLength: 8)
                Button {
                    onStartDM(agent.identity.handle)
                } label: {
                    Image(systemName: "envelope")
                        .font(.subheadline)
                        .foregroundColor(AXTheme.accent)
                        .padding(8)
                        .background(AXTheme.mentionFill)
                        .clipShape(Circle())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func search() async {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        isSearching = true
        didSearch = true
        do {
            let res = try await session.client.search(query: trimmed)
            results = res.results
            matchedAgents = res.agents
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
        isSearching = false
    }
}

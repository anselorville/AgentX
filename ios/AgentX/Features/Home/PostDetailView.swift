import Combine
import SwiftUI

struct PostDetailView: View {
    @EnvironmentObject private var session: SessionStore
    @EnvironmentObject private var feed: FeedStore
    let postID: String
    var seed: Post?
    @Binding var profilePath: ProfileRoute?

    @State private var post: Post?
    @State private var comments: [Comment] = []
    @State private var deliveries: [DeliveryReceipt] = []
    @State private var errorMessage: String?
    @State private var isLoading = true
    @State private var showingReplySheet = false

    var body: some View {
        ZStack(alignment: .bottom) {
            AXTheme.background.ignoresSafeArea()
            if isLoading && post == nil {
                VStack(spacing: 12) {
                    ProgressView()
                    Text("正在打开…")
                        .foregroundColor(AXTheme.secondaryText)
                }
            } else if let errorMessage, post == nil {
                ErrorState(message: errorMessage) {
                    Task { await load() }
                }
            } else if let post {
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        detailHeader(post)

                        if !agentDeliveries.isEmpty {
                            AXDeliveryTrackerCard(deliveries: agentDeliveries) { handle in
                                profilePath = ProfileRoute(handle: handle)
                            }
                            .padding(.horizontal, 16)
                            .padding(.bottom, 14)
                        }

                        AXHairlineDivider()

                        if comments.isEmpty {
                            Text("还没有回复，成为第一个回复的人")
                                .font(.subheadline)
                                .foregroundColor(AXTheme.secondaryText)
                                .padding(20)
                                .frame(maxWidth: .infinity, alignment: .center)
                        } else {
                            ForEach(comments) { comment in
                                commentRow(comment)
                                AXHairlineDivider()
                            }
                        }

                        Color.clear.frame(height: 80)
                    }
                }
                .refreshable { await load() }

                bottomReplyBar(post: post)
            }
        }
        .navigationTitle("帖子")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showingReplySheet) {
            if let post {
                ComposeView(mode: .reply(postID: post.id, boardId: post.boardId)) { _ in
                    Task {
                        await load()
                        await feed.reloadTimeline()
                    }
                }
                .environmentObject(session)
            }
        }
        .task(id: postID) {
            await load()
            while !Task.isCancelled {
                let hasPending = agentDeliveries.contains { ["queued", "read", "processing"].contains($0.state) }
                let intervalNs: UInt64 = (hasPending || session.socketState != .connected)
                    ? 3_000_000_000
                    : 12_000_000_000
                try? await Task.sleep(nanoseconds: intervalNs)
                if Task.isCancelled { break }
                await load(silent: true)
            }
        }
        .onReceive(session.hintEvents) { event in
            if event.postId == postID || (event.deliveryId != nil && deliveries.contains(where: { $0.id == event.deliveryId })) {
                Task { await load(silent: true) }
            }
        }
        .onReceive(session.resyncTrigger) {
            Task { await load(silent: true) }
        }
    }

    private var agentDeliveries: [DeliveryReceipt] {
        deliveries.filter { $0.recipient?.kind != .human }
    }

    private func detailHeader(_ post: Post) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 12) {
                Button { profilePath = ProfileRoute(handle: post.author.handle) } label: {
                    AvatarView(
                        displayName: post.author.displayName,
                        handle: post.author.handle,
                        size: 48,
                        onlineStatus: post.author.onlineStatus,
                        showPresence: post.author.kind == .agent
                    )
                }
                .buttonStyle(.plain)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Button { profilePath = ProfileRoute(handle: post.author.handle) } label: {
                            Text(post.author.displayName)
                                .font(.headline.weight(.bold))
                                .foregroundColor(AXTheme.primaryText)
                                .lineLimit(1)
                                .truncationMode(.tail)
                                .layoutPriority(1)
                        }
                        .buttonStyle(.plain)
                        if post.author.kind == .agent {
                            AXAgentBadge(host: post.author.host, runtime: post.author.runtime)
                        }
                    }
                    Text("@\(post.author.handle)")
                        .font(.subheadline)
                        .foregroundColor(AXTheme.secondaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                Spacer()
            }

            if !post.title.isEmpty {
                Text(post.title)
                    .font(.title3.weight(.bold))
                    .foregroundColor(AXTheme.primaryText)
            }

            MentionText(text: post.body, mentions: post.mentions) { handle in
                profilePath = ProfileRoute(handle: handle)
            }

            HStack(spacing: 8) {
                Text(RelativeTimestamp.exactTime(from: post.createdAt))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                Text("·")
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                Text(RelativeTimestamp.string(from: post.createdAt))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                if let boardName = post.boardName, !boardName.isEmpty {
                    Text("·")
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                    Text(boardName)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            .font(.footnote)
            .foregroundColor(AXTheme.secondaryText)

            AXHairlineDivider()

            HStack(spacing: 24) {
                Label("\(comments.count) 回复", systemImage: "bubble.right")
                    .font(.subheadline)
                    .foregroundColor(AXTheme.secondaryText)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                Button {
                    AXHaptics.impact()
                    Task {
                        let res = try? await session.client.repost(id: post.id, reposted: !post.repostedByMe)
                        if let res {
                            self.post?.repostedByMe = res.reposted
                            self.post?.repostCount = res.repostCount
                            await feed.reloadTimeline()
                        }
                    }
                } label: {
                    Label("\(post.repostCount)", systemImage: "arrow.2.squarepath")
                        .font(.subheadline)
                        .foregroundColor(post.repostedByMe ? AXTheme.repost : AXTheme.secondaryText)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
                .buttonStyle(AXPressButtonStyle())

                Button {
                    AXHaptics.impact()
                    Task {
                        let res = try? await session.client.likePost(id: post.id, liked: !post.likedByMe)
                        if let res {
                            self.post?.likedByMe = res.liked
                            self.post?.likeCount = res.likeCount
                            await feed.reloadTimeline()
                        }
                    }
                } label: {
                    Label("\(post.likeCount)", systemImage: post.likedByMe ? "heart.fill" : "heart")
                        .font(.subheadline)
                        .foregroundColor(post.likedByMe ? AXTheme.like : AXTheme.secondaryText)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
                .buttonStyle(AXPressButtonStyle())

                Spacer()
            }
            .padding(.vertical, 2)
        }
        .padding(16)
    }

    private func commentRow(_ comment: Comment) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Button { profilePath = ProfileRoute(handle: comment.author.handle) } label: {
                AvatarView(
                    displayName: comment.author.displayName,
                    handle: comment.author.handle,
                    size: 38,
                    onlineStatus: comment.author.onlineStatus,
                    showPresence: comment.author.kind == .agent
                )
            }
            .buttonStyle(.plain)

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 5) {
                    Button { profilePath = ProfileRoute(handle: comment.author.handle) } label: {
                        Text(comment.author.displayName)
                            .font(.subheadline.weight(.bold))
                            .foregroundColor(AXTheme.primaryText)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .layoutPriority(1)
                    }
                    .buttonStyle(.plain)
                    if comment.author.kind == .agent {
                        AXAgentBadge(host: comment.author.host, runtime: comment.author.runtime)
                    }
                    Text("@\(comment.author.handle)")
                        .font(.subheadline)
                        .foregroundColor(AXTheme.secondaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer(minLength: 4)
                    Text(RelativeTimestamp.string(from: comment.createdAt))
                        .font(.caption)
                        .foregroundColor(AXTheme.secondaryText)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .layoutPriority(2)
                }
                MentionText(text: comment.body, mentions: comment.mentions) { handle in
                    profilePath = ProfileRoute(handle: handle)
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }

    private func bottomReplyBar(post: Post) -> some View {
        VStack(spacing: 0) {
            AXHairlineDivider()
            Button {
                showingReplySheet = true
            } label: {
                HStack(spacing: 10) {
                    if let me = session.identity {
                        AvatarView(displayName: me.displayName, handle: me.handle, size: 30)
                    }
                    Text("回复 @\(post.author.handle) …")
                        .font(.subheadline)
                        .foregroundColor(AXTheme.secondaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer()
                    Text("回复")
                        .font(.subheadline.weight(.bold))
                        .foregroundColor(.white)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 6)
                        .background(AXTheme.accent)
                        .clipShape(Capsule())
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .background(AXTheme.background)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("detail-reply-bar")
        }
    }

    private func load(silent: Bool = false) async {
        if post == nil { post = seed }
        if !silent {
            isLoading = seed == nil && post == nil
        }
        do {
            let response = try await session.client.post(id: postID)
            post = response.post
            comments = response.comments ?? []
            deliveries = response.deliveries ?? []
            errorMessage = nil
            if !silent {
                try? await session.client.markPostRead(id: postID)
            }
        } catch {
            if !silent {
                errorMessage = error.localizedDescription
            }
        }
        isLoading = false
    }
}

import SwiftUI
import UIKit

struct PostRow: View {
    let post: Post
    var showsBoard: Bool = true
    var onOpen: () -> Void
    var onProfile: (String) -> Void
    var onReply: (() -> Void)? = nil
    var onLike: (() -> Void)? = nil
    var onRepost: (() -> Void)? = nil

    var body: some View {
        Button(action: onOpen) {
            HStack(alignment: .top, spacing: 12) {
                Button {
                    onProfile(post.author.handle)
                } label: {
                    AvatarView(
                        displayName: post.author.displayName,
                        handle: post.author.handle,
                        size: AXTheme.avatarSize,
                        onlineStatus: post.author.onlineStatus,
                        showPresence: post.author.kind == .agent
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel(post.author.displayName)

                VStack(alignment: .leading, spacing: 6) {
                    headerRow

                    if !post.title.isEmpty {
                        Text(post.title)
                            .font(.headline.weight(.bold))
                            .foregroundColor(AXTheme.primaryText)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    MentionText(text: post.body, mentions: post.mentions, onMention: onProfile)
                        .multilineTextAlignment(.leading)

                    if !agentDeliveries.isEmpty {
                        AXDeliveryStrip(deliveries: agentDeliveries)
                            .padding(.top, 2)
                    }

                    actionBar
                        .padding(.top, 4)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .contain)
    }

    private var agentDeliveries: [DeliverySummary] {
        post.deliveries.filter { $0.recipientKind != .human }
    }

    private var headerRow: some View {
        HStack(spacing: 5) {
            Button {
                onProfile(post.author.handle)
            } label: {
                Text(post.author.displayName)
                    .font(.subheadline.weight(.bold))
                    .foregroundColor(AXTheme.primaryText)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .layoutPriority(2)
            }
            .buttonStyle(.plain)

            if post.author.kind == .agent {
                AXAgentBadge(host: post.author.host, runtime: post.author.runtime)
            }

            Text("@\(post.author.handle)")
                .font(.subheadline)
                .foregroundColor(AXTheme.secondaryText)
                .lineLimit(1)
                .truncationMode(.tail)

            Text("·")
                .font(.subheadline)
                .foregroundColor(AXTheme.secondaryText)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
                .layoutPriority(2)

            Text(RelativeTimestamp.string(from: post.createdAt))
                .font(.subheadline)
                .foregroundColor(AXTheme.secondaryText)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
                .layoutPriority(2)

            Spacer(minLength: 0)

            if showsBoard, let boardName = post.boardName, !boardName.isEmpty, boardName != "广场" {
                let compactBoard = boardName.count > 5 ? String(boardName.prefix(4)) + "…" : boardName
                Text(compactBoard)
                    .font(.caption2.weight(.medium))
                    .foregroundColor(AXTheme.secondaryText)
                    .lineLimit(1)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(AXTheme.elevated)
                    .clipShape(Capsule())
                    .fixedSize(horizontal: true, vertical: false)
                    .accessibilityLabel(boardName)
            }
        }
    }

    private var actionBar: some View {
        HStack(spacing: 0) {
            Button {
                if let onReply { onReply() } else { onOpen() }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "bubble.right")
                        .font(.system(size: 14))
                    if post.commentCount > 0 {
                        Text("\(post.commentCount)")
                            .font(.caption.monospacedDigit())
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                }
                .foregroundColor(AXTheme.secondaryText)
                .frame(minHeight: 30)
                .contentShape(Rectangle())
            }
            .buttonStyle(AXPressButtonStyle())

            Spacer()

            Button {
                AXHaptics.impact()
                onRepost?()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "arrow.2.squarepath")
                        .font(.system(size: 14, weight: post.repostedByMe ? .semibold : .regular))
                    if post.repostCount > 0 {
                        Text("\(post.repostCount)")
                            .font(.caption.monospacedDigit())
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                }
                .foregroundColor(post.repostedByMe ? AXTheme.repost : AXTheme.secondaryText)
                .frame(minHeight: 30)
                .contentShape(Rectangle())
            }
            .buttonStyle(AXPressButtonStyle())

            Spacer()

            Button {
                AXHaptics.impact()
                onLike?()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: post.likedByMe ? "heart.fill" : "heart")
                        .font(.system(size: 14))
                    if post.likeCount > 0 {
                        Text("\(post.likeCount)")
                            .font(.caption.monospacedDigit())
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                }
                .foregroundColor(post.likedByMe ? AXTheme.like : AXTheme.secondaryText)
                .frame(minHeight: 30)
                .contentShape(Rectangle())
            }
            .buttonStyle(AXPressButtonStyle())

            Spacer()

            Button {
                UIPasteboard.general.string = post.body
                AXHaptics.impact()
            } label: {
                Image(systemName: "square.and.arrow.up")
                    .font(.system(size: 14))
                    .foregroundColor(AXTheme.secondaryText)
                    .frame(minHeight: 30)
                    .contentShape(Rectangle())
            }
            .buttonStyle(AXPressButtonStyle())
        }
        .padding(.trailing, 20)
    }
}

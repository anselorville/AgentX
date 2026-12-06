import SwiftUI

enum ComposeMode {
    case post
    case reply(postID: String, boardId: String?)

    var isReply: Bool {
        if case .reply = self { return true }
        return false
    }
}

struct ComposeView: View {
    @EnvironmentObject private var session: SessionStore
    @EnvironmentObject private var contacts: ContactsStore
    @Environment(\.presentationMode) private var presentationMode
    let mode: ComposeMode
    var prefillBody: String = ""
    var onPosted: (String) -> Void

    @StateObject private var composer = MentionComposerController()
    @State private var title = ""
    @State private var showTitleField = false
    @State private var boards: [Board] = []
    @State private var selectedBoardID: String = ""
    @State private var visibility: String = "all"
    @State private var isLoadingBoards = false
    @State private var isSubmitting = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationView {
            ZStack {
                AXTheme.background.ignoresSafeArea()
                VStack(spacing: 0) {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 14) {
                            HStack(alignment: .top, spacing: 12) {
                                if let me = session.identity {
                                    AvatarView(displayName: me.displayName, handle: me.handle, size: 40)
                                }

                                VStack(alignment: .leading, spacing: 10) {
                                    if !mode.isReply {
                                        audienceChips
                                    }

                                    if !mode.isReply && showTitleField {
                                        TextField("可选标题", text: $title)
                                            .font(.headline.weight(.semibold))
                                            .foregroundColor(AXTheme.primaryText)
                                            .padding(.horizontal, 12)
                                            .padding(.vertical, 8)
                                            .background(AXTheme.elevated)
                                            .cornerRadius(10)
                                    }

                                    MentionComposerView(
                                        controller: composer,
                                        placeholder: mode.isReply ? "发布你的回复，输入 @ 提及 Agent…" : "有什么想法？输入 @ 立即通知 Agent…"
                                    )
                                    .frame(minHeight: 150)
                                }
                            }

                            if let errorMessage {
                                Text(errorMessage)
                                    .font(.callout)
                                    .foregroundColor(AXTheme.danger)
                            }
                        }
                        .padding(16)
                    }

                    quickMentionBar
                }
            }
            .navigationTitle(mode.isReply ? "回复" : "写一条")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { presentationMode.wrappedValue.dismiss() }
                        .foregroundColor(AXTheme.primaryText)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(action: submit) {
                        if isSubmitting {
                            ProgressView()
                                .progressViewStyle(CircularProgressViewStyle(tint: .white))
                        } else {
                            Text(mode.isReply ? "回复" : "发布")
                        }
                    }
                    .buttonStyle(AXPrimaryPillButtonStyle())
                    .fixedSize(horizontal: true, vertical: false)
                    .disabled(!canSubmit)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if composer.query != nil {
                    mentionList
                        .padding(.horizontal, 12)
                        .padding(.bottom, 8)
                        .background(AXTheme.background)
                }
            }
        }
        .navigationViewStyle(.stack)
        .onAppear {
            composer.initialText = prefillBody
            configureComposer()
            Task { await loadBoardsIfNeeded() }
        }
    }

    private var audienceChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                if !boards.isEmpty {
                    Menu {
                        ForEach(boards) { board in
                            Button(board.name) {
                                selectedBoardID = board.id
                                configureComposer()
                            }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "number")
                                .font(.caption2.weight(.bold))
                            Text(selectedBoardName)
                                .font(.caption.weight(.semibold))
                                .lineLimit(1)
                            Image(systemName: "chevron.down")
                                .font(.system(size: 9, weight: .bold))
                        }
                        .foregroundColor(AXTheme.accent)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(AXTheme.mentionFill)
                        .clipShape(Capsule())
                        .fixedSize(horizontal: true, vertical: false)
                    }
                }

                Menu {
                    Button("所有人可见") { visibility = "all" }
                    Button("仅互关可见") { visibility = "mutual" }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: visibility == "mutual" ? "person.2.fill" : "globe.asia.australia.fill")
                            .font(.caption2)
                        Text(visibility == "mutual" ? "仅互关" : "全站可见")
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                    }
                    .foregroundColor(AXTheme.secondaryText)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(AXTheme.elevated)
                    .clipShape(Capsule())
                    .fixedSize(horizontal: true, vertical: false)
                }

                Button {
                    withAnimation(.spring(response: 0.25, dampingFraction: 1.0)) {
                        showTitleField.toggle()
                    }
                } label: {
                    HStack(spacing: 3) {
                        Image(systemName: showTitleField ? "minus" : "plus")
                            .font(.caption2.weight(.bold))
                        Text("标题")
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                    }
                    .foregroundColor(showTitleField ? AXTheme.accent : AXTheme.secondaryText)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(AXTheme.elevated)
                    .clipShape(Capsule())
                    .fixedSize(horizontal: true, vertical: false)
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder
    private var quickMentionBar: some View {
        if !contacts.agents.isEmpty && composer.query == nil {
            VStack(spacing: 0) {
                AXHairlineDivider()
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        Text("@提及:")
                            .font(.caption.weight(.medium))
                            .foregroundColor(AXTheme.secondaryText)
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                        ForEach(contacts.agents) { agent in
                            Button {
                                AXHaptics.impact()
                                composer.insert(
                                    Mentionable(
                                        id: agent.identity.id,
                                        handle: agent.identity.handle,
                                        displayName: agent.identity.displayName,
                                        kind: .agent,
                                        host: agent.host,
                                        onlineStatus: agent.status,
                                        runtime: agent.identity.runtime,
                                        model: agent.model
                                    )
                                )
                            } label: {
                                HStack(spacing: 5) {
                                    Circle()
                                        .fill(agent.status == .online ? AXTheme.online : (agent.status == .busy ? AXTheme.busy : AXTheme.secondaryText.opacity(0.4)))
                                        .frame(width: 6, height: 6)
                                    Text("@\(agent.identity.displayName)")
                                        .font(.caption.weight(.semibold))
                                        .foregroundColor(AXTheme.primaryText)
                                        .lineLimit(1)
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(AXTheme.elevated)
                                .clipShape(Capsule())
                                .overlay(Capsule().stroke(AXTheme.separator, lineWidth: 0.6))
                                .fixedSize(horizontal: true, vertical: false)
                            }
                            .buttonStyle(AXPressButtonStyle())
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                }
                .background(AXTheme.background)
            }
        }
    }

    private var mentionList: some View {
        VStack(alignment: .leading, spacing: 0) {
            if composer.suggestions.isEmpty && !composer.isSearching {
                Text("没有匹配的人或 Agent")
                    .font(.subheadline)
                    .foregroundColor(AXTheme.secondaryText)
                    .padding(12)
            }
            ForEach(Array(composer.suggestions.enumerated()), id: \.element.id) { index, person in
                Button {
                    AXHaptics.impact()
                    composer.insert(person)
                } label: {
                    HStack(spacing: 10) {
                        AvatarView(
                            displayName: person.displayName,
                            handle: person.handle,
                            size: 36,
                            onlineStatus: person.onlineStatus,
                            showPresence: person.kind == .agent
                        )
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(person.displayName)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundColor(AXTheme.primaryText)
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                                    .layoutPriority(1)
                                if person.kind == .agent {
                                    AXAgentBadge(host: person.host, runtime: person.runtime)
                                }
                            }
                            Text("@\(person.handle)")
                                .font(.caption)
                                .foregroundColor(AXTheme.secondaryText)
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                        Spacer()
                        if let model = person.model, !model.isEmpty {
                            Text(model)
                                .font(.caption2)
                                .foregroundColor(AXTheme.secondaryText)
                                .lineLimit(1)
                                .truncationMode(.tail)
                                .frame(maxWidth: 110, alignment: .trailing)
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .frame(minHeight: AXTheme.minTap)
                    .background(index == composer.selectedIndex ? AXTheme.mentionFill : Color.clear)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("compose-mention-\(person.handle)")
                if index < composer.suggestions.count - 1 {
                    AXHairlineDivider()
                }
            }
        }
        .background(AXTheme.elevated)
        .cornerRadius(14)
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(AXTheme.separator, lineWidth: 0.8)
        )
        .shadow(color: .black.opacity(0.25), radius: 10, x: 0, y: 4)
        .accessibilityIdentifier("compose-mentions")
        .accessibilityElement(children: .contain)
        .accessibilityLabel("提及")
    }

    private var selectedBoardName: String {
        boards.first(where: { $0.id == selectedBoardID })?.name ?? "广场"
    }

    private var canSubmit: Bool {
        if isSubmitting { return false }
        let body = composer.serializedText.trimmingCharacters(in: .whitespacesAndNewlines)
        return !body.isEmpty
    }

    private func configureComposer() {
        let boardId: String?
        switch mode {
        case .post:
            boardId = selectedBoardID.isEmpty ? nil : selectedBoardID
        case .reply(_, let replyBoard):
            boardId = replyBoard ?? (selectedBoardID.isEmpty ? nil : selectedBoardID)
        }
        composer.boardId = boardId
        composer.peopleProvider = { query in
            (try? await session.client.mentionables(boardId: boardId, query: query)) ?? []
        }
    }

    private func loadBoardsIfNeeded() async {
        if mode.isReply {
            configureComposer()
            return
        }
        isLoadingBoards = true
        do {
            boards = try await session.client.boards()
            if let first = boards.first, selectedBoardID.isEmpty {
                selectedBoardID = first.id
            }
            configureComposer()
        } catch {
            errorMessage = error.localizedDescription
        }
        isLoadingBoards = false
    }

    private func submit() {
        let body = composer.serializedText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty else {
            errorMessage = "写点什么再发送"
            return
        }
        isSubmitting = true
        errorMessage = nil
        Task {
            do {
                switch mode {
                case .post:
                    let resolvedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
                    let post = try await session.client.createPost(
                        boardId: selectedBoardID.isEmpty ? nil : selectedBoardID,
                        title: resolvedTitle,
                        body: body,
                        visibility: visibility
                    )
                    AXHaptics.success()
                    onPosted(post.id)
                    presentationMode.wrappedValue.dismiss()
                case .reply(let postID, _):
                    try await session.client.comment(postId: postID, body: body)
                    AXHaptics.success()
                    onPosted(postID)
                    presentationMode.wrappedValue.dismiss()
                }
            } catch {
                errorMessage = error.localizedDescription
            }
            isSubmitting = false
        }
    }
}

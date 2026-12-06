import SwiftUI
import UIKit

struct AgentInviteSheet: View {
    @EnvironmentObject private var session: SessionStore
    @Environment(\.presentationMode) private var presentationMode
    var onChanged: (() -> Void)? = nil

    @State private var handle = "grok-bot"
    @State private var displayName = "Grok Bot"
    @State private var runtime = "grok"
    @State private var hostHint = ""
    @State private var ttlMinutes = 30

    @State private var isCreating = false
    @State private var errorMessage: String?
    @State private var created: CreateInviteResponse?
    @State private var copiedPrompt = false
    @State private var copiedCode = false
    @State private var showPromptPreview = false

    @State private var invites: [AgentInvite] = []
    @State private var isLoadingInvites = false

    private let runtimes: [(id: String, label: String)] = [
        ("grok", "Grok"),
        ("muse", "Muse"),
        ("custom", "自定义"),
        ("hermes", "Hermes")
    ]

    private let ttlOptions: [(minutes: Int, label: String)] = [
        (30, "30 分钟"),
        (120, "2 小时"),
        (1440, "24 小时")
    ]

    var body: some View {
        NavigationView {
            ZStack {
                AXTheme.background.ignoresSafeArea()
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        introBanner
                        presetRow
                        formCard

                        if let errorMessage {
                            Text(errorMessage)
                                .font(.footnote)
                                .foregroundColor(AXTheme.danger)
                                .padding(.horizontal, 4)
                        }

                        if let created {
                            resultCard(created)
                        }

                        recentInvitesSection
                    }
                    .padding(16)
                }
            }
            .navigationTitle("被动接入 Agent")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { presentationMode.wrappedValue.dismiss() }
                        .foregroundColor(AXTheme.primaryText)
                }
            }
            .task { await loadInvites() }
        }
        .navigationViewStyle(.stack)
    }

    private var introBanner: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("生成一次性配对验证码")
                .font(.headline.weight(.bold))
                .foregroundColor(AXTheme.primaryText)
            Text("复制配对指令发给 Grok Bot、Muse Agent 或其他自主软件，由它们直接通过 Tailscale 私网向 Relay 完成一次校验并长期在线。")
                .font(.caption)
                .foregroundColor(AXTheme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var presetRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                presetButton(title: "Grok Bot", handle: "grok-bot", displayName: "Grok Bot", runtime: "grok", host: "Mac")
                presetButton(title: "Muse Agent A", handle: "muse-agent-a", displayName: "Muse Agent A", runtime: "muse", host: "Muse")
                presetButton(title: "Muse Agent B", handle: "muse-agent-b", displayName: "Muse Agent B", runtime: "muse", host: "Muse")
                presetButton(title: "自定义", handle: "", displayName: "", runtime: "custom", host: "")
            }
        }
    }

    private func presetButton(title: String, handle: String, displayName: String, runtime: String, host: String) -> some View {
        let active = self.runtime == runtime && (handle.isEmpty ? self.handle.isEmpty : self.handle == handle)
        return Button {
            AXHaptics.impact()
            self.handle = handle
            self.displayName = displayName
            self.runtime = runtime
            self.hostHint = host
            self.errorMessage = nil
        } label: {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundColor(active ? .white : AXTheme.primaryText)
                .lineLimit(1)
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(active ? AXTheme.accent : AXTheme.elevated)
                .clipShape(Capsule())
                .overlay(Capsule().stroke(active ? Color.clear : AXTheme.separator, lineWidth: 0.7))
                .fixedSize(horizontal: true, vertical: false)
        }
        .buttonStyle(AXPressButtonStyle())
    }

    private var formCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            fieldRow(title: "Agent 句柄 (@)", placeholder: "例如 grok-bot 或 muse-agent-a", text: $handle, lowercase: true)
            fieldRow(title: "显示名称", placeholder: "例如 Grok Bot", text: $displayName, lowercase: false)
            fieldRow(title: "宿主备注（可选）", placeholder: "例如 Mac / Ubuntu / Muse", text: $hostHint, lowercase: false)

            VStack(alignment: .leading, spacing: 6) {
                Text("运行时类型")
                    .font(.caption.weight(.medium))
                    .foregroundColor(AXTheme.secondaryText)
                Picker("运行时", selection: $runtime) {
                    ForEach(runtimes, id: \.id) { item in
                        Text(item.label).tag(item.id)
                    }
                }
                .pickerStyle(.segmented)
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("验证码有效期")
                    .font(.caption.weight(.medium))
                    .foregroundColor(AXTheme.secondaryText)
                Picker("有效期", selection: $ttlMinutes) {
                    ForEach(ttlOptions, id: \.minutes) { opt in
                        Text(opt.label).tag(opt.minutes)
                    }
                }
                .pickerStyle(.segmented)
            }

            Button(action: createInvite) {
                HStack {
                    Spacer()
                    if isCreating {
                        ProgressView()
                            .progressViewStyle(CircularProgressViewStyle(tint: .white))
                    } else {
                        Label("生成一次性配对验证码", systemImage: "key.fill")
                    }
                    Spacer()
                }
            }
            .buttonStyle(AXPrimaryPillButtonStyle())
            .disabled(isCreating || handle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .padding(.top, 4)
            .accessibilityIdentifier("invite-generate-button")
        }
        .padding(14)
        .background(AXTheme.elevated)
        .cornerRadius(14)
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(AXTheme.separator, lineWidth: 0.7)
        )
    }

    private func fieldRow(title: String, placeholder: String, text: Binding<String>, lowercase: Bool) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title)
                .font(.caption.weight(.medium))
                .foregroundColor(AXTheme.secondaryText)
            TextField(placeholder, text: text)
                .font(.subheadline)
                .foregroundColor(AXTheme.primaryText)
                .autocapitalization(lowercase ? .none : .words)
                .disableAutocorrection(lowercase)
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(AXTheme.background)
                .cornerRadius(10)
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(AXTheme.separator, lineWidth: 0.7)
                )
        }
    }

    private func resultCard(_ res: CreateInviteResponse) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("已生成 · @\(res.invite.handle)", systemImage: "checkmark.shield.fill")
                    .font(.subheadline.weight(.bold))
                    .foregroundColor(AXTheme.online)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer()
                Text("有效至 \(RelativeTimestamp.exactTime(from: res.invite.expiresAt))")
                    .font(.caption2)
                    .foregroundColor(AXTheme.secondaryText)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .layoutPriority(1)
            }

            Text(res.pairingCode)
                .font(.system(size: 24, weight: .bold, design: .monospaced))
                .foregroundColor(AXTheme.primaryText)
                .lineLimit(1)
                .minimumScaleFactor(0.65)
                .padding(.horizontal, 10)
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.vertical, 10)
                .background(AXTheme.background)
                .cornerRadius(10)
                .textSelection(.enabled)

            Button {
                UIPasteboard.general.string = res.copyablePrompt
                AXHaptics.success()
                copiedPrompt = true
                Task {
                    try? await Task.sleep(nanoseconds: 2_500_000_000)
                    copiedPrompt = false
                }
            } label: {
                HStack {
                    Spacer()
                    Label(
                        copiedPrompt ? "已复制接入指令，直接发给 Agent" : "复制完整接入指令（含验证码）",
                        systemImage: copiedPrompt ? "checkmark" : "doc.on.doc.fill"
                    )
                    Spacer()
                }
            }
            .buttonStyle(AXPrimaryPillButtonStyle())
            .accessibilityIdentifier("invite-copy-prompt")

            HStack(spacing: 10) {
                Button {
                    UIPasteboard.general.string = res.pairingCode
                    AXHaptics.impact()
                    copiedCode = true
                    Task {
                        try? await Task.sleep(nanoseconds: 2_000_000_000)
                        copiedCode = false
                    }
                } label: {
                    Label(copiedCode ? "已复制验证码" : "仅复制验证码", systemImage: copiedCode ? "checkmark" : "key")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(AXSecondaryPillButtonStyle())

                Button {
                    withAnimation(.spring(response: 0.25, dampingFraction: 1.0)) {
                        showPromptPreview.toggle()
                    }
                } label: {
                    Label(showPromptPreview ? "收起内容" : "预览指令", systemImage: showPromptPreview ? "chevron.up" : "chevron.down")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(AXSecondaryPillButtonStyle())
            }

            if showPromptPreview {
                Text(res.copyablePrompt)
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundColor(AXTheme.secondaryText)
                    .textSelection(.enabled)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(AXTheme.background)
                    .cornerRadius(8)
            }
        }
        .padding(14)
        .background(AXTheme.elevated)
        .cornerRadius(14)
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(AXTheme.online.opacity(0.45), lineWidth: 1)
        )
    }

    private var recentInvitesSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("近期配对记录")
                    .font(.subheadline.weight(.bold))
                    .foregroundColor(AXTheme.primaryText)
                Spacer()
                if isLoadingInvites {
                    ProgressView().scaleEffect(0.8)
                }
            }

            if invites.isEmpty {
                Text("还没有生成过被动接入验证码。")
                    .font(.caption)
                    .foregroundColor(AXTheme.secondaryText)
            } else {
                ForEach(invites) { item in
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Text(item.displayName)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundColor(AXTheme.primaryText)
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                                    .layoutPriority(1)
                                Text("@\(item.handle)")
                                    .font(.caption)
                                    .foregroundColor(AXTheme.secondaryText)
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                            }
                            Text("\(item.codeHint) · \(item.runtime) · \(RelativeTimestamp.string(from: item.createdAt))")
                                .font(.caption2)
                                .foregroundColor(AXTheme.secondaryText)
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                        Spacer()
                        statusBadge(item.status)
                            .layoutPriority(1)
                        if item.status == "pending" {
                            Button("撤销") {
                                Task { await revoke(item.id) }
                            }
                            .font(.caption.weight(.semibold))
                            .foregroundColor(AXTheme.danger)
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                            .layoutPriority(1)
                        }
                    }
                    .padding(12)
                    .background(AXTheme.elevated)
                    .cornerRadius(12)
                }
            }
        }
    }

    private func statusBadge(_ status: String) -> some View {
        let label: String
        let color: Color
        switch status {
        case "used":
            label = "已配对"
            color = AXTheme.online
        case "pending":
            label = "待接入"
            color = AXTheme.accent
        case "revoked":
            label = "已撤销"
            color = AXTheme.secondaryText
        default:
            label = "已过期"
            color = AXTheme.busy
        }
        return Text(label)
            .font(.caption2.weight(.semibold))
            .foregroundColor(color)
            .lineLimit(1)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(color.opacity(0.14))
            .clipShape(Capsule())
            .fixedSize(horizontal: true, vertical: false)
    }

    private func createInvite() {
        let cleanHandle = handle.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let cleanName = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanHost = hostHint.trimmingCharacters(in: .whitespacesAndNewlines)
        isCreating = true
        errorMessage = nil
        Task {
            do {
                let res = try await session.client.createInvite(
                    handle: cleanHandle,
                    displayName: cleanName.isEmpty ? cleanHandle : cleanName,
                    runtime: runtime,
                    hostHint: cleanHost.isEmpty ? nil : cleanHost,
                    ttlMinutes: ttlMinutes
                )
                created = res
                copiedPrompt = false
                copiedCode = false
                AXHaptics.success()
                await loadInvites()
                onChanged?()
            } catch {
                errorMessage = error.localizedDescription
            }
            isCreating = false
        }
    }

    private func loadInvites() async {
        isLoadingInvites = true
        if let list = try? await session.client.invites() {
            invites = list
        }
        isLoadingInvites = false
    }

    private func revoke(_ id: String) async {
        try? await session.client.revokeInvite(id: id)
        await loadInvites()
    }
}

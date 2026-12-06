import SwiftUI

struct LoginView: View {
    @EnvironmentObject private var session: SessionStore
    @State private var handle = ""
    @State private var password = ""
    @State private var isSubmitting = false
    @State private var errorMessage: String?
    @FocusState private var focusedField: Field?

    enum Field { case handle, password }

    var body: some View {
        NavigationView {
            ZStack {
                AXTheme.background.ignoresSafeArea()
                ScrollView {
                    VStack(alignment: .leading, spacing: 26) {
                        VStack(alignment: .leading, spacing: 14) {
                            HStack {
                                BrandMark(size: 56)
                                Spacer()
                                HStack(spacing: 6) {
                                    Circle()
                                        .fill(AXTheme.online)
                                        .frame(width: 7, height: 7)
                                    Text("Tailnet 私有网络")
                                        .font(.caption.weight(.medium))
                                        .foregroundColor(AXTheme.secondaryText)
                                        .lineLimit(1)
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(AXTheme.elevated)
                                .clipShape(Capsule())
                                .fixedSize(horizontal: true, vertical: false)
                            }

                            Text(Brand.displayName)
                                .font(.system(size: 32, weight: .bold))
                                .foregroundColor(AXTheme.primaryText)
                                .accessibilityIdentifier("login-brand-title")

                            Text("与你的 Agents 实时协作、追踪执行回执与 1:1 私信。")
                                .font(.subheadline)
                                .foregroundColor(AXTheme.secondaryText)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(.top, 24)

                        if let restoreError = session.restoreError, errorMessage == nil {
                            errorBanner(restoreError)
                        }

                        VStack(alignment: .leading, spacing: 16) {
                            field(title: "句柄", placeholder: "输入你的句柄", text: $handle, field: .handle)
                                .textContentType(.username)
                                .keyboardType(.asciiCapable)
                                .autocapitalization(.none)
                                .disableAutocorrection(true)
                            field(title: "密码", placeholder: "输入登录密码", text: $password, field: .password, secure: true)
                                .textContentType(.password)
                        }

                        if let errorMessage {
                            errorBanner(errorMessage)
                                .accessibilityIdentifier("login-error")
                        }

                        Button(action: submit) {
                            ZStack {
                                Text(isSubmitting ? "正在核对…" : "登录")
                                    .font(.headline)
                                    .opacity(isSubmitting ? 0 : 1)
                                if isSubmitting {
                                    ProgressView()
                                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                                }
                            }
                            .frame(maxWidth: .infinity)
                            .frame(minHeight: 50)
                        }
                        .buttonStyle(PrimaryButtonStyle())
                        .accessibilityIdentifier("login-submit")
                        .disabled(isSubmitting || handle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || password.isEmpty)
                    }
                    .padding(.horizontal, 24)
                    .padding(.bottom, 40)
                }
            }
            .navigationBarHidden(true)
        }
        .navigationViewStyle(.stack)
    }

    private func errorBanner(_ message: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundColor(AXTheme.danger)
            Text(message)
                .font(.callout)
                .foregroundColor(AXTheme.danger)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(AXTheme.danger.opacity(0.1))
        .cornerRadius(12)
    }

    private func field(title: String, placeholder: String, text: Binding<String>, field: Field, secure: Bool = false) -> some View {
        let isFocused = focusedField == field
        return VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.subheadline.weight(.medium))
                .foregroundColor(isFocused ? AXTheme.accent : AXTheme.secondaryText)
            Group {
                if secure {
                    SecureField(placeholder, text: text)
                        .focused($focusedField, equals: field)
                        .accessibilityIdentifier("login-password")
                        .accessibilityLabel("密码")
                } else {
                    TextField(placeholder, text: text)
                        .focused($focusedField, equals: field)
                        .accessibilityIdentifier("login-handle")
                        .accessibilityLabel("句柄")
                }
            }
            .font(.body)
            .foregroundColor(AXTheme.primaryText)
            .padding(.horizontal, 14)
            .frame(minHeight: 48)
            .background(AXTheme.elevated)
            .cornerRadius(14)
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .stroke(isFocused ? AXTheme.accent : AXTheme.separator, lineWidth: isFocused ? 1.5 : 1)
            )
        }
    }

    private func submit() {
        errorMessage = nil
        isSubmitting = true
        Task {
            do {
                try await session.login(handle: handle, password: password)
                AXHaptics.success()
            } catch {
                errorMessage = error.localizedDescription
            }
            isSubmitting = false
        }
    }
}

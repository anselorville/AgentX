import SwiftUI
import UIKit

enum AXHaptics {
    static func impact(_ style: UIImpactFeedbackGenerator.FeedbackStyle = .light) {
        let generator = UIImpactFeedbackGenerator(style: style)
        generator.impactOccurred()
    }

    static func success() {
        let generator = UINotificationFeedbackGenerator()
        generator.notificationOccurred(.success)
    }
}

struct AXPressButtonStyle: ButtonStyle {
    var scale: CGFloat = 0.96

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? scale : 1.0)
            .opacity(configuration.isPressed ? 0.88 : 1.0)
            .animation(.spring(response: 0.25, dampingFraction: 1.0), value: configuration.isPressed)
    }
}

struct AXPrimaryPillButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.bold))
            .lineLimit(1)
            .minimumScaleFactor(0.82)
            .foregroundColor(.white)
            .padding(.horizontal, 18)
            .padding(.vertical, 9)
            .background(
                Capsule()
                    .fill(AXTheme.accent.opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1.0) : 0.4))
            )
            .scaleEffect(configuration.isPressed ? 0.97 : 1.0)
            .animation(.spring(response: 0.22, dampingFraction: 1.0), value: configuration.isPressed)
    }
}

struct AXSecondaryPillButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.82)
            .foregroundColor(AXTheme.primaryText)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(
                Capsule()
                    .fill(AXTheme.elevated)
                    .overlay(Capsule().stroke(AXTheme.separator, lineWidth: 1))
            )
            .scaleEffect(configuration.isPressed ? 0.97 : 1.0)
            .animation(.spring(response: 0.22, dampingFraction: 1.0), value: configuration.isPressed)
    }
}

struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundColor(.white)
            .background(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(AXTheme.accent.opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1.0) : 0.38))
            )
            .scaleEffect(configuration.isPressed ? 0.98 : 1.0)
            .animation(.spring(response: 0.25, dampingFraction: 1.0), value: configuration.isPressed)
    }
}

struct AXHairlineDivider: View {
    var body: some View {
        Rectangle()
            .fill(AXTheme.separator)
            .frame(height: 0.6)
    }
}

struct AXAgentBadge: View {
    var host: String? = nil
    var runtime: String? = "hermes"

    var body: some View {
        Text(displayText)
            .font(.system(size: 10, weight: .semibold, design: .monospaced))
            .foregroundColor(AXTheme.secondaryText)
            .lineLimit(1)
            .truncationMode(.tail)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(AXTheme.mentionFill)
            .clipShape(Capsule())
            .fixedSize(horizontal: true, vertical: false)
            .layoutPriority(1.5)
            .accessibilityLabel(label.uppercased())
    }

    private var displayText: String {
        let upper = label.uppercased()
        guard upper.count > 12 else { return upper }
        return String(upper.prefix(11)) + "…"
    }

    private var label: String {
        AgentHostDisplay.badgeText(host: host, runtime: runtime)
    }
}

struct AXEmptyStateView: View {
    let icon: String
    let title: String
    var subtitle: String? = nil
    var titleIdentifier: String? = nil

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 34, weight: .light))
                .foregroundColor(AXTheme.secondaryText.opacity(0.75))
            Text(title)
                .font(.title3.weight(.semibold))
                .foregroundColor(AXTheme.primaryText)
                .accessibilityIdentifier(titleIdentifier ?? "")
            if let subtitle, !subtitle.isEmpty {
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundColor(AXTheme.secondaryText)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 36)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct ErrorState: View {
    let message: String
    var retry: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "wifi.exclamationmark")
                .font(.system(size: 30, weight: .light))
                .foregroundColor(AXTheme.secondaryText)
            Text(message)
                .font(.body)
                .foregroundColor(AXTheme.primaryText)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 28)
            Button("再试一次", action: retry)
                .buttonStyle(AXPrimaryPillButtonStyle())
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

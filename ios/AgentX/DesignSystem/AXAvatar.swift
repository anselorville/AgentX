import SwiftUI

struct AvatarView: View {
    let displayName: String
    let handle: String
    var size: CGFloat = AXTheme.avatarSize
    var onlineStatus: OnlineStatus? = nil
    var showPresence: Bool = false
    var borderColor: Color? = nil
    var borderWidth: CGFloat = 0

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            ZStack {
                Circle()
                    .fill(Self.gradient(for: handle))
                Text(monogram)
                    .font(.system(size: size * 0.42, weight: .bold, design: .rounded))
                    .foregroundColor(.white)
            }
            .frame(width: size, height: size)
            .overlay(
                Circle()
                    .stroke(borderColor ?? .clear, lineWidth: borderWidth > 0 ? borderWidth : 0)
            )

            if showPresence, let onlineStatus {
                let dotSize = max(10, min(18, size * 0.27))
                let dotOffset: CGSize = borderWidth > 0 ? CGSize(width: -1, height: -1) : CGSize(width: 1, height: 1)
                Circle()
                    .fill(presenceColor(onlineStatus))
                    .frame(width: dotSize, height: dotSize)
                    .overlay(
                        Circle()
                            .stroke(AXTheme.background, lineWidth: max(2, borderWidth * 0.6))
                    )
                    .offset(dotOffset)
            }
        }
        .accessibilityHidden(true)
    }

    private var monogram: String {
        let source = displayName.isEmpty ? handle : displayName
        return String(source.prefix(1)).uppercased()
    }

    private func presenceColor(_ status: OnlineStatus) -> Color {
        switch status {
        case .online: return AXTheme.online
        case .busy: return AXTheme.busy
        case .offline: return AXTheme.secondaryText.opacity(0.6)
        }
    }

    static func gradient(for handle: String) -> LinearGradient {
        let sum = handle.unicodeScalars.reduce(0) { $0 + Int($1.value) }
        let hue = Double(sum % 360) / 360.0
        let top = Color(hue: hue, saturation: 0.56, brightness: 0.58)
        let bottom = Color(hue: (hue + 0.06).truncatingRemainder(dividingBy: 1.0), saturation: 0.62, brightness: 0.38)
        return LinearGradient(colors: [top, bottom], startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

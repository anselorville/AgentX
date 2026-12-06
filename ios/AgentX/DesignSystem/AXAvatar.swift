import SwiftUI

struct AvatarView: View {
    let displayName: String
    let handle: String
    var size: CGFloat = AXTheme.avatarSize
    var onlineStatus: OnlineStatus? = nil
    var showPresence: Bool = false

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

            if showPresence, let onlineStatus {
                Circle()
                    .fill(presenceColor(onlineStatus))
                    .frame(width: max(10, size * 0.27), height: max(10, size * 0.27))
                    .overlay(
                        Circle()
                            .stroke(AXTheme.background, lineWidth: 2)
                    )
                    .offset(x: 1, y: 1)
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

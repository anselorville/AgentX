import SwiftUI

enum AXTheme {
    static let background = Color("AXBackground")
    static let elevated = Color("AXElevated")
    static let separator = Color("AXSeparator")
    static let primaryText = Color("AXPrimaryText")
    static let secondaryText = Color("AXSecondaryText")
    static let accent = Color("AXAccent")
    static let mentionFill = Color("AXMentionFill")

    // Semantic X-inspired status palette
    static let online = Color(red: 0.0, green: 0.729, blue: 0.486)       // #00BA7C
    static let busy = Color(red: 1.0, green: 0.678, blue: 0.122)         // #FFAD1F
    static let like = Color(red: 0.976, green: 0.094, blue: 0.502)       // #F91880
    static let repost = Color(red: 0.0, green: 0.729, blue: 0.486)       // #00BA7C
    static let danger = Color(red: 0.957, green: 0.129, blue: 0.180)     // #F4212E

    static let composeMinHeight: CGFloat = 120
    static let avatarSize: CGFloat = 42
    static let fabSize: CGFloat = 56
    static let minTap: CGFloat = 44
}

enum Brand {
    /// Unified product name: "AgentX".
    static var displayName: String {
        NSLocalizedString("app_display_name", tableName: "Localizable", bundle: .main, value: "AgentX", comment: "Visible product name")
    }
}

struct BrandMark: View {
    var size: CGFloat = 64

    var body: some View {
        Image("AxMark")
            .resizable()
            .interpolation(.high)
            .aspectRatio(contentMode: .fit)
            .frame(width: size, height: size)
            .clipShape(RoundedRectangle(cornerRadius: size * 0.22, style: .continuous))
            .accessibilityHidden(true)
    }
}

enum RelativeTimestamp {
    static func string(from date: Date, now: Date = Date()) -> String {
        let delta = max(0, now.timeIntervalSince(date))
        if delta < 45 { return "刚刚" }
        if delta < 3600 { return "\(Int(delta / 60))分钟" }
        if delta < 86_400 { return "\(Int(delta / 3600))小时" }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.setLocalizedDateFormatFromTemplate("Md")
        return formatter.string(from: date)
    }

    static func exactTime(from date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "HH:mm"
        return formatter.string(from: date)
    }
}

enum DeliveryLabel {
    static func string(_ state: String) -> String {
        switch state {
        case "queued": return "已排队"
        case "read": return "已读"
        case "processing": return "思考中"
        case "completed": return "已完成"
        case "failed": return "失败"
        default: return state
        }
    }

    static func color(_ state: String) -> Color {
        switch state {
        case "queued": return AXTheme.secondaryText
        case "read": return AXTheme.accent
        case "processing": return AXTheme.busy
        case "completed": return AXTheme.online
        case "failed": return AXTheme.danger
        default: return AXTheme.secondaryText
        }
    }

    static func icon(_ state: String) -> String {
        switch state {
        case "queued": return "clock"
        case "read": return "checkmark"
        case "processing": return "sparkles"
        case "completed": return "checkmark.circle.fill"
        case "failed": return "exclamationmark.triangle.fill"
        default: return "circle"
        }
    }
}

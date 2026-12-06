import SwiftUI

struct MentionText: View {
    let text: String
    let mentions: [MentionSpan]
    var onMention: (String) -> Void

    var body: some View {
        Text(attributed)
            .font(.body)
            .lineSpacing(3)
            .foregroundColor(AXTheme.primaryText)
            .accentColor(AXTheme.accent)
            .fixedSize(horizontal: false, vertical: true)
            .environment(\.openURL, OpenURLAction { url in
                if url.scheme == "agentx", url.host == "u", let handle = url.pathComponents.dropFirst().first, !handle.isEmpty {
                    onMention(handle)
                    return .handled
                }
                return .discarded
            })
    }

    private var attributed: AttributedString {
        var result = AttributedString()
        for segment in MentionParsing.segments(text: text, mentions: mentions) {
            switch segment {
            case .text(let value):
                var part = AttributedString(value)
                part.foregroundColor = AXTheme.primaryText
                result += part
            case .mention(let handle, let value):
                var part = AttributedString(value)
                part.foregroundColor = AXTheme.accent
                part.font = .body.weight(.medium)
                if let url = URL(string: "agentx://u/\(handle)") {
                    part.link = url
                }
                result += part
            }
        }
        return result
    }
}

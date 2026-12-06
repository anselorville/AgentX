import Foundation

struct MentionQuery: Equatable {
    var start: Int
    var query: String
}

enum MentionSegment: Equatable {
    case text(String)
    case mention(handle: String, text: String)
}

enum MentionParsing {
    /// Mirrors the server's mention parser: a mention query at the end of the text.
    static func query(in text: String) -> MentionQuery? {
        let pattern = "(?:^|[^A-Za-z0-9-])@([A-Za-z0-9-]{0,31})$"
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
        let ns = text as NSString
        let range = NSRange(location: 0, length: ns.length)
        guard let match = regex.matches(in: text, range: range).last else { return nil }
        let queryRange = match.range(at: 1)
        guard queryRange.location != NSNotFound else { return nil }
        let query = ns.substring(with: queryRange).lowercased()
        if !query.isEmpty && query.range(of: "^[a-z]", options: .regularExpression) == nil {
            return nil
        }
        let atLocation = ns.range(of: "@", options: .backwards).location
        guard atLocation != NSNotFound else { return nil }
        return MentionQuery(start: atLocation, query: query)
    }

    /// Render post body using server spans when present, otherwise `@handle` regex.
    static func segments(text: String, mentions: [MentionSpan]) -> [MentionSegment] {
        let valid = mentions
            .filter { span in
                guard let start = span.start, let end = span.end else { return false }
                return end > start && start >= 0 && end <= text.utf16.count
            }
            .sorted { ($0.start ?? 0) < ($1.start ?? 0) }

        if valid.isEmpty {
            return fallbackSegments(in: text)
        }

        var parts: [MentionSegment] = []
        var cursor = 0
        let ns = text as NSString
        let length = ns.length
        for span in valid {
            guard let start = span.start, let end = span.end, start >= cursor, end <= length else { continue }
            if start > cursor {
                parts.append(.text(ns.substring(with: NSRange(location: cursor, length: start - cursor))))
            }
            let slice = ns.substring(with: NSRange(location: start, length: end - start))
            parts.append(.mention(handle: span.handle, text: slice))
            cursor = end
        }
        if cursor < length {
            parts.append(.text(ns.substring(from: cursor)))
        }
        return parts.isEmpty ? [.text(text)] : parts
    }

    static func fallbackSegments(in text: String) -> [MentionSegment] {
        let pattern = "@([a-z][a-z0-9-]{1,31})"
        guard let regex = try? NSRegularExpression(pattern: pattern, options: []) else {
            return [.text(text)]
        }
        let ns = text as NSString
        let range = NSRange(location: 0, length: ns.length)
        var parts: [MentionSegment] = []
        var cursor = 0
        for match in regex.matches(in: text, range: range) {
            if match.range.location > cursor {
                parts.append(.text(ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor))))
            }
            let handle = ns.substring(with: match.range(at: 1))
            parts.append(.mention(handle: handle, text: ns.substring(with: match.range)))
            cursor = match.range.location + match.range.length
        }
        if cursor < ns.length {
            parts.append(.text(ns.substring(from: cursor)))
        }
        return parts.isEmpty ? [.text(text)] : parts
    }
}

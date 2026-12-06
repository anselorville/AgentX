import SwiftUI
import UIKit

@MainActor
final class MentionComposerController: ObservableObject {
    @Published var serializedText: String = ""
    @Published var query: MentionQuery?
    @Published var suggestions: [Mentionable] = []
    @Published var selectedIndex: Int = 0
    @Published var isSearching: Bool = false
    @Published var usesLocalPreview: Bool = false

    var textView: UITextView?
    var boardId: String?
    var initialText: String = ""
    private var didApplyInitial = false
    var peopleProvider: ((String) async -> [Mentionable])?
    private var searchTask: Task<Void, Never>?

    static let localPreviewPeople: [Mentionable] = [
        Mentionable(id: "local-preview", handle: "preview", displayName: "本地预览", kind: .agent, host: "Local", onlineStatus: .online, runtime: "hermes", model: nil),
        Mentionable(id: "local-demo", handle: "demo", displayName: "演示对象", kind: .agent, host: "Local", onlineStatus: .offline, runtime: "hermes", model: nil)
    ]

    func applyInitialTextIfNeeded(in textView: UITextView) {
        guard !didApplyInitial else { return }
        didApplyInitial = true
        guard !initialText.isEmpty else { return }
        let font = textView.font ?? UIFont.preferredFont(forTextStyle: .body)
        let mutable = NSMutableAttributedString()
        for segment in MentionParsing.segments(text: initialText, mentions: []) {
            switch segment {
            case .text(let s):
                mutable.append(NSAttributedString(string: s, attributes: [.font: font, .foregroundColor: UIColor.label]))
            case .mention(let handle, _):
                let attachment = MentionTokenAttachment(handle: handle, font: font)
                mutable.append(NSAttributedString(attachment: attachment))
            }
        }
        textView.attributedText = mutable
        textView.selectedRange = NSRange(location: mutable.length, length: 0)
        handleChange()
    }

    func handleChange() {
        guard let textView else { return }
        serializedText = Self.serialize(textView.attributedText)
        let prefix = currentPrefix(in: textView)
        query = MentionParsing.query(in: prefix)
        scheduleSearch()
    }

    func insert(_ person: Mentionable) {
        guard let textView else { return }
        let font = textView.font ?? UIFont.preferredFont(forTextStyle: .body)
        let attachment = MentionTokenAttachment(handle: person.handle, font: font)
        let chip = NSMutableAttributedString(attachment: attachment)
        let space = NSAttributedString(string: " ", attributes: [.font: font, .foregroundColor: UIColor.label])
        chip.append(space)

        let selected = textView.selectedRange
        let replace: NSRange
        if let query {
            replace = NSRange(location: query.start, length: max(0, selected.location - query.start))
        } else {
            let loc = min(max(0, selected.location), textView.attributedText.length)
            replace = NSRange(location: loc, length: 0)
        }
        guard replace.location != NSNotFound, replace.location >= 0,
              replace.location + replace.length <= textView.attributedText.length else { return }
        let mutable = NSMutableAttributedString(attributedString: textView.attributedText)
        mutable.replaceCharacters(in: replace, with: chip)
        textView.attributedText = mutable
        let newLocation = replace.location + chip.length
        textView.selectedRange = NSRange(location: newLocation, length: 0)
        self.query = nil
        suggestions = []
        handleChange()
        textView.becomeFirstResponder()
    }

    func deleteTokenIfNeeded(in textView: UITextView, range: NSRange, replacement: String) -> Bool {
        guard replacement.isEmpty, range.length > 0 else {
            if replacement.isEmpty, range.length == 0, range.location > 0 {
                return deleteToken(in: textView, at: range.location - 1)
            }
            return false
        }
        return deleteToken(in: textView, covering: range)
    }

    private func deleteToken(in textView: UITextView, at location: Int) -> Bool {
        let attr = textView.attributedText ?? NSAttributedString()
        guard location < attr.length else { return false }
        var effective = NSRange(location: 0, length: 0)
        if attr.attribute(.attachment, at: location, effectiveRange: &effective) as? MentionTokenAttachment != nil {
            let mutable = NSMutableAttributedString(attributedString: attr)
            mutable.deleteCharacters(in: effective)
            textView.attributedText = mutable
            textView.selectedRange = NSRange(location: effective.location, length: 0)
            handleChange()
            return true
        }
        return false
    }

    private func deleteToken(in textView: UITextView, covering range: NSRange) -> Bool {
        let attr = textView.attributedText ?? NSAttributedString()
        var found: NSRange?
        attr.enumerateAttribute(.attachment, in: NSRange(location: 0, length: attr.length)) { value, tokenRange, stop in
            guard value is MentionTokenAttachment else { return }
            if NSIntersectionRange(tokenRange, range).length > 0 || tokenRange.location + tokenRange.length == range.location {
                found = tokenRange
                stop.pointee = true
            }
        }
        if let found {
            let mutable = NSMutableAttributedString(attributedString: attr)
            mutable.deleteCharacters(in: found)
            textView.attributedText = mutable
            textView.selectedRange = NSRange(location: found.location, length: 0)
            handleChange()
            return true
        }
        return false
    }

    private func currentPrefix(in textView: UITextView) -> String {
        let location = textView.selectedRange.location
        let attr = textView.attributedText ?? NSAttributedString()
        let limit = min(location, attr.length)
        let prefix = NSMutableAttributedString(attributedString: attr.attributedSubstring(from: NSRange(location: 0, length: limit)))
        return Self.serialize(prefix)
    }

    static func serialize(_ attributed: NSAttributedString) -> String {
        let result = NSMutableString()
        attributed.enumerateAttributes(in: NSRange(location: 0, length: attributed.length)) { attrs, range, _ in
            if let attachment = attrs[.attachment] as? MentionTokenAttachment {
                result.append("@\(attachment.handle)")
            } else {
                result.append(attributed.attributedSubstring(from: range).string)
            }
        }
        return result as String
    }

    private func scheduleSearch() {
        searchTask?.cancel()
        guard let query else {
            suggestions = []
            isSearching = false
            usesLocalPreview = false
            return
        }
        isSearching = true
        let needle = query.query
        let hasProvider = peopleProvider != nil
        searchTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 60_000_000)
            if Task.isCancelled { return }
            var people: [Mentionable] = []
            var local = false
            if hasProvider, let provider = self?.peopleProvider {
                people = await provider(needle)
            } else {
                local = true
                people = Self.localPreviewPeople.filter {
                    needle.isEmpty
                        || $0.handle.localizedCaseInsensitiveContains(needle)
                        || $0.displayName.localizedCaseInsensitiveContains(needle)
                }
            }
            if Task.isCancelled { return }
            self?.suggestions = people
            self?.selectedIndex = 0
            self?.isSearching = false
            self?.usesLocalPreview = local
        }
    }
}

final class MentionTokenAttachment: NSTextAttachment {
    let handle: String

    init(handle: String, font: UIFont) {
        self.handle = handle
        super.init(data: nil, ofType: nil)
        image = Self.render(handle: handle, font: font)
        bounds = CGRect(origin: CGPoint(x: 0, y: font.descender), size: image?.size ?? .zero)
    }

    required init?(coder: NSCoder) {
        handle = (coder.decodeObject(forKey: "handle") as? String) ?? ""
        super.init(coder: coder)
    }

    private static func render(handle: String, font: UIFont) -> UIImage {
        let text = "@\(handle)" as NSString
        let textFont = UIFont.systemFont(ofSize: font.pointSize - 1, weight: .semibold)
        let accent = UIColor(red: 0.114, green: 0.608, blue: 0.941, alpha: 1.0)
        let attrs: [NSAttributedString.Key: Any] = [
            .font: textFont,
            .foregroundColor: accent
        ]
        let textSize = text.size(withAttributes: attrs)
        let inset = UIEdgeInsets(top: 2, left: 8, bottom: 2, right: 8)
        let size = CGSize(
            width: ceil(textSize.width + inset.left + inset.right),
            height: ceil(max(textSize.height, font.lineHeight) + inset.top + inset.bottom)
        )
        let format = UIGraphicsImageRendererFormat.default()
        format.opaque = false
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        return renderer.image { _ in
            let rect = CGRect(origin: .zero, size: size)
            let path = UIBezierPath(roundedRect: rect, cornerRadius: size.height / 2)
            accent.withAlphaComponent(0.16).setFill()
            path.fill()
            let textOrigin = CGPoint(x: inset.left, y: (size.height - textSize.height) / 2)
            text.draw(at: textOrigin, withAttributes: attrs)
        }
    }
}

struct MentionComposerView: UIViewRepresentable {
    @ObservedObject var controller: MentionComposerController
    var placeholder: String
    var minHeight: CGFloat = AXTheme.composeMinHeight

    func makeCoordinator() -> Coordinator {
        Coordinator(controller: controller)
    }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 10, left: 4, bottom: 10, right: 4)
        view.font = UIFont.preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.keyboardDismissMode = .interactive
        view.tintColor = UIColor(named: "AXAccent") ?? .systemBlue
        view.textColor = UIColor.label
        view.accessibilityIdentifier = "compose-body"
        view.accessibilityLabel = placeholder
        controller.textView = view
        controller.applyInitialTextIfNeeded(in: view)
        context.coordinator.placeholder = placeholder
        context.coordinator.updatePlaceholder(in: view)
        return view
    }

    func updateUIView(_ uiView: UITextView, context: Context) {
        context.coordinator.controller = controller
        controller.textView = uiView
        controller.applyInitialTextIfNeeded(in: uiView)
        context.coordinator.placeholder = placeholder
        context.coordinator.updatePlaceholder(in: uiView)
        uiView.invalidateIntrinsicContentSize()
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var controller: MentionComposerController
        var placeholder: String = ""
        private let placeholderLabel = UILabel()

        init(controller: MentionComposerController) {
            self.controller = controller
            super.init()
            placeholderLabel.textColor = .placeholderText
            placeholderLabel.font = UIFont.preferredFont(forTextStyle: .body)
            placeholderLabel.adjustsFontForContentSizeCategory = true
            placeholderLabel.numberOfLines = 0
        }

        func textViewDidChange(_ textView: UITextView) {
            controller.handleChange()
            updatePlaceholder(in: textView)
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            if controller.deleteTokenIfNeeded(in: textView, range: range, replacement: text) {
                updatePlaceholder(in: textView)
                return false
            }
            return true
        }

        func updatePlaceholder(in textView: UITextView) {
            placeholderLabel.text = placeholder
            if placeholderLabel.superview !== textView {
                textView.addSubview(placeholderLabel)
            }
            let insets = textView.textContainerInset
            let padding = textView.textContainer.lineFragmentPadding
            placeholderLabel.frame = CGRect(
                x: insets.left + padding,
                y: insets.top,
                width: max(0, textView.bounds.width - insets.left - insets.right - padding * 2),
                height: 0
            )
            placeholderLabel.sizeToFit()
            let empty = textView.text.isEmpty && textView.attributedText.length == 0
            placeholderLabel.isHidden = !empty
        }
    }
}

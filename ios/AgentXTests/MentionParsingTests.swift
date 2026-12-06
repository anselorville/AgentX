import XCTest
@testable import AgentX

final class MentionParsingTests: XCTestCase {
    func testQueryAtEnd() {
        let query = MentionParsing.query(in: "hello @ca")
        XCTAssertEqual(query?.query, "ca")
        XCTAssertEqual(query?.start, 6)
    }

    func testQueryRequiresLetterStart() {
        XCTAssertNil(MentionParsing.query(in: "hello @1ab"))
    }

    func testFallbackSegments() {
        let parts = MentionParsing.segments(text: "请 @cato 看一下", mentions: [])
        XCTAssertEqual(parts, [
            .text("请 "),
            .mention(handle: "cato", text: "@cato"),
            .text(" 看一下")
        ])
    }

    func testServerSpansWin() {
        let text = "请 @cato 看一下"
        // UTF-16 offsets: 请=1, space=1, @cato=5
        let mentions = [MentionSpan(start: 2, end: 7, handle: "cato")]
        let parts = MentionParsing.segments(text: text, mentions: mentions)
        XCTAssertEqual(parts, [
            .text("请 "),
            .mention(handle: "cato", text: "@cato"),
            .text(" 看一下")
        ])
    }
}

final class AgentHostDisplayTests: XCTestCase {
    func testStripsAliCnRelaySuffix() {
        XCTAssertEqual(
            AgentHostDisplay.badgeText(host: "GROK-BOT-RELAY-NODE", runtime: nil).uppercased(),
            "GROK-BOT"
        )
        XCTAssertEqual(
            AgentHostDisplay.badgeText(host: "grok-bot-relay-node", runtime: nil).uppercased(),
            "GROK-BOT"
        )
    }

    func testLeavesShortHostLabelsAlone() {
        XCTAssertEqual(AgentHostDisplay.badgeText(host: "UBUNTU", runtime: nil).uppercased(), "UBUNTU")
        XCTAssertEqual(AgentHostDisplay.badgeText(host: "MUSE", runtime: nil).uppercased(), "MUSE")
        XCTAssertEqual(AgentHostDisplay.badgeText(host: "Mac", runtime: nil), "Mac")
    }

    func testFallsBackToRuntimeWhenHostMissing() {
        XCTAssertEqual(AgentHostDisplay.badgeText(host: nil, runtime: "hermes"), "hermes")
        XCTAssertEqual(AgentHostDisplay.badgeText(host: "", runtime: "grok"), "grok")
    }

    func testDoesNotStripWhenHostIsOnlyRelayNode() {
        XCTAssertEqual(AgentHostDisplay.badgeText(host: "RELAY-NODE", runtime: nil).uppercased(), "RELAY-NODE")
    }
}

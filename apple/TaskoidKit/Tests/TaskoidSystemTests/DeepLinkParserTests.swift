import Foundation
import TaskoidSystem
import Testing

private let bits = "01arz3ndektsv4rrffq69g5fav"
private let widgetStore = String(repeating: "abcd", count: 16)

struct DeepLinkParserTests {
    @Test(arguments: [
        ("taskoid://task/tsk_\(bits)", DeepLink.task("tsk_\(bits)")),
        ("taskoid://task/ABCDEF-123", .task("ABCDEF-123")),
        ("taskoid://epic/epc_\(bits)", .epic("epc_\(bits)")),
        ("taskoid://project/prj_\(bits)", .project("prj_\(bits)")),
        ("taskoid://project/AB", .project("AB")),
        ("taskoid://worklog/wl_\(bits)", .workLog("wl_\(bits)")),
        ("taskoid://worklog/wlg_\(bits)", .workLog("wl_\(bits)")),
        ("taskoid://view/today", .view(.today)),
        ("taskoid://view/inbox", .view(.inbox)),
        ("taskoid://view/upcoming", .view(.upcoming)),
        ("taskoid://view/portfolio", .view(.portfolio)),
        ("taskoid://view/overview", .view(.overview)),
        ("taskoid://add", .add(.init())),
        ("taskoid://add?due=&title=", .add(.init(title: "", due: ""))),
        ("taskoid://add?title=%C5%BB%C3%B3%C5%82%C4%87%20%26%20%23%20a%2Bb&project=APP&due=2026-12-11",
         .add(.init(title: "Żółć & # a+b", project: "APP", due: "2026-12-11"))),
        ("taskoid://add?title=Kupi%C4%87+mleko", .add(.init(title: "Kupić mleko"))),
        ("taskoid://add?due=2026-12-11T12%3A30%3A00%2B01%3A00", .add(.init(due: "2026-12-11T12:30:00+01:00"))),
        ("taskoid://add?project=prj_\(bits)", .add(.init(project: "prj_\(bits)"))),
    ]) func acceptsAndRoundTrips(_ raw: String, _ expected: DeepLink) throws {
        #expect(try DeepLinkParser.parse(raw) == expected)
        #expect(try DeepLinkParser.parse(#require(expected.url)) == expected)
    }

    @Test(arguments: [
        "", "taskoid:", "taskoid://", "https://taskoid.example/task/APP-1", "taskoid:/task/APP-1", "taskoid:///task/APP-1",
        "TASKOID://task/APP-1", "taskoid://Task/APP-1", "taskoid://task", "taskoid://task/", "taskoid://task//APP-1",
        "taskoid://task/APP-1/", "taskoid://task/APP-1/extra", "taskoid://task/../APP-1", "taskoid://task/%2e%2e/APP-1",
        "taskoid://task/APP-1%2F..", "taskoid://task/%41PP-1", "taskoid://task/APP-1\\..", "taskoid://task@evil/APP-1",
        "taskoid://user:pass@task/APP-1", "taskoid://task:5678/APP-1", "taskoid://add@task/APP-1", "taskoid://add/",
        "taskoid://add//", "taskoid://add?", "taskoid://add?title", "taskoid://add?title=ok&", "taskoid://add?title=ok&&due=now",
        "taskoid://add?title=ok&title=duplicate", "taskoid://add?TITLE=case", "taskoid://add?project=", "taskoid://add?project=P",
        "taskoid://add?project=ABC123", "taskoid://add?project=lower", "taskoid://add?project=tsk_\(bits)",
        "taskoid://add?title=%FF", "taskoid://add?title=%00", "taskoid://add?due=%0D%0A", "taskoid://add?title=%7f",
        "taskoid://add?title=%C2%85", "taskoid://add?title=%E2%80%AE", "taskoid://add?title=hi\0", "taskoid://add?title=hi\n",
        "taskoid://add?title=%2", "taskoid://add?title=visible#fragment", "taskoid://task/APP-1#", "taskoid://view/today#?token=redacted",
        "taskoid://view/settings", "taskoid://view/upcoming/today", "taskoid://project/A", "taskoid://project/ABCDEFG",
        "taskoid://task/APP-0", "taskoid://task/APP-01", "taskoid://task/A-1", "taskoid://task/ABCDEFG-1", "taskoid://task/ÄPP-1",
        "taskoid://task/aPP-1", "taskoid://task/APP-１", "taskoid://task/prj_\(bits)", "taskoid://task/tsk_\(bits.uppercased())",
        "taskoid://task/tsk_8\(bits.dropFirst())", "taskoid://task/tsk_\(bits.dropLast())", "taskoid://task/tsk_\(bits)0",
        "taskoid://task/tsk_\(bits.dropLast())i", "taskoid://task/tsk_\(bits.dropLast())l", "taskoid://task/tsk_\(bits.dropLast())o",
        "taskoid://task/tsk_\(bits.dropLast())u", "taskoid://epic/EP-1", "taskoid://project/APP-1", "taskoid://worklog/wl_8\(bits.dropFirst())",
        "taskoid://worklog/epc_\(bits)", "taskoid://unknown/APP-1",
    ]) func malformedLinksAreRejected(_ raw: String) {
        #expect(throws: DeepLinkError.self) { try DeepLinkParser.parse(raw) }
    }

    @Test func workLogURLsAlwaysUseTheCanonicalPrefix() {
        let canonical = "taskoid://worklog/wl_\(bits)"
        #expect(DeepLink.workLog("wlg_\(bits)").url?.absoluteString == canonical)
        #expect(DeepLink.workLog("wl_\(bits)").url?.absoluteString == canonical)
    }

    @Test(arguments: ["origin", "token", "url", "unknown", "%74oken", "%6frigin", "title", "project", "due"])
    func rejectsUnexpectedQueryEverywhere(_ key: String) {
        let nonCapture = ["task/APP-1", "epic/epc_\(bits)", "project/APP", "worklog/wlg_\(bits)", "view/today"]
        for path in nonCapture {
            #expect(throws: DeepLinkError.query) { try DeepLinkParser.parse("taskoid://\(path)?\(key)=value") }
        }
        if !["title", "project", "due"].contains(key) {
            #expect(throws: DeepLinkError.query) { try DeepLinkParser.parse("taskoid://add?title=ok&\(key)=value") }
        }
    }

    @Test(arguments: [
        "store=\(String(repeating: "ABCD", count: 16))",
        "store=\(widgetStore.dropLast(2))gz",
        "store=",
        "",
        "store",
        "store=\(widgetStore.dropLast())",
        "store=\(widgetStore)0",
        "store=\(widgetStore)&token=unexpected",
        "%73tore=\(widgetStore)",
        "store=\(widgetStore)&store=\(widgetStore)",
    ]) func rejectsMalformedWidgetStoreQuery(_ query: String) {
        #expect(throws: DeepLinkError.query) { try DeepLinkParser.parse("taskoid://task/APP-1?\(query)") }
    }

    @Test(arguments: ["epic/epc_\(bits)", "project/APP", "worklog/wl_\(bits)", "view/today"])
    func rejectsWidgetStoreOutsideTaskRoute(_ path: String) {
        #expect(throws: DeepLinkError.query) { try DeepLinkParser.parse("taskoid://\(path)?store=\(widgetStore)") }
    }

    @Test func fieldLimitsCountUTF16LikeTheDomain() throws {
        let title = String(repeating: "🚲", count: 250)
        let due = String(repeating: "x", count: 64)
        let capture = DeepLink.add(.init(title: title, project: "INB", due: due))
        #expect(try DeepLinkParser.parse(#require(capture.url)) == capture)
        let escaped = try #require(capture.url).absoluteString
        #expect(throws: DeepLinkError.fieldLength) { try DeepLinkParser.parse(escaped + "x") }
        #expect(throws: DeepLinkError.fieldLength) {
            try DeepLinkParser.parse("taskoid://add?title=" + String(repeating: "x", count: 501))
        }
        #expect(DeepLink.add(.init(title: title + "a")).url == nil)
    }
}

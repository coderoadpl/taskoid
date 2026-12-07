import Foundation
import Testing
import TaskoidStore

actor StoreTestGate {
    static let shared = StoreTestGate()

    private var held = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func acquire() async {
        guard held else {
            held = true
            return
        }
        await withCheckedContinuation { waiters.append($0) }
    }

    func release() {
        if waiters.isEmpty {
            held = false
        } else {
            waiters.removeFirst().resume()
        }
    }
}

// Database suspension is a process-wide notification and Swift Testing runs tests in parallel in one
// process, so every test that opens a store takes this gate to keep a suspension from leaking into others.
struct StoreExclusiveTrait: TestTrait, SuiteTrait, TestScoping {
    var isRecursive: Bool { true }

    func provideScope(
        for test: Test,
        testCase: Test.Case?,
        performing function: @Sendable () async throws -> Void
    ) async throws {
        guard testCase != nil else {
            try await function()
            return
        }
        await StoreTestGate.shared.acquire()
        do {
            try await function()
        } catch {
            await StoreTestGate.shared.release()
            throw error
        }
        await StoreTestGate.shared.release()
    }
}

extension Trait where Self == StoreExclusiveTrait {
    static var storeExclusive: Self { Self() }
}

final class TemporaryDirectory: Sendable {
    let url: URL

    init() throws {
        url = FileManager.default.temporaryDirectory.appending(path: "taskoid-store-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    }

    var databaseURL: URL {
        url.appending(path: "\(StoreFixture.identity.key.rawValue).sqlite", directoryHint: .notDirectory)
    }

    deinit {
        try? FileManager.default.removeItem(at: url)
    }
}

enum StoreFixture {
    static let identity = StoreIdentity(origin: "https://taskoid.test", principalId: "usr_probe", workspaceId: "wsp_probe")

    static func task(id: String, title: String, description: String = "", rank: String = "a0") -> TaskRecord {
        TaskRecord(
            id: id,
            projectId: "prj_inbox",
            rank: rank,
            statusCategory: "todo",
            title: title,
            description: description,
            json: Data(#"{"id":"\#(id)"}"#.utf8)
        )
    }

    static func widgetRows(seq: Int, count: Int = WidgetKind.today.rowLimit) -> [WidgetRow] {
        (0..<count).map { WidgetRow(entityId: "tsk_\($0)", title: "seq:\(seq)") }
    }

    static func entry(_ text: String) -> NewOutboxEntry {
        NewOutboxEntry(kind: .quickCapture, payload: Data(#"{"text":"\#(text)"}"#.utf8), rawText: text, createdAt: Date())
    }

    static func open(_ databaseURL: URL, identity: StoreIdentity = identity) throws -> GRDBTaskoidStore {
        try GRDBTaskoidStore.open(at: databaseURL, identity: identity)
    }

    static func publish(seq: Int, to store: GRDBTaskoidStore) async throws {
        let rows = widgetRows(seq: seq)
        let task = task(id: "tsk_probe", title: "seq:\(seq)")
        let entry = entry("seq \(seq)")
        try await store.write { transaction in
            try transaction.upsert(task)
            try transaction.enqueue(entry)
            try transaction.rewriteWidgets(.today, rows: rows)
            try transaction.setMeta(.cursorSeq, "\(seq)")
        }
    }

    static func fileSize(_ url: URL) throws -> Int {
        let attributes = try FileManager.default.attributesOfItem(atPath: url.path(percentEncoded: false))
        return (attributes[.size] as? NSNumber)?.intValue ?? -1
    }

    static func exists(_ url: URL) -> Bool {
        FileManager.default.fileExists(atPath: url.path(percentEncoded: false))
    }
}

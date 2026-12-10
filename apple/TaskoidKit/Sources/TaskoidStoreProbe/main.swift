import Foundation
import TaskoidStore

struct ProbeReport: Codable {
    var mode: String
    var reads = 0
    var inconsistentReads = 0
    var distinctSeqs = 0
    var lastSeq: String?
    var reachedTarget = false
    var written = 0
    var claimed: Bool?
    var busy = 0
    var locked = 0
    var suspended = 0
    var otherErrors = 0
    var errorSamples: [String] = []

    init(mode: String) {
        self.mode = mode
    }

    var failureCount: Int { busy + locked + suspended + otherErrors }

    mutating func record(_ error: any Error) {
        switch StoreFailure(error) {
        case .busy: busy += 1
        case .locked: locked += 1
        case .suspended: suspended += 1
        case .other: otherErrors += 1
        }
        if errorSamples.count < 5 {
            errorSamples.append(String(describing: error))
        }
    }
}

struct Arguments {
    let mode: String
    private let values: [String: String]

    init(_ arguments: [String]) throws {
        guard let mode = arguments.first else { throw ProbeError.usage }
        self.mode = mode
        var values: [String: String] = [:]
        var rest = arguments.dropFirst()
        while let flag = rest.popFirst() {
            guard flag.hasPrefix("--"), let value = rest.popFirst() else { throw ProbeError.usage }
            values[String(flag.dropFirst(2))] = value
        }
        self.values = values
    }

    func string(_ name: String) throws -> String {
        guard let value = values[name] else { throw ProbeError.missing(name) }
        return value
    }

    func int(_ name: String) throws -> Int {
        guard let value = Int(try string(name)) else { throw ProbeError.missing(name) }
        return value
    }

    var checkpointSeqs: Set<String> {
        Set((values["checkpoint-seqs"] ?? "").split(separator: ",").map(String.init))
    }

    var path: URL {
        get throws { URL(filePath: try string("path")) }
    }

    var identity: StoreIdentity {
        get throws {
            StoreIdentity(origin: try string("origin"), principalId: try string("principal"), workspaceId: try string("workspace"))
        }
    }
}

enum ProbeError: Error {
    case usage
    case missing(String)
    case storeMissing
}

func emit(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

func awaitGo() {
    emit("ready")
    _ = readLine()
}

func runRead(_ arguments: Arguments) throws -> ProbeReport {
    var report = ProbeReport(mode: "read")
    let untilSeq = try arguments.string("until-seq")
    let expectedRows = try arguments.int("expect-rows")
    let deadline = ContinuousClock.now.advanced(by: .seconds(try arguments.int("deadline-seconds")))
    guard let reader = try WidgetProjectionReader.open(at: try arguments.path) else { throw ProbeError.storeMissing }
    defer { try? reader.close() }
    awaitGo()
    var seen = Set<String>()
    var checkpoints = arguments.checkpointSeqs
    while !report.reachedTarget && ContinuousClock.now < deadline {
        do {
            let snapshot = try reader.snapshot(.today)
            report.reads += 1
            let seq = snapshot.cursorSeq ?? ""
            let consistent = snapshot.rows.count == expectedRows && snapshot.rows.allSatisfy { $0.title == "seq:\(seq)" }
            if !consistent {
                report.inconsistentReads += 1
            }
            seen.insert(seq)
            if checkpoints.remove(seq) != nil {
                emit("seq:\(seq)")
            }
            report.lastSeq = seq
            report.reachedTarget = seq == untilSeq
        } catch {
            report.record(error)
        }
    }
    report.distinctSeqs = seen.count
    return report
}

func runWrite(_ arguments: Arguments) async throws -> ProbeReport {
    var report = ProbeReport(mode: "write")
    let path = try arguments.path
    let identity = try arguments.identity
    let count = try arguments.int("count")
    let prefix = try arguments.string("prefix")
    try GRDBTaskoidStore.open(at: path, identity: identity).close()
    awaitGo()
    for index in 0..<count {
        do {
            let store = try GRDBTaskoidStore.open(at: path, identity: identity)
            let entry = NewOutboxEntry(
                kind: .quickCapture,
                payload: Data(#"{"source":"\#(prefix)"}"#.utf8),
                rawText: "\(prefix) \(index)",
                createdAt: Date()
            )
            _ = try await store.write { transaction in try transaction.enqueue(entry) }
            try store.close()
            report.written += 1
        } catch {
            report.record(error)
        }
    }
    return report
}

func runClaim(_ arguments: Arguments) async throws -> ProbeReport {
    var report = ProbeReport(mode: "claim")
    let store = try GRDBTaskoidStore.open(at: try arguments.path, identity: try arguments.identity)
    defer { try? store.close() }
    let id = Int64(try arguments.int("id"))
    let lease = OutboxLease(owner: try arguments.string("owner"), duration: Double(try arguments.int("lease-ms")) / 1000)
    let now = Date(storeMilliseconds: Int64(try arguments.int("now-ms")))
    awaitGo()
    do {
        report.claimed = try await store.outbox.claim(id: id, lease: lease, now: now) != nil
    } catch {
        report.record(error)
    }
    return report
}

func run() async -> Int32 {
    do {
        let arguments = try Arguments(Array(CommandLine.arguments.dropFirst()))
        let report: ProbeReport
        switch arguments.mode {
        case "read": report = try runRead(arguments)
        case "write": report = try await runWrite(arguments)
        case "claim": report = try await runClaim(arguments)
        default: throw ProbeError.usage
        }
        emit(String(decoding: try JSONEncoder().encode(report), as: UTF8.self))
        let incomplete = report.mode == "read" && !report.reachedTarget
        return report.failureCount == 0 && report.inconsistentReads == 0 && !incomplete ? 0 : 1
    } catch {
        FileHandle.standardError.write(Data("TaskoidStoreProbe: \(error)\n".utf8))
        return 2
    }
}

exit(await run())

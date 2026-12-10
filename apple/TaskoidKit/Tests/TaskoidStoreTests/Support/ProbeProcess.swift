#if os(macOS)
import Darwin
import Foundation
import Synchronization
import TaskoidStore

struct ProbeResult: Decodable {
    var mode: String
    var reads: Int
    var inconsistentReads: Int
    var distinctSeqs: Int
    var lastSeq: String?
    var reachedTarget: Bool
    var written: Int
    var claimed: Bool?
    var busy: Int
    var locked: Int
    var suspended: Int
    var otherErrors: Int
    var errorSamples: [String]
}

struct ProbeOutcome {
    var status: Int32
    var result: ProbeResult?
    var standardError: String
}

enum ProbeFailure: Error, CustomStringConvertible {
    case executableNotFound(String)
    case exitedBeforeReady(status: Int32, standardError: String)
    case missingSequence(Int, output: String?)

    var description: String {
        switch self {
        case .executableNotFound(let start): "TaskoidStoreProbe not found in any ancestor of \(start)"
        case .exitedBeforeReady(let status, let standardError): "probe exited (\(status)) before ready: \(standardError)"
        case .missingSequence(let seq, let output): "expected probe sequence \(seq), received \(output ?? "EOF")"
        }
    }
}

final class ExitSignal: Sendable {
    private struct State {
        var status: Int32?
        var waiters: [CheckedContinuation<Int32, Never>] = []
    }

    private let state = Mutex(State())

    func fire(_ status: Int32) {
        let waiters = state.withLock { state in
            state.status = status
            defer { state.waiters = [] }
            return state.waiters
        }
        for waiter in waiters {
            waiter.resume(returning: status)
        }
    }

    func wait() async -> Int32 {
        await withCheckedContinuation { continuation in
            let status = state.withLock { state in
                if state.status == nil {
                    state.waiters.append(continuation)
                }
                return state.status
            }
            if let status {
                continuation.resume(returning: status)
            }
        }
    }
}

// Process.waitUntilExit blocks a cooperative thread and was seen to never return under swift test --parallel,
// so exits are observed through terminationHandler.
final class ProbeProcess {
    private let process = Process()
    private let exit = ExitSignal()
    private let input = Pipe()
    private let output = Pipe()
    private let errors = Pipe()
    private var lines: AsyncLineSequence<FileHandle.AsyncBytes>.AsyncIterator

    private init(arguments: [String]) throws {
        process.executableURL = try Self.executableURL()
        process.arguments = arguments
        process.standardInput = input
        process.standardOutput = output
        process.standardError = errors
        lines = output.fileHandleForReading.bytes.lines.makeAsyncIterator()
        process.terminationHandler = { [exit] process in exit.fire(process.terminationStatus) }
        try process.run()
    }

    deinit {
        if process.isRunning {
            process.terminate()
        }
    }

    static func launch(_ arguments: [String]) async throws -> ProbeProcess {
        let probe = try ProbeProcess(arguments: arguments)
        try await probe.awaitReady()
        return probe
    }

    static func identityArguments(_ identity: StoreIdentity = StoreFixture.identity) -> [String] {
        ["--origin", identity.origin, "--principal", identity.principalId, "--workspace", identity.workspaceId]
    }

    func go() throws {
        try input.fileHandleForWriting.write(contentsOf: Data("go\n".utf8))
        try input.fileHandleForWriting.close()
    }

    func awaitSequence(_ seq: Int) async throws {
        let output = try await lines.next()
        guard output == "seq:\(seq)" else {
            throw ProbeFailure.missingSequence(seq, output: output)
        }
    }

    func finish() async throws -> ProbeOutcome {
        var last: String?
        while let line = try await lines.next() {
            last = line
        }
        let status = await exit.wait()
        let result = try last.map { try JSONDecoder().decode(ProbeResult.self, from: Data($0.utf8)) }
        return ProbeOutcome(status: status, result: result, standardError: readErrors())
    }

    private func awaitReady() async throws {
        while let line = try await lines.next() {
            if line == "ready" {
                return
            }
        }
        throw ProbeFailure.exitedBeforeReady(status: await exit.wait(), standardError: readErrors())
    }

    private func readErrors() -> String {
        let data = (try? errors.fileHandleForReading.readToEnd()) ?? nil
        return data.map { String(decoding: $0, as: UTF8.self) } ?? ""
    }

    // The probe is built next to the test bundle (SwiftPM .build/<config>/, Xcode Build/Products/<config>/),
    // so walking up from the image that holds this code finds it without a host-specific path.
    private static func executableURL() throws -> URL {
        var info = Dl_info()
        guard dladdr(#dsohandle, &info) != 0, let imagePath = info.dli_fname else {
            throw ProbeFailure.executableNotFound("#dsohandle")
        }
        let start = URL(filePath: String(cString: imagePath))
        var directory = start.deletingLastPathComponent()
        while directory.pathComponents.count > 1 {
            let candidate = directory.appending(path: "TaskoidStoreProbe", directoryHint: .notDirectory)
            var isDirectory: ObjCBool = false
            let path = candidate.path(percentEncoded: false)
            if FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory), !isDirectory.boolValue,
               FileManager.default.isExecutableFile(atPath: path) {
                return candidate
            }
            directory = directory.deletingLastPathComponent()
        }
        throw ProbeFailure.executableNotFound(start.path(percentEncoded: false))
    }
}
#endif

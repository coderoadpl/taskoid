import Foundation
import OpenAPIRuntime

package struct DateTranscoding: DateTranscoder {
    private let fractional = ISO8601DateTranscoder.iso8601WithFractionalSeconds
    private let whole = ISO8601DateTranscoder.iso8601

    package init() {}

    package func encode(_ date: Date) throws -> String {
        try fractional.encode(date)
    }

    package func decode(_ text: String) throws -> Date {
        if let match = text.wholeMatch(of: /([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2})(?::([0-9]{2})(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})/) {
            let (_, minute, seconds, fraction, zone) = match.output
            let base = try whole.decode("\(minute):\(seconds ?? "00")\(zone)")
            return base.addingTimeInterval(fraction.flatMap { Double("0\($0)") } ?? 0)
        }
        do {
            return try fractional.decode(text)
        } catch {
            return try whole.decode(text)
        }
    }
}

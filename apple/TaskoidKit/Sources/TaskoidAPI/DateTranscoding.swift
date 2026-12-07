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
        do {
            return try fractional.decode(text)
        } catch {
            return try whole.decode(text)
        }
    }
}

import Foundation
import TaskoidSync

@MainActor
package protocol LinkOpener {
    func open(_ url: URL) -> Bool
}

@MainActor
package protocol PasteboardWriter {
    func write(_ value: String) -> Bool
}

@MainActor
package struct WorkLogActions {
    private let links: any LinkOpener
    private let pasteboard: any PasteboardWriter

    package init(links: any LinkOpener, pasteboard: any PasteboardWriter) {
        self.links = links
        self.pasteboard = pasteboard
    }

    package static func buttonTitle(for action: EpicWorkLog.Action) -> String {
        switch action {
        case .url: return String(localized: "Open thread")
        case .terminal: return String(localized: "Copy resume command")
        case .copy(let value, _):
            guard let url = URLComponents(string: value), url.scheme != nil, let host = url.host, !host.isEmpty else { return String(localized: "Copy ID") }
            return String(localized: "Copy link")
        }
    }

    package func perform(_ action: EpicWorkLog.Action) -> Bool {
        switch action {
        case .url(let raw):
            guard let url = URL(string: raw, encodingInvalidCharacters: false), url.scheme?.lowercased() == "https",
                  let host = url.host(), !host.isEmpty, url.user() == nil, url.password() == nil else { return false }
            return links.open(url)
        case .terminal(let argv):
            guard let executable = argv.first, !executable.isEmpty, !argv.contains(where: { $0.contains("\0") }) else { return false }
            return pasteboard.write(argv.map(Self.shellWord).joined(separator: " "))
        case .copy(let value, _):
            return pasteboard.write(value)
        }
    }

    private static func shellWord(_ argument: String) -> String {
        let safe = argument.utf8.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || [45, 46, 47, 58, 95].contains($0)
        }
        return !argument.isEmpty && safe ? argument : "'" + argument.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }
}

#if os(macOS)
import AppKit

package struct WorkspaceLinkOpener: LinkOpener {
    package init() {}

    package func open(_ url: URL) -> Bool { NSWorkspace.shared.open(url) }
}

#elseif os(iOS)
import UIKit
#endif

package struct SystemPasteboardWriter: PasteboardWriter {
    package init() {}

    package func write(_ value: String) -> Bool {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        return NSPasteboard.general.setString(value, forType: .string)
        #else
        UIPasteboard.general.string = value
        return true
        #endif
    }
}

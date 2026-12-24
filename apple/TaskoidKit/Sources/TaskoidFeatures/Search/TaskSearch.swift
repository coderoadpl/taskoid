import Foundation
import TaskoidSync

struct TaskSearch: Sendable {
    struct Request: Equatable {
        let query: String
        let revision: Int
    }

    private enum Rank: Int {
        case reference, titlePrefix, title, description
    }

    private let terms: [String]
    private let phrase: String

    init?(_ query: String) {
        terms = Self.folded(query).split(whereSeparator: \.isWhitespace).map(String.init)
        phrase = terms.joined(separator: " ")
        if terms.isEmpty { return nil }
    }

    @concurrent static func tasks(matching query: String, in contents: WorkspaceContents, limit: Int = 50) async -> [WorkspaceTask] {
        guard let search = Self(query) else { return [] }
        let active = Set(contents.projects.filter { $0.archivedAt == nil }.map(\.id))
        var matches: [(offset: Int, rank: Rank, task: WorkspaceTask)] = []
        for (offset, task) in contents.tasks.enumerated() where active.contains(task.projectID) {
            if Task.isCancelled { return [] }
            if let rank = search.rank(task) { matches.append((offset, rank, task)) }
        }
        return matches.sorted {
            ($0.task.isClosed ? 1 : 0, $0.rank.rawValue, $0.offset) < ($1.task.isClosed ? 1 : 0, $1.rank.rawValue, $1.offset)
        }.prefix(limit).map(\.task)
    }

    func matches(_ text: String) -> Bool {
        let text = Self.folded(text)
        return terms.allSatisfy(text.contains)
    }

    private func rank(_ task: WorkspaceTask) -> Rank? {
        let reference = Self.folded(task.ref)
        if reference == phrase { return .reference }
        let title = Self.folded(task.title)
        if title.hasPrefix(phrase) { return .titlePrefix }
        let remaining = terms.filter { !title.contains($0) && !reference.contains($0) }
        if remaining.isEmpty { return .title }
        let description = Self.folded(task.description)
        return remaining.allSatisfy(description.contains) ? .description : nil
    }

    // Unicode treats ł as a letter of its own, so diacritic folding alone leaves "zolw" unable to find "żółw".
    static func folded(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
            .replacing("ł", with: "l")
    }
}

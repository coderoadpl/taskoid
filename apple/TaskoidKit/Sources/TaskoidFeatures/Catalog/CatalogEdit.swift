import TaskoidSync

protocol CatalogRecord {
    associatedtype Draft: WorkspaceDraft
    var etag: String { get }
    var draft: Draft { get }
}

extension WorkspaceProject: CatalogRecord {
    var draft: ProjectDraft { .init(self) }
}

extension WorkspaceEpic: CatalogRecord {
    var draft: EpicDraft { .init(self) }
}

struct CatalogEdit<Record: CatalogRecord> {
    var draft: Record.Draft
    private(set) var baseline: Record?
    private(set) var changedElsewhere = false
    private let initial: Record.Draft

    init(_ confirmed: Record?, proposed: Record.Draft?, initial: Record.Draft) {
        baseline = confirmed
        self.initial = initial
        draft = proposed ?? confirmed?.draft ?? initial
    }

    var hasChanges: Bool { draft != (baseline?.draft ?? initial) }

    mutating func refresh(to latest: Record?) {
        guard let latest, let baseline, latest.etag != baseline.etag else { return }
        let merged = draft.rebased(from: baseline.draft, onto: latest.draft)
        changedElsewhere = merged != latest.draft
        draft = merged
        self.baseline = latest
    }
}

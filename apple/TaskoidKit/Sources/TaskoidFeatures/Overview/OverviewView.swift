import SwiftUI
import TaskoidSync

public struct OverviewView: View {
    private let model: MacTasksModel
    private let openEpic: (String) -> Void
    private let openProject: ((String) -> Void)?

    public init(model: MacTasksModel, openEpic: @escaping (String) -> Void, openProject: ((String) -> Void)? = nil) {
        self.model = model
        self.openEpic = openEpic
        self.openProject = openProject
    }

    public var body: some View {
        Group {
            if let overview = model.overview {
                List {
                    if let error = model.overviewError {
                        Label("Showing the saved overview. \(error)", systemImage: "externaldrive")
                            .foregroundStyle(.secondary)
                    }
                    rows("Needs decision", overview.needsDecision, kind: "task", isOpenable: hasTask) { model.inspect($0) }
                    rows("Blocked", overview.blocked, kind: "task", isOpenable: hasTask) { model.inspect($0) }
                    rows("Projects", overview.projects, kind: "project", isOpenable: hasProject, open: showProject)
                    rows("Epics", overview.epics, kind: "epic", open: openEpic)
                    rows("Active WorkLogs", overview.activeWorkLogs, kind: "worklog", open: model.inspectWorkLog)
                    rows("Unrouted WorkLogs", overview.unroutedWorkLogs, kind: "worklog", open: model.inspectWorkLog)
                }
            } else if let error = model.overviewError {
                ContentUnavailableView {
                    Label("Overview unavailable", systemImage: "rectangle.grid.2x2")
                } description: { Text(error) } actions: {
                    Button("Try again") { Task { await model.loadOverview() } }
                }
            } else {
                ProgressView("Loading overview…")
            }
        }
        .task { await model.loadOverview() }
        .accessibilityIdentifier("overview-screen")
    }

    private func hasTask(_ id: String) -> Bool { model.task(id) != nil }

    private func hasProject(_ id: String) -> Bool { model.activeProjects.contains { $0.id == id } }

    private func showProject(_ id: String) {
        if let openProject { openProject(id) } else { model.destination = .project(id) }
    }

    private func rows(_ title: LocalizedStringKey, _ rows: [WorkspaceOverview.Row], kind: String,
                      isOpenable: @escaping (String) -> Bool = { _ in true }, open: @escaping (String) -> Void) -> some View {
        Section(title) {
            if rows.isEmpty { Text("None").foregroundStyle(.secondary) }
            ForEach(rows) { row in
                if isOpenable(row.id) {
                    Button { open(row.id) } label: {
                        HStack {
                            LabeledContent(row.title, value: row.detail)
                            Image(systemName: "chevron.forward")
                                .font(.caption.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("overview-\(kind)-\(row.id)")
                } else {
                    LabeledContent(row.title, value: row.detail)
                }
            }
        }
    }
}

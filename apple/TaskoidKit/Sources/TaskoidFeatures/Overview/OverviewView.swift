import SwiftUI
import TaskoidSync

public struct OverviewView: View {
    private let model: MacTasksModel
    private let openProject: ((String) -> Void)?

    public init(model: MacTasksModel, openProject: ((String) -> Void)? = nil) {
        self.model = model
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
                    rows("Needs decision", overview.needsDecision, taskLinks: true)
                    rows("Blocked", overview.blocked, taskLinks: true)
                    rows("Projects", overview.projects, projectLinks: true)
                    rows("Epics", overview.epics)
                    rows("Active WorkLogs", overview.activeWorkLogs)
                    rows("Unrouted WorkLogs", overview.unroutedWorkLogs)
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

    private func rows(_ title: String, _ rows: [WorkspaceOverview.Row], taskLinks: Bool = false, projectLinks: Bool = false) -> some View {
        Section(title) {
            if rows.isEmpty { Text("None").foregroundStyle(.secondary) }
            ForEach(rows) { row in
                if taskLinks, model.task(row.id) != nil {
                    Button { model.inspect(row.id) } label: { rowLabel(row) }.buttonStyle(.plain)
                } else if projectLinks, model.activeProjects.contains(where: { $0.id == row.id }) {
                    Button {
                        if let openProject { openProject(row.id) } else { model.destination = .project(row.id) }
                    } label: { rowLabel(row) }.buttonStyle(.plain)
                } else {
                    rowLabel(row)
                }
            }
        }
    }

    private func rowLabel(_ row: WorkspaceOverview.Row) -> some View {
        LabeledContent(row.title, value: row.detail)
    }
}

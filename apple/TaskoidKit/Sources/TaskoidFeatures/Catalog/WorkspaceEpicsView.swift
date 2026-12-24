import SwiftUI
import TaskoidSync

struct WorkspaceEpicsView: View {
    let model: MacTasksModel

    private var epics: [WorkspaceEpic] { model.contents?.epics ?? [] }
    private var unsent: [WorkspaceUnsentItem] { model.contents?.unsentEpics ?? [] }

    var body: some View {
        List {
            Section {
                Button { model.sheet = .epic(id: nil) } label: { Label("New epic", systemImage: "plus") }
                    .accessibilityIdentifier("new-epic")
                if epics.isEmpty, unsent.isEmpty {
                    Text("No epics yet. An epic gathers tasks from several projects under one outcome.").foregroundStyle(.secondary)
                }
                ForEach(unsent) { WorkspaceUnsentRow(model: model, item: $0).accessibilityIdentifier("unsent-epic") }
            }
            ForEach(WorkspaceEpic.State.allCases, id: \.self) { state in
                let group = epics.filter { $0.state == state }
                if !group.isEmpty {
                    Section(state.groupTitle) { ForEach(group) { row($0) } }
                }
            }
        }
        .accessibilityIdentifier("epics-screen")
    }

    private func row(_ epic: WorkspaceEpic) -> some View {
        Button { model.sheet = .epic(id: epic.id) } label: {
            HStack(spacing: 8) {
                Image(systemName: "circle.fill").font(.caption2).foregroundStyle(WorkspaceColor(token: epic.color).color)
                VStack(alignment: .leading, spacing: 4) {
                    Text(epic.name)
                    HStack(spacing: 8) {
                        Text(epic.ref).monospaced()
                        if let target = epic.targetOn.flatMap(TimelineDay.init(iso:)) {
                            Label(target.abbreviated(), systemImage: "flag.checkered")
                        }
                    }
                    .font(.caption).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                if epic.pending {
                    Image(systemName: "clock").foregroundStyle(.secondary).accessibilityLabel("Pending sync")
                }
            }
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("epic-row-\(epic.id)")
    }
}

private extension WorkspaceEpic.State {
    var groupTitle: String {
        switch self {
        case .active: String(localized: "Active epics")
        case .planned: String(localized: "Planned epics")
        case .completed: String(localized: "Completed epics")
        case .cancelled: String(localized: "Cancelled epics")
        }
    }
}

import TaskoidSync

struct BoardColumn: Identifiable {
    let status: WorkspaceStatus?
    let tasks: [WorkspaceTask]
    var id: String { status?.id ?? "other" }
    var title: String { status?.name ?? "Other statuses" }

    static func make(_ statuses: [WorkspaceStatus], tasks: [WorkspaceTask]) -> [Self] {
        let groups = Dictionary(grouping: tasks, by: \.statusID)
        let ids = Set(statuses.map(\.id))
        let other = tasks.filter { !ids.contains($0.statusID ?? "") }
        return statuses.map { .init(status: $0, tasks: groups[$0.id] ?? []) } + (other.isEmpty ? [] : [.init(status: nil, tasks: other)])
    }
}

import CoreTransferable
import SwiftUI
import UniformTypeIdentifiers

struct BoardTaskDrag: Codable, Transferable {
    let id: String
    let projectID: String

    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: UTType(exportedAs: "pl.coderoad.taskoid.board-task"))
            .visibility(.ownProcess)
    }
}

struct BoardView: View {
    let model: MacTasksModel
    let columns: [BoardColumn]
    let directNavigation: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !directNavigation {
                HStack {
                    Text("Select a card to move it with the menu, or drag it to another status.")
                        .font(.caption).foregroundStyle(.secondary)
                    Spacer()
                    if let task = model.selectedTask {
                        Menu("Move selected task") {
                            ForEach(model.statuses(for: task.projectID).filter { $0.id != task.statusID }) { status in
                                Button(status.name) { model.move(task.id, to: status) }
                            }
                        }.disabled(task.pending)
                    }
                }
                .padding(12)
            }
            if columns.isEmpty {
                ContentUnavailableView("No board columns", systemImage: "rectangle.split.3x1")
            } else {
                ScrollViewReader { reader in
                    ScrollView(.horizontal) {
                        HStack(alignment: .top, spacing: 12) {
                            ForEach(columns) { column in lane(column).id(column.id) }
                        }.padding(.horizontal, 12).padding(.bottom, 12)
                    }
                    .onChange(of: model.selectedTaskID) { _, selected in
                        if let column = columns.first(where: { $0.tasks.contains { $0.id == selected } }) {
                            reader.scrollTo(column.id)
                        }
                    }
                }
            }
        }
        .accessibilityIdentifier("project-board")
    }

    private func lane(_ column: BoardColumn) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(column.title).font(.headline)
                Spacer()
                Text("\(column.tasks.count)").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            }.padding(.horizontal, 5)
            ScrollView {
                LazyVStack(spacing: 8) {
                    ForEach(column.tasks) { task in
                        if task.pending { card(task, in: column) }
                        else { card(task, in: column).draggable(BoardTaskDrag(id: task.id, projectID: task.projectID)) }
                    }
                }.padding(.horizontal, 2)
            }
        }
        .padding(8)
        .frame(width: 240)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(.secondary.opacity(0.08), in: .rect(cornerRadius: 10))
        .contentShape(Rectangle())
        .dropDestination(for: BoardTaskDrag.self, isEnabled: column.status != nil) { items, _ in
            guard let status = column.status, items.count == 1, let item = items.first, item.projectID == status.projectID else { return }
            model.move(item.id, to: status)
        }
        .accessibilityIdentifier("column-\(column.id)")
    }

    private func card(_ task: WorkspaceTask, in column: BoardColumn) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                if directNavigation { model.inspect(task.id) } else { model.selectedTaskID = task.id }
            } label: {
                WorkspaceTaskRow(task: task, status: column.status?.name)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("task-\(task.id)")
            if directNavigation {
                TaskStatusMoveMenu(model: model, task: task).font(.caption)
            }
        }
        .padding(8)
        .background(.background, in: .rect(cornerRadius: 7))
        .overlay {
            RoundedRectangle(cornerRadius: 7).strokeBorder(model.selectedTaskID == task.id ? Color.accentColor : .clear)
        }
        .contextMenu { TaskRowActions(model: model, task: task) }
    }
}

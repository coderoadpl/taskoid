import TaskoidSync
import TaskoidSystem

struct TaskWorkLogOrder {
    static func chronological(_ logs: [EpicWorkLog]) -> [EpicWorkLog] {
        logs.sorted { ($0.timestamp, $0.id) < ($1.timestamp, $1.id) }
    }
}

#if os(macOS)
import SwiftUI

struct WorkLogTimeline: View {
    let model: MacTasksModel
    let taskID: String
    let actions: WorkLogActions
    @State private var logs: [EpicWorkLog] = []
    @State private var nextCursor: String?
    @State private var loading = false
    @State private var error: String?

    init(model: MacTasksModel, taskID: String, actions: WorkLogActions = .init(links: WorkspaceLinkOpener(), pasteboard: SystemPasteboardWriter())) {
        self.model = model
        self.taskID = taskID
        self.actions = actions
    }

    var body: some View {
        Section("WorkLog timeline") {
            if nextCursor != nil {
                Button("Load more WorkLogs") { Task { await load(cursor: nextCursor) } }.disabled(loading)
            }
            if loading { ProgressView().controlSize(.small) }
            if logs.isEmpty, !loading, error == nil { Text("No WorkLogs").foregroundStyle(.secondary) }
            ForEach(TaskWorkLogOrder.chronological(logs)) { log in
                VStack(alignment: .leading, spacing: 5) {
                    Text(log.title).font(.headline)
                    Text("\(log.agentKind) · \(log.host) · \(log.state)").foregroundStyle(.secondary)
                    Text(log.timestamp, format: .dateTime).font(.caption).foregroundStyle(.secondary)
                    if let action = log.action {
                        Button(WorkLogActions.buttonTitle(for: action)) {
                            if !actions.perform(action) { error = "Taskoid could not perform this action." }
                        }
                    }
                }
                .accessibilityIdentifier("worklog-\(log.id)")
            }
            if let error {
                Text(error).font(.callout).foregroundStyle(.secondary)
                Button("Reload WorkLogs") { Task { await load() } }.disabled(loading)
            }
        }
        .task(id: taskID) { await load() }
    }

    private func load(cursor: String? = nil) async {
        guard !loading else { return }
        loading = true
        error = nil
        defer { loading = false }
        do {
            let page = try await model.repository.reads.taskWorkLogs(taskID: taskID, cursor: cursor)
            guard !Task.isCancelled, model.serverTask(taskID) != nil else { return }
            if cursor == nil { logs = [] }
            var ids = Set(logs.map(\.id))
            logs.append(contentsOf: page.items.filter { ids.insert($0.id).inserted })
            nextCursor = page.nextCursor == cursor ? nil : page.nextCursor
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            logs = []
            nextCursor = nil
            self.error = ConnectionFeedback.message(for: error)
            await model.reload()
        }
    }
}
#endif

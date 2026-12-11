#if os(macOS)
import SwiftUI
import TaskoidSystem
import TaskoidSync

struct LinkedWorkLogView: View {
    let model: MacTasksModel
    let id: String
    @State private var workLog: EpicWorkLog?
    @State private var error: String?
    private let actions = WorkLogActions(links: WorkspaceLinkOpener(), pasteboard: SystemPasteboardWriter())

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("WorkLog", systemImage: "clock.arrow.circlepath").font(.headline)
            if let workLog {
                Text(verbatim: workLog.title).font(.title2.bold())
                Text("\(workLog.agentKind) · \(workLog.host) · \(workLog.state)").foregroundStyle(.secondary)
                Text(workLog.timestamp, format: .dateTime).font(.callout).foregroundStyle(.secondary)
                if let action = workLog.action {
                    Button(WorkLogActions.buttonTitle(for: action)) {
                        if !actions.perform(action) { error = "Taskoid could not perform this action." }
                    }
                }
            } else if error == nil {
                ProgressView("Loading WorkLog…")
            }
            if let error { Label(error, systemImage: "exclamationmark.circle").font(.callout).foregroundStyle(.secondary) }
            HStack {
                Spacer()
                Button("Close") { model.sheet = nil }.keyboardShortcut(.cancelAction)
            }
        }
        .padding(20)
        .frame(width: 450, alignment: .leading)
        .task(id: id) {
            do {
                let result = try await model.repository.reads.workLog(id: id)
                if !Task.isCancelled { workLog = result }
            } catch is CancellationError {
            } catch {
                if !Task.isCancelled { self.error = ConnectionFeedback.message(for: error) }
            }
        }
        .accessibilityIdentifier("linked-worklog-sheet")
    }
}
#endif

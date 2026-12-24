import SwiftUI
import TaskoidSync

struct TaskDueDraft {
    enum Mode: CaseIterable, Identifiable {
        case none, date, timed
        var id: Self { self }

        var title: String {
            switch self {
            case .none: String(localized: "None")
            case .date: String(localized: "Date")
            case .timed: String(localized: "Date and time")
            }
        }
    }

    var mode: Mode
    var date: Date
    private var zoneID: String
    var zone: TimeZone { TimeZone(identifier: zoneID) ?? workspaceZone }
    func zoneAbbreviation(locale: Locale = .autoupdatingCurrent) -> String {
        date.formatted(Date.FormatStyle(locale: locale, timeZone: zone).timeZone(.specificName(.short)))
    }
    private let workspaceZone: TimeZone

    init(_ due: WorkspaceDue?, workspaceZone: TimeZone, now: Date = .now) {
        self.workspaceZone = workspaceZone
        switch due {
        case .date(let value):
            mode = .date
            date = TimelineDay(iso: value)?.date ?? now
            zoneID = TimeZone.gmt.identifier
        case .instant(let date, let timezone):
            mode = .timed
            self.date = date
            zoneID = timezone
        case nil:
            mode = .none
            date = now
            zoneID = workspaceZone.identifier
        }
    }

    mutating func select(_ mode: Mode) {
        guard self.mode != mode else { return }
        if mode == .timed, self.mode == .date || zoneID == TimeZone.gmt.identifier {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = workspaceZone
            let day = TimelineDay.calendar.dateComponents([.year, .month, .day], from: date)
            date = calendar.date(from: day) ?? date
            zoneID = workspaceZone.identifier
        } else if mode == .date {
            date = TimelineDay(local: date, zone: zone).date
            zoneID = TimeZone.gmt.identifier
        }
        self.mode = mode
    }

    var due: WorkspaceDue? {
        switch mode {
        case .none: nil
        case .date: .date(TimelineDay(date).iso)
        case .timed: .instant(date, timezone: zoneID)
        }
    }
}

enum TaskDateField: String {
    case due, deadline

    var title: String {
        switch self {
        case .due: String(localized: "Due")
        case .deadline: String(localized: "Deadline")
        }
    }

    func pickerTitle(_ draft: TaskDueDraft) -> String {
        switch (self, draft.mode) {
        case (.due, .timed): String(localized: "Due time (\(draft.zoneAbbreviation()))")
        case (.due, _): String(localized: "Due date")
        case (.deadline, .timed): String(localized: "Deadline time (\(draft.zoneAbbreviation()))")
        case (.deadline, _): String(localized: "Deadline date")
        }
    }
}

struct TaskDueFields: View {
    var field = TaskDateField.due
    @Binding var draft: TaskDueDraft

    var body: some View {
        Picker(field.title, selection: Binding(get: { draft.mode }, set: { draft.select($0) })) {
            ForEach(TaskDueDraft.Mode.allCases) { Text($0.title).tag($0) }
        }
        .accessibilityIdentifier("task-\(field.rawValue)-mode")
        if draft.mode != .none {
            DatePicker(field.pickerTitle(draft), selection: $draft.date,
                       displayedComponents: draft.mode == .date ? [.date] : [.date, .hourAndMinute])
                .environment(\.timeZone, draft.zone)
                .accessibilityIdentifier("task-\(field.rawValue)-picker")
        }
    }
}

struct TaskScheduleView: View {
    let model: MacTasksModel
    @State private var baseline: WorkspaceTask
    @State private var draft: TaskDueDraft

    init(model: MacTasksModel, task: WorkspaceTask) {
        self.model = model
        _baseline = State(initialValue: task)
        var draft = TaskDueDraft(task.due, workspaceZone: model.timezone)
        if task.due == nil { draft.select(.date) }
        _draft = State(initialValue: draft)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Schedule").font(.title2.bold())
                Spacer()
                Button("Cancel", action: model.dismissSheet).keyboardShortcut(.cancelAction)
            }.padding(16)
            Form {
                Section { Text(baseline.title) }
                TaskDueFields(draft: $draft)
                if let error = model.actionError { Text(error).foregroundStyle(.red) }
                Button("Save due date") {
                    let change = WorkspaceTaskEdit(due: .change(draft.due))
                    Task {
                        if await model.saveTaskEdit(baseline, change: change) { model.dismissSheet() }
                    }
                }
                .disabled(model.task(baseline.id)?.pending != false || model.writing || draft.due == baseline.due)
            }
            .formStyle(.grouped)
        }
        .workspaceSheetSize(width: 440, height: 320)
        .accessibilityIdentifier("task-schedule-sheet")
    }
}

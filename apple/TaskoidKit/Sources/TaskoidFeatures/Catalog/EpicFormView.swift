import SwiftUI
import TaskoidSync

struct EpicFormView: View {
    let model: MacTasksModel
    let review: WorkspacePending?
    @State private(set) var edit: CatalogEdit<WorkspaceEpic>
    @State private var closing: EpicTransition.Action?
    @FocusState private var editingName: Bool

    init(model: MacTasksModel, epicID: String?, review: WorkspacePending?) {
        self.model = model
        self.review = review
        let confirmed = model.confirmedEpic(epicID)
        let write = epicID == nil ? review : epicID.flatMap { model.write([.updateEpic], for: $0) }
        _edit = State(initialValue: CatalogEdit(confirmed, proposed: write?.epicDraft(over: confirmed), initial: EpicDraft()))
    }

    private var latest: WorkspaceEpic? { model.confirmedEpic(edit.baseline?.id) }
    private var current: WorkspaceEpic? { model.contents?.epics.first { $0.id == edit.baseline?.id } }
    private var write: WorkspacePending? {
        guard let id = edit.baseline?.id else { return review }
        return model.write([.updateEpic], for: id)
    }
    private var rejectedTransition: WorkspacePending? {
        edit.baseline.flatMap { model.write([.transitionEpic], for: $0.id) }.flatMap { $0.isRetryable ? nil : $0 }
    }
    private var access: CatalogFormAccess {
        .init(isPending: current?.pending == true, etag: edit.baseline?.etag, write: write,
              creation: edit.baseline == nil ? review : nil, pendings: model.pendings)
    }
    private var differences: [(title: String, value: String)] {
        guard let server = edit.baseline?.draft else { return [] }
        let none = String(localized: "None")
        return [(String(localized: "Epic name"), \EpicDraft.name), (String(localized: "Description"), \.description)]
            .filter { edit.draft[keyPath: $0.1] != server[keyPath: $0.1] }
            .map { ($0.0, server[keyPath: $0.1].isEmpty ? none : server[keyPath: $0.1]) } +
            (edit.draft.color == server.color ? [] : [(String(localized: "Color"), WorkspaceColor(token: server.color).title)]) +
            [(String(localized: "epic.start", defaultValue: "Start"), \EpicDraft.startOn), (String(localized: "Target"), \.targetOn)]
            .filter { edit.draft[keyPath: $0.1] != server[keyPath: $0.1] }
            .map { ($0.0, server[keyPath: $0.1].map { TimelineDay(iso: $0)?.abbreviated() ?? $0 } ?? none) }
    }

    var body: some View {
        VStack(spacing: 0) {
            CatalogFormHeader(title: edit.baseline == nil ? String(localized: "New epic") : String(localized: "Edit epic"), cancel: close)
            Divider()
            Form {
                if access.isRejected || edit.changedElsewhere {
                    CatalogServerNotice(model: model, message: access.notice(changedElsewhere: edit.changedElsewhere),
                                        waitingForServer: access.isWaitingForServer, differences: differences)
                }
                if access.isLocked { Text(access.lockedMessage).foregroundStyle(.secondary) }
                fields.disabled(access.isLocked)
                if let current { stateSection(current) }
                if let error = model.actionError { Text(error).foregroundStyle(.red) }
            }
            .formStyle(.grouped)
            Divider()
            HStack {
                Spacer()
                Button(edit.baseline == nil ? "Create epic" : "Save", action: save)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!access.canSave || model.writing || (!edit.hasChanges && write == nil) || !edit.draft.isValid)
                    .accessibilityIdentifier("epic-save")
            }
            .padding(16)
        }
        .workspaceSheetSize(width: 480, height: 560)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("epic-form")
        .workspaceFocusOnAppear { editingName = edit.baseline == nil }
        .onChange(of: latest?.etag) { edit.refresh(to: latest) }
        .confirmationDialog("What should happen to the open tasks in this epic?",
                            isPresented: Binding(get: { closing != nil }, set: { if !$0 { closing = nil } }),
                            titleVisibility: .visible, presenting: closing) { action in
            Button("Keep them linked") { move(.init(action, openTasks: .keep)) }
            Button("Detach them") { move(.init(action, openTasks: .detach)) }
        } message: { _ in
            Text("Kept tasks stay in the epic and show as open in a closed epic. Detached tasks leave the epic.")
        }
    }

    private var fields: some View {
        Section {
            TextField("Epic name", text: $edit.draft.name)
                .focused($editingName)
                .accessibilityIdentifier("epic-name")
            WorkspaceMultilineField(title: String(localized: "What outcome does this epic deliver?"), text: $edit.draft.description)
                .accessibilityIdentifier("epic-description")
            WorkspaceColorPicker(token: $edit.draft.color).accessibilityIdentifier("epic-color")
            OptionalDayField(title: String(localized: "epic.start", defaultValue: "Start"), day: $edit.draft.startOn, zone: model.timezone)
                .accessibilityIdentifier("epic-start-date")
            OptionalDayField(title: String(localized: "Target"), day: $edit.draft.targetOn, zone: model.timezone)
                .accessibilityIdentifier("epic-target-date")
            if !edit.draft.hasOrderedDates {
                Text("The target date cannot be earlier than the start date.").font(.caption).foregroundStyle(.red)
            }
        }
    }

    private func stateSection(_ epic: WorkspaceEpic) -> some View {
        Section("State") {
            LabeledContent("State", value: StateLabel.epic(epic.state.rawValue)).accessibilityIdentifier("epic-state")
            if let rejectedTransition { Text(rejectedTransition.reason).font(.callout).foregroundStyle(.orange) }
            ForEach(epic.actions, id: \.self) { action in
                Button(action.title) { begin(action, on: epic) }
                    .disabled(epic.pending || model.writing || edit.hasChanges)
                    .accessibilityIdentifier("epic-\(action.rawValue)")
            }
            if edit.hasChanges { Text("Save your edits before changing the state.").font(.caption).foregroundStyle(.secondary) }
        }
    }

    private func begin(_ action: EpicTransition.Action, on epic: WorkspaceEpic) {
        let closes = action == .complete || action == .cancel
        let serverFoundOpenTasks = rejectedTransition?.isConflict == false
        if closes, serverFoundOpenTasks || model.contents?.openRootTasks(inEpic: epic.id).isEmpty == false {
            closing = action
        } else {
            move(.init(action))
        }
    }

    private func move(_ transition: EpicTransition) {
        guard let baseline = edit.baseline else { return }
        let rejected = rejectedTransition
        Task { await model.mutate { try await model.repository.move(baseline, by: transition, replacing: rejected) } }
    }

    private func save() {
        let (draft, baseline, write) = (edit.draft, edit.baseline, write)
        Task {
            if await model.mutate({ try await model.repository.save(draft, over: baseline, replacing: write) }) { close() }
        }
    }

    private func close() { model.sheet = review == nil ? nil : .unsynced }
}

private struct OptionalDayField: View {
    let title: String
    @Binding var day: String?
    let zone: TimeZone

    var body: some View {
        Toggle(title, isOn: Binding(get: { day != nil }, set: { day = $0 ? today.iso : nil }))
        if let day {
            DatePicker(title, selection: Binding(get: { (TimelineDay(iso: day) ?? today).date }, set: { self.day = TimelineDay($0).iso }),
                       displayedComponents: .date)
                .environment(\.timeZone, .gmt)
        }
    }

    private var today: TimelineDay { TimelineDay(local: .now, zone: zone) }
}

extension EpicTransition.Action {
    var title: String {
        switch self {
        case .start: String(localized: "epic.action.start", defaultValue: "Start epic")
        case .complete: String(localized: "epic.action.complete", defaultValue: "Complete epic")
        case .cancel: String(localized: "epic.action.cancel", defaultValue: "Cancel epic")
        case .reopen: String(localized: "epic.action.reopen", defaultValue: "Reopen epic")
        }
    }
}

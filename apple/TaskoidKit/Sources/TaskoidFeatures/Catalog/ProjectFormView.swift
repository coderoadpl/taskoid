import SwiftUI
import TaskoidSync

struct ProjectFormView: View {
    let model: MacTasksModel
    let review: WorkspacePending?
    @State private(set) var edit: CatalogEdit<WorkspaceProject>
    @State private var suggestsKey: Bool
    @FocusState private var editingName: Bool

    init(model: MacTasksModel, projectID: String?, parentID: String?, review: WorkspacePending?) {
        self.model = model
        self.review = review
        let confirmed = model.confirmedProject(projectID)
        let write = review ?? projectID.flatMap { model.write([.updateProject], for: $0) }
        _edit = State(initialValue: CatalogEdit(confirmed, proposed: write?.projectDraft(over: confirmed), initial: ProjectDraft(parentID: parentID)))
        _suggestsKey = State(initialValue: confirmed == nil && review == nil)
    }

    private var latest: WorkspaceProject? { model.confirmedProject(edit.baseline?.id) }
    private var write: WorkspacePending? {
        guard let id = edit.baseline?.id else { return review }
        return model.write([.updateProject], for: id)
    }
    private var access: CatalogFormAccess {
        .init(isPending: model.contents?.catalog.first { $0.id == edit.baseline?.id }?.pending == true,
              etag: edit.baseline?.etag, write: write, creation: edit.baseline == nil ? review : nil, pendings: model.pendings)
    }
    private var isKeyTaken: Bool {
        edit.draft.key != edit.baseline?.key && model.projectKeys.contains(edit.draft.key)
    }
    private var parents: [WorkspaceProject] {
        let catalog = model.contents?.catalog ?? []
        let possible = WorkspaceProject.possibleParents(of: edit.baseline?.id, in: catalog)
        guard let current = catalog.first(where: { $0.id == edit.draft.parentID }), !possible.contains(where: { $0.id == current.id }) else {
            return possible
        }
        return [current] + possible
    }
    private var differences: [(title: String, value: String)] {
        guard let server = edit.baseline?.draft else { return [] }
        let none = String(localized: "None")
        return [
            (String(localized: "Name"), \ProjectDraft.name), (String(localized: "Key"), \.key),
            (String(localized: "Description"), \.description), (String(localized: "Icon"), \.icon),
        ].filter { edit.draft[keyPath: $0.1] != server[keyPath: $0.1] }
            .map { ($0.0, server[keyPath: $0.1].isEmpty ? none : server[keyPath: $0.1]) } +
            (edit.draft.color == server.color ? [] : [(String(localized: "Color"), WorkspaceColor(token: server.color).title)]) +
            (edit.draft.parentID == server.parentID ? [] : [
                (String(localized: "Parent project"), server.parentID.map(model.projectName) ?? none),
            ])
    }

    var body: some View {
        VStack(spacing: 0) {
            CatalogFormHeader(title: edit.baseline == nil ? String(localized: "New project") : String(localized: "Edit project"), cancel: close)
            Divider()
            Form {
                if access.isRejected || edit.changedElsewhere {
                    CatalogServerNotice(model: model, message: access.notice(changedElsewhere: edit.changedElsewhere),
                                        waitingForServer: access.isWaitingForServer, differences: differences)
                }
                if access.isLocked { Text(access.lockedMessage).foregroundStyle(.secondary) }
                fields.disabled(access.isLocked)
                if let error = model.actionError { Text(error).foregroundStyle(.red) }
            }
            .formStyle(.grouped)
            Divider()
            HStack {
                Spacer()
                Button(edit.baseline == nil ? "Create project" : "Save", action: save)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!access.canSave || model.writing || (!edit.hasChanges && write == nil) || !edit.draft.isValid || isKeyTaken)
                    .accessibilityIdentifier("project-save")
            }
            .padding(16)
        }
        .workspaceSheetSize(width: 480, height: 520)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("project-form")
        .workspaceFocusOnAppear { editingName = true }
        .onChange(of: latest?.etag) { edit.refresh(to: latest) }
    }

    private var fields: some View {
        Section {
            TextField("Name", text: name)
                .focused($editingName)
                .accessibilityIdentifier("project-name")
            if edit.baseline?.isInbox != true {
                TextField("Key", text: key)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("project-key")
                Text(isKeyTaken ? "Another project already uses this key" : "2–6 letters; task IDs start with it")
                    .font(.caption).foregroundStyle(isKeyTaken ? .red : .secondary)
            }
            WorkspaceMultilineField(title: String(localized: "Description"), text: $edit.draft.description)
                .accessibilityIdentifier("project-description")
            WorkspaceColorPicker(token: $edit.draft.color).accessibilityIdentifier("project-color")
            TextField("Icon (emoji)", text: $edit.draft.icon).accessibilityIdentifier("project-icon")
            if edit.baseline?.isInbox != true {
                Picker("Parent project", selection: $edit.draft.parentID) {
                    Text("None (top-level)").tag(String?.none)
                    ForEach(parents) { Text($0.name).tag(Optional($0.id)) }
                }
                .accessibilityIdentifier("project-parent")
            }
        }
    }

    private var name: Binding<String> {
        Binding(get: { edit.draft.name }, set: { name in
            edit.draft.name = name
            if suggestsKey { edit.draft.key = ProjectDraft.suggestedKey(for: name, taken: model.projectKeys) }
        })
    }

    private var key: Binding<String> {
        Binding(get: { edit.draft.key }, set: { raw in
            guard raw != edit.draft.key else { return }
            edit.draft.key = ProjectDraft.normalizedKey(raw)
            suggestsKey = false
        })
    }

    private func save() {
        let (draft, baseline, write) = (edit.draft, edit.baseline, write)
        Task {
            if await model.mutate({ try await model.repository.save(draft, over: baseline, replacing: write) }) { close() }
        }
    }

    private func close() { model.sheet = review == nil ? nil : .unsynced }
}

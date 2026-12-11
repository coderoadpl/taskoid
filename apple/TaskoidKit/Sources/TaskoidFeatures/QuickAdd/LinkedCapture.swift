import Foundation
import TaskoidSync
import TaskoidSystem

public struct LinkedCapture: Identifiable, Sendable {
    public let id = UUID()
    public let fields: DeepLink.Capture
}

struct LinkedCaptureInput {
    enum Invalid: LocalizedError {
        case title, project, due

        var errorDescription: String? {
            switch self {
            case .title: "Enter a task title of up to \(DeepLinkParser.titleLimit) characters."
            case .project: "Enter a project key or ID from the active workspace."
            case .due: "Enter a due date as YYYY-MM-DD or an ISO 8601 timestamp with a time zone."
            }
        }
    }

    var title: String
    var project: String
    var due: String

    init(_ fields: DeepLink.Capture) {
        title = fields.title ?? ""
        project = fields.project ?? ""
        due = fields.due ?? ""
    }

    func prepare(in contents: WorkspaceContents, timezone: TimeZone) throws -> (String, String?, WorkspaceDue?) {
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, title.utf16.count <= DeepLinkParser.titleLimit else { throw Invalid.title }
        let projectID: String?
        if project.isEmpty {
            projectID = nil
        } else {
            guard DeepLinkParser.isProjectReference(project), let match = contents.project(matching: project) else {
                throw Invalid.project
            }
            projectID = match.id
        }
        return try (title, projectID, parseDue(timezone: timezone))
    }

    private func parseDue(timezone: TimeZone) throws -> WorkspaceDue? {
        if due.isEmpty { return nil }
        let day = String(due.prefix(10))
        guard due.utf16.count <= DeepLinkParser.dueLimit, Self.isCalendarDay(day) else { throw Invalid.due }
        if due == day { return .date(day) }
        guard due.wholeMatch(of: /[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]+)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])/) != nil,
              let instant = try? Date.ISO8601FormatStyle(includingFractionalSeconds: due.contains(".")).parse(due) else { throw Invalid.due }
        return .instant(instant, timezone: timezone.identifier)
    }

    private static func isCalendarDay(_ day: String) -> Bool {
        guard day.wholeMatch(of: /[0-9]{4}-[0-9]{2}-[0-9]{2}/) != nil else { return false }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = .gmt
        formatter.dateFormat = "yyyy-MM-dd"
        guard let date = formatter.date(from: day) else { return false }
        return formatter.string(from: date) == day
    }
}

#if os(macOS)
import SwiftUI

public struct LinkedQuickAddView: View {
    private let workspace: MacWorkspaceModel
    private let capture: LinkedCapture
    @State private var input: LinkedCaptureInput
    @State private var saving = false
    @State private var error: String?
    @FocusState private var titleFocused: Bool

    public init(workspace: MacWorkspaceModel, capture: LinkedCapture) {
        self.workspace = workspace
        self.capture = capture
        _input = State(initialValue: LinkedCaptureInput(capture.fields))
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Quick Add", systemImage: "plus.circle.fill").font(.title2.bold())
            Text("Review these fields before adding the task.").font(.callout).foregroundStyle(.secondary)
            TextField("Title", text: $input.title, axis: .vertical)
                .lineLimit(2...5)
                .focused($titleFocused)
                .accessibilityIdentifier("linked-capture-title")
            TextField("Project key or ID (optional)", text: $input.project)
                .accessibilityIdentifier("linked-capture-project")
            TextField("Due date (optional)", text: $input.due)
                .accessibilityIdentifier("linked-capture-due")
            if let error {
                Label(error, systemImage: "exclamationmark.circle").font(.callout).foregroundStyle(.red)
            } else if workspace.tasks == nil {
                Text("Connect to a workspace before saving a task.").font(.callout).foregroundStyle(.secondary)
            }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { workspace.dismissLinkedCapture() }.disabled(saving)
                Button("Add task") { Task { await save() } }
                    .buttonStyle(.borderedProminent)
                    .disabled(saving || workspace.tasks == nil || input.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .textFieldStyle(.roundedBorder)
        .padding(20)
        .frame(width: 450)
        .defaultFocus($titleFocused, true)
        .interactiveDismissDisabled(saving)
        .accessibilityIdentifier("linked-capture-sheet")
    }

    private func save() async {
        guard !saving, let tasks = workspace.tasks else { return }
        saving = true
        defer { saving = false }
        error = nil
        do {
            try await tasks.submitLinkedCapture(input) {
                workspace.tasks === tasks && workspace.linkedCapture?.id == capture.id
            }
            if workspace.linkedCapture?.id == capture.id { workspace.dismissLinkedCapture() }
        } catch is CancellationError {
        } catch let validation as LinkedCaptureInput.Invalid {
            error = validation.localizedDescription
        } catch {
            self.error = ConnectionFeedback.message(for: error)
        }
    }
}
#endif

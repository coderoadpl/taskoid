import SwiftUI

public struct IOSWorkspacePreview: View {
    private let model: MacTasksModel
    private let tab: IOSWorkspaceTab

    public init(model: MacTasksModel, tab: IOSWorkspaceTab) {
        self.model = model
        self.tab = tab
    }

    public var body: some View {
        Group {
            if model.contents?.accessRevoked == true {
                ContentUnavailableView("Workspace unavailable", systemImage: "lock",
                                       description: Text("Check the pinned connection in Settings."))
            } else if let contents = model.contents {
                if tab == .inbox {
                    let tasks = Inbox.groups(in: contents).flatMap(\.tasks)
                    if tasks.isEmpty {
                        ContentUnavailableView("Inbox is empty", systemImage: "tray")
                    } else {
                        List(tasks) { task in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: task.title).lineLimit(2)
                                Text(verbatim: task.ref).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                } else if model.activeProjects.isEmpty {
                    ContentUnavailableView("No active projects", systemImage: "folder")
                } else {
                    List(model.activeProjects, id: \.id) { project in
                        Label { Text(verbatim: project.name).lineLimit(2) } icon: { Image(systemName: "folder") }
                    }
                }
            } else if let message = model.connectionMessage {
                ContentUnavailableView("Workspace unavailable", systemImage: "wifi.slash", description: Text(message))
            } else {
                ProgressView("Loading \(tab.title)…")
            }
        }
        .refreshable { await model.synchronize(waitForCurrent: true) }
    }
}

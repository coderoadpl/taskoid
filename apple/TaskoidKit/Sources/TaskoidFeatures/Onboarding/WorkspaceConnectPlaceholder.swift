import SwiftUI

public struct WorkspaceConnectPlaceholder: View {
    let workspace: MacWorkspaceModel
    let prompt: LocalizedStringResource
    let connect: () -> Void

    public init(workspace: MacWorkspaceModel, prompt: LocalizedStringResource, connect: @escaping () -> Void) {
        self.workspace = workspace
        self.prompt = prompt
        self.connect = connect
    }

    public var body: some View {
        if workspace.isStarting {
            ProgressView("Opening workspace…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ContentUnavailableView {
                Label("Connect to Taskoid", systemImage: "point.3.connected.trianglepath.dotted")
            } description: {
                Text(workspace.startupError ?? String(localized: prompt))
                OfflineDataNotice(workspace: workspace)
            } actions: {
                if workspace.canRetryStartup {
                    Button("Try again", action: workspace.retryStartup)
                        .buttonStyle(.borderedProminent)
                }
                Button("Connect to workspace", action: connect)
            }
        }
    }
}

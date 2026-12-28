import SwiftUI

public struct WorkspaceAccessNotice: View {
    private let tasks: MacTasksModel
    private let settings: () -> Void

    public init(tasks: MacTasksModel, settings: @escaping () -> Void) {
        self.tasks = tasks
        self.settings = settings
    }

    public var body: some View {
        if let message = tasks.accessConfirmationMessage {
            VStack(alignment: .leading, spacing: 8) {
                Label(message, systemImage: "wifi.exclamationmark")
                HStack {
                    Button("Retry") { Task { await tasks.synchronize(waitForCurrent: true) } }
                        .disabled(tasks.syncing)
                    Button("Connection settings", action: settings)
                }
            }
            .font(.callout)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.orange.opacity(0.12))
            .accessibilityIdentifier("access-unconfirmed-notice")
        }
    }
}

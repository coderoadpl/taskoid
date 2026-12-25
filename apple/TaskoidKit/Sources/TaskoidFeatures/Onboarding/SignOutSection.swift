import SwiftUI

public struct SignOutSection: View {
    private let workspace: MacWorkspaceModel
    private let signOut: () async -> Void
    @State private var confirming = false
    @State private var warning: String?

    public init(workspace: MacWorkspaceModel, signOut: @escaping () async -> Void) {
        self.workspace = workspace
        self.signOut = signOut
    }

    public var body: some View {
        if workspace.offlineDataNotice != nil {
            Section { OfflineDataNotice(workspace: workspace) }
        }
        if workspace.canSignOut {
            Section {
                Button("Sign out", role: .destructive) {
                    Task {
                        guard let prompt = await workspace.signOutPrompt() else { return }
                        warning = prompt.warning
                        confirming = true
                    }
                }
                .disabled(!workspace.canLeaveWorkspace)
                .accessibilityIdentifier("sign-out")
                .confirmationDialog("Sign out of this workspace?", isPresented: $confirming, titleVisibility: .visible) {
                    Button("Sign out", role: .destructive) { Task { await signOut() } }
                } message: {
                    if let warning { Text(verbatim: warning) }
                }
            } footer: {
                Text("Signing out clears offline workspace data on this device. Unsynced changes stay with the original workspace.")
            }
        }
    }
}

struct OfflineDataNotice: View {
    let workspace: MacWorkspaceModel

    var body: some View {
        if let notice = workspace.offlineDataNotice {
            Label(notice, systemImage: "exclamationmark.triangle")
                .foregroundStyle(.orange)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("offline-data-notice")
            if workspace.canFinishCleanup {
                Button("Try again") { workspace.finishPendingCleanup() }
                    .accessibilityIdentifier("offline-data-retry")
            }
        }
    }
}

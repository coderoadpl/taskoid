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
        if workspace.canSignOut {
            Section {
                Button("Sign out", role: .destructive) {
                    Task {
                        warning = await workspace.signOutWarning()
                        confirming = true
                    }
                }
                .disabled(workspace.signOutInProgress || workspace.pinInProgress)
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

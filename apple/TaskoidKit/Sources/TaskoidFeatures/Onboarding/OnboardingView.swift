import AuthenticationServices
import SwiftUI

public struct OnboardingView: View {
    private let workspace: MacWorkspaceModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @Environment(\.openURL) private var openURL
    @State private var verifyID: UUID?
    @State private var confirmingSwitch = false
    @State private var switchWarning: String?

    public init(workspace: MacWorkspaceModel) {
        self.workspace = workspace
    }

    public var body: some View {
        @Bindable var model = workspace.onboarding
        VStack(alignment: .leading, spacing: 18) {
            Label("CONNECT TASKOID", systemImage: "point.3.connected.trianglepath.dotted")
                .font(.caption2.weight(.semibold)).tracking(1.5).foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 6) {
                Text("Connect to your workspace").font(.title.weight(.semibold))
                Text("Connect this device to Tailscale, then use the HTTPS address of your Taskoid server. In single-owner mode, Tailscale identifies the owner and the server grants access to one workspace. No Taskoid password is needed.")
                    .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Divider()
            VStack(alignment: .leading, spacing: 6) {
                Text("Server origin").font(.headline)
                TextField("https://taskoid.example.ts.net", text: $model.origin)
                    .textFieldStyle(.roundedBorder).font(.system(.body, design: .monospaced))
                    .onSubmit(check)
                    .disabled(model.committing)
                    .accessibilityLabel("Server origin")
                if case .failed(let reason) = model.phase {
                    Label(reason, systemImage: "exclamationmark.circle").font(.callout).foregroundStyle(.orange)
                    if let browserSignIn = model.browserSignIn {
                        Button("Continue with Together in the browser") { openURL(browserSignIn) }
                            .accessibilityIdentifier("together-browser-sign-in")
                    }
                }
            }
            if case let .verified(connection) = model.phase {
                HStack(spacing: 10) {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).font(.title2)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(verbatim: connection.name).fontWeight(.semibold)
                        Text(verbatim: connection.slug).font(.system(.caption, design: .monospaced)).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Text("Verified workspace").font(.caption).foregroundStyle(.secondary)
                }
                .padding(10)
                .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 6))
                .accessibilityElement(children: .combine)
            }
            HStack {
                Button("Cancel", role: .cancel) { dismiss() }
                    .disabled(model.committing)
                Spacer()
                if model.phase == .checking || model.phase == .signingIn {
                    ProgressView().controlSize(.small).accessibilityLabel("Checking connection")
                }
                if case .signInAvailable = model.phase {
                    Button("Sign in with Taskoid", action: signIn).keyboardShortcut(.defaultAction)
                } else if case .verified = model.phase {
                    Button("Use this workspace", action: confirmWorkspace)
                        .disabled(!workspace.canLeaveWorkspace)
                        .keyboardShortcut(.defaultAction)
                        .confirmationDialog("Switch to another workspace?", isPresented: $confirmingSwitch, titleVisibility: .visible) {
                            Button("Switch workspace", role: .destructive) { Task { await pin() } }
                        } message: {
                            if let switchWarning { Text(verbatim: switchWarning) }
                        }
                } else {
                    Button("Check connection", action: check)
                        .disabled(model.phase == .checking || model.origin.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .keyboardShortcut(.defaultAction)
                }
            }
        }
        .padding(24)
        #if os(macOS)
        .frame(width: 470)
        #else
        .frame(maxWidth: 470)
        #endif
        .interactiveDismissDisabled(model.committing)
        .accessibilityIdentifier("workspace-onboarding")
        .task(id: verifyID) {
            if verifyID != nil { await model.verify() }
        }
    }

    private func confirmWorkspace() {
        Task {
            guard let prompt = await workspace.switchPrompt() else { return }
            switchWarning = prompt.warning
            if prompt.warning == nil { await pin() } else { confirmingSwitch = true }
        }
    }

    private func pin() async {
        if await workspace.pinWorkspace() { dismiss() }
    }

    private func signIn() {
        let session = webAuthenticationSession
        Task {
            await workspace.onboarding.signIn { url in
                do {
                    return try await session.authenticate(
                        using: url, callback: .customScheme(OnboardingModel.oauthCallbackScheme),
                        preferredBrowserSession: .shared, additionalHeaderFields: [:]
                    )
                } catch ASWebAuthenticationSessionError.canceledLogin {
                    throw CancellationError()
                }
            }
        }
    }

    private func check() {
        guard workspace.onboarding.phase != .checking,
              !workspace.onboarding.origin.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        verifyID = UUID()
    }
}

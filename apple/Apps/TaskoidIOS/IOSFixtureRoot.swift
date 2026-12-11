#if DEBUG
import SwiftUI
import TaskoidFeatures

struct IOSFixtureRoot: View {
    let makeWorkspace: @MainActor () async throws -> MacWorkspaceModel
    @State private var workspace: MacWorkspaceModel?
    @State private var fixtureError: String?
    @State private var openedURL: URL?

    var body: some View {
        Group {
            if let workspace {
                IOSRootView(workspace: workspace)
                    .environment(\.openURL, OpenURLAction { url in
                        openedURL = url
                        return .handled
                    })
                    .overlay(alignment: .bottom) {
                        if let openedURL {
                            Text(openedURL.absoluteString)
                                .accessibilityIdentifier("fixture-opened-url")
                        }
                    }
            } else if let fixtureError {
                Text(fixtureError)
            } else {
                ProgressView()
            }
        }
        .task {
            do { workspace = try await makeWorkspace() }
            catch { fixtureError = "Could not load the workspace UI test fixture: \(error)" }
        }
    }
}
#endif

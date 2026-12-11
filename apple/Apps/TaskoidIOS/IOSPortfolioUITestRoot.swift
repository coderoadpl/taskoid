#if DEBUG
import SwiftUI
import TaskoidFeatures

struct IOSPortfolioUITestRoot: View {
    let offline: Bool
    @State private var workspace: MacWorkspaceModel?
    @State private var fixtureFailed = false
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
            } else if fixtureFailed {
                Text("Could not load the Portfolio UI test fixture.")
            } else {
                ProgressView()
            }
        }
        .task {
            do { workspace = try await MacWorkspaceModel.iosPortfolioTestFixture(offline: offline) }
            catch { fixtureFailed = true }
        }
    }
}
#endif

import SwiftUI
import TaskoidFeatures

@main
struct TaskoidIOSApp: App {
    var body: some Scene {
        WindowGroup {
            PlaceholderRootView()
        }
    }
}

struct PlaceholderRootView: View {
    static let title = "Taskoid"
    static let subtitle = "iOS scaffold · \(TaskoidFeaturesModule.name)"

    var body: some View {
        VStack(spacing: 8) {
            Text(Self.title).font(.largeTitle)
            Text(Self.subtitle).foregroundStyle(.secondary)
        }
    }
}

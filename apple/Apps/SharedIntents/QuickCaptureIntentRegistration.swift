import AppIntents
import Foundation
import TaskoidSystem

@MainActor
func registerQuickCaptureIntent(route: @escaping @MainActor @Sendable (URL) -> Task<Void, Never>?) {
    let opener = quickCaptureOpener(route: route)
    AppDependencyManager.shared.add(dependency: opener)
}

@MainActor
func quickCaptureOpener(route: @escaping @MainActor @Sendable (URL) -> Task<Void, Never>?) -> QuickCaptureOpener {
    QuickCaptureOpener { url in
        guard let navigation = route(url) else { return false }
        await navigation.value
        return true
    }
}

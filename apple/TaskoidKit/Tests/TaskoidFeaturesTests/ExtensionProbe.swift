import Foundation
import Synchronization
import TaskoidStore
@testable import TaskoidSystem

@MainActor
struct ExtensionProbe {
    struct Access: Equatable {
        static let nothing = Access(widget: false, intents: false, share: false)

        let widget: Bool
        let intents: Bool
        let share: Bool
    }

    private let store: ActiveExtensionStore

    init(fixture: WorkspaceFixture, activeStore: ActiveStoreKey) throws {
        let location = StoreLocation(storesDirectory: fixture.folder, widgetsAvailable: true)
        try FileManager.default.createSymbolicLink(at: location.databaseURL(for: fixture.store.identity.key),
                                                   withDestinationURL: fixture.folder.appending(component: "store.sqlite"))
        store = ActiveExtensionStore(location: location, activeStore: activeStore)
    }

    // Blocks the main actor, so a launch cannot continue its cleanup between the reads.
    func read() -> Access {
        Access(
            widget: WidgetTimelineSource(store: store).read()?.rows.values.contains { !$0.isEmpty } == true,
            intents: blocking { [store] in (try? await TaskQuery(store: store).entities(matching: "Triage"))?.isEmpty == false },
            share: ExtensionCaptureWriter(location: store.location, activeStore: store.activeStore) != nil
        )
    }

    private func blocking(_ body: @escaping @Sendable () async -> Bool) -> Bool {
        let (done, result) = (DispatchSemaphore(value: 0), Counter())
        Task.detached {
            if await body() { result.increment() }
            done.signal()
        }
        done.wait()
        return result.value > 0
    }
}

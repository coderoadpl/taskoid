import Foundation
@testable import TaskoidFeatures
import TaskoidStore
import TaskoidSystem
import Testing

@MainActor
struct ShareCaptureModelTests {
    @Test func switchingWorkspaceDuringAttachmentLoadDoesNotRetargetSave() async throws {
        let suite = "taskoid-share-switch-\(UUID())"
        let directory = FileManager.default.temporaryDirectory.appending(path: suite)
        let location = StoreLocation(storesDirectory: directory, widgetsAvailable: true)
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer {
            defaults.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: directory)
        }
        let first = StoreIdentity(origin: "https://example.test", principalId: "owner", workspaceId: "first")
        let second = StoreIdentity(origin: first.origin, principalId: first.principalId, workspaceId: "second")
        let original = try GRDBTaskoidStore.open(location: location, identity: first, options: .init(observesSuspensionNotifications: false))
        defer { try? original.close() }
        let other = try GRDBTaskoidStore.open(location: location, identity: second, options: .init(observesSuspensionNotifications: false))
        defer { try? other.close() }
        try await original.write { try $0.setMeta(.workspaceSlug, "first-slug") }
        try await other.write { try $0.setMeta(.workspaceSlug, "second-slug") }
        let pointer = ActiveStoreKey(suiteName: suite)
        pointer.activate(first.key)
        let payload = try SharePayloadExtractor.extract(text: "Shared draft")
        let loading = AsyncStream<CheckedContinuation<SharePayload, Never>>.makeStream()
        let task = Task {
            defer { loading.continuation.finish() }
            return try await QuickAddModel.shareCapture(location: location, activeStore: pointer) {
                await withCheckedContinuation { loading.continuation.yield($0) }
            }
        }
        var attachments = loading.stream.makeAsyncIterator()
        let provider = try #require(await attachments.next())
        pointer.activate(second.key)
        provider.resume(returning: payload)
        let model = try await task.value
        #expect(model.shareWorkspaceSlug == "first-slug")
        #expect(await !model.submit())
        #expect(model.phase == .accessLost && model.text == payload.text)
        #expect(try await original.outbox.entries().isEmpty)
        #expect(try await other.outbox.entries().isEmpty)
    }
}

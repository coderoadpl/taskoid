import Foundation
import TaskoidSystem

extension MacWorkspaceModel {
    #if os(macOS)
    public func receiveReminderResponse(_ response: ReminderNotificationResponse,
                                        activateWorkspace: @escaping @MainActor () -> Void) async {
        await receiveReminderResponse(response, route: { url in
            activateWorkspace()
            await self.receiveDeepLink(url)?.value
        }, openLink: WorkspaceLinkOpener().open, activateWorkspace: activateWorkspace)
    }
    #endif

    public func receiveReminderResponse(_ response: ReminderNotificationResponse,
                                        route: @escaping @MainActor (URL) async -> Void,
                                        openLink: @escaping @MainActor (URL) -> Bool,
                                        activateWorkspace: @escaping @MainActor () -> Void = {}) async {
        await waitUntilStarted()
        guard let tasks, let scheduler = tasks.reminders, let key = reminderStoreKey else { return }
        let responder = NotificationResponder(
            storeKey: key, isCurrent: { [weak self, weak tasks] in
                guard let self, let tasks else { return false }
                return self.tasks === tasks && tasks.contents?.accessRevoked != true
            }, route: route, loadWorkLogAction: { taskID in
                try await tasks.repository.reads.latestTaskWorkLogAction(taskID: taskID)
            }, actions: .init(links: ReminderLinkOpener(openLink: openLink), pasteboard: SystemPasteboardWriter()),
            scheduler: scheduler, showNotice: { message in
                activateWorkspace()
                self.deepLinkRouter.showNotice(message)
            }
        )
        await responder.respond(to: response)
    }
}

@MainActor
private struct ReminderLinkOpener: LinkOpener {
    let openLink: @MainActor (URL) -> Bool
    func open(_ url: URL) -> Bool { openLink(url) }
}

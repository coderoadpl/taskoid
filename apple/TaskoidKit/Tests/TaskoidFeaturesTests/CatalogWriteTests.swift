import Foundation
import TaskoidAPI
import TaskoidStore
import Testing
@testable import TaskoidFeatures
@testable import TaskoidSync

@Suite
struct CatalogWriteTests {
    private static let createdProject: KeyValuePairs = [#""key":"APP""#: #""key":"CAMP""#, #""name":"App""#: #""name":"Camper""#, #""id":"app""#: #""id":"created-project""#]

    @Test func aNewProjectIsListedAsUnsentThenOnceUnderItsServerID() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        var draft = ProjectDraft(parentID: "app")
        (draft.name, draft.key, draft.icon) = (" Camper ", "CAMP", "🚐")
        try await fixture.repository.save(draft, over: nil)

        let offline = try await fixture.repository.local()
        #expect(offline.unsentProjects.map(\.name) == ["Camper"])
        #expect(offline.unsentProjects.map(\.delivery) == [.pending])
        #expect(Set(offline.catalog.map(\.id)) == ["inb", "app", "private"])

        await fixture.transport.onNextOverview { throw SyncError.network }
        await #expect(throws: SyncError.network) { try await fixture.repository.synchronize(poll: false) }
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.acknowledged])
        #expect(try await fixture.repository.local().unsentProjects.map(\.name) == ["Camper"])

        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, rewriting: Self.createdProject))
        try await fixture.repository.engine.refreshForDeepLink()
        let refreshed = try await fixture.repository.local()
        #expect(refreshed.unsentProjects.isEmpty)
        #expect(refreshed.catalog.filter { $0.name == "Camper" }.map(\.id) == ["created-project"])
        let attempts = await fixture.transport.attempts
        guard case .createProject(let body)? = attempts.first?.command else { Issue.record("The project was not sent"); return }
        #expect(attempts.count == 1)
        #expect(body.name == "Camper")
        #expect(body.key == "CAMP")
    }

    @Test func aProjectEditShowsImmediatelyAndSendsOnlyChangedFields() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        let project = try await project("app", in: fixture)
        var draft = ProjectDraft(project)
        (draft.name, draft.parentID) = ("Mobile", "private")
        try await fixture.repository.save(draft, over: project)

        let edited = try await fixture.repository.local()
        #expect(edited.catalog.first { $0.id == "app" }?.name == "Mobile")
        #expect(edited.catalog.first { $0.id == "app" }?.pending == true)
        #expect(edited.confirmedCatalog.first { $0.id == "app" }?.name == "App")
        try await fixture.repository.synchronize(poll: false)
        guard case .updateProject(let id, let etag, let body)? = await fixture.transport.attempts.first?.command else {
            Issue.record("The project edit was not sent")
            return
        }
        #expect(id == "app")
        #expect(etag == project.etag)
        let sent = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: String])
        #expect(sent == ["name": "Mobile", "parentId": "private"])
    }

    @Test func aSaveThatMatchesTheServerQueuesNothingAndSettlesTheRejectedEdit() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        let project = try await project("app", in: fixture)
        try await fixture.repository.save(ProjectDraft(project), over: project)
        #expect(try await fixture.repository.local().pending.isEmpty)

        var draft = ProjectDraft(project)
        draft.name = "Mobile"
        let rejected = try await rejectedSave(draft, over: project, in: fixture)
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, rewriting: [#""name":"App""#: #""name":"Mobile""#, "\"version\":1}": "\"version\":2}"]))
        await fixture.transport.setWriteError(nil)
        try await fixture.repository.synchronize(poll: false)
        let latest = try await self.project("app", in: fixture)
        try await fixture.repository.save(draft, over: latest, replacing: rejected)
        #expect(try await fixture.repository.local().pending.isEmpty)
        #expect(await fixture.transport.attempts.count == 1)
    }

    @Test func aRejectedProjectEditIsReplacedOnTopOfTheNewServerVersion() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        let project = try await project("app", in: fixture)
        var draft = ProjectDraft(project)
        draft.name = "Mobile"
        let rejected = try await rejectedSave(draft, over: project, in: fixture)
        #expect(rejected.isConflict)
        #expect(try await fixture.repository.local().catalog.first { $0.id == "app" }?.name == "App")
        await #expect(throws: SyncError.superseded) { try await fixture.repository.save(draft, over: project, replacing: rejected) }
        #expect(try await fixture.repository.local().pending.map(\.id) == [rejected.id])

        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, rewriting: [#""color":"gray","estimateScheme""#: #""color":"green","estimateScheme""#, "\"version\":1}": "\"version\":2}"]))
        await fixture.transport.setWriteError(nil)
        try await fixture.repository.synchronize(poll: false)
        let latest = try await self.project("app", in: fixture)
        let merged = draft.rebased(from: ProjectDraft(project), onto: ProjectDraft(latest))
        #expect(merged.name == "Mobile")
        #expect(merged.color == "green")
        try await fixture.repository.save(merged, over: latest, replacing: rejected)
        let pending = try await fixture.repository.local().pending
        #expect(pending.map(\.ifMatch) == [latest.etag])
        await #expect(throws: SyncError.superseded) { try await fixture.repository.save(merged, over: latest, replacing: rejected) }
    }

    @Test func aTakenKeyKeepsTheProjectInUnsyncedUntilItIsFixedOnce() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        var draft = ProjectDraft()
        (draft.name, draft.key) = ("Camper", "CAMP")
        await fixture.transport.setWriteError(.problem(.conflict))
        try await fixture.repository.save(draft, over: nil)
        try? await fixture.repository.synchronize(poll: false)
        let rejected = try #require(try await fixture.repository.local().pending.first)
        #expect(rejected.canReplace)
        #expect(!rejected.isConflict)
        #expect(try await fixture.repository.local().unsentProjects.map(\.delivery) == [.notSent])
        #expect(rejected.projectDraft(over: nil) == draft)

        await fixture.transport.setWriteError(nil)
        draft.key = "CMP"
        try await fixture.repository.save(draft, over: nil, replacing: rejected)
        await #expect(throws: SyncError.superseded) { try await fixture.repository.save(draft, over: nil, replacing: rejected) }
        #expect(try await fixture.repository.local().unsentProjects.count == 1)
    }

    @Test func aNewEpicIsListedAsUnsentAndSentWithItsDates() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        var draft = EpicDraft()
        (draft.name, draft.startOn, draft.targetOn) = ("Launch camper", "2026-02-01", "2026-03-01")
        try await fixture.repository.save(draft, over: nil)
        #expect(try await fixture.repository.local().unsentEpics.map(\.name) == ["Launch camper"])
        try await fixture.repository.synchronize(poll: false)
        guard case .createEpic(let body)? = await fixture.transport.attempts.first?.command else { Issue.record("The epic was not sent"); return }
        #expect(body.startOn == "2026-02-01")
        #expect(body.targetOn == "2026-03-01")
        draft.targetOn = "2026-01-01"
        #expect(!draft.isValid)
        await #expect(throws: (any Error).self) { try await fixture.repository.save(draft, over: nil) }
    }

    @Test func anEpicEditAndItsStateChangeAreAppliedOneAtATime() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        let epic = try await epic("growth", in: fixture)
        #expect(epic.actions == [.start, .complete, .cancel])
        try await fixture.repository.move(epic, by: .init(.start))
        let moved = try await fixture.repository.local()
        #expect(moved.epics.first { $0.id == "growth" }?.state == .active)
        #expect(moved.epics.first { $0.id == "growth" }?.pending == true)
        #expect(moved.confirmedEpics.first { $0.id == "growth" }?.state == .planned)
        var draft = EpicDraft(epic)
        draft.name = "Growth 2027"
        await #expect(throws: SyncError.busy) { try await fixture.repository.save(draft, over: epic) }
        let active = try await self.epic("launch", in: fixture)
        await #expect(throws: SyncError.superseded) { try await fixture.repository.move(active, by: .init(.reopen)) }
    }

    @Test func closingAnEpicWithOpenTasksIsReviewedWithAChoice() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        let epic = try await epic("launch", in: fixture)
        #expect(try await fixture.repository.local().openRootTasks(inEpic: "launch").map(\.id) == ["p"])
        await fixture.transport.setWriteError(.problem(.conflict))
        try await fixture.repository.move(epic, by: .init(.complete))
        try? await fixture.repository.synchronize(poll: false)
        let rejected = try #require(try await fixture.repository.local().pending.first)
        #expect(try await fixture.repository.local().epics.first { $0.id == "launch" }?.state == .active)
        try await fixture.repository.move(epic, by: .init(.complete, openTasks: .detach), replacing: rejected)
        let contents = try await fixture.repository.local()
        #expect(contents.pending.count == 1)
        #expect(contents.epics.first { $0.id == "launch" }?.state == .completed)
    }

    @Test func projectKeysFollowTheNameAndAvoidTakenOnes() {
        for (name, key) in [("Kamper", "KAMP"), ("Plan 3 filarów 2027", "PF"), ("Overview życia", "OZ"), ("Łódź", "LODZ"), ("Ab", "AB"), ("7", ""), ("", "")] {
            #expect(ProjectDraft.suggestedKey(for: name, taken: []) == key)
        }
        #expect(ProjectDraft.suggestedKey(for: "Kamper", taken: ["KAMP"]) == "KAM")
        #expect(ProjectDraft.normalizedKey("ż1 kamper-long") .count <= ProjectDraft.keyLimit)
        #expect(["A", "TOOLONG", "ab", "A1", "ŻÓ"].allSatisfy { !ProjectDraft.isValidKey($0) })
    }

    private func connected() async throws -> WorkspaceFixture {
        let fixture = try WorkspaceFixture()
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(organized: true))
        try await fixture.repository.synchronize(poll: false)
        return fixture
    }

    private func project(_ id: String, in fixture: WorkspaceFixture) async throws -> WorkspaceProject {
        try #require(try await fixture.repository.local().confirmedCatalog.first { $0.id == id })
    }

    private func epic(_ id: String, in fixture: WorkspaceFixture) async throws -> WorkspaceEpic {
        try #require(try await fixture.repository.local().confirmedEpics.first { $0.id == id })
    }

    private func rejectedSave(_ draft: ProjectDraft, over project: WorkspaceProject, in fixture: WorkspaceFixture) async throws -> WorkspacePending {
        await fixture.transport.setWriteError(.problem(.preconditionFailed))
        try await fixture.repository.save(draft, over: project)
        try? await fixture.repository.synchronize(poll: false)
        return try #require(try await fixture.repository.local().pending.first)
    }
}

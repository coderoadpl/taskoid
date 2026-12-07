import Foundation
import Testing
import TaskoidAPI

@Test func generatedClientExposesTheQuickAddOperation() {
    let quickAdd: (Client) -> (Operations.TasksQuick.Input) async throws -> Operations.TasksQuick.Output = Client.tasksQuick
    _ = quickAdd
    #expect(Operations.TasksQuick.id == "tasksQuick")
}

@Test func unroutingEncodesRequiredProjectIdAsNull() throws {
    let body = Components.Schemas.WorkLogRouteRequest(projectId: nil)
    let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(body))
    #expect(NSDictionary(dictionary: ["projectId": NSNull()]).isEqual(json))
}

@Test func taskUpdateEncodesClearValueAndOmissionSeparately() throws {
    let body = Components.Schemas.TaskUpdateRequest(due: .some(nil), assigneeActorId: .some(nil))
    let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(body))
    #expect(NSDictionary(dictionary: ["due": NSNull(), "assigneeActorId": NSNull()]).isEqual(json))

    let date = ["kind": "date", "date": "2026-12-07"]
    let newDue = Components.Schemas.TaskUpdateRequest(due: try .init(unvalidatedValue: date))
    let dueJson = try JSONSerialization.jsonObject(with: JSONEncoder().encode(newDue))
    #expect(NSDictionary(dictionary: ["due": date]).isEqual(dueJson))
}

private func decode<T: Decodable>(_ type: T.Type, from json: String) throws -> T {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    return try decoder.decode(type, from: Data(json.utf8))
}

@Test func taskDecodesAnUnknownStatusCategory() throws {
    let response = try decode(Components.Schemas.TaskGetResponse.self, from: """
    {
        "ok": true,
        "data": {
            "relations": [], "labels": [],
            "task": {
                "title": "Review the generated API", "description": "", "projectId": "prj_00000000000000000000000001",
                "statusId": "sts_00000000000000000000000001", "sectionId": null, "priority": 4, "labelIds": [],
                "durationMinutes": null, "estimate": null, "blocked": false, "blockedReason": null,
                "assigneeActorId": null, "externalRefs": [], "completedAt": null,
                "id": "tsk_00000000000000000000000001", "tenantId": "tenant", "workspaceId": "wsp_00000000000000000000000001",
                "ref": "API-1", "statusCategory": "in-review", "rank": "a1", "createdBy": "user",
                "createdByActorId": "act_00000000000000000000000001", "updatedByActorId": "act_00000000000000000000000001",
                "createdAt": "2026-12-07T10:00:00Z", "updatedAt": "2026-12-07T10:00:00Z", "cancelledAt": null,
                "version": 1, "openBlockerCount": 0, "openBlockerRef": null
            }
        }
    }
    """)
    #expect(response.data.task.statusCategory == "in-review")
}

@Test func feedWorkLogDecodesAnUnknownDisplayState() throws {
    let response = try decode(Components.Schemas.AgentFeedResponse.self, from: """
    {
        "ok": true,
        "data": {
            "items": [{
                "kind": "worklog", "id": "wl_00000000000000000000000001", "occurredAt": "2026-12-07T10:00:00Z",
                "agentKind": "codex", "state": "active", "displayState": "paused", "host": "local",
                "projectId": null, "title": null, "summary": null, "taskIds": [],
                "open": {"kind": "url", "url": "https://example.test/work-log"}
            }],
            "nextCursor": null
        }
    }
    """)
    let item = try #require(response.data.items.first)
    guard case .case1(let workLog) = item else {
        Issue.record("Expected the work log branch")
        return
    }
    #expect(workLog.displayState == "paused")
}

@Test func problemDecodesAnUnknownErrorCode() throws {
    let response = try decode(Components.Schemas.Problem.self, from: """
    {
        "type": "https://example.test/problems/future-code", "title": "Future problem", "status": 409,
        "detail": "A server newer than the client", "instance": "/api/v1/tasks", "ok": false,
        "code": "future_code", "requestId": "test-request", "retryable": false
    }
    """)
    #expect(response.code == "future_code")
    #expect(response.retryable == false)
}

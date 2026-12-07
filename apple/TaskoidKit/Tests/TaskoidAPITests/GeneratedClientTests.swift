import Testing
import TaskoidAPI

@Test func generatedClientExposesTheQuickAddOperation() {
    let quickAdd: (Client) -> (Operations.TasksQuick.Input) async throws -> Operations.TasksQuick.Output = Client.tasksQuick
    _ = quickAdd
    #expect(Operations.TasksQuick.id == "tasksQuick")
}

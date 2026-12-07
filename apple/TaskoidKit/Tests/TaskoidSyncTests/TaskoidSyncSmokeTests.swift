import Testing
import TaskoidSync

@Test func moduleLinksWithItsDeclaredLayerDependencies() {
    #expect(TaskoidSyncModule.name == "TaskoidSync")
    #expect(TaskoidSyncModule.layerDependencies == ["TaskoidAPI", "TaskoidStore"])
}

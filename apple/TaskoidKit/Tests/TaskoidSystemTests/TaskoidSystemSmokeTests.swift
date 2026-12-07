import Testing
import TaskoidSystem

@Test func moduleLinksWithItsDeclaredLayerDependencies() {
    #expect(TaskoidSystemModule.name == "TaskoidSystem")
    #expect(TaskoidSystemModule.layerDependencies == ["TaskoidStore", "TaskoidSync"])
}

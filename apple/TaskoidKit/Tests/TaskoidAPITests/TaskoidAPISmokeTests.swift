import Testing
import TaskoidAPI

@Test func moduleLinksWithItsDeclaredLayerDependencies() {
    #expect(TaskoidAPIModule.name == "TaskoidAPI")
    #expect(TaskoidAPIModule.layerDependencies == [String]())
}

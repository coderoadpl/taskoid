import Testing
import TaskoidStore

@Test func moduleLinksWithItsDeclaredLayerDependencies() {
    #expect(TaskoidStoreModule.name == "TaskoidStore")
    #expect(TaskoidStoreModule.layerDependencies == [String]())
}

import Testing
import TaskoidFeatures

@Test func moduleLinksWithItsDeclaredLayerDependencies() {
    #expect(TaskoidFeaturesModule.name == "TaskoidFeatures")
    #expect(TaskoidFeaturesModule.layerDependencies == ["TaskoidSync", "TaskoidStore"])
}

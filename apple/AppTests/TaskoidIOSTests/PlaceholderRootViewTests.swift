import Testing
@testable import Taskoid

@MainActor
@Test func placeholderNamesTheAppAndTheSharedFeaturesModule() {
    #expect(PlaceholderRootView.title == "Taskoid")
    #expect(PlaceholderRootView.subtitle.hasSuffix("TaskoidFeatures"))
}

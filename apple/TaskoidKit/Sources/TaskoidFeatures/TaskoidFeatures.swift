import TaskoidStore
import TaskoidSync

public enum TaskoidFeaturesModule {
    public static let name = "TaskoidFeatures"
    public static let layerDependencies = [TaskoidSyncModule.name, TaskoidStoreModule.name]
}

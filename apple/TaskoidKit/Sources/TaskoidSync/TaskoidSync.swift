import TaskoidAPI
import TaskoidStore

public enum TaskoidSyncModule {
    public static let name = "TaskoidSync"
    public static let layerDependencies = [TaskoidAPIModule.name, TaskoidStoreModule.name]
}

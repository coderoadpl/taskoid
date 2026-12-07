import TaskoidStore
import TaskoidSync

public enum TaskoidSystemModule {
    public static let name = "TaskoidSystem"
    public static let layerDependencies = [TaskoidStoreModule.name, TaskoidSyncModule.name]
}

import SwiftUI
import TaskoidSystem
import WidgetKit

struct AddTaskControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "pl.coderoad.taskoid.add-task") {
            ControlWidgetButton(action: OpenQuickCaptureIntent()) {
                Label("Add Task", systemImage: "plus.circle")
            }
        }
        .displayName("Add Task")
        .description("Open Taskoid Quick Capture.")
    }
}

import SwiftUI
import TaskoidFeatures

struct IOSProjectsScreen: View {
    let model: MacTasksModel
    let navigation: IOSWorkspaceNavigation
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        if sizeClass == .regular {
            NavigationSplitView {
                index
                    .navigationSplitViewColumnWidth(min: 200, ideal: 260)
            } detail: {
                if showsDetail {
                    project
                } else {
                    ContentUnavailableView("Select a project", systemImage: "folder")
                        .toolbar { IOSWorkspaceToolbar(navigation: navigation, model: model) }
                }
            }
        } else {
            NavigationStack {
                index
                    .toolbar { IOSWorkspaceToolbar(navigation: navigation, model: model) }
                    .navigationDestination(isPresented: Binding(
                        get: { showsDetail },
                        set: { if !$0 { navigation.showProjects() } }
                    )) { project }
            }
        }
    }

    private var showsDetail: Bool { navigation.selectedProject != nil || navigation.showsEpics }

    private var index: some View {
        WorkspaceProjectIndex(model: model, openProject: navigation.showProject, openEpics: navigation.showEpics)
            .navigationTitle("Projects")
            .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder private var project: some View {
        if navigation.tab == .projects {
            WorkspaceTaskScreen(model: model, directNavigation: true, openEpic: navigation.showEpic)
                .navigationTitle(model.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { IOSWorkspaceToolbar(navigation: navigation, model: model) }
        }
    }
}

struct IOSWorkspaceToolbar: ToolbarContent {
    let navigation: IOSWorkspaceNavigation
    let model: MacTasksModel?

    var body: some ToolbarContent {
        if let model, model.canSearch {
            ToolbarItem(placement: .topBarLeading) {
                Button { model.dispatch(.search) } label: { Label("Search", systemImage: "magnifyingglass") }
                    .accessibilityIdentifier("search-button")
            }
        }
        if navigation.canCapture {
            ToolbarItem(placement: .topBarTrailing) {
                Button { navigation.quickCapturePresented = true } label: {
                    Label("Quick Capture", systemImage: "plus")
                }
                .accessibilityIdentifier("quick-capture-button")
            }
        }
        if let model, model.unsyncedCount > 0 {
            ToolbarItem(placement: .topBarTrailing) {
                Button { model.dispatch(.unsynced) } label: {
                    Image(systemName: "tray.and.arrow.up")
                        .overlay(alignment: .topTrailing) {
                            Text(model.unsyncedCount > 99 ? "99+" : "\(model.unsyncedCount)")
                                .font(.system(size: 9, weight: .bold, design: .monospaced))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 4).padding(.vertical, 2)
                                .background(.red, in: .capsule)
                                .offset(x: 8, y: -7)
                        }
                }
                .accessibilityLabel("Unsynced changes")
                .accessibilityValue("\(model.unsyncedCount)")
                .accessibilityIdentifier("unsynced-button")
            }
        }
    }
}

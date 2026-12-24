import SwiftUI
import TaskoidSync

extension WorkspaceColor {
    var title: String {
        switch self {
        case .gray: String(localized: "Gray")
        case .rose: String(localized: "Rose")
        case .orange: String(localized: "Orange")
        case .amber: String(localized: "Amber")
        case .green: String(localized: "Green")
        case .cyan: String(localized: "Cyan")
        case .blue: String(localized: "Blue")
        case .violet: String(localized: "Violet")
        case .slate: String(localized: "Slate")
        }
    }

    var color: Color {
        switch self {
        case .gray: .gray
        case .rose: .pink
        case .orange: .orange
        case .amber: .yellow
        case .green: .green
        case .cyan: .cyan
        case .blue: .blue
        case .violet: .purple
        case .slate: .indigo.mix(with: .gray, by: 0.75)
        }
    }

    var menuSwatch: Image {
        Image(size: CGSize(width: 14, height: 14)) { context in
            context.fill(Path(ellipseIn: CGRect(x: 0, y: 0, width: 14, height: 14)), with: .color(color))
        }
        .renderingMode(.original)
    }
}

struct WorkspaceColorPicker: View {
    @Binding var token: String

    var body: some View {
        Picker("Color", selection: $token) {
            ForEach(WorkspaceColor.allCases, id: \.rawValue) { color in
                Label { Text(color.title) } icon: { color.menuSwatch }
                    .tag(color.rawValue)
            }
        }
    }
}

struct WorkspaceProjectLabel: View {
    let project: WorkspaceProject

    var body: some View {
        Label {
            HStack(spacing: 6) {
                Text(project.name)
                if project.pending {
                    Image(systemName: "clock").foregroundStyle(.secondary).accessibilityLabel("Pending sync")
                }
            }
        } icon: {
            if let icon = project.icon, icon.count == 1 {
                Text(verbatim: icon)
            } else {
                Image(systemName: "folder").foregroundStyle(WorkspaceColor(token: project.color).color)
            }
        }
    }
}

struct WorkspaceUnsentRow: View {
    let model: MacTasksModel
    let item: WorkspaceUnsentItem

    var body: some View {
        Button { model.reviewUnsent(item.id) } label: {
            VStack(alignment: .leading, spacing: 4) {
                Label {
                    Text(item.name)
                } icon: {
                    Image(systemName: "circle.dashed").foregroundStyle(WorkspaceColor(token: item.color).color)
                }
                Group {
                    switch item.delivery {
                    case .pending: Label("Pending sync", systemImage: "clock")
                    case .notSent: Label("Not sent, see Unsynced", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                    }
                }
                .font(.caption).foregroundStyle(.secondary)
            }
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
    }
}

struct CatalogFormHeader: View {
    let title: String
    let cancel: () -> Void

    var body: some View {
        HStack {
            Text(title).font(.title2.bold())
            Spacer()
            Button("Cancel", action: cancel).keyboardShortcut(.cancelAction)
        }
        .padding(16)
    }
}

struct CatalogServerNotice: View {
    let model: MacTasksModel
    let message: String
    let waitingForServer: Bool
    let differences: [(title: String, value: String)]

    var body: some View {
        Section("Current server version") {
            Text(waitingForServer ? String(localized: "Waiting for the latest version from the server. Your change is still saved in Unsynced.") : message)
                .foregroundStyle(.secondary)
            ForEach(differences, id: \.title) { LabeledContent($0.title, value: $0.value) }
            if waitingForServer {
                Button("Refresh server version") { Task { await model.synchronize() } }.disabled(model.syncing)
            }
        }
        .accessibilityIdentifier("catalog-server-version")
    }
}

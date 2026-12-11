import Foundation
import TaskoidSync

@MainActor
protocol LinkOpener {
    func open(_ url: URL) -> Bool
}

@MainActor
protocol PasteboardWriter {
    func write(_ value: String) -> Bool
}

@MainActor
struct WorkLogActions {
    let links: any LinkOpener
    let pasteboard: any PasteboardWriter

    static func buttonTitle(for action: EpicWorkLog.Action) -> String {
        switch action {
        case .url: return "Open thread"
        case .terminal: return "Copy resume command"
        case .copy(let value, _):
            guard let url = URLComponents(string: value), url.scheme != nil, let host = url.host, !host.isEmpty else { return "Copy ID" }
            return "Copy link"
        }
    }

    func perform(_ action: EpicWorkLog.Action) -> Bool {
        switch action {
        case .url(let raw):
            guard let url = URL(string: raw, encodingInvalidCharacters: false), url.scheme?.lowercased() == "https",
                  let host = url.host(), !host.isEmpty, url.user() == nil, url.password() == nil else { return false }
            return links.open(url)
        case .terminal(let argv):
            guard let executable = argv.first, !executable.isEmpty, !argv.contains(where: { $0.contains("\0") }) else { return false }
            return pasteboard.write(argv.map(Self.shellWord).joined(separator: " "))
        case .copy(let value, _):
            return pasteboard.write(value)
        }
    }

    private static func shellWord(_ argument: String) -> String {
        let safe = argument.utf8.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || [45, 46, 47, 58, 95].contains($0)
        }
        return !argument.isEmpty && safe ? argument : "'" + argument.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }
}

#if os(macOS)
import AppKit
import SwiftUI

struct WorkspaceLinkOpener: LinkOpener {
    func open(_ url: URL) -> Bool { NSWorkspace.shared.open(url) }
}

struct SystemPasteboardWriter: PasteboardWriter {
    func write(_ value: String) -> Bool {
        NSPasteboard.general.clearContents()
        return NSPasteboard.general.setString(value, forType: .string)
    }
}

public struct EpicInspectorView: View {
    private let model: PortfolioModel
    private let actions: WorkLogActions
    @State private var actionFeedback: String?

    public init(model: PortfolioModel) {
        self.init(model: model, actions: .init(links: WorkspaceLinkOpener(), pasteboard: SystemPasteboardWriter()))
    }

    init(model: PortfolioModel, actions: WorkLogActions) {
        self.model = model
        self.actions = actions
    }

    public var body: some View {
        VStack(spacing: 0) {
            HStack {
                Label("EPIC INSPECTOR", systemImage: "sidebar.trailing")
                    .font(.caption2.weight(.semibold)).tracking(1).foregroundStyle(.secondary)
                Spacer()
                Button { model.select(nil) } label: { Label("Close inspector", systemImage: "xmark") }
                    .labelStyle(.iconOnly).buttonStyle(.borderless)
            }
            .padding(14)
            Divider()
            if model.showsInspector {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        summary(model.selected, detail: model.inspection?.summary)
                        if let error = model.inspectionError {
                            Label(error, systemImage: "exclamationmark.circle").font(.callout).foregroundStyle(.secondary)
                            Button("Retry") { Task { await model.loadInspection() } }
                                .disabled(model.loadingInspection || model.loadingMoreTasks || model.loadingMoreLogs)
                        }
                        if let inspection = model.inspection {
                            tasks(inspection.tasks)
                            workLogs(inspection.workLogs)
                        } else if model.inspectionError == nil {
                            ProgressView("Loading epic…").controlSize(.small)
                        }
                    }
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(.bar)
        .task(id: model.inspectionRequest) {
            actionFeedback = nil
            await model.loadInspection()
        }
    }

    private func summary(_ bar: PortfolioData.Bar?, detail: EpicSummary?) -> some View {
        let state = detail?.state.capitalized
        let progress = (detail == nil ? bar?.percent : detail?.percent).map { $0 / 100 }
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(verbatim: detail?.ref ?? bar?.ref ?? "").font(.system(.caption, design: .monospaced))
                Spacer()
                if let state { Text(verbatim: state).font(.caption) }
            }
            .foregroundStyle(.secondary)
            Text(verbatim: detail?.name ?? bar?.name ?? "Epic").font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
            if let description = detail?.description, !description.isEmpty {
                Text(verbatim: description).font(.callout).textSelection(.enabled)
            }
            if let bar {
                Text("\(bar.start) → \(bar.end)").font(.system(.caption, design: .monospaced)).foregroundStyle(.secondary)
                if !["completedAt", "cancelledAt", "targetOn"].contains(bar.endSource) {
                    Text("Derived end").font(.caption2).foregroundStyle(.secondary)
                }
                if bar.blocked { Label("Blocked", systemImage: "exclamationmark.circle.fill").font(.caption).foregroundStyle(.orange) }
            }
            if let progress {
                ProgressView(value: min(1, max(0, progress))) {
                    if let detail { Text("\(detail.completed) of \(detail.total) tasks complete").font(.caption) }
                } currentValueLabel: {
                    Text(progress, format: .percent.precision(.fractionLength(0))).font(.system(.caption, design: .monospaced))
                }
            } else {
                Text("No progress estimate").font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private func tasks(_ page: PortfolioPage<EpicTask>) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Divider()
            Text("Linked tasks").font(.headline).accessibilityAddTraits(.isHeader)
            if page.items.isEmpty { Text("No linked tasks").font(.callout).foregroundStyle(.secondary) }
            ForEach(page.items) { task in
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    Text(verbatim: task.ref).font(.system(.caption, design: .monospaced)).foregroundStyle(.secondary)
                    Text(verbatim: task.title).font(.callout)
                    Spacer(minLength: 4)
                    Text(verbatim: task.status.replacingOccurrences(of: "_", with: " "))
                        .font(.caption2).foregroundStyle(.secondary)
                }
            }
            if page.nextCursor != nil {
                Button("Load more tasks") { Task { await model.loadMoreTasks() } }
                    .disabled(model.loadingInspection || model.loadingMoreTasks)
            }
        }
    }

    private func workLogs(_ page: PortfolioPage<EpicWorkLog>) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Divider()
            Text("WorkLogs").font(.headline).accessibilityAddTraits(.isHeader)
            if page.items.isEmpty { Text("No WorkLogs for this epic").font(.callout).foregroundStyle(.secondary) }
            ForEach(page.items) { log in
                VStack(alignment: .leading, spacing: 5) {
                    Text(verbatim: log.title).font(.callout.weight(.medium))
                    Text("\(log.agentKind) · \(log.state)").font(.caption).foregroundStyle(.secondary)
                    Text(verbatim: log.host).font(.system(.caption2, design: .monospaced)).foregroundStyle(.secondary)
                    Text(verbatim: Date.FormatStyle(date: .abbreviated, time: .shortened, timeZone: model.timezone)
                        .timeZone(.specificName(.short)).format(log.timestamp))
                        .font(.system(.caption2, design: .monospaced)).foregroundStyle(.secondary)
                    if let action = log.action { actionButton(action) }
                }
                Divider()
            }
            if let actionFeedback { Text(verbatim: actionFeedback).font(.caption).foregroundStyle(.secondary) }
            if page.nextCursor != nil {
                Button("Load more WorkLogs") { Task { await model.loadMoreWorkLogs() } }
                    .disabled(model.loadingInspection || model.loadingMoreLogs)
            }
        }
    }

    private func actionButton(_ action: EpicWorkLog.Action) -> some View {
        let label = WorkLogActions.buttonTitle(for: action)
        let icon: String
        let help: String
        switch action {
        case .url: (icon, help) = ("arrow.up.right", "Open the WorkLog thread in its default app.")
        case .terminal: (icon, help) = ("document.on.document", "Copy the command without running it.")
        case .copy(_, let hint): (icon, help) = ("document.on.document", hint)
        }
        return Button {
            let success = actions.perform(action)
            actionFeedback = success ? (icon == "arrow.up.right" ? nil : "Copied to the clipboard.") : "This action could not be completed."
        } label: {
            Label(label, systemImage: icon)
        }
        .controlSize(.small).help(help)
    }
}

public extension PortfolioModel {
    var showsInspector: Bool { selectedID != nil }
}
#endif

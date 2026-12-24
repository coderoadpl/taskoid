import Foundation
import SwiftUI
import TaskoidSync
import TaskoidSystem

public struct EpicInspectorView: View {
    private let model: PortfolioModel
    @Environment(\.openURL) private var openURL
    @State private var actionFeedback: String?

    public init(model: PortfolioModel) {
        self.model = model
    }

    private var actions: WorkLogActions {
        workspaceWorkLogActions(openURL: openURL) { actionFeedback = String(localized: "This action could not be completed.") }
    }

    public var body: some View {
        VStack(spacing: 0) {
            HStack {
                Label("EPIC INSPECTOR", systemImage: "sidebar.trailing")
                    .font(.caption2.weight(.semibold)).tracking(1).foregroundStyle(.secondary)
                Spacer()
                Button { model.closeInspector() } label: {
                    Label("Close inspector", systemImage: "xmark")
                        .labelStyle(.iconOnly)
                        #if os(iOS)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                        #endif
                }
                .buttonStyle(.borderless)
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
        .accessibilityElement(children: .contain)
        .task(id: model.inspectionRequest) {
            actionFeedback = nil
            await model.loadInspection()
        }
    }

    private func summary(_ bar: PortfolioData.Bar?, detail: EpicSummary?) -> some View {
        let state = (detail?.state).map(StateLabel.epic)
        let progress = (detail == nil ? bar?.percent : detail?.percent).map { $0 / 100 }
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(verbatim: detail?.ref ?? bar?.ref ?? "").font(.system(.caption, design: .monospaced))
                Spacer()
                if let state { Text(verbatim: state).font(.caption) }
            }
            .foregroundStyle(.secondary)
            Text(verbatim: detail?.name ?? bar?.name ?? String(localized: "Epic")).font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
            if let description = detail?.description, !description.isEmpty {
                Text(verbatim: description).font(.callout).textSelection(.enabled)
            }
            if let bar {
                Text(verbatim: "\(bar.start) → \(bar.end)").font(.system(.caption, design: .monospaced)).foregroundStyle(.secondary)
                if !["completedAt", "cancelledAt", "targetOn"].contains(bar.endSource) {
                    Text("Derived end").font(.caption2).foregroundStyle(.secondary)
                }
                if bar.blocked { Label(StateLabel.blockedEpic, systemImage: "exclamationmark.circle.fill").font(.caption).foregroundStyle(.orange) }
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
                    Text(verbatim: StateLabel.category(task.status))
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
                    Text(verbatim: "\(log.agentKind) · \(StateLabel.session(log.state))").font(.caption).foregroundStyle(.secondary)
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
        case .url: (icon, help) = ("arrow.up.right", String(localized: "Open the WorkLog thread in its default app."))
        case .terminal: (icon, help) = ("document.on.document", String(localized: "Copy the command without running it."))
        case .copy(_, let hint): (icon, help) = ("document.on.document", hint)
        }
        return Button {
            actionFeedback = nil
            if !actions.perform(action) {
                actionFeedback = String(localized: "This action could not be completed.")
            } else if icon != "arrow.up.right" {
                actionFeedback = String(localized: "Copied to the clipboard.")
            }
        } label: {
            Label(label, systemImage: icon)
                #if os(iOS)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
                #endif
        }
        .controlSize(.small).help(help)
    }
}

public extension PortfolioModel {
    var showsInspector: Bool { selectedID != nil }
    func closeInspector() { select(nil) }
}

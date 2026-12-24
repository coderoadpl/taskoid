import SwiftUI
import TaskoidSync

extension PortfolioLayout.Bar {
    enum CompactID: Hashable {
        case epic(String), unplanned(Int)
    }

    var compactID: CompactID { source.epicID.map(CompactID.epic) ?? .unplanned(sourceIndex) }
}

struct CompactPortfolioSection: Identifiable {
    let project: PortfolioData.Group
    var bars: [PortfolioLayout.Bar] = []
    var id: String { project.id }

    static func sections(in layout: PortfolioLayout) -> [Self] {
        var sections: [Self] = []
        for row in layout.rows {
            switch row {
            case .group(let project): sections.append(.init(project: project))
            case .bar(let bar): sections[sections.count - 1].bars.append(bar)
            }
        }
        return sections
    }
}

public struct CompactPortfolioList: View {
    private struct Request: Equatable {
        let window: PortfolioWindow
        let refresh: UUID
    }

    @Bindable private var model: PortfolioModel

    public init(model: PortfolioModel) { self.model = model }

    public var body: some View {
        let layout = PortfolioLayout(window: model.window, width: 1, today: model.today, data: model.data)
        let sections = CompactPortfolioSection.sections(in: layout)
        VStack(spacing: 0) {
            controls
            Divider()
            if sections.isEmpty {
                empty.frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List {
                    ForEach(sections) { section in
                        Section {
                            ForEach(section.bars, id: \.compactID) { bar in
                                if let epicID = bar.source.epicID {
                                    Button { model.select(bar.source) } label: {
                                        CompactPortfolioRow(bar: bar, layout: layout, selectable: true)
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityIdentifier("portfolio-epic-\(epicID)")
                                    .accessibilityAddTraits(model.selectedID == epicID ? .isSelected : [])
                                } else {
                                    CompactPortfolioRow(bar: bar, layout: layout, selectable: false)
                                }
                            }
                            .listRowInsets(.init(top: 0, leading: 16, bottom: 0, trailing: 16))
                        } header: {
                            Text(verbatim: section.project.name)
                                .font(.subheadline.weight(.semibold))
                                .lineLimit(2)
                                .accessibilityAddTraits(.isHeader)
                        }
                    }
                }
                .listStyle(.plain)
                .refreshable { await model.load() }
            }
        }
        .task(id: Request(window: model.window, refresh: model.refreshID)) { await model.load() }
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker("Timeline zoom", selection: $model.zoom) {
                ForEach(PortfolioZoom.allCases) { zoom in Text(zoom.title).tag(zoom) }
            }
            .pickerStyle(.segmented)
            ViewThatFits(in: .horizontal) {
                HStack { status; Spacer(minLength: 8); periodButtons }
                VStack(alignment: .leading, spacing: 4) { status; periodButtons }
            }
            .font(.subheadline)
            HStack {
                let format = Date.FormatStyle(timeZone: .gmt).month(.abbreviated).day()
                Text(model.window.start.date, format: format)
                Spacer()
                Text(model.window.end.adding(.day, -1).date, format: format.year())
            }
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Visible period")
            .accessibilityValue("\(model.window.visible.from) to \(model.window.visible.through)")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }

    private var periodButtons: some View {
        HStack(spacing: 4) {
            Button { model.move(-1) } label: {
                Label("Previous period", systemImage: "chevron.left").labelStyle(.iconOnly)
                    .frame(minWidth: 44, minHeight: 44)
            }
            Button { model.jumpToToday() } label: { Text("Today").frame(minWidth: 44, minHeight: 44) }
            Button { model.move(1) } label: {
                Label("Next period", systemImage: "chevron.right").labelStyle(.iconOnly)
                    .frame(minWidth: 44, minHeight: 44)
            }
        }
        .buttonStyle(.borderless)
        .fixedSize(horizontal: true, vertical: false)
    }

    @ViewBuilder private var status: some View {
        switch model.state {
        case .idle, .loading: Label("Refreshing", systemImage: "arrow.trianglehead.clockwise")
        case .synced: Label("Up to date", systemImage: "checkmark.circle")
        case .offline: Label(model.data == nil ? "Offline" : "Offline · Saved", systemImage: "wifi.slash")
        case .failed: Button { model.refresh() } label: { Label("Retry refresh", systemImage: "exclamationmark.circle") }
        }
    }

    @ViewBuilder private var empty: some View {
        switch model.state {
        case .idle where model.data == nil, .loading where model.data == nil:
            ProgressView("Loading portfolio…")
        case .offline where model.data == nil:
            ContentUnavailableView("No saved portfolio", systemImage: "wifi.slash",
                                   description: Text("Reconnect to load this period."))
        case .failed(let reason) where model.data == nil:
            ContentUnavailableView("Portfolio unavailable", systemImage: "exclamationmark.circle", description: Text(reason))
        default:
            ContentUnavailableView("No epics in this period", systemImage: "calendar",
                                   description: Text("Try another period or jump to today."))
        }
    }
}

private struct CompactPortfolioRow: View {
    let bar: PortfolioLayout.Bar
    let layout: PortfolioLayout
    let selectable: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(verbatim: bar.source.name)
                    .font(.body.weight(.medium))
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .layoutPriority(1)
                if selectable {
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                        .foregroundStyle(.tertiary)
                        .accessibilityHidden(true)
                }
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { metadata }.fixedSize()
                VStack(alignment: .leading, spacing: 4) { metadata }
            }
            .fixedSize(horizontal: false, vertical: true)
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
            schedule.accessibilityHidden(true)
        }
        .padding(.vertical, 10)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(scheduleValue)
    }

    private var scheduleValue: Text {
        let format = Date.FormatStyle(timeZone: .gmt).year().month(.wide).day()
        let start = bar.dates.lowerBound
        let end = bar.dates.upperBound
        return start == end ? Text("Schedule: \(start, format: format)") :
            Text("Schedule: \(start, format: format) to \(end, format: format)")
    }

    @ViewBuilder private var metadata: some View {
        if let percent = bar.source.percent {
            let value = min(1, max(0, percent / 100)).formatted(.percent.precision(.fractionLength(0)))
            Text(verbatim: value).accessibilityLabel("Progress: \(value)")
        } else {
            Text("No estimate")
        }
        if bar.source.blocked {
            Label(StateLabel.blockedEpic, systemImage: "exclamationmark.circle").labelStyle(.titleAndIcon)
        }
        if bar.dashedEnd { Text("Derived end") }
    }

    private var schedule: some View {
        Canvas { context, size in
            let rail = CGRect(x: 0, y: 1, width: size.width, height: 8)
            context.fill(Path(roundedRect: rail, cornerRadius: 3), with: .color(.secondary.opacity(0.12)))
            if let rect = bar.rect {
                let span = CGRect(x: rect.minX * size.width, y: 1, width: rect.width * size.width, height: 8)
                let outline = Path(roundedRect: span, cornerRadius: 3)
                context.fill(outline, with: .color(Color.accentColor.opacity(0.22)))
                if bar.progress > 0 {
                    let progress = CGRect(x: span.minX, y: span.minY, width: bar.progress * size.width, height: span.height)
                    var fill = context
                    fill.clip(to: outline)
                    fill.fill(Path(progress), with: .color(.accentColor))
                }
                if bar.dashedEnd {
                    context.stroke(outline, with: .foreground, style: .init(lineWidth: 1, dash: [3, 2]))
                }
            }
            for tick in bar.ticks {
                let mark = CGRect(x: tick * size.width - 0.5, y: 3, width: 1, height: 4)
                context.fill(Path(mark), with: .foreground)
            }
            if let today = layout.todayX {
                let x = today * size.width
                context.stroke(Path { path in
                    path.move(to: .init(x: x, y: 0))
                    path.addLine(to: .init(x: x, y: size.height))
                }, with: .foreground, lineWidth: 1)
            }
        }
        .frame(height: 10)
    }
}

#if os(macOS)
import SwiftUI
import TaskoidSync

public struct PortfolioTimelineView: View {
    private struct Request: Equatable {
        let window: PortfolioWindow
        let refresh: UUID
    }

    private let model: PortfolioModel
    @FocusState private var timelineFocused: Bool
    @Namespace private var focusScope

    public init(model: PortfolioModel) {
        self.model = model
    }

    public var body: some View {
        VStack(spacing: 0) {
            heading
            Divider()
            GeometryReader { geometry in
                let labelWidth = min(260, max(174, geometry.size.width * 0.30))
                let chartWidth = max(1, geometry.size.width - labelWidth)
                let layout = PortfolioLayout(window: model.window, width: chartWidth, today: model.today, data: model.data)
                VStack(spacing: 0) {
                    axis(layout, labelWidth: labelWidth)
                    Divider()
                    if layout.rows.isEmpty {
                        emptyTimeline
                    } else {
                        ScrollView {
                            LazyVStack(spacing: 0) {
                                ForEach(Array(stride(from: 0, to: layout.rows.count, by: 18)), id: \.self) { first in
                                    TimelineSlice(layout: layout, first: first, labelWidth: labelWidth,
                                                  selectedID: model.selectedID, select: model.select)
                                }
                                let gap = max(0, geometry.size.height - 33 - CGFloat(layout.rows.count) * PortfolioLayout.rowHeight)
                                if gap > 0 { gridContinuation(layout, labelWidth: labelWidth, height: gap) }
                            }
                        }
                    }
                }
            }
            Divider()
            legend
        }
        .background(.background)
        .focusScope(focusScope)
        .focusable()
        .focusEffectDisabled()
        .focused($timelineFocused)
        .defaultFocus($timelineFocused, true)
        .onKeyPress(characters: CharacterSet(charactersIn: "tT")) { press in
            guard press.modifiers.intersection([.command, .control, .option]).isEmpty else { return .ignored }
            model.jumpToToday()
            return .handled
        }
        .task(id: Request(window: model.window, refresh: model.refreshID)) { await model.load() }
    }

    private var heading: some View {
        HStack(alignment: .center, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text("PORTFOLIO").font(.caption2.weight(.semibold)).tracking(1.7).foregroundStyle(.secondary)
                Text(verbatim: periodTitle).font(.system(size: 23, weight: .semibold))
            }
            Spacer(minLength: 0)
            status
            ControlGroup {
                Button { model.move(-1) } label: { Label("Previous period", systemImage: "chevron.left") }
                Button { model.move(1) } label: { Label("Next period", systemImage: "chevron.right") }
            }
            .labelStyle(.iconOnly)
            .fixedSize()
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 13)
    }

    private var periodTitle: String {
        let window = model.window
        let start = window.start.date
        let last = window.end.adding(.day, -1).date
        switch window.zoom {
        case .week:
            let day = Date.FormatStyle(date: .abbreviated, time: .omitted, timeZone: .gmt).month(.abbreviated).day()
            return "\(day.format(start)) – \(day.year().format(last))"
        case .month:
            return Date.FormatStyle(timeZone: .gmt).month(.wide).year().format(start)
        case .quarter:
            let quarter = (TimelineDay.calendar.component(.month, from: start) - 1) / 3 + 1
            return String(localized: "Q\(quarter) · \(String(TimelineDay.calendar.component(.year, from: start)))")
        }
    }

    @ViewBuilder private var status: some View {
        switch model.state {
        case .idle, .loading:
            Label("Syncing", systemImage: "arrow.trianglehead.clockwise").foregroundStyle(.secondary)
        case .synced:
            Label("Up to date", systemImage: "checkmark.circle").foregroundStyle(.secondary)
        case .offline:
            Label("Offline", systemImage: "wifi.slash").foregroundStyle(.orange)
                .help("Showing a saved window when available.")
        case .failed(let message):
            Label("Sync failed", systemImage: "exclamationmark.circle").foregroundStyle(.orange)
                .help(message)
        }
    }

    private func axis(_ layout: PortfolioLayout, labelWidth: CGFloat) -> some View {
        HStack(spacing: 0) {
            Text("PROJECT / EPIC").tracking(1).font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
                .padding(.leading, 14).frame(width: labelWidth, height: 32, alignment: .leading)
                .overlay(alignment: .trailing) { Divider() }
            Canvas { context, _ in
                let style = Date.FormatStyle(timeZone: .gmt).month(.abbreviated)
                for mark in layout.grid {
                    let label = switch layout.window.zoom {
                    case .week: Date.FormatStyle(timeZone: .gmt).weekday(.abbreviated).day().format(mark.day.date)
                    case .month: "\(TimelineDay.calendar.component(.day, from: mark.day.date))"
                    case .quarter: style.format(mark.day.date)
                    }
                    context.draw(Text(verbatim: label).font(.system(.caption2, design: .monospaced)).foregroundStyle(.secondary),
                                 at: CGPoint(x: mark.x + 5, y: 16), anchor: .leading)
                }
                if let x = layout.todayX {
                    let tip = Path { path in
                        path.move(to: CGPoint(x: x - 4, y: 24))
                        path.addLine(to: CGPoint(x: x + 4, y: 24))
                        path.addLine(to: CGPoint(x: x, y: 32))
                        path.closeSubpath()
                    }
                    context.fill(tip, with: .color(.accentColor))
                }
            }
            .frame(width: layout.width, height: 32)
            .accessibilityHidden(true)
        }
        .background(.quaternary.opacity(0.35))
    }

    private func gridContinuation(_ layout: PortfolioLayout, labelWidth: CGFloat, height: CGFloat) -> some View {
        HStack(spacing: 0) {
            Color.clear.frame(width: labelWidth).overlay(alignment: .trailing) { Divider() }
            Canvas { context, _ in
                drawGrid(layout, context: context, top: 0, bottom: height)
                drawToday(layout, context: context, top: 0, bottom: height)
            }
            .frame(width: layout.width)
        }
        .frame(height: height)
        .accessibilityHidden(true)
    }

    @ViewBuilder private var emptyTimeline: some View {
        switch model.state {
        case .idle, .loading:
            ProgressView("Loading portfolio…").frame(maxWidth: .infinity, maxHeight: .infinity)
        case .offline where model.data == nil:
            ContentUnavailableView("No saved timeline", systemImage: "wifi.slash", description: Text("Reconnect to load this period, or try a previously viewed period."))
        case .failed(let message):
            ContentUnavailableView("Portfolio unavailable", systemImage: "exclamationmark.circle", description: Text(verbatim: message))
        default:
            ContentUnavailableView("No epics in this period", systemImage: "calendar", description: Text("Browse another period or jump to today."))
        }
    }

    private var legend: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 14) {
                Label("Progress", systemImage: "rectangle.lefthalf.filled")
                Label("Derived end", systemImage: "line.3.horizontal.decrease")
                Label("WorkLog", systemImage: "line.diagonal")
                Label(StateLabel.blockedEpic, systemImage: "exclamationmark.circle")
                Spacer(minLength: 0)
                Label("Today", systemImage: "line.vertical")
                Text("T").font(.system(.caption2, design: .monospaced)).padding(.horizontal, 4)
                    .padding(.vertical, 1).background(.quaternary, in: RoundedRectangle(cornerRadius: 3))
                    .help("Press T to jump to today.")
            }
            Text("Dashed ends are derived · T jumps to today")
        }
        .font(.caption2)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 14)
        .frame(height: 27)
    }
}

private struct TimelineSlice: View {
    let layout: PortfolioLayout
    let first: Int
    let labelWidth: CGFloat
    let selectedID: String?
    let select: (PortfolioData.Bar?) -> Void
    @State private var hoveredID: String?

    private var range: Range<Int> { first..<min(first + 18, layout.rows.count) }
    private var height: CGFloat { CGFloat(range.count) * PortfolioLayout.rowHeight }
    private var offset: CGFloat { CGFloat(first) * PortfolioLayout.rowHeight }

    var body: some View {
        HStack(spacing: 0) {
            VStack(spacing: 0) {
                ForEach(range, id: \.self) { index in label(for: layout.rows[index]) }
            }
            .frame(width: labelWidth)
            .overlay(alignment: .trailing) { Divider() }

            Canvas { context, _ in
                var context = context
                context.translateBy(x: 0, y: -offset)
                draw(context)
            }
            .frame(width: layout.width, height: height)
            .contentShape(Rectangle())
            .onTapGesture { location in
                if let hit = hit(at: location), let bar = bar(withID: hit.epicID) { select(bar) }
            }
            .onContinuousHover { phase in
                switch phase {
                case .active(let location): hoveredID = hit(at: location)?.epicID
                case .ended: hoveredID = nil
                }
            }
            .help(hoveredID.flatMap(bar(withID:)).map(details) ?? String(localized: "Select an epic bar to open the inspector."))
            .accessibilityHidden(true)
        }
    }

    private func hit(at location: CGPoint) -> EpicBarHit? {
        layout.hitTest(point: CGPoint(x: location.x, y: location.y + offset))
    }

    private func bar(withID id: String) -> PortfolioData.Bar? {
        for index in range {
            if case let .bar(bar) = layout.rows[index], bar.source.epicID == id { return bar.source }
        }
        return nil
    }

    @ViewBuilder private func label(for row: PortfolioLayout.Row) -> some View {
        switch row {
        case .group(let group):
            HStack(spacing: 8) {
                Image(systemName: "folder").foregroundStyle(.secondary)
                Text(verbatim: group.name).fontWeight(.semibold).lineLimit(1)
                Spacer(minLength: 2)
                if let key = group.key { Text(verbatim: key).font(.system(.caption2, design: .monospaced)).foregroundStyle(.secondary) }
            }
            .padding(.horizontal, 14)
            .frame(height: PortfolioLayout.rowHeight)
            .background(.quaternary.opacity(0.45))
            .accessibilityAddTraits(.isHeader)
        case .bar(let bar):
            if let id = bar.source.epicID {
                Button { select(bar.source) } label: {
                    rowLabel(bar.source).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .background(selectedID == id ? Color.accentColor.opacity(0.13) : Color.clear)
                .help(details(bar.source))
                .accessibilityValue(details(bar.source))
            } else {
                rowLabel(bar.source).foregroundStyle(.secondary).help(details(bar.source))
            }
        }
    }

    private func rowLabel(_ source: PortfolioData.Bar) -> some View {
        HStack(spacing: 8) {
            if let ref = source.ref {
                Text(verbatim: ref).font(.system(.caption2, design: .monospaced)).foregroundStyle(.secondary)
            }
            Text(verbatim: source.name).lineLimit(1)
            Spacer(minLength: 0)
            if source.blocked {
                Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange).accessibilityLabel(StateLabel.blockedEpic)
            }
            Text(verbatim: formattedProgress(source) ?? "—")
                .font(.system(.caption2, design: .monospaced)).foregroundStyle(.secondary)
        }
        .padding(.leading, 19)
        .padding(.trailing, 12)
        .frame(height: PortfolioLayout.rowHeight)
    }

    private func details(_ source: PortfolioData.Bar) -> String {
        let percent = formattedProgress(source) ?? String(localized: "No progress estimate")
        return "\(source.name) · \(source.start) → \(source.end) · \(percent)" + (source.blocked ? " · \(StateLabel.blockedEpic)" : "")
    }

    private func formattedProgress(_ source: PortfolioData.Bar) -> String? {
        source.percent.map { ($0 / 100).formatted(.percent.precision(.fractionLength(0))) }
    }

    private func draw(_ context: GraphicsContext) {
        for index in range {
            let y = CGFloat(index) * PortfolioLayout.rowHeight
            switch layout.rows[index] {
            case .group:
                context.fill(Path(CGRect(x: 0, y: y, width: layout.width, height: PortfolioLayout.rowHeight)), with: .color(.primary.opacity(0.045)))
            case .bar(let bar):
                if let id = bar.source.epicID, id == selectedID || id == hoveredID {
                    context.fill(Path(CGRect(x: 0, y: y, width: layout.width, height: PortfolioLayout.rowHeight)), with: .color(.accentColor.opacity(0.09)))
                }
                line(context, from: .init(x: 0, y: y + PortfolioLayout.rowHeight), to: .init(x: layout.width, y: y + PortfolioLayout.rowHeight), color: .secondary.opacity(0.12))
            }
        }
        drawGrid(layout, context: context, top: offset, bottom: offset + height)
        for index in range {
            if case let .bar(bar) = layout.rows[index] { drawBar(bar, row: index, context: context) }
        }
        drawToday(layout, context: context, top: offset, bottom: offset + height)
    }

    private func drawBar(_ bar: PortfolioLayout.Bar, row: Int, context: GraphicsContext) {
        let ink: Color = bar.source.epicID == nil ? .secondary : .accentColor
        if let rect = bar.rect {
            let shape = Path(roundedRect: rect, cornerRadius: 4)
            context.fill(shape, with: .color(ink.opacity(0.15)))
            if bar.progress > 0 {
                var progress = context
                progress.clip(to: shape)
                progress.fill(Path(CGRect(x: rect.minX, y: rect.minY, width: bar.progress, height: rect.height)), with: .color(ink.opacity(0.55)))
            }
            drawOutline(shape, rect: rect, derivedEnd: bar.dashedEnd && !bar.continuesRight, ink: ink, context: context)
            if bar.continuesLeft { drawContinuation(at: rect.minX + 5, y: rect.midY, direction: -1, context: context) }
            if bar.continuesRight { drawContinuation(at: rect.maxX - 5, y: rect.midY, direction: 1, context: context) }
            if bar.source.blocked { drawBlockedBadge(on: rect, leadingOverflow: bar.continuesLeft, context: context) }
        }
        let bottom = CGFloat(row) * PortfolioLayout.rowHeight + 29
        for x in bar.ticks {
            line(context, from: .init(x: x, y: bottom - 8), to: .init(x: x, y: bottom), color: .primary, width: 1.5)
        }
    }

    private func drawOutline(_ shape: Path, rect: CGRect, derivedEnd: Bool, ink: Color, context: GraphicsContext) {
        let stroke = GraphicsContext.Shading.color(ink.opacity(0.85))
        guard derivedEnd else {
            context.stroke(shape, with: stroke, lineWidth: 1)
            return
        }
        let bounds = rect.insetBy(dx: -1, dy: -1)
        let trailingWidth = min(7, rect.width / 3) + 1
        let (end, body) = bounds.divided(atDistance: trailingWidth, from: .maxXEdge)
        var solid = context
        solid.clip(to: Path(body))
        solid.stroke(shape, with: stroke, lineWidth: 1)
        var dashed = context
        dashed.clip(to: Path(end))
        dashed.stroke(shape, with: stroke, style: .init(lineWidth: 1, dash: [2, 2]))
    }

    private func drawBlockedBadge(on rect: CGRect, leadingOverflow: Bool, context: GraphicsContext) {
        let inset: CGFloat = leadingOverflow ? 15 : 8
        let x = min(layout.width - 6, max(6, min(rect.minX + inset, rect.midX)))
        let badge = Text(Image(systemName: "exclamationmark.circle.fill"))
            .font(.system(size: 12, weight: .semibold)).foregroundStyle(.orange)
        context.fill(Path(ellipseIn: CGRect(x: x - 5, y: rect.midY - 5, width: 10, height: 10)), with: .style(.background))
        context.draw(badge, at: CGPoint(x: x, y: rect.midY))
    }

    private func drawContinuation(at x: CGFloat, y: CGFloat, direction: CGFloat, context: GraphicsContext) {
        let edge = CGPoint(x: x + direction * 2, y: y)
        line(context, from: .init(x: x - direction, y: y - 3), to: edge, color: .primary)
        line(context, from: edge, to: .init(x: x - direction, y: y + 3), color: .primary)
    }

}

private func drawGrid(_ layout: PortfolioLayout, context: GraphicsContext, top: CGFloat, bottom: CGFloat) {
    for mark in layout.grid {
        line(context, from: .init(x: mark.x, y: top), to: .init(x: mark.x, y: bottom), color: .secondary.opacity(0.16))
    }
}

private func drawToday(_ layout: PortfolioLayout, context: GraphicsContext, top: CGFloat, bottom: CGFloat) {
    if let x = layout.todayX {
        line(context, from: .init(x: x, y: top), to: .init(x: x, y: bottom), color: .accentColor, width: 1.25)
    }
}

private func line(_ context: GraphicsContext, from: CGPoint, to: CGPoint, color: Color, width: CGFloat = 1) {
    context.stroke(Path { path in
        path.move(to: from)
        path.addLine(to: to)
    }, with: .color(color), lineWidth: width)
}
#endif

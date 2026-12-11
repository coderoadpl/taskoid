#if os(macOS)
import SwiftUI
import WidgetKit

public struct TaskoidWidgetEntryView: View {
    private let entry: TaskoidWidgetEntry
    @Environment(\.widgetFamily) private var family

    public init(entry: TaskoidWidgetEntry) { self.entry = entry }

    public var body: some View {
        WidgetRowsView(entry: entry, family: family)
            .containerBackground(.background, for: .widget)
            .widgetURL(entry.url(for: family))
    }
}

struct WidgetRowsView: View {
    let entry: TaskoidWidgetEntry
    let family: WidgetFamily

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Label(entry.kind.title, systemImage: entry.kind.symbol)
                .font(.headline)
                .foregroundStyle(.tint)
                .widgetAccentable()
                .accessibilityAddTraits(.isHeader)
            if entry.rows.isEmpty {
                Text(entry.kind.emptyMessage).font(.caption).foregroundStyle(.secondary)
            } else {
                ForEach(entry.visibleRows(for: family)) { row in
                    Link(destination: row.url) { rowLabel(row) }
                        .buttonStyle(.plain)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func rowLabel(_ row: TaskoidWidgetEntry.Row) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(verbatim: row.title).font(.subheadline.weight(.medium)).lineLimit(1)
            if family != .systemSmall, let subtitle = row.subtitle {
                Spacer(minLength: 4)
                Text(verbatim: subtitle).font(.caption.monospacedDigit()).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .privacySensitive()
    }
}
#endif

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
        #if os(iOS)
        switch family {
        case .accessoryInline: inline
        case .accessoryCircular: circular
        case .accessoryRectangular: rectangular
        default: standard
        }
        #else
        standard
        #endif
    }

    private var standard: some View {
        VStack(alignment: .leading, spacing: 7) {
            Label(entry.projectName ?? entry.kind.title, systemImage: entry.kind.symbol)
                .font(.headline)
                .foregroundStyle(.tint)
                .widgetAccentable()
                .accessibilityAddTraits(.isHeader)
                .lineLimit(1)
                .privacySensitive(entry.projectName != nil)
            if entry.rows.isEmpty {
                Text(entry.kind.emptyMessage).font(.caption).foregroundStyle(.secondary)
            } else {
                ForEach(entry.visibleRows(for: family)) { row in
                    HStack(spacing: 6) {
                        if family == .systemSmall {
                            rowLabel(row)
                        } else {
                            Link(destination: row.url) { rowLabel(row) }
                                .buttonStyle(.plain)
                        }
                        completionButton(for: row)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    #if os(iOS)
    private var inline: some View {
        Label(entry.rows.first?.title ?? entry.kind.emptyMessage, systemImage: entry.kind.symbol)
            .privacySensitive(!entry.rows.isEmpty)
    }

    private var rectangular: some View {
        VStack(alignment: .leading, spacing: 2) {
            Label(entry.kind.title, systemImage: entry.kind.symbol).font(.caption.weight(.semibold))
            if let row = entry.rows.first {
                HStack(spacing: 4) {
                    if let message = entry.refusalMessage(for: row) {
                        refusalLabel(message, for: row)
                    } else {
                        Text(verbatim: row.title).lineLimit(1).privacySensitive()
                    }
                    Spacer(minLength: 0)
                    completionButton(for: row)
                }
            } else {
                Text(entry.kind.emptyMessage).font(.caption)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    private var circular: some View {
        ZStack {
            AccessoryWidgetBackground()
            if let row = entry.rows.first, let message = entry.refusalMessage(for: row) {
                Image(systemName: "exclamationmark.circle")
                    .font(.title2)
                    .accessibilityLabel(Text(verbatim: "\(row.title). \(message)"))
                    .privacySensitive()
            } else if let row = entry.rows.first, entry.completion(for: row) != nil {
                completionButton(for: row)
                    .font(.title2)
            } else {
                Image(systemName: entry.kind.symbol)
                    .accessibilityLabel(entry.kind.emptyMessage)
            }
        }
    }
    #endif

    @ViewBuilder private func completionButton(for row: TaskoidWidgetEntry.Row) -> some View {
        if entry.refusalMessage(for: row) == nil, let intent = entry.completion(for: row) {
            Button(intent: intent) {
                Image(systemName: "checkmark.circle")
                    .frame(minWidth: 24, minHeight: 20)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Complete \(row.title)")
            .privacySensitive()
        }
    }

    private func refusalLabel(_ message: String, for row: TaskoidWidgetEntry.Row) -> some View {
        Label { Text(verbatim: message) } icon: { Image(systemName: "exclamationmark.circle") }
            .font(.caption)
            .minimumScaleFactor(0.8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: "\(row.title). \(message)"))
            .privacySensitive()
    }

    @ViewBuilder private func rowLabel(_ row: TaskoidWidgetEntry.Row) -> some View {
        if let message = entry.refusalMessage(for: row) {
            refusalLabel(message, for: row)
        } else {
            titleLabel(row)
        }
    }

    private func titleLabel(_ row: TaskoidWidgetEntry.Row) -> some View {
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

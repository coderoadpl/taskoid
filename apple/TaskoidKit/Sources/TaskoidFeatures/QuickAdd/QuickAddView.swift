import SwiftUI
import TaskoidSync

public struct QuickAddView: View {
    @Bindable private var model: QuickAddModel
    @FocusState private var inputFocused: Bool
    @State private var submitting = false
    @Environment(\.appearsActive) private var appearsActive

    private let close: (() -> Void)?
    private let didSave: () -> Void

    public init(model: QuickAddModel, close: (() -> Void)? = nil, didSave: @escaping () -> Void = {}) {
        self.model = model
        self.close = close
        self.didSave = didSave
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Quick Add", systemImage: "plus.circle.fill").font(.headline)
                if let close {
                    Spacer()
                    Button(model.isShareCapture ? "Cancel" : "Done") {
                        guard !submitting, !model.isSaving else { return }
                        if model.isShareCapture { model.stop() }
                        close()
                    }
                    .disabled(submitting || model.isSaving)
                    .accessibilityIdentifier("quick-add-close")
                }
            }
            if model.isShareCapture, model.phase == .offline {
                Label("Taskoid will sync this the next time it connects.", systemImage: "tray.and.arrow.up")
                    .font(.callout).foregroundStyle(.secondary)
            } else if model.isOffline, model.phase != .accessLost {
                Label("Offline · Saved text is parsed when you reconnect.", systemImage: "wifi.slash")
                    .font(.callout).foregroundStyle(.secondary)
            }
            TextField("New task", text: $model.text, axis: .vertical)
                .textFieldStyle(.roundedBorder)
                .lineLimit(3...7)
                .focused($inputFocused)
                .disabled(model.isSaving)
                .onSubmit { submit() }
                .accessibilityIdentifier("quick-add-text")
            details
            if model.pendingCaptureCount > 0 {
                Label("Pending sync: \(model.pendingCaptureCount)", systemImage: "tray.and.arrow.up")
                    .font(.callout).foregroundStyle(.secondary)
            }
            if model.reviewCaptureCount > 0 {
                Label("Needs review: \(model.reviewCaptureCount)", systemImage: "exclamationmark.circle")
                    .font(.callout).foregroundStyle(.secondary)
            }
            if model.confirmationShown {
                HStack {
                    Text("Add this as a one-off task?").font(.callout)
                    Spacer()
                    Button("Add once") { submit(acceptOneOff: true) }
                        .buttonStyle(.borderedProminent)
                        .buttonBorderShape(.capsule)
                        .keyboardShortcut(.return, modifiers: [.command])
                        .disabled(model.isSaving)
                }
            }
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    if let slug = model.shareWorkspaceSlug {
                        Text("Workspace: \(slug)")
                            .font(.callout.weight(.semibold))
                            .accessibilityIdentifier("quick-add-workspace")
                    }
                    feedback
                }
                Spacer()
                if !model.confirmationShown {
                    Button(submitTitle) { submit() }
                        .buttonStyle(.borderedProminent)
                        .keyboardShortcut(.return, modifiers: [.command])
                        .disabled(!model.canSubmit)
                        .accessibilityIdentifier("quick-add-save")
                }
            }
        }
        .padding(16)
        #if os(macOS)
        .frame(width: 440)
        #else
        .frame(maxWidth: 440)
        .interactiveDismissDisabled(submitting || model.isSaving)
        #endif
        .defaultFocus($inputFocused, true)
        .task {
            inputFocused = true
            await model.refreshUnsynced()
        }
        .onChange(of: appearsActive) { _, active in
            if active {
                inputFocused = true
                if case .offline = model.phase, model.networkAvailable { model.refreshPreview() }
            }
        }
    }

    private var submitTitle: LocalizedStringKey {
        if model.isShareCapture { return "Save to Taskoid" }
        if case .failed = model.phase { return "Save raw" }
        return model.isOffline ? "Save offline" : "Add task"
    }

    @ViewBuilder private var details: some View {
        switch model.phase {
        case .ready(let preview):
            if let reference = model.referenceInstant {
                chips(preview.chips(reference: reference, dayTimezone: model.referenceTimezone))
            }
            ForEach(Array(preview.blockers.enumerated()), id: \.offset) { _, blocker in
                Text(blocker.message).font(.callout).foregroundStyle(.secondary)
            }
        case .loading:
            Text("Checking preview…").font(.callout).foregroundStyle(.secondary)
        case .failed(let message):
            HStack(alignment: .firstTextBaseline) {
                Text(message).font(.callout).foregroundStyle(.secondary)
                Spacer()
                Button("Retry") { model.refreshPreview() }.controlSize(.small)
            }
        case .accessLost:
            Label(model.isShareCapture ? "The selected workspace changed or is unavailable. Open Taskoid and share again." :
                      "Workspace access changed. Reconnect in Settings. Your draft is still here.", systemImage: "lock")
                .font(.callout).foregroundStyle(.secondary)
        case .offline, .idle: EmptyView()
        }
    }

    @ViewBuilder private func chips(_ chips: [QuickAddChip]) -> some View {
        if !chips.isEmpty {
            ScrollView(.horizontal) {
                HStack {
                    ForEach(Array(chips.enumerated()), id: \.offset) { _, chip in
                        Label(chip.title, systemImage: chip.symbol)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(chip.warning ? Color.orange : Color.primary)
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(.quaternary, in: Capsule())
                    }
                }
            }
            .scrollIndicators(.hidden)
            .accessibilityLabel("Recognized details")
        }
    }

    @ViewBuilder private var feedback: some View {
        Group {
            if let error = model.saveError { Text(error) }
            else if model.isSaving { Text("Saving…") }
            else if model.saved == .savedLocally { Label("Saved on this device", systemImage: "tray.and.arrow.down") }
            else if model.saved == .synced { Label("Task added", systemImage: "checkmark.circle") }
            else if model.saved == .needsReview { Label("Saved capture needs review", systemImage: "exclamationmark.circle") }
            else {
                #if os(macOS)
                Text("⌘↩ to save")
                #endif
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
    }

    private func submit(acceptOneOff: Bool = false) {
        guard !submitting else { return }
        submitting = true
        Task {
            defer { submitting = false }
            if await model.submit(acceptOneOff: acceptOneOff) { didSave() }
            if !model.isShareCapture { inputFocused = true }
        }
    }
}

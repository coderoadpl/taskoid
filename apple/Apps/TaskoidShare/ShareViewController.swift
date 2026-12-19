import SwiftUI
import TaskoidFeatures
import TaskoidSystem
import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
    private var finished = false

    override func viewDidLoad() {
        super.viewDidLoad()
        isModalInPresentation = true
        let host = UIHostingController(rootView: ShareCaptureScreen(load: { [weak self] in
            guard let self, let context = extensionContext else { throw CancellationError() }
            let group = Bundle.main.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String ?? ""
            return try await QuickAddModel.shareCapture(appGroup: group) {
                try await Self.payload(from: context.inputItems.compactMap { $0 as? NSExtensionItem })
            }
        }, cancel: { [weak self] in self?.finish(saved: false) }, saved: { [weak self] in self?.finish(saved: true) }))
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        host.didMove(toParent: self)
    }

    private func finish(saved: Bool) {
        guard !finished else { return }
        finished = true
        if saved {
            extensionContext?.completeRequest(returningItems: nil)
        } else {
            extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
        }
    }

    private static func payload(from items: [NSExtensionItem]) async throws -> SharePayload {
        var inputs: [SharePayloadExtractor.Input] = []
        for item in items {
            let text = item.attributedContentText?.string
            if let provider = item.attachments?.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.url.identifier) }) {
                let url = await withCheckedContinuation { (reply: CheckedContinuation<URL?, Never>) in
                    _ = provider.loadObject(ofClass: NSURL.self) { url, _ in
                        reply.resume(returning: (url as? NSURL).map { $0 as URL })
                    }
                }
                inputs.append(.link(title: item.attributedTitle?.string, url: url, text: text))
            } else {
                if let text { inputs.append(.text(text)) }
                if let title = item.attributedTitle?.string { inputs.append(.title(title)) }
            }
            for provider in item.attachments ?? [] where provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                let shared = await withCheckedContinuation { (reply: CheckedContinuation<String?, Never>) in
                    _ = provider.loadObject(ofClass: NSString.self) { text, _ in
                        reply.resume(returning: (text as? NSString).map { $0 as String })
                    }
                }
                if let shared { inputs.append(.text(shared)) }
            }
        }
        return try SharePayloadExtractor.extract(from: inputs)
    }
}

private struct ShareCaptureScreen: View {
    let load: @MainActor () async throws -> QuickAddModel
    let cancel: () -> Void
    let saved: () -> Void
    @State private var model: QuickAddModel?
    @State private var error: String?

    var body: some View {
        ScrollView {
            if let model {
                QuickAddView(model: model, close: cancel, didSave: saved)
                    .frame(maxWidth: .infinity)
            } else {
                VStack(spacing: 16) {
                    if let error {
                        Text(error).multilineTextAlignment(.center)
                    } else {
                        ProgressView("Loading share…")
                    }
                    Button("Cancel", role: .cancel, action: cancel)
                }
                .frame(maxWidth: .infinity)
                .padding()
            }
        }
        .task {
            guard model == nil, error == nil else { return }
            do { model = try await load() }
            catch { self.error = error.localizedDescription }
        }
    }
}

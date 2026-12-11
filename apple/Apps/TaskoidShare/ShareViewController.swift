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
            let payload = try await Self.payload(from: context.inputItems.compactMap { $0 as? NSExtensionItem })
            guard let group = Bundle.main.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String,
                  !group.isEmpty, let model = QuickAddModel.shareCapture(appGroup: group, payload: payload) else {
                throw ShareError.noWorkspace
            }
            return model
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
        for item in items {
            if let provider = item.attachments?.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.url.identifier) }) {
                let url = try await withCheckedThrowingContinuation { (reply: CheckedContinuation<URL, any Error>) in
                    _ = provider.loadObject(ofClass: NSURL.self) { url, _ in
                        if let url = url as? NSURL { reply.resume(returning: url as URL) }
                        else { reply.resume(throwing: SharePayloadExtractor.Failure.unsupportedURL) }
                    }
                }
                return try SharePayloadExtractor.extract(title: item.attributedTitle?.string, url: url, text: item.attributedContentText?.string)
            }
        }
        for item in items {
            if let text = item.attributedContentText?.string {
                do { return try SharePayloadExtractor.extract(text: text) }
                catch SharePayloadExtractor.Failure.empty { }
            }
            for provider in item.attachments ?? [] where provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                let text = await withCheckedContinuation { (reply: CheckedContinuation<String?, Never>) in
                    _ = provider.loadObject(ofClass: NSString.self) { text, _ in
                        reply.resume(returning: (text as? NSString).map { $0 as String })
                    }
                }
                if let text {
                    do { return try SharePayloadExtractor.extract(text: text) }
                    catch SharePayloadExtractor.Failure.empty { }
                }
            }
        }
        throw SharePayloadExtractor.Failure.empty
    }
}

private enum ShareError: LocalizedError {
    case noWorkspace

    var errorDescription: String? { "Open Taskoid and sync a workspace before sharing to it." }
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

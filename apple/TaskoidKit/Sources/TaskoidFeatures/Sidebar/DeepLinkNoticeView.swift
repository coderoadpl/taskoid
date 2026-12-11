#if os(macOS)
import SwiftUI
import TaskoidSystem

public struct DeepLinkNoticeView: View {
    private let router: DeepLinkRouter

    public init(router: DeepLinkRouter) { self.router = router }

    public var body: some View {
        if let notice = router.notice {
            HStack(spacing: 10) {
                Label(notice.message, systemImage: "exclamationmark.circle").font(.callout)
                Button { router.dismiss(notice) } label: { Image(systemName: "xmark") }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Dismiss link message")
            }
            .padding(10)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 9))
            .padding(12)
            .accessibilityIdentifier("deep-link-notice")
        }
    }
}
#endif

import AppIntents
import TaskoidSystem
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

func registerQuickCaptureIntent() {
    AppDependencyManager.shared.add(dependency: QuickCaptureOpener { url in
        #if os(iOS)
        await UIApplication.shared.open(url)
        #elseif os(macOS)
        NSWorkspace.shared.open(url)
        #endif
    })
}

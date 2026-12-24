import Foundation
import Testing

struct PolishLocalizationTests {
    private static let untranslated: Set = ["99+", "T", "Taskoid", "https://taskoid.example.ts.net"]

    private func bundles() throws -> [Bundle] {
        let plugins = try #require(Bundle.main.builtInPlugInsURL)
        let extensions = try FileManager.default.contentsOfDirectory(at: plugins, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "appex" }.compactMap(Bundle.init(url:))
        #expect(!extensions.isEmpty)
        return [.main] + extensions
    }

    private func table(_ language: String, named name: String = "Localizable", in bundle: Bundle) throws -> [String: String] {
        let url = try #require(bundle.url(forResource: name, withExtension: "strings", subdirectory: nil, localization: language),
                               "\(bundle.bundleURL.lastPathComponent) has no \(language) \(name) table")
        return try #require(PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil) as? [String: String])
    }

    @Test func everyBundleDeclaresAndShipsPolish() throws {
        for bundle in try bundles() {
            #expect(bundle.object(forInfoDictionaryKey: "CFBundleLocalizations") as? [String] == ["en", "pl"])
            let english = try table("en", in: bundle)
            let polish = try table("pl", in: bundle)
            #expect(english.count > 400)
            #expect(Set(english.keys).subtracting(polish.keys) == Self.untranslated)
            #expect(polish.filter { $0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }.isEmpty)
        }
    }

    @Test func polishStringsResolveFromTheAppBundle() throws {
        let url = try #require(Bundle.main.url(forResource: "pl", withExtension: "lproj"))
        let polish = try #require(Bundle(url: url))
        let locale = Locale(identifier: "pl_PL")
        #expect(String(localized: "Inbox", bundle: polish, locale: locale) == "Skrzynka")
        #expect(String(localized: "Blocked reason", bundle: polish, locale: locale) == "Powód blokady")
        #expect(String(localized: "epic.state.completed", bundle: polish, locale: locale) == "Ukończony")
        #expect(String(localized: "\(2) of \(5) tasks complete", bundle: polish, locale: locale) == "Ukończone zadania: 2 z 5")
    }

    @Test func shortcutPhrasesKeepTheApplicationName() throws {
        let english = try table("en", named: "AppShortcuts", in: .main)
        let polish = try table("pl", named: "AppShortcuts", in: .main)
        #expect(!english.isEmpty)
        #expect(Set(english.keys) == Set(polish.keys))
        #expect(polish.values.allSatisfy { $0.contains("${applicationName}") })
    }
}

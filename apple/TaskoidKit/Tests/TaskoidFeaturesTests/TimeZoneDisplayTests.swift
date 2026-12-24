import Foundation
import Testing
@testable import TaskoidFeatures
@testable import TaskoidSync

@Suite
struct TimeZoneDisplayTests {
    private static let winter = Date(timeIntervalSince1970: 1_767_312_000)
    private static let summer = Date(timeIntervalSince1970: 1_782_950_400)

    @Test func timedDatesNameTheirZoneInPolishAndEnglish() {
        let polish = Locale(identifier: "pl_PL")
        #expect(WorkspaceDue.instant(Self.winter, timezone: "Europe/Warsaw").display(locale: polish).hasSuffix("01:00 CET"))
        #expect(WorkspaceDue.instant(Self.summer, timezone: "Europe/Warsaw").display(locale: polish).hasSuffix("02:00 CEST"))
        let american = Locale(identifier: "en_US")
        #expect(WorkspaceDue.instant(Self.winter, timezone: "America/New_York").display(locale: american).hasSuffix("EST"))
        #expect(WorkspaceDue.instant(Self.winter, timezone: "Europe/Warsaw").display(locale: american).contains("GMT+1"))
    }

    @Test func dateOnlyValuesNeverShowAZone() {
        for locale in ["pl_PL", "en_US"].map(Locale.init(identifier:)) {
            let text = WorkspaceDue.date("2026-01-02").display(locale: locale)
            #expect(!text.contains("GMT"))
            #expect(!text.contains(":"))
        }
    }

    @Test func theTimePickerNamesTheZoneAtTheChosenDate() throws {
        let warsaw = try #require(TimeZone(identifier: "Europe/Warsaw"))
        var draft = TaskDueDraft(.instant(Self.winter, timezone: "Europe/Warsaw"), workspaceZone: .gmt)
        #expect(draft.zone == warsaw)
        #expect(draft.zoneAbbreviation(locale: Locale(identifier: "pl_PL")) == "CET")
        draft.date = Self.summer
        #expect(draft.zoneAbbreviation(locale: Locale(identifier: "pl_PL")) == "CEST")
    }
}

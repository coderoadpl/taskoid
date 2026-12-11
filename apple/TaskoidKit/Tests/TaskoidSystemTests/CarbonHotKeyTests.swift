#if os(macOS)
import Carbon
import Foundation
import Testing
@testable import TaskoidSystem

@MainActor
struct CarbonHotKeyTests {
    @Test func defaultMapsToControlOptionSpace() {
        let binding = HotKeyBinding.quickAdd
        #expect(binding.key.carbonCode == UInt32(kVK_Space))
        #expect(binding.carbonModifiers == UInt32(controlKey | optionKey))
        #expect(binding.displayName == "⌃⌥Space")
        #expect(HotKeyBinding.Key.allCases.map(\.carbonCode) == [kVK_Space, kVK_F5, kVK_F6, kVK_F7, kVK_F8, kVK_F9, kVK_F10, kVK_F11, kVK_F12].map(UInt32.init))
    }

    @Test func bindingRoundTripsAndInvalidStoredValuesFallBack() throws {
        let suite = "taskoid-hotkey-tests-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let alternative = HotKeyBinding(key: .f8, modifiers: [.command, .shift])
        #expect(alternative.carbonModifiers == UInt32(cmdKey | shiftKey))
        #expect(HotKeyBinding.load(from: defaults) == .quickAdd)
        try alternative.save(to: defaults)
        #expect(HotKeyBinding.load(from: defaults) == alternative)
        let invalid = HotKeyBinding(key: .space, modifiers: [.shift])
        #expect(throws: CarbonHotKey.RegistrationError.invalidBinding) { try invalid.save(to: defaults) }
        defaults.set(try JSONEncoder().encode(invalid), forKey: HotKeyBinding.defaultsKey)
        #expect(HotKeyBinding.load(from: defaults) == .quickAdd)
        defaults.set(Data("bad json".utf8), forKey: HotKeyBinding.defaultsKey)
        #expect(HotKeyBinding.load(from: defaults) == .quickAdd)
    }

    @Test func persistenceFailureKeepsThePreviousRegistrationActive() throws {
        enum SaveError: Error { case failed }
        let registrar = RecordingRegistrar()
        let hotKey = CarbonHotKey(registrar: registrar)
        var opened = 0
        try hotKey.bind(.quickAdd) { opened += 1 }
        let alternative = HotKeyBinding(key: .f8, modifiers: [.command, .shift])

        #expect(throws: SaveError.failed) {
            try hotKey.bind(alternative, persisting: {
                #expect(registrar.active.count == 2)
                throw SaveError.failed
            }, action: { opened += 10 })
        }
        #expect(registrar.unregisters == [UInt32(kVK_F8)])
        registrar.press(UInt32(kVK_Space))
        registrar.press(UInt32(kVK_F8))
        #expect(opened == 1)
    }

    @Test func registrationReplacesOnlyOnSuccessAndUnregistersOnRelease() throws {
        let registrar = RecordingRegistrar()
        var hotKey: CarbonHotKey? = CarbonHotKey(registrar: registrar)
        var opened = 0
        let action: CarbonHotKey.Action = { opened += 1 }
        try hotKey?.bind(.quickAdd, action: action)
        try hotKey?.bind(.quickAdd, action: action)
        #expect(registrar.registrations == 1)
        #expect(registrar.active.keys.sorted() == [UInt32(kVK_Space)])
        registrar.press(UInt32(kVK_Space))
        #expect(opened == 1)

        let alternative = HotKeyBinding(key: .f8, modifiers: [.command, .shift])
        registrar.fails = true
        #expect(throws: CarbonHotKey.RegistrationError.carbon(-1)) { try hotKey?.bind(alternative, action: action) }
        #expect(registrar.unregisters.isEmpty)
        registrar.press(UInt32(kVK_Space))
        #expect(opened == 2)

        registrar.fails = false
        try hotKey?.bind(alternative, action: action)
        #expect(registrar.lastModifiers == UInt32(cmdKey | shiftKey))
        #expect(registrar.unregisters == [UInt32(kVK_Space)])
        registrar.press(UInt32(kVK_Space))
        registrar.press(UInt32(kVK_F8))
        #expect(opened == 3)
        hotKey?.unbind()
        hotKey?.unbind()
        #expect(registrar.unregisters == [UInt32(kVK_Space), UInt32(kVK_F8)])

        try hotKey?.bind(.quickAdd, action: action)
        hotKey = nil
        #expect(registrar.active.isEmpty)
    }
}

@MainActor
private final class RecordingRegistrar: CarbonHotKey.Registrar {
    var fails = false
    private(set) var registrations = 0
    private(set) var unregisters: [UInt32] = []
    private(set) var lastModifiers: UInt32?
    private(set) var active: [UInt32: CarbonHotKey.Action] = [:]

    func register(key: UInt32, modifiers: UInt32, action: @escaping CarbonHotKey.Action) throws -> CarbonHotKey.Action {
        guard !fails else { throw CarbonHotKey.RegistrationError.carbon(-1) }
        registrations += 1
        lastModifiers = modifiers
        active[key] = action
        return { [weak self] in
            self?.unregisters.append(key)
            self?.active[key] = nil
        }
    }

    func press(_ key: UInt32) { active[key]?() }
}
#endif

#if os(macOS)
import Carbon
import Foundation

public struct HotKeyBinding: Codable, Equatable, Sendable {
    public enum Key: String, CaseIterable, Codable, Sendable {
        case space = "Space"
        case f5 = "F5", f6 = "F6", f7 = "F7", f8 = "F8", f9 = "F9", f10 = "F10", f11 = "F11", f12 = "F12"

        public var title: String { self == .space ? String(localized: "Space") : rawValue }

        var carbonCode: UInt32 {
            let value = switch self {
            case .space: kVK_Space
            case .f5: kVK_F5
            case .f6: kVK_F6
            case .f7: kVK_F7
            case .f8: kVK_F8
            case .f9: kVK_F9
            case .f10: kVK_F10
            case .f11: kVK_F11
            case .f12: kVK_F12
            }
            return UInt32(value)
        }
    }

    public enum Modifier: String, CaseIterable, Codable, Sendable {
        case control = "Control", option = "Option", shift = "Shift", command = "Command"

        var carbonFlag: UInt32 {
            let value = switch self {
            case .control: controlKey
            case .option: optionKey
            case .shift: shiftKey
            case .command: cmdKey
            }
            return UInt32(value)
        }

        var glyph: String {
            switch self {
            case .control: "⌃"
            case .option: "⌥"
            case .shift: "⇧"
            case .command: "⌘"
            }
        }
    }

    static let defaultsKey = "taskoid.quickAdd.hotkey.v1"
    public static let quickAdd = Self(key: .space, modifiers: [.control, .option])

    public var key: Key
    public var modifiers: Set<Modifier>

    public var isValid: Bool { !modifiers.subtracting([.shift]).isEmpty }
    public var displayName: String {
        Modifier.allCases.filter { modifiers.contains($0) }.map(\.glyph).joined() + key.title
    }
    var carbonModifiers: UInt32 { modifiers.reduce(0) { $0 | $1.carbonFlag } }

    public init(key: Key, modifiers: Set<Modifier>) {
        self.key = key
        self.modifiers = modifiers
    }

    public static func load(from defaults: UserDefaults = .standard) -> Self {
        guard let data = defaults.data(forKey: defaultsKey), let binding = try? JSONDecoder().decode(Self.self, from: data),
              binding.isValid else { return .quickAdd }
        return binding
    }

    public func save(to defaults: UserDefaults = .standard) throws {
        guard isValid else { throw CarbonHotKey.RegistrationError.invalidBinding }
        defaults.set(try JSONEncoder().encode(self), forKey: Self.defaultsKey)
    }
}
#endif

import Foundation
import TaskoidAPI

package protocol WorkspaceDraft: Equatable, Sendable {
    static var requiredFields: [WritableKeyPath<Self, String>] { get }
    static var optionalFields: [WritableKeyPath<Self, String?>] { get }
}

extension WorkspaceDraft {
    package func rebased(from old: Self, onto new: Self) -> Self {
        var result = new
        for field in Self.requiredFields where self[keyPath: field] != old[keyPath: field] {
            result[keyPath: field] = self[keyPath: field]
        }
        for field in Self.optionalFields where self[keyPath: field] != old[keyPath: field] {
            result[keyPath: field] = self[keyPath: field]
        }
        return result
    }
}

package enum WorkspaceColor: String, CaseIterable, Sendable {
    case gray, rose, orange, amber, green, cyan, blue, violet, slate

    package static let initial = Self.blue

    package init(token: String) { self = Self(rawValue: token) ?? .gray }
}

package struct ProjectDraft: WorkspaceDraft {
    package static let nameLimit = 120
    package static let iconLimit = 120
    package static let keyLimit = 6

    package var name = ""
    package var key = ""
    package var description = ""
    package var color = WorkspaceColor.initial.rawValue
    package var icon = ""
    package var parentID: String?

    package static var requiredFields: [WritableKeyPath<Self, String>] { [\.name, \.key, \.description, \.color, \.icon] }
    package static var optionalFields: [WritableKeyPath<Self, String?>] { [\.parentID] }

    package init(parentID: String? = nil) { self.parentID = parentID }

    package init(_ project: WorkspaceProject) {
        name = project.name
        key = project.key
        description = project.description
        color = project.color
        icon = project.icon ?? ""
        parentID = project.parentID
    }

    init(_ body: Components.Schemas.ProjectCreateRequest) {
        name = body.name
        key = body.key
        description = body.description ?? ""
        color = body.color ?? WorkspaceColor.gray.rawValue
        icon = body.icon ?? ""
        parentID = body.parentId
    }

    package var isValid: Bool {
        isValidName(name, maximum: Self.nameLimit) && Self.isValidKey(key) && WorkspaceTaskEdit.isValidDescription(description) &&
            trimmed(icon).utf16.count <= Self.iconLimit && !icon.utf8.contains(0)
    }

    mutating func apply(_ body: Components.Schemas.ProjectUpdateRequest) throws {
        if let name = body.name { self.name = name }
        if let key = body.key { self.key = key }
        if let description = body.description { self.description = description }
        if let color = body.color { self.color = color }
        if let icon = body.icon { self.icon = try decodedClearable(icon) ?? "" }
        if let parentId = body.parentId { parentID = try decodedClearable(parentId) }
    }

    func createRequest() throws -> Components.Schemas.ProjectCreateRequest {
        guard isValid else { throw SyncError.invalidCommand }
        return .init(key: key, name: trimmed(name), description: description.isEmpty ? nil : description, color: color,
                     icon: trimmed(icon).isEmpty ? nil : trimmed(icon), parentId: parentID)
    }

    func updateRequest(for project: WorkspaceProject) throws -> Components.Schemas.ProjectUpdateRequest? {
        guard isValid else { throw SyncError.invalidCommand }
        let current = Self(project)
        var patch = TaskoidProjectPatch()
        if trimmed(name) != current.name { patch.name = trimmed(name) }
        if key != current.key { patch.key = key }
        if description != current.description { patch.description = description }
        if color != current.color { patch.color = color }
        if trimmed(icon) != current.icon { patch.icon = trimmed(icon).isEmpty ? .clear : .set(trimmed(icon)) }
        if parentID != current.parentID { patch.parentId = parentID.map { .set($0) } ?? .clear }
        let body = try patch.encode()
        return body == .init() ? nil : body
    }

    package static func isValidKey(_ key: String) -> Bool {
        (2...keyLimit).contains(key.utf8.count) && key.utf8.allSatisfy { (65...90).contains($0) }
    }

    package static func normalizedKey(_ raw: String) -> String {
        String(asciiUppercase(raw).filter(\.isLatinCapital).prefix(keyLimit))
    }

    package static func suggestedKey(for name: String, taken: Set<String>) -> String {
        let words = asciiUppercase(name).split { !$0.isLatinCapital }
        let joined = words.joined()
        let initials = words.count > 1 ? [String(words.compactMap(\.first).prefix(keyLimit))] : []
        let candidates = (initials + [4, 3, 5, 6, 2].map { String(joined.prefix($0)) }).filter(isValidKey)
        return candidates.first { !taken.contains($0) } ?? candidates.first ?? ""
    }

    private static func asciiUppercase(_ raw: String) -> String {
        let folded = ["Ł": "L", "Ø": "O", "Đ": "D", "Æ": "AE", "Œ": "OE"]
        let bare = String(String.UnicodeScalarView(raw.decomposedStringWithCanonicalMapping.unicodeScalars.filter {
            !$0.properties.generalCategory.isMark
        }))
        return bare.uppercased().map { folded[String($0)] ?? String($0) }.joined()
    }
}

package struct EpicDraft: WorkspaceDraft {
    package static let nameLimit = 120

    package var name = ""
    package var description = ""
    package var color = WorkspaceColor.initial.rawValue
    package var startOn: String?
    package var targetOn: String?

    package static var requiredFields: [WritableKeyPath<Self, String>] { [\.name, \.description, \.color] }
    package static var optionalFields: [WritableKeyPath<Self, String?>] { [\.startOn, \.targetOn] }

    package init() {}

    package init(_ epic: WorkspaceEpic) {
        name = epic.name
        description = epic.description
        color = epic.color
        startOn = epic.startOn
        targetOn = epic.targetOn
    }

    init(_ body: Components.Schemas.EpicCreateRequest) {
        name = body.name
        description = body.description ?? ""
        color = body.color ?? WorkspaceColor.gray.rawValue
        startOn = body.startOn
        targetOn = body.targetOn
    }

    package var hasOrderedDates: Bool {
        guard let startOn, let targetOn else { return true }
        return startOn <= targetOn
    }

    package var isValid: Bool {
        isValidName(name, maximum: Self.nameLimit) && WorkspaceTaskEdit.isValidDescription(description) && hasOrderedDates
    }

    mutating func apply(_ body: Components.Schemas.EpicUpdateRequest) throws {
        if let name = body.name { self.name = name }
        if let description = body.description { self.description = description }
        if let color = body.color { self.color = color }
        if let startOn = body.startOn { self.startOn = try decodedClearable(startOn) }
        if let targetOn = body.targetOn { self.targetOn = try decodedClearable(targetOn) }
    }

    func createRequest() throws -> Components.Schemas.EpicCreateRequest {
        guard isValid else { throw SyncError.invalidCommand }
        return .init(name: trimmed(name), description: description.isEmpty ? nil : description, startOn: startOn, targetOn: targetOn,
                     color: color)
    }

    func updateRequest(for epic: WorkspaceEpic) throws -> Components.Schemas.EpicUpdateRequest? {
        guard isValid else { throw SyncError.invalidCommand }
        let current = Self(epic)
        var patch = TaskoidEpicPatch()
        if trimmed(name) != current.name { patch.name = trimmed(name) }
        if description != current.description { patch.description = description }
        if color != current.color { patch.color = color }
        if startOn != current.startOn { patch.startOn = startOn.map { .set($0) } ?? .clear }
        if targetOn != current.targetOn { patch.targetOn = targetOn.map { .set($0) } ?? .clear }
        let body = try patch.encode()
        return body == .init() ? nil : body
    }
}

private func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

private func isValidName(_ name: String, maximum: Int) -> Bool {
    (1...maximum).contains(trimmed(name).utf16.count) && !name.utf8.contains(0)
}

private func decodedClearable(_ value: some Encodable) throws -> String? {
    try WireJSON.decode(String?.self, from: WireJSON.encode(value))
}

private extension Character {
    var isLatinCapital: Bool { ("A"..."Z").contains(self) }
}

private extension Unicode.GeneralCategory {
    var isMark: Bool { self == .nonspacingMark || self == .spacingMark || self == .enclosingMark }
}

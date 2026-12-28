import Foundation
import TaskoidAPI

extension SyncCommand {
    func readableUpdate(bundle: Bundle) -> String? {
        switch self {
        case .updateTask(_, _, let body): PendingCopyFormatter.render(body, bundle: bundle)
        case .updateProject(_, _, let body): PendingCopyFormatter.render(body, bundle: bundle)
        case .updateEpic(_, _, let body): PendingCopyFormatter.render(body, bundle: bundle)
        default: nil
        }
    }
}

private struct PendingCopyFormatter {
    let bundle: Bundle

    static func render(_ body: some Encodable, bundle: Bundle) -> String? {
        guard let data = try? WireJSON.encode(body),
              let fields = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        let formatter = Self(bundle: bundle)
        return fields.keys.sorted().map { key in
            "\(formatter.label(key)): \(formatter.value(fields[key]))"
        }.joined(separator: "\n")
    }

    private func label(_ key: String) -> String {
        let labels: [String: String.LocalizationValue] = [
            "title": "Title", "description": "Description", "name": "Name", "key": "Project key",
            "color": "Color", "icon": "Icon", "parentId": "Parent", "projectId": "Project",
            "sectionId": "Section", "statusId": "Status", "priority": "Priority", "epicId": "Epic",
            "due": "Due", "deadline": "Deadline", "blocked": "Blocked", "blockedReason": "Blocked reason",
            "labelIds": "Labels", "add": "Add", "remove": "Remove", "startOn": "Start date", "targetOn": "Target date",
        ]
        return String(localized: labels[key] ?? String.LocalizationValue(key), bundle: bundle)
    }

    private func value(_ raw: Any?) -> String {
        guard let raw, !(raw is NSNull) else { return String(localized: "Cleared", bundle: bundle) }
        if let text = raw as? String { return text.isEmpty ? String(localized: "Empty", bundle: bundle) : text }
        if let number = raw as? NSNumber {
            if String(cString: number.objCType) == "c" {
                return number.boolValue ? String(localized: "Yes", bundle: bundle) : String(localized: "No", bundle: bundle)
            }
            return number.stringValue
        }
        if let list = raw as? [Any] {
            return list.isEmpty ? String(localized: "None", bundle: bundle) : list.map { value($0) }.joined(separator: ", ")
        }
        if let object = raw as? [String: Any] {
            if object["kind"] as? String == "date", let date = object["date"] as? String { return date }
            if object["kind"] as? String == "instant", let at = object["at"] as? String {
                return [at, object["tz"] as? String].compactMap { $0 }.joined(separator: " · ")
            }
            return object.keys.sorted().map { "\(label($0)): \(value(object[$0]))" }.joined(separator: "; ")
        }
        return String(describing: raw)
    }
}

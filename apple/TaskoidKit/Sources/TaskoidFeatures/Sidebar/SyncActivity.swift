import TaskoidSync

public struct SyncActivity: Sendable {
    public typealias End = @MainActor @Sendable () -> Void

    let begin: @MainActor @Sendable (_ expired: @escaping End) -> End

    public init(begin: @escaping @MainActor @Sendable (_ expired: @escaping End) -> End) {
        self.begin = begin
    }

    public static let none = SyncActivity { _ in {} }
}

public enum PollingCadence: Sendable {
    case foreground
    case withoutKeyWindow

    var pollerCadence: Poller.Cadence {
        switch self {
        case .foreground: .foreground
        case .withoutKeyWindow: .withoutKeyWindow
        }
    }
}

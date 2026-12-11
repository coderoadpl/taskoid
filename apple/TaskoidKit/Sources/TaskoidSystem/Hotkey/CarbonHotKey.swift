#if os(macOS)
import Carbon
import Foundation

@MainActor
public final class CarbonHotKey {
    enum RegistrationError: Error, Equatable { case invalidBinding, carbon(OSStatus) }
    typealias Action = @MainActor () -> Void

    @MainActor
    protocol Registrar {
        func register(key: UInt32, modifiers: UInt32, action: @escaping Action) throws -> Action
    }

    private let registrar: any Registrar
    private var registration: (HotKeyBinding, Action)?

    public convenience init() { self.init(registrar: SystemRegistrar()) }
    init(registrar: any Registrar) { self.registrar = registrar }

    public func bind(_ binding: HotKeyBinding, persisting persist: () throws -> Void = {},
                     action: @escaping @MainActor () -> Void) throws {
        guard binding.isValid else { throw RegistrationError.invalidBinding }
        guard registration?.0 != binding else { try persist(); return }
        let unregister = try registrar.register(key: binding.key.carbonCode, modifiers: binding.carbonModifiers, action: action)
        do {
            try persist()
        } catch {
            unregister()
            throw error
        }
        registration?.1()
        registration = (binding, unregister)
    }

    public func unbind() {
        registration?.1()
        registration = nil
    }

    isolated deinit { unbind() }

    private final class Handler {
        let id: EventHotKeyID
        let action: Action

        init(id: EventHotKeyID, action: @escaping Action) {
            self.id = id
            self.action = action
        }
    }

    private struct SystemRegistrar: Registrar {
        private static var nextID: UInt32 = 0

        func register(key: UInt32, modifiers: UInt32, action: @escaping Action) throws -> Action {
            Self.nextID &+= 1
            let id = EventHotKeyID(signature: 0x544F4944, id: Self.nextID)
            let target = GetApplicationEventTarget()
            var hotKey: EventHotKeyRef?
            let status = RegisterEventHotKey(key, modifiers, id, target, UInt32(kEventHotKeyExclusive), &hotKey)
            guard status == noErr, let hotKey else { throw RegistrationError.carbon(status) }

            let context = Unmanaged.passRetained(Handler(id: id, action: action))
            var handler: EventHandlerRef?
            var eventType = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            let installed = InstallEventHandler(target, { _, event, userData in
                guard let event, let userData else { return OSStatus(eventNotHandledErr) }
                return MainActor.assumeIsolated {
                    var received = EventHotKeyID()
                    let result = GetEventParameter(event, OSType(kEventParamDirectObject), OSType(typeEventHotKeyID), nil,
                                                   MemoryLayout<EventHotKeyID>.size, nil, &received)
                    let context = Unmanaged<Handler>.fromOpaque(userData).takeUnretainedValue()
                    guard result == noErr, received.id == context.id.id, received.signature == context.id.signature else {
                        return OSStatus(eventNotHandledErr)
                    }
                    context.action()
                    return OSStatus(noErr)
                }
            }, 1, &eventType, context.toOpaque(), &handler)
            guard installed == noErr, let handler else {
                UnregisterEventHotKey(hotKey)
                context.release()
                throw RegistrationError.carbon(installed)
            }
            return {
                UnregisterEventHotKey(hotKey)
                if RemoveEventHandler(handler) == noErr { context.release() }
            }
        }
    }
}
#endif

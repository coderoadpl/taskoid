import AppKit
import SwiftUI
import Testing
@testable import Taskoid

@MainActor
struct MacCommandsTests {
    @Test func nativeEventsDispatchSequencesWithoutConsumingThePortfolioTodayKey() throws {
        var input = MacShortcutInput()
        let prefix = try event("g", time: 1)
        let today = try event("t", time: 1.1)
        #expect(input.route(prefix, firstResponder: nil, blocked: false).consumed)
        #expect(input.route(today, firstResponder: nil, blocked: false).0 == .navigate(.today))
        #expect(!input.route(today, firstResponder: nil, blocked: false).consumed)
        #expect(input.route(try event("q", time: 2), firstResponder: nil, blocked: false).0 == .quickAdd)
        #expect(input.route(try event("j", time: 3, repeatKey: true), firstResponder: nil, blocked: false).0 == .next)
        #expect(!input.route(try event("x", time: 3, repeatKey: true), firstResponder: nil, blocked: false).consumed)
    }

    @Test func swiftUIHostingViewAllowsShortcutsButAnActiveFieldEditorKeepsKeystrokes() throws {
        let hostingView = NSHostingView(rootView: Text("Workspace"))
        let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 300, height: 100),
                              styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        window.contentView = hostingView

        var input = MacShortcutInput()
        let key = try event("j", time: 1)
        #expect(input.route(key, firstResponder: hostingView, blocked: false).0 == .next)

        let field = NSTextField(string: "Task title")
        window.contentView = field
        field.selectText(nil)
        let editor = try #require(window.firstResponder as? NSTextView)
        #expect(editor === field.currentEditor())
        #expect(editor.isFieldEditor)
        #expect(!input.route(key, firstResponder: editor, blocked: false).consumed)
        #expect(!input.route(key, firstResponder: NSTextView(), blocked: false).consumed)
    }

    @Test func appKitFieldEditorAndSheetsKeepTextAndCommandKeyEvents() throws {
        var input = MacShortcutInput()
        let field = NSTextField(string: "")
        let fieldEditor = NSTextView()
        fieldEditor.isFieldEditor = true
        for key in ["q", "j", "k", "x", "e", "g", "p", "o", "i", "t", "u"] {
            let stroke = try event(key, time: 1)
            #expect(!input.route(stroke, firstResponder: field, blocked: false).consumed)
            #expect(!input.route(stroke, firstResponder: fieldEditor, blocked: false).consumed)
            #expect(!input.route(stroke, firstResponder: nil, blocked: true).consumed)
        }
        let palette = try event("k", time: 2, modifiers: .command)
        #expect(!input.route(palette, firstResponder: nil, blocked: false).consumed)
        let prefix = try event("g", time: 3)
        #expect(input.route(prefix, firstResponder: nil, blocked: false).consumed)
        #expect(!input.route(try event("t", time: 3.1), firstResponder: fieldEditor, blocked: false).consumed)
        #expect(!input.route(try event("t", time: 3.2), firstResponder: nil, blocked: false).consumed)
    }

    private func event(_ key: String, time: TimeInterval, modifiers: NSEvent.ModifierFlags = [], repeatKey: Bool = false) throws -> NSEvent {
        try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: modifiers, timestamp: time,
                                      windowNumber: 0, context: nil, characters: key, charactersIgnoringModifiers: key,
                                      isARepeat: repeatKey, keyCode: 0))
    }
}

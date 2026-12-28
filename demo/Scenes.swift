// Only instantiated by the off-screen self-test, with a newly seeded synthetic book.
import AppKit
import SwiftUI
import ImageIO

@MainActor
final class DemoScene {
    static let exporting = LocalControlFrames.testing && ProcessInfo.processInfo.environment["GL_DEMO_INSPECT"] == "1"
    private final class Positions { var frames = [String: CGRect]() }
    private let positions = Positions()
    private let panel: NSWindow
    private let host: NSHostingView<AnyView>
    var frames: [String: CGRect] { positions.frames }

    init<Content: View>(_ content: Content, size: CGSize, dark: Bool = false) {
        let rect = CGRect(origin: .zero, size: size)
        panel = NSWindow(contentRect: rect, styleMask: .borderless, backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        let targets = positions
        let view = content
            .environment(\.scenePhase, .active)
            .environment(\.colorScheme, dark ? .dark : .light)
            .frame(width: size.width, height: size.height)
            .onPreferenceChange(LocalControlFrames.self) { targets.frames = $0 }
        host = NSHostingView(rootView: AnyView(view))
        panel.contentView = host
        host.frame = rect
    }

    func close() { panel.close() }

    private func ready(_ name: String) async throws -> CGRect {
        for _ in 0..<80 {
            host.layoutSubtreeIfNeeded()
            try await Task.sleep(nanoseconds: 75_000_000)
            if let rect = frames[name], !rect.isEmpty, host.bounds.contains(CGPoint(x: rect.midX, y: rect.midY)) {
                return rect
            }
        }
        print("演示画面缺少控件", name)
        throw Issue.malformed
    }

    func capture(_ name: String, showing control: String) async throws {
        _ = try await ready(control)
        try await Task.sleep(nanoseconds: 250_000_000)
        host.layoutSubtreeIfNeeded()
        guard let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { throw Issue.malformed }
        host.cacheDisplay(in: host.bounds, to: bitmap)
        guard Self.exporting else { return }
        let target = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
        let directory = URL(fileURLWithPath: target)
        let attributes = try FileManager.default.attributesOfItem(atPath: target)
        guard target.hasPrefix("/tmp/gl-scenes-"), attributes[.type] as? FileAttributeType == .typeDirectory,
              attributes[.posixPermissions] as? Int == 0o700, attributes[.ownerAccountID] as? Int == Int(getuid()),
              let image = bitmap.cgImage else { throw Issue.malformed }
        let url = directory.appendingPathComponent(name + ".png")
        let out = NSMutableData()
        guard let canvas = CGContext(data: nil, width: image.width, height: image.height,
            bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
            let file = CGImageDestinationCreateWithData(out, "public.png" as CFString, 1, nil)
        else { throw Issue.malformed }
        canvas.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        guard let rendered = canvas.makeImage() else { throw Issue.malformed }
        CGImageDestinationAddImage(file, rendered, nil)
        guard CGImageDestinationFinalize(file) else { throw Issue.malformed }
        let png = out as Data
        var safe = Data(png.prefix(8))
        var offset = 8
        while offset + 12 <= png.count {
            let length = png[offset..<(offset + 4)].reduce(0) { $0 * 256 + Int($1) }
            let end = offset + length + 12
            guard end <= png.count else { throw Issue.malformed }
            let key = String(decoding: png[(offset + 4)..<(offset + 8)], as: UTF8.self)
            if ["IHDR", "IDAT", "sRGB", "IEND"].contains(key) { safe.append(png[offset..<end]) }
            offset = end
        }
        try safe.write(to: url, options: .withoutOverwriting)
    }

    // Only the local window receives these events. No system input access is required.
    private func select(_ name: String) async throws {
        let rect = try await ready(name)
        let middle = CGPoint(x: rect.midX, y: rect.midY)
        let location = host.convert(middle, to: nil)
        func event(_ type: NSEvent.EventType) -> NSEvent? {
            NSEvent.mouseEvent(with: type, location: location, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber,
                context: nil, eventNumber: 1, clickCount: 1, pressure: 1)
        }
        guard let down = event(.leftMouseDown), let up = event(.leftMouseUp),
              let control = host.hitTest(middle) else { throw Issue.malformed }
        NSApp.postEvent(up, atStart: true)
        control.mouseDown(with: down)
        control.mouseUp(with: up)
    }

    private func enterWeight() async throws {
        let rect = try await ready("input.weight")
        func find(_ view: NSView) -> NSTextField? {
            if let field = view as? NSTextField, field.isEditable {
                let frame = field.convert(field.bounds, to: host)
                if rect.contains(CGPoint(x: frame.midX, y: frame.midY)) { return field }
            }
            for child in view.subviews {
                if let field = find(child) { return field }
            }
            return nil
        }
        guard let field = find(host) else { throw Issue.malformed }
        panel.makeFirstResponder(field)
        field.stringValue = "1"
        field.currentEditor()?.string = "1"
        field.delegate?.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: field))
        panel.makeFirstResponder(nil)
        try await Task.sleep(nanoseconds: 200_000_000)
    }

    private static var sheet: CGSize {
        let visible = NSScreen.main?.visibleFrame
        return CGSize(width: min(650, max(470, (visible?.width ?? 760) - 100)),
                      height: min(770, max(440, (visible?.height ?? 800) - 110)))
    }

    static func application(_ store: LedgerStore, number: Int, pending: Bool) async throws {
        let window = DemoScene(WorkSheet().environmentObject(store), size: sheet)
        defer { window.close() }
        try await window.select("work.item." + String(number))
        try await window.capture(pending ? "pending" : "approved", showing: pending ? "work.approve" : "work.back")
    }

    static func entry(_ store: LedgerStore, book: Ledger) async throws {
        let view = EntryEditor(book: book, kind: .deposit, card: 0, back: {})
            .environmentObject(store)
            .environmentObject(Navigation())
        let window = DemoScene(view, size: sheet)
        defer { window.close() }
        try await window.enterWeight()
        try await window.select("review.start")
        try await window.capture("confirm", showing: "review.confirm")
    }
}

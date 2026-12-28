import SwiftUI

extension String {
    /// Prefer breaks between thousands groups on narrow screens. Keep the
    /// amount and unit together where possible. Speech uses the original text.
    var readableQuantity: String {
        replacingOccurrences(of: ",", with: ",\u{200B}")
            .replacingOccurrences(of: " 克", with: "\u{00A0}克")
            .replacingOccurrences(of: " 元", with: "\u{00A0}元")
    }
}

struct ReadingScale: EnvironmentKey {
    static let defaultValue: CGFloat = 1
}

extension EnvironmentValues {
    var readingScale: CGFloat {
        get { self[ReadingScale.self] }
        set { self[ReadingScale.self] = newValue }
    }

    fileprivate var textSizes: TextSizes {
        get { self[TextSizes.self] }
        set { self[TextSizes.self] = newValue }
    }
}

private struct TextSizes: EnvironmentKey, Equatable {
    static let defaultValue = TextSizes(base: 18, supporting: 16, heading: 22, amount: 34)
    let base: CGFloat
    let supporting: CGFloat
    let heading: CGFloat
    let amount: CGFloat
}

/// Resolve system metrics once at the root of each window or sheet.
private struct DynamicText: ViewModifier {
    @ScaledMetric(relativeTo: .body) private var base: CGFloat = 18
    @ScaledMetric(relativeTo: .callout) private var supporting: CGFloat = 16
    @ScaledMetric(relativeTo: .title2) private var heading: CGFloat = 22
    @ScaledMetric(relativeTo: .largeTitle) private var amount: CGFloat = 34

    func body(content: Content) -> some View {
        content.environment(\.textSizes, TextSizes(base: base, supporting: supporting, heading: heading, amount: amount))
    }
}

/// System Dynamic Type and an in-app enlargement control both increase text. Layouts wrap
/// instead of compressing digits or hiding the unit when a label no longer fits.
struct Style: DynamicProperty {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.readingScale) private var adjustment
    @Environment(\.textSizes) private var text

    var size: CGFloat { text.base * adjustment }
    var large: Bool { size >= 24 }
    var body: Font { .system(size: size) }
    var strong: Font { .system(size: size, weight: .semibold) }
    var small: Font { .system(size: text.supporting * adjustment) }
    var title: Font { .system(size: text.heading * adjustment, weight: .semibold) }
    var figure: Font { .system(size: text.amount * adjustment, weight: .bold, design: .rounded) }
    var section: Font { .system(size: text.heading * adjustment + 4, weight: .bold) }

    var dark: Bool { scheme == .dark }
    var highContrast: Bool { contrast == .increased }
    var primary: Color { highContrast || dark ? .primary : Color(hex: 0x162622) }
    var secondary: Color { highContrast ? .primary : Color(hex: dark ? 0xC2CFCC : 0x505F5C) }
    var accent: Color { Color(hex: highContrast ? (dark ? 0xAAFFEE : 0x00473C) : (dark ? 0x77E5CD : 0x00695C)) }
    var primaryFill: Color { Color(hex: highContrast ? 0x00473C : 0x00695C) }
    var surface: Color { Color(hex: dark ? 0x202625 : 0xFFFFFF) }
    var canvas: Color { Color(hex: dark ? 0x121716 : 0xFAF9F6) }
    var fieldOutline: Color { highContrast ? primary : Color(hex: dark ? 0x859D94 : 0x607970) }
    var border: Color { highContrast ? secondary : Color(hex: dark ? 0x495954 : 0xDEE6E1) }
    var accentSurface: Color { Color(hex: dark ? 0x153934 : 0xE6F4F0) }
    var warning: Color { Color(hex: dark ? 0xFFDF9C : 0x734100) }
    var warningSurface: Color { Color(hex: dark ? 0x432E13 : 0xFFF0CB) }
    var danger: Color { Color(hex: dark ? 0xFFB8AA : 0xA12A21) }
    var dangerSurface: Color { Color(hex: dark ? 0x472521 : 0xFFECE6) }
    var height: CGFloat {
        #if os(macOS)
        return max(44, size + 18)
        #else
        return max(48, size + 20)
        #endif
    }
}

extension Color {
    init(hex: Int) {
        self.init(.sRGB, red: Double((hex >> 16) & 255) / 255,
                  green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255, opacity: 1)
    }
}

extension BusinessKind {
    var symbol: String {
        switch self {
        case .buy: return "cart.fill.badge.plus"
        case .sell: return "tag.fill"
        case .transfer: return "arrow.left.arrow.right"
        case .deposit: return "tray.and.arrow.down.fill"
        case .withdraw: return "tray.and.arrow.up.fill"
        case .exchange: return "arrow.triangle.2.circlepath"
        case .use: return "hammer.fill"
        }
    }
}

extension View {
    @ViewBuilder
    func ledgerIdentifier(_ name: String) -> some View {
        #if GL_LOCAL_TEST && os(macOS)
        if LocalControlFrames.tracks(name) {
            accessibilityIdentifier(name)
                .background(GeometryReader { geometry in
                    Color.clear.preference(key: LocalControlFrames.self, value: [name: geometry.frame(in: .global)])
                })
        } else { accessibilityIdentifier(name) }
        #else
        accessibilityIdentifier(name)
        #endif
    }

    func ledgerEnvironment() -> some View {
        environment(\.locale, Locale(identifier: "zh_CN"))
            .environment(\.calendar, BusinessClock.calendar)
            .environment(\.timeZone, BusinessClock.zone)
            .modifier(DynamicText())
    }

    @ViewBuilder
    func keyboardDismissal(_ focus: FocusState<InputField?>.Binding) -> some View {
        #if os(iOS)
        toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("收起键盘") { focus.wrappedValue = nil }
            }
        }
        #else
        self
        #endif
    }
}

enum Voice {
    @MainActor static func announce(_ message: String) {
        #if GL_LOCAL_TEST
        return
        #elseif os(iOS)
        if UIAccessibility.isVoiceOverRunning {
            UIAccessibility.post(notification: .announcement, argument: message)
        }
        #else
        if NSWorkspace.shared.isVoiceOverEnabled {
            NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested,
                                 userInfo: [.announcement: message, .priority: NSAccessibilityPriorityLevel.high.rawValue])
        }
        #endif
    }
}

struct AppPage<Content: View>: View {
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    private var horizontalInset: CGFloat { sizeClass == .compact ? 16 : 24 }
    #else
    private let horizontalInset: CGFloat = 24
    #endif
    var style = Style()
    let width: CGFloat
    let content: Content

    init(width: CGFloat = 900, @ViewBuilder content: () -> Content) {
        self.width = width
        self.content = content()
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) { content }
                .frame(maxWidth: width, alignment: .leading)
                .padding(.horizontal, horizontalInset)
                .padding(.vertical, 20)
                .frame(maxWidth: .infinity, alignment: .top)
        }
        .background(style.canvas.ignoresSafeArea())
    }
}

struct Surface<Content: View>: View {
    var style = Style()
    let inset: CGFloat
    let content: Content

    init(inset: CGFloat = 18, @ViewBuilder content: () -> Content) {
        self.inset = inset
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) { content }
            .padding(inset)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(style.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(style.border, lineWidth: 1))
    }
}

struct ActionButton: View {
    enum Kind { case primary, secondary, destructive }
    var style = Style()
    let title: String
    var symbol: String?
    var kind: Kind
    let action: () -> Void

    init(_ title: String, symbol: String? = nil, kind: Kind = .primary, action: @escaping () -> Void) {
        self.title = title
        self.symbol = symbol
        self.kind = kind
        self.action = action
    }

    @ViewBuilder private var label: some View {
        HStack(spacing: 8) {
            if let symbol = symbol { Image(systemName: symbol).accessibilityHidden(true) }
            Text(title).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        }
        .font(style.strong)
        .frame(maxWidth: .infinity, minHeight: style.height - 12)
    }

    var body: some View {
        #if os(macOS)
        // AppKit's default bezels use a fixed height and lose their accent when the
        // window is inactive. Keep SwiftUI's button semantics and size the bezel to its label.
        Button(role: kind == .destructive ? .destructive : nil, action: action) { label }
            .buttonStyle(DesktopActionStyle(kind: kind))
            .accessibilityLabel(Text(title))
        #else
        Group {
            switch kind {
            case .primary:
                Button(action: action) { label.foregroundColor(.white) }
                    .buttonStyle(.borderedProminent)
                    .tint(style.primaryFill)
            case .secondary:
                Button(action: action) { label.foregroundColor(style.accent) }
                    .buttonStyle(.bordered)
            case .destructive:
                Button(role: .destructive, action: action) { label.foregroundColor(style.danger) }
                    .buttonStyle(.bordered)
            }
        }
        .controlSize(.large)
        .accessibilityLabel(Text(title))
        #endif
    }
}

#if os(macOS)
private struct DesktopActionStyle: ButtonStyle {
    var style = Style()
    @Environment(\.isEnabled) private var enabled
    let kind: ActionButton.Kind

    func makeBody(configuration: Configuration) -> some View {
        let primary = kind == .primary
        let foreground = primary ? Color.white : kind == .destructive ? style.danger : style.accent
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return configuration.label
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .foregroundColor(foreground)
            .background(primary ? style.primaryFill : style.surface, in: shape)
            .overlay(shape.stroke(primary ? style.primaryFill : style.border, lineWidth: 1))
            .overlay(shape.fill(Color.black.opacity(configuration.isPressed ? 0.16 : 0)))
            .contentShape(shape)
            .opacity(enabled ? 1 : 0.52)
    }
}
#endif

struct ActionLine: View {
    var style = Style()
    let title: String
    let symbol: String
    var hint: String?
    var expands = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(alignment: .center, spacing: 12) {
                Image(systemName: symbol).font(style.strong).foregroundColor(style.accent)
                    .frame(width: style.size + 5).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 6) {
                    Text(title).font(style.strong).foregroundColor(style.primary)
                    if let hint = hint { Text(hint).font(style.small).foregroundColor(style.secondary) }
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 2)
                Image(systemName: expands ? "chevron.down" : "chevron.right")
                    .foregroundColor(style.secondary).accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, minHeight: style.height, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }
}

struct Notice: View {
    enum Tone { case information, caution, problem, success }
    var style = Style()
    let text: String
    let tone: Tone

    init(_ text: String, tone: Tone = .information) {
        self.text = text
        self.tone = tone
    }

    private var colors: (Color, Color, String) {
        switch tone {
        case .information: return (style.accent, style.accentSurface, "info.circle.fill")
        case .success: return (style.accent, style.accentSurface, "checkmark.circle.fill")
        case .caution: return (style.warning, style.warningSurface, "exclamationmark.circle.fill")
        case .problem: return (style.danger, style.dangerSurface, "exclamationmark.triangle.fill")
        }
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: colors.2).accessibilityHidden(true)
            Text(text).fixedSize(horizontal: false, vertical: true)
        }
        .font(style.small)
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundColor(colors.0)
        .background(colors.1, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

struct Facts: View {
    var style = Style()
    let facts: [Fact]

    init(_ facts: [Fact]) { self.facts = facts }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(facts.enumerated()), id: \.offset) { offset, fact in
                if offset != 0 { Divider() }
                Group {
                    if style.large || fact.value.count > 20 {
                        VStack(alignment: .leading, spacing: 6) {
                            title(fact)
                            value(fact)
                        }
                    } else {
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            title(fact).layoutPriority(1)
                            Spacer(minLength: 0)
                            value(fact).multilineTextAlignment(.trailing)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func title(_ fact: Fact) -> some View {
        Text(fact.title).font(style.small).foregroundColor(style.secondary).fixedSize(horizontal: false, vertical: true)
    }

    private func value(_ fact: Fact) -> some View {
        Text(fact.value.readableQuantity).font(style.strong).monospacedDigit().foregroundColor(style.primary)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel(Text(fact.value))
    }
}

struct BusyLine: View {
    var style = Style()
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        HStack(spacing: 12) {
            ProgressView().controlSize(.small)
            Text(text).font(style.strong).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, minHeight: style.height)
        .accessibilityElement(children: .combine)
    }
}

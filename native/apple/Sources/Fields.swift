import SwiftUI

private enum FieldEdited: EnvironmentKey {
    static let defaultValue: (InputField) -> Void = { _ in }
}

extension EnvironmentValues {
    var fieldEdited: (InputField) -> Void {
        get { self[FieldEdited.self] }
        set { self[FieldEdited.self] = newValue }
    }
}

struct Input: View {
    @Environment(\.fieldEdited) private var edited
    enum Mode { case text, address, decimal, joinCode, password, newPassword }
    var style = Style()
    let title: String
    let hint: String
    @Binding var text: String
    let field: InputField
    let focus: FocusState<InputField?>.Binding
    let mode: Mode
    var problem: Issue?

    init(_ title: String, hint: String = "", text: Binding<String>, field: InputField,
         focus: FocusState<InputField?>.Binding, mode: Mode = .text, problem: Issue? = nil) {
        self.title = title
        self.hint = hint
        self._text = text
        self.field = field
        self.focus = focus
        self.mode = mode
        self.problem = problem
    }

    @ViewBuilder private var control: some View {
        switch mode {
        case .password, .newPassword:
            #if os(iOS)
            SecureField("", text: $text)
                .textContentType(mode == .newPassword ? .newPassword : .password)
            #else
            SecureField("", text: $text)
            #endif
        case .joinCode:
            #if os(iOS)
            TextField("", text: $text)
                .keyboardType(.numberPad).textContentType(.oneTimeCode)
                .textInputAutocapitalization(.never)
                .monospacedDigit()
            #else
            TextField("", text: $text).monospacedDigit()
            #endif
        case .address:
            #if os(iOS)
            TextField("", text: $text).keyboardType(.URL).textInputAutocapitalization(.never)
            #else
            TextField("", text: $text)
            #endif
        case .decimal:
            #if os(iOS)
            TextField("", text: $text).keyboardType(.decimalPad).monospacedDigit()
            #else
            TextField("", text: $text).monospacedDigit()
            #endif
        case .text:
            #if os(iOS)
            TextField("", text: $text).textInputAutocapitalization(.never)
            #else
            TextField("", text: $text)
            #endif
        }
    }

    // Keep precision and examples visible while editing. The system can
    // render field placeholders in very faint gray even with a prompt color.
    private var caption: Text {
        let name = Text(title).font(style.strong).foregroundColor(style.primary)
        if hint.isEmpty { return name }
        return name + Text((style.large ? "\n" : "　") + hint).font(style.small).foregroundColor(style.secondary)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            caption.fixedSize(horizontal: false, vertical: true)
                .accessibilityHidden(true)
            control
                .disableAutocorrection(true)
                .font(style.body)
                #if os(macOS)
                .textFieldStyle(.plain)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(style.surface)
                .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .stroke(focus.wrappedValue == field ? style.accent : style.fieldOutline,
                            lineWidth: focus.wrappedValue == field ? 2 : 1))
                #else
                .textFieldStyle(.roundedBorder)
                .controlSize(.large)
                #endif
                .focused(focus, equals: field)
                .frame(maxWidth: .infinity, minHeight: style.height)
                .accessibilityLabel(Text(title))
                .accessibilityHint(Text(hint))
                .ledgerIdentifier("input.\(field)")
                .onChange(of: text) { _ in edited(field) }
            if let issue = problem, issue.field == field {
                Text(issue.message).font(style.small).foregroundColor(style.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .ledgerIdentifier("issue.\(field)")
            }
        }
        .id(field)
    }
}

struct Selector<Value: Hashable>: View {
    var style = Style()
    let title: String
    @Binding var selection: Value
    let options: [Value]
    let label: (Value) -> String

    init(_ title: String, selection: Binding<Value>, options: [Value], label: @escaping (Value) -> String) {
        self.title = title
        self._selection = selection
        self.options = options
        self.label = label
    }

    private var choices: some View {
        Picker(title, selection: $selection) {
            ForEach(options, id: \.self) { value in
                Text(label(value)).tag(value)
            }
        }
        .labelsHidden()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(style.strong).accessibilityHidden(true)
            #if os(macOS)
            // AppKit's pop-up picker retains a small control font even at 200%.
            // Use a native selection menu with a label that follows the reading size.
            Menu {
                choices.pickerStyle(.inline)
            } label: {
                Label {
                    Text(label(selection)).font(style.body)
                } icon: {
                    Image(systemName: "chevron.up.chevron.down").foregroundColor(style.accent)
                }
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: style.height, alignment: .leading)
            .background(style.accentSurface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .accessibilityLabel(Text(title))
            .accessibilityValue(Text(label(selection)))
            #else
            choices
                .pickerStyle(.menu)
                .font(style.body)
                .controlSize(.large)
                .frame(maxWidth: .infinity, minHeight: style.height, alignment: .leading)
                .accessibilityLabel(Text(title))
            #endif
        }
    }
}

#if os(macOS)
private final class ReadableSearchField: NSSearchField {
    override var intrinsicContentSize: NSSize {
        var size = super.intrinsicContentSize
        size.height = max(size.height, ceil((font?.pointSize ?? 18) * 1.28 + 2))
        return size
    }
}

/// Use the system search field in both the main list and modal card picker.
/// A sheet on macOS 12 does not always have a toolbar to host .searchable.
private struct DesktopSearch: NSViewRepresentable {
    @Binding var text: String
    let prompt: String
    let size: CGFloat

    @MainActor
    final class Coordinator: NSObject, NSSearchFieldDelegate {
        var text: Binding<String>
        init(_ text: Binding<String>) { self.text = text }

        @objc func changed(_ field: NSSearchField) {
            guard (field.currentEditor() as? NSTextView)?.hasMarkedText() != true else { return }
            if text.wrappedValue != field.stringValue { text.wrappedValue = field.stringValue }
        }

        func controlTextDidChange(_ notification: Notification) {
            if let field = notification.object as? NSSearchField { changed(field) }
        }

        func controlTextDidEndEditing(_ notification: Notification) {
            if let field = notification.object as? NSSearchField { changed(field) }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator($text) }

    func makeNSView(context: Context) -> NSSearchField {
        let field = ReadableSearchField()
        field.controlSize = .large
        field.isBezeled = false
        field.drawsBackground = false
        field.maximumRecents = 0
        field.recentsAutosaveName = nil
        field.sendsSearchStringImmediately = true
        field.delegate = context.coordinator
        field.target = context.coordinator
        field.action = #selector(Coordinator.changed(_:))
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.setContentHuggingPriority(.defaultLow, for: .vertical)
        return field
    }

    func updateNSView(_ field: NSSearchField, context: Context) {
        context.coordinator.text = $text
        field.placeholderAttributedString = NSAttributedString(string: prompt, attributes: [
            .font: NSFont.systemFont(ofSize: size), .foregroundColor: NSColor.secondaryLabelColor
        ])
        field.setAccessibilityLabel("查找" + prompt)
        if field.font?.pointSize != size {
            field.font = NSFont.systemFont(ofSize: size)
            field.invalidateIntrinsicContentSize()
        }
        if field.stringValue != text, (field.currentEditor() as? NSTextView)?.hasMarkedText() != true {
            field.stringValue = text
        }
    }
}

/// AppKit's compact default date field does not scale with the ledger font.
/// Keep the platform calendar overlay, text editing and arrow-key controls.
private struct DesktopDate: NSViewRepresentable {
    @Binding var date: Date
    let title: String
    let size: CGFloat
    let clock: Bool

    @MainActor
    final class Coordinator: NSObject {
        var date: Binding<Date>
        init(_ date: Binding<Date>) { self.date = date }

        @objc func changed(_ field: NSDatePicker) {
            guard field.isEnabled else { return }
            let calendar = BusinessClock.calendar
            let current = date.wrappedValue
            let editsClock = field.datePickerElements.contains(.hourMinute)
            let day = editsClock ? current : field.dateValue
            let clock = calendar.dateComponents([.hour, .minute], from: editsClock ? field.dateValue : current)
            guard let hour = clock.hour, let minute = clock.minute,
                  let proposed = calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day) else { return }
            let selected = min(Date(), max(BusinessClock.first, proposed))
            if !calendar.isDate(current, equalTo: selected, toGranularity: .minute) {
                date.wrappedValue = selected
            }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator($date) }

    func makeNSView(context: Context) -> NSDatePicker {
        let field = NSDatePicker()
        field.controlSize = .large
        field.datePickerStyle = .textFieldAndStepper
        field.datePickerMode = .single
        field.datePickerElements = clock ? .hourMinute : .yearMonthDay
        field.locale = Locale(identifier: "zh_CN")
        field.calendar = BusinessClock.calendar
        field.timeZone = BusinessClock.zone
        field.minDate = BusinessClock.first
        field.presentsCalendarOverlay = !clock
        field.isBezeled = false
        field.isBordered = false
        field.drawsBackground = false
        field.target = context.coordinator
        field.action = #selector(Coordinator.changed(_:))
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.setContentHuggingPriority(.defaultLow, for: .vertical)
        return field
    }

    func updateNSView(_ field: NSDatePicker, context: Context) {
        context.coordinator.date = $date
        field.isEnabled = context.environment.isEnabled
        field.setAccessibilityLabel(title)
        if field.font?.pointSize != size {
            field.font = .monospacedDigitSystemFont(ofSize: size, weight: .medium)
            field.invalidateIntrinsicContentSize()
        }
        field.maxDate = Date()
        if field.dateValue != date { field.dateValue = date }
    }
}
#endif

private struct LedgerSearch: ViewModifier {
    @Binding var text: String
    let prompt: String
    var style = Style()

    func body(content: Content) -> some View {
        #if os(macOS)
        VStack(spacing: 0) {
            DesktopSearch(text: $text, prompt: prompt, size: style.size)
                .frame(height: max(style.height - 16, ceil(style.size * 1.28 + 2)))
                .padding(8)
                .background(style.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(style.border, lineWidth: 1))
                .ledgerIdentifier("search")
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .background(style.canvas)
            Divider()
            content
        }
        #else
        content.searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always),
                           prompt: Text(prompt))
        #endif
    }
}

extension View {
    func ledgerSearch(text: Binding<String>, prompt: String) -> some View {
        modifier(LedgerSearch(text: text, prompt: prompt))
    }
}

struct DateInput: View {
    @Environment(\.fieldEdited) private var edited
    var style = Style()
    let title: String
    @Binding var date: Date
    var time: Bool

    init(_ title: String, date: Binding<Date>, time: Bool = false) {
        self.title = title
        self._date = date
        self.time = time
    }

    #if os(macOS)
    private func desktop(clock: Bool) -> some View {
        HStack(spacing: 10) {
            Image(systemName: clock ? "clock" : "calendar").font(style.strong)
                .foregroundColor(style.accent).accessibilityHidden(true)
            DesktopDate(date: $date, title: clock ? title + "时间" : title, size: style.size, clock: clock)
                .frame(height: max(28, ceil(style.size * 1.32)))
        }
        .padding(.horizontal, 12)
        .frame(maxWidth: .infinity, minHeight: style.height)
        .background(style.accentSurface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
    #endif

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(style.strong).accessibilityHidden(true)
            #if os(iOS)
            if style.large {
                Text(time ? BusinessClock.stamp(date) : BusinessClock.day(date))
                    .font(style.strong).monospacedDigit().foregroundColor(style.accent)
                    .fixedSize(horizontal: false, vertical: true).accessibilityHidden(true)
            }
            DatePicker(title, selection: $date, in: BusinessClock.first...Date(), displayedComponents: .date)
                .datePickerStyle(.compact)
                .controlSize(.large).frame(minHeight: style.height)
                .labelsHidden().accessibilityLabel(Text(title))
            if time {
                DatePicker("时间", selection: $date, displayedComponents: .hourAndMinute)
                    .datePickerStyle(.compact)
                    .controlSize(.large).frame(minHeight: style.height)
                    .labelsHidden().accessibilityLabel(Text(title + "时间"))
            }
            #else
            desktop(clock: false)
            if time { desktop(clock: true) }
            #endif
        }
        .frame(minHeight: style.height)
        .id(InputField.day)
        .onChange(of: date) { _ in edited(.day) }
    }
}

struct NativeSheet<Content: View>: View {
    var style = Style()
    let title: String
    let close: String
    let locked: Bool
    let requiresClose: Bool
    let cancel: () -> Void
    let content: Content

    init(_ title: String, close: String = "关闭", locked: Bool = false, requiresClose: Bool = false,
         cancel: @escaping () -> Void, @ViewBuilder content: () -> Content) {
        self.title = title
        self.close = close
        self.locked = locked
        self.requiresClose = requiresClose
        self.cancel = cancel
        self.content = content()
    }

    @ViewBuilder private var sheet: some View {
        #if os(iOS)
        NavigationView {
            content
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(close, action: cancel).disabled(locked)
                    }
                }
        }
        .navigationViewStyle(.stack)
        #else
        VStack(spacing: 0) {
            HStack(spacing: 14) {
                Text(title).font(style.title).accessibilityAddTraits(.isHeader)
                Spacer()
                ActionButton(close, kind: .secondary, action: cancel)
                    .frame(width: max(88, style.size * CGFloat(close.count) + 40))
                    .keyboardShortcut(.cancelAction)
                    .disabled(locked)
                    .ledgerIdentifier("sheet.close")
            }
            .padding(.horizontal, 22)
            .padding(.vertical, 14)
            Divider()
            content.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .frame(width: min(650, max(470, (NSScreen.main?.visibleFrame.width ?? 760) - 100)),
               height: min(770, max(440, (NSScreen.main?.visibleFrame.height ?? 800) - 110)))
        .background(style.canvas)
        #endif
    }

    var body: some View {
        sheet
            .ledgerEnvironment()
            .foregroundColor(style.primary)
            .font(style.body)
            .tint(style.accent)
            .interactiveDismissDisabled(locked || requiresClose)
            .modifier(PrivacyCover())
    }
}

import XCTest

/// Run in a new simulator with no preset origin. Inputs are always incomplete,
/// so the app exercises local validation without contacting any service.
final class LoginTests: XCTestCase {
    @MainActor private func launch(scale: Int? = 1) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"
        ]
        if let scale = scale { app.launchArguments += ["-readingScale", String(scale)] }
        app.launch()
        XCTAssertTrue(app.textFields["input.address"].waitForExistence(timeout: 15))
        return app
    }

    @MainActor private func show(_ item: XCUIElement, in app: XCUIApplication, up: Bool = true,
                                 file: StaticString = #fileID, line: UInt = #line) {
        let page = app.scrollViews.firstMatch
        for _ in 0..<9 {
            if item.exists && item.isHittable { return }
            if up { page.swipeUp() } else { page.swipeDown() }
        }
        XCTAssertTrue(item.exists && item.isHittable, "控件无法滚动到操作区", file: file, line: line)
    }

    @MainActor private func dismissKeyboard(in app: XCUIApplication) {
        let button = app.buttons["收起键盘"]
        if button.exists && button.isHittable { button.tap() }
    }

    @MainActor func testReadingSizeBeforeLogin() {
        let app = launch(scale: nil)
        defer { app.terminate() }
        let code = app.textFields["input.code"]
        show(code, in: app)
        code.tap()
        code.typeText("01234")
        dismissKeyboard(in: app)

        let size = app.buttons["account.size"]
        for label in ["大字 · 150%", "标准 · 100%"] {
            show(size, in: app, up: false)
            size.tap()
            let choice = app.buttons[label]
            XCTAssertTrue(choice.waitForExistence(timeout: 5))
            choice.tap()
            let updated = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", label), object: size)
            XCTAssertEqual(XCTWaiter.wait(for: [updated], timeout: 5), .completed)
            show(code, in: app)
            XCTAssertEqual(code.value as? String, "01234")
            XCTAssertFalse(app.staticTexts["issue.address"].exists)
        }
    }

    @MainActor func testEmptyAddressAtDoubleSizeInLandscape() {
        let app = launch(scale: 2)
        defer {
            XCUIDevice.shared.orientation = .portrait
            app.terminate()
        }
        XCUIDevice.shared.orientation = .landscapeLeft
        let button = app.buttons["account.connect"]
        show(button, in: app)
        XCTAssertGreaterThanOrEqual(button.frame.height, 48)
        button.tap()
        XCTAssertTrue(app.staticTexts["issue.address"].waitForExistence(timeout: 5))
        dismissKeyboard(in: app)
        show(app.textFields["input.address"], in: app, up: false)
    }

    @MainActor func testLeadingZeroAndChangingAddress() {
        let app = launch()
        defer { app.terminate() }
        let address = app.textFields["input.address"]
        address.tap()
        address.typeText("ledger.example.org")
        dismissKeyboard(in: app)
        let code = app.textFields["input.code"]
        show(code, in: app)
        code.tap()
        code.typeText("01234")
        dismissKeyboard(in: app)
        let submit = app.buttons["account.connect"]
        show(submit, in: app)
        submit.tap()
        XCTAssertTrue(app.staticTexts["issue.code"].waitForExistence(timeout: 5))
        XCTAssertEqual(code.value as? String, "01234")
        dismissKeyboard(in: app)
        show(address, in: app, up: false)
        address.tap()
        address.typeText("x")
        XCTAssertTrue(app.descendants(matching: .any)["address.changed"].waitForExistence(timeout: 5))
        XCTAssertNotEqual(code.value as? String, "01234")
    }

    @MainActor func testChangingLoginModeClearsJoinCode() {
        let app = launch()
        defer { app.terminate() }
        let code = app.textFields["input.code"]
        show(code, in: app)
        code.tap()
        code.typeText("01234")
        dismissKeyboard(in: app)
        let mode = app.segmentedControls.firstMatch
        show(mode, in: app, up: false)
        mode.buttons.element(boundBy: 1).tap()
        XCTAssertTrue(app.textFields["input.username"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.secureTextFields["input.password"].exists)
        mode.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        XCTAssertNotEqual(code.value as? String, "01234")
    }
}

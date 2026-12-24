import XCTest

// Drives the ready-made screens in the demo app. Start the stand-in first:
// node sdks/demo/server.mjs
final class ScreensTests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() async throws {
        continueAfterFailure = false
        _ = try await URLSession.shared.data(from: URL(string: "http://localhost:4700/__reset")!)
    }

    private func launch(_ url: String = "http://localhost:4700", dark: Bool = false, big: Bool = false) {
        app.launchEnvironment["CRUMB_URL"] = url
        if big { app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        XCUIDevice.shared.appearance = dark ? .dark : .light
        app.launch()
    }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func button(_ label: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
    }

    private func see(_ e: XCUIElement, _ seconds: TimeInterval = 10) { XCTAssertTrue(e.waitForExistence(timeout: seconds), "\(e)") }

    private func text(_ part: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
    }

    func testReadAndAnswer() {
        launch()
        see(button("Feedback, New reply"))
        shot("1-button")
        button("Feedback").tap()
        see(text("The order screen freezes"))
        shot("2-home")
        text("The order screen freezes").tap()
        see(text("Does it also happen"))
        shot("3-conversation")
        app.textViews["crumb.reply"].tap()
        app.typeText("Yes, also with half of it.")
        shot("4-reply-typed")
        app.buttons["Send"].tap()
        see(app.staticTexts["Yes, also with half of it."])
        shot("5-reply-sent")
        app.buttons["Back"].tap()
        see(button("Share feedback"))
        XCTAssertFalse(app.staticTexts["New reply"].exists)
        app.buttons["Close"].tap()
        see(button("Feedback"))
    }

    func testReportWithScreenshot() {
        launch()
        see(button("Feedback"))
        button("Feedback").tap()
        see(button("Share feedback"))
        button("Share feedback").tap()
        see(app.buttons["crumb.type"])
        app.buttons["Send"].tap()
        see(text("Add a one-line title."))
        app.buttons["crumb.type"].tap()
        see(app.buttons["Bug"])
        shot("6-type-menu")
        app.buttons["Bug"].tap()
        app.textFields["crumb.title"].tap()
        app.typeText("Totals are cut off")
        app.textViews["crumb.details"].tap()
        app.typeText("On the order list.")
        app.buttons["Add photo"].tap()
        see(button("This screen"))
        shot("7-photo-menu")
        button("This screen").tap()
        see(button("Remove"))
        shot("8-form")
        app.buttons["Send"].tap()
        see(text("Feedback sent"))
        see(text("Totals are cut off"))
        shot("9-sent")
    }

    func testVoiceNote() {
        launch()
        see(button("Feedback"))
        button("Feedback").tap()
        see(button("Share feedback"))
        button("Share feedback").tap()
        see(app.buttons["Voice note"])
        app.buttons["Voice note"].tap()
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons.element(boundBy: 1)
        if allow.waitForExistence(timeout: 3) { allow.tap() }
        see(app.buttons["Stop"])
        sleep(3)
        shot("10-recording")
        app.buttons["Stop"].tap()
        see(text("Turning your recording"))
        shot("11-working")
        let title = app.textFields["crumb.title"]
        expectation(for: NSPredicate(format: "value CONTAINS 'Tips are missing'"), evaluatedWith: title)
        waitForExpectations(timeout: 15)
        XCTAssertEqual(app.buttons["crumb.type"].label, "Type: Bug")
        shot("12-filled-in")
        app.buttons["Send"].tap()
        see(text("Feedback sent"))
    }

    func testOffline() {
        launch("http://localhost:4799")
        see(button("Feedback"))
        button("Feedback").tap()
        see(text("Couldn’t connect"))
        button("Share feedback").tap()
        app.textFields["crumb.title"].tap()
        app.typeText("Written in the tunnel")
        app.buttons["Send"].tap()
        see(text("Saved."), 20)
        see(text("Waiting to send"))
        shot("13-offline")
        app.terminate()
        launch()
        see(button("Feedback"))
        button("Feedback").tap()
        see(text("Written in the tunnel"), 20)
        XCTAssertTrue(text("Waiting to send").waitForNonExistence(timeout: 15))
        shot("14-sent-later")
    }

    func testDarkAndLargeText() {
        launch(dark: true, big: true)
        see(button("Feedback"))
        button("Feedback").tap()
        see(text("The order screen freezes"))
        shot("15-dark-large-home")
        text("The order screen freezes").tap()
        see(text("Does it also happen"))
        shot("16-dark-large-conversation")
        app.buttons["Back"].tap()
        button("Share feedback").tap()
        see(app.buttons["crumb.type"])
        app.buttons["crumb.type"].tap()
        shot("17-dark-large-form")
    }
}

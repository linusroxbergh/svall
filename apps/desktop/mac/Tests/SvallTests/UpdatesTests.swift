import XCTest
@testable import Svall

final class UpdatesTests: XCTestCase {
    private var app: URL!

    override func setUpWithError() throws {
        app = FileManager.default.temporaryDirectory.appendingPathComponent("UpdatesTests-\(UUID().uuidString)/Svall.app")
        try FileManager.default.createDirectory(at: app.appendingPathComponent("Contents"), withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: app.deletingLastPathComponent())
    }

    private func build(_ version: String) throws {
        let plist = try PropertyListSerialization.data(fromPropertyList: ["CFBundleVersion": version], format: .xml, options: 0)
        try plist.write(to: app.appendingPathComponent("Contents/Info.plist"))
    }

    private var opened: Bool { FileManager.default.fileExists(atPath: app.path + ".opened") }
    private let open = ["/bin/sh", "-c", "touch \"$0.opened\""]

    private func sleeper() throws -> Process {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sleep")
        p.arguments = ["30"]
        try p.run()
        return p
    }

    private func settle(_ helper: Process, within seconds: TimeInterval) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while helper.isRunning && Date() < end { usleep(50_000) }
        return !helper.isRunning
    }

    func testOpensTheAppOnceTheWindowHasQuitAndTheNewBuildIsInPlace() throws {
        try build("100")
        let window = try sleeper()
        let helper = try Updates.openAfterQuit(pid: window.processIdentifier, app: app.path, version: "200", open: open)
        XCTAssertFalse(settle(helper, within: 0.6))
        XCTAssertFalse(opened)

        window.terminate()
        window.waitUntilExit()
        XCTAssertFalse(settle(helper, within: 0.6))
        XCTAssertFalse(opened)

        try build("200")
        XCTAssertTrue(settle(helper, within: 3))
        XCTAssertTrue(opened)
    }

    func testOpensTheAppAnywayWhenTheNewBuildNeverArrives() throws {
        try build("100")
        let window = try sleeper()
        window.terminate()
        window.waitUntilExit()
        let helper = try Updates.openAfterQuit(pid: window.processIdentifier, app: app.path, version: "200", wait: 1, open: open)
        XCTAssertTrue(settle(helper, within: 4))
        XCTAssertTrue(opened)
    }
}

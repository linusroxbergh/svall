import Sparkle
import XCTest
@testable import Svall

final class UpdatesTests: XCTestCase {
    private var dir: URL!
    private var app: URL { dir.appendingPathComponent("Svall.app") }
    private var home: URL { dir.appendingPathComponent("home") }

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("UpdatesTests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: app.appendingPathComponent("Contents"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: dir)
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

    private func gone() throws -> pid_t {
        let p = try sleeper()
        p.terminate()
        p.waitUntilExit()
        return p.processIdentifier
    }

    private func settle(_ helper: Process, within seconds: TimeInterval) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while helper.isRunning && Date() < end { usleep(50_000) }
        return !helper.isRunning
    }

    private func choose(others: [NSRunningApplication]) throws -> (postponed: Bool, installed: Bool, armed: [String]) {
        let updates = Updates.shared
        let (keptOthers, keptReopen) = (updates.others, updates.reopen)
        defer { (updates.others, updates.reopen) = (keptOthers, keptReopen) }
        var armed: [String] = []
        var installed = false
        updates.others = { others }
        updates.reopen = { armed.append($0) }
        let updater = SPUUpdater(hostBundle: .main, applicationBundle: .main, userDriver: SPUStandardUserDriver(hostBundle: .main, delegate: nil), delegate: nil)
        let enclosure: [String: Any] = ["url": "https://svall.dev/Svall-1.9.1.zip", "sparkle:version": "3300", "length": "1"]
        let item = try XCTUnwrap(SUAppcastItem(dictionary: ["title": "1.9.1", "enclosure": enclosure]))
        let postponed = updates.updater(updater, shouldPostponeRelaunchForUpdate: item) { installed = true }
        return (postponed, installed, armed)
    }

    // the installer can finish once the other window it waits on quits, before the postponed install runs or Sparkle
    // announces a relaunch, so the reopen is armed at the choice itself
    func testChoosingToRelaunchArmsTheReopenBeforeTheOtherWindowsAreAskedToQuit() throws {
        let chosen = try choose(others: [NSRunningApplication.current])
        XCTAssertTrue(chosen.postponed)
        XCTAssertFalse(chosen.installed)
        XCTAssertEqual(chosen.armed, ["3300"])
    }

    func testChoosingToRelaunchWithOneWindowArmsTheReopenToo() throws {
        let chosen = try choose(others: [])
        XCTAssertFalse(chosen.postponed)
        XCTAssertEqual(chosen.armed, ["3300"])
    }

    func testOpensTheAppOnceTheWindowHasQuitAndTheNewBuildIsInPlace() throws {
        try build("100")
        let window = try sleeper()
        let helper = try Updates.openAfterQuit(pid: window.processIdentifier, app: app.path, version: "200", home: home.path, grace: 0, open: open)
        XCTAssertFalse(settle(helper, within: 0.8))
        XCTAssertFalse(opened)

        window.terminate()
        window.waitUntilExit()
        XCTAssertFalse(settle(helper, within: 0.8))
        XCTAssertFalse(opened)

        try build("200")
        XCTAssertTrue(settle(helper, within: 3))
        XCTAssertEqual(helper.terminationStatus, 0)
        XCTAssertTrue(opened)
    }

    private func holdHome(_ pid: pid_t) throws {
        try "\(pid)\t\(home.path)".write(to: home.appendingPathComponent("app.pid"), atomically: true, encoding: .utf8)
    }

    func testLeavesTheAppAloneWhenItsNewBuildHoldsTheFleet() throws {
        try build("200")
        let binary = app.appendingPathComponent("Contents/MacOS/Svall")
        try FileManager.default.createDirectory(at: binary.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.copyItem(atPath: "/bin/sleep", toPath: binary.path)
        let relaunched = Process()
        relaunched.executableURL = binary
        relaunched.arguments = ["30"]
        try relaunched.run()
        defer { relaunched.terminate() }
        try holdHome(relaunched.processIdentifier)
        let helper = try Updates.openAfterQuit(pid: try gone(), app: app.path, version: "200", home: home.path, grace: 0, open: open)
        XCTAssertTrue(settle(helper, within: 3))
        XCTAssertEqual(helper.terminationStatus, 0)
        XCTAssertFalse(opened)
    }

    func testOpensTheAppWhenTheFleetsPidNowNamesAnotherProcess() throws {
        try build("200")
        let unrelated = try sleeper()
        defer { unrelated.terminate() }
        try holdHome(unrelated.processIdentifier)
        let helper = try Updates.openAfterQuit(pid: try gone(), app: app.path, version: "200", home: home.path, grace: 0, open: open)
        XCTAssertTrue(settle(helper, within: 3))
        XCTAssertTrue(opened)
    }

    func testOpensTheAppWhenTheWindowThatHeldItsFleetHasGone() throws {
        try build("200")
        try holdHome(try gone())
        let helper = try Updates.openAfterQuit(pid: try gone(), app: app.path, version: "200", home: home.path, grace: 0, open: open)
        XCTAssertTrue(settle(helper, within: 3))
        XCTAssertTrue(opened)
    }

    func testKeepsTheOldBuildClosedWhenTheInstallNeverLands() throws {
        try build("100")
        let helper = try Updates.openAfterQuit(pid: try gone(), app: app.path, version: "200", home: home.path, wait: 1, grace: 0, open: open)
        XCTAssertTrue(settle(helper, within: 4))
        XCTAssertEqual(helper.terminationStatus, 1)
        XCTAssertFalse(opened)
    }

    func testReportsAnOpenThatFails() throws {
        try build("200")
        let helper = try Updates.openAfterQuit(pid: try gone(), app: app.path, version: "200", home: home.path, grace: 0, open: ["/usr/bin/false"])
        XCTAssertTrue(settle(helper, within: 3))
        XCTAssertEqual(helper.terminationStatus, 1)
    }
}

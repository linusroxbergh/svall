import XCTest
@testable import Svall

final class InstalledCopyTests: XCTestCase {
    private var dir: URL!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("InstalledCopyTests-\(UUID().uuidString)").resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: dir)
    }

    private func app(_ name: String) throws -> URL {
        let app = dir.appendingPathComponent("\(name)/Svall.app")
        let helpers = app.appendingPathComponent("Contents/Helpers")
        try FileManager.default.createDirectory(at: helpers, withIntermediateDirectories: true)
        try FileManager.default.copyItem(atPath: "/usr/bin/true", toPath: helpers.appendingPathComponent("node").path)
        return app
    }

    private func plist(running program: [String]) throws -> String {
        let file = dir.appendingPathComponent("svalld.plist")
        try PropertyListSerialization.data(fromPropertyList: ["Label": "svalld", "ProgramArguments": program], format: .xml, options: 0).write(to: file)
        return file.path
    }

    private func daemon(of app: URL) -> [String] {
        [app.path + "/Contents/Helpers/node", app.path + "/Contents/Resources/runtime/svalld.mjs"]
    }

    func testTheCopyWhoseNodeRunsTheDaemonsIsTheRunner() throws {
        let (installed, other) = (try app("Applications"), try app("elsewhere"))
        XCTAssertEqual(InstalledCopy.runner(plist: try plist(running: daemon(of: installed)), me: other)?.path, installed.path)
    }

    func testAnAppThatRunsItsOwnDaemonsHasNoRunner() throws {
        let installed = try app("Applications")
        let job = try plist(running: daemon(of: installed))
        XCTAssertNil(InstalledCopy.runner(plist: job, me: installed))
        let link = dir.appendingPathComponent("Link.app")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: installed)
        XCTAssertNil(InstalledCopy.runner(plist: job, me: link))
    }

    func testACopyThatIsGoneRunsNothing() throws {
        let (installed, other) = (try app("Applications"), try app("elsewhere"))
        let job = try plist(running: daemon(of: installed))
        try FileManager.default.removeItem(at: installed)
        XCTAssertNil(InstalledCopy.runner(plist: job, me: other))
    }

    func testACheckoutsDaemonAndAMissingJobNameNoApp() throws {
        let other = try app("elsewhere")
        XCTAssertNil(InstalledCopy.runner(plist: try plist(running: ["/usr/bin/true", "packages/svalld/src/bin.ts"]), me: other))
        XCTAssertNil(InstalledCopy.runner(plist: dir.appendingPathComponent("none.plist").path, me: other))
    }
}

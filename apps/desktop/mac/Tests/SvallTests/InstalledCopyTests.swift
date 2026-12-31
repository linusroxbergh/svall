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

    // by path: a file URL made from a path differs from one built by appending, though both name the app
    private func goes(_ me: URL, bare: Bool = true, job: String?, image: [URL] = [], installed: URL? = nil, rejected: [URL] = []) -> String {
        let among = { (apps: [URL], app: URL) in apps.contains { $0.path == app.path } }
        switch InstalledCopy.destination(me: me, bare: bare, plist: job, readOnly: { among(image, $0) }, installed: { _ in installed },
                                         alike: { copy, _ in !among(rejected, copy) }) {
        case .here: return "here"
        case .drag: return "drag"
        case .copy(let copy): return copy.path
        }
    }

    func testAnotherCopyOpensTheOneThatRunsTheFleetWhichThenStays() throws {
        let (installed, other) = (try app("Applications"), try app("elsewhere"))
        let job = try plist(running: daemon(of: installed))
        XCTAssertEqual(goes(other, job: job), installed.path)
        XCTAssertEqual(goes(installed, job: job), "here")
    }

    func testANamedFleetsWindowGoesToTheCopyThatRunsThatFleet() throws {
        let (installed, older) = (try app("Applications"), try app("older"))
        let named = try plist(running: daemon(of: older))
        XCTAssertEqual(goes(installed, bare: false, job: named), older.path)
        XCTAssertEqual(goes(older, bare: false, job: named), "here")
    }

    func testACopySignedByAnotherIsNotOpened() throws {
        let (installed, other) = (try app("Applications"), try app("elsewhere"))
        XCTAssertEqual(goes(other, job: try plist(running: daemon(of: installed)), rejected: [installed]), "here")
    }

    func testAJobLeftOnADiskImageNeverTakesTheInstalledCopyThere() throws {
        let (installed, image) = (try app("Applications"), try app("image"))
        let job = try plist(running: daemon(of: image))
        XCTAssertEqual(goes(installed, job: job, image: [image]), "here")
        XCTAssertEqual(goes(installed, bare: false, job: job, image: [image]), "here")
        // whichever build is newer, the image's own launch ends in Applications or at the drag, never back at the image
        XCTAssertEqual(goes(image, job: job, image: [image], installed: installed), installed.path)
        XCTAssertEqual(goes(image, job: job, image: [image]), "drag")
    }

    func testAFleetWithNoJobOpensWhereItIs() throws {
        XCTAssertEqual(goes(try app("elsewhere"), bare: false, job: nil), "here")
    }
}

import XCTest
@testable import Svall

final class BrowserManagerTests: XCTestCase {
    func testAPageOnDiskShowsWithTheStylesBesideIt() throws {
        let dir = NSTemporaryDirectory() + "svall-page-\(UUID().uuidString)"
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(atPath: dir) }
        try "body { color: rgb(1, 2, 3) }".write(toFile: dir + "/s.css", atomically: true, encoding: .utf8)
        try #"<link rel="stylesheet" href="s.css"><script>onload = () => document.title = getComputedStyle(document.body).color</script>"#
            .write(toFile: dir + "/My Page.html", atomically: true, encoding: .utf8)

        let container = NSView(frame: NSRect(x: 0, y: 0, width: 800, height: 600))
        let page = NSView(frame: container.bounds)
        container.addSubview(page)
        let browsers = BrowserManager(container: container, webView: page, storeFile: dir + "/store")
        let styled = expectation(description: "the page read the stylesheet beside it")
        var seen = false
        browsers.onState = { s in if s.title == "rgb(1, 2, 3)", !seen { seen = true; styled.fulfill() } }
        // as the page sends it: each part of the path percent-encoded
        browsers.show(tab: "t_1", rect: WebRect(x: 0, y: 0, width: 400, height: 300), url: "file://\(dir)/My%20Page.html", focus: false)
        wait(for: [styled], timeout: 10)
        browsers.closeAll()
    }
}

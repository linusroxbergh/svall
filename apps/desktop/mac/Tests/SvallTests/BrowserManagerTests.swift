import WebKit
import XCTest
@testable import Svall

final class BrowserManagerTests: XCTestCase {
    func testAPageOnDiskShowsWithTheStylesAroundIt() throws {
        // outside the temp folder, which a page may read whatever access it was given
        let dir = NSHomeDirectory() + "/Library/Caches/svall-page-\(UUID().uuidString)"
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(atPath: dir) }
        try FileManager.default.createDirectory(atPath: dir + "/sub", withIntermediateDirectories: true)
        try "body { color: rgb(1, 2, 3) }".write(toFile: dir + "/s.css", atomically: true, encoding: .utf8)
        try #"<link rel="stylesheet" href="../s.css"><script>onload = () => document.title = getComputedStyle(document.body).color</script>"#
            .write(toFile: dir + "/sub/My Page.html", atomically: true, encoding: .utf8)

        let container = NSView(frame: NSRect(x: 0, y: 0, width: 800, height: 600))
        let page = NSView(frame: container.bounds)
        container.addSubview(page)
        let browsers = BrowserManager(container: container, webView: page, storeFile: dir + "/store")
        let styled = expectation(description: "the page read the stylesheet in the folder above it")
        var seen = false
        browsers.onState = { s in if s.title == "rgb(1, 2, 3)", !seen { seen = true; styled.fulfill() } }
        // as the page sends it: each part of the path percent-encoded
        browsers.show(tab: "t_1", rect: WebRect(x: 0, y: 0, width: 400, height: 300), url: "file://\(dir)/sub/My%20Page.html", focus: false)
        wait(for: [styled], timeout: 10)
        browsers.closeAll()
    }

    func testAWebPageCannotOpenAFileAsATab() {
        let dir = NSTemporaryDirectory() + "svall-popup-\(UUID().uuidString)"
        defer { try? FileManager.default.removeItem(atPath: dir) }
        let page = NSView()
        let container = NSView()
        container.addSubview(page)
        let browsers = BrowserManager(container: container, webView: page, storeFile: dir)
        var opened: [String] = []
        browsers.onOpened = { _, _, url in opened.append(url) }
        let from = BrowserView(tab: "t_1", configuration: WKWebViewConfiguration())
        let popup = browsers.webView(from, createWebViewWith: WKWebViewConfiguration(), for: Open(URL(string: "file:///etc/hosts")!), windowFeatures: WKWindowFeatures())
        XCTAssertNil(popup)
        XCTAssertEqual(opened, [])
    }
}

// a navigation WebKit would hand the delegate, by its url alone
private final class Open: WKNavigationAction {
    private let target: URLRequest
    init(_ url: URL) { target = URLRequest(url: url) }
    override var request: URLRequest { target }
}

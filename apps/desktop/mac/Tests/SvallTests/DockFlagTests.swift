import AppKit
import XCTest
@testable import Svall

final class DockFlagTests: XCTestCase {
    func testEmptyOrMalformedFlagsRestoreTheAppIcon() {
        let base = NSImage(size: NSSize(width: 32, height: 32))
        for initials in ["", "XYZ", "?", "é"] {
            XCTAssertNil(DockFlag.icon(over: base, initials: initials, colour: "#ffac71"))
        }
        for colour in ["invalid", "#12345", "#-12345", "#ffffff00"] {
            XCTAssertNil(DockFlag.icon(over: base, initials: "WS", colour: colour))
        }
    }

    func testDrawsOnlyInTheLowerRightOverTransparentArtwork() throws {
        let base = NSImage(size: NSSize(width: 32, height: 32), flipped: false) { _ in true }
        for initials in ["W", "WS", "W2"] {
            let icon = try XCTUnwrap(DockFlag.icon(over: base, initials: initials, colour: "#ffac71"))
            let pixels = try XCTUnwrap(NSBitmapImageRep(data: XCTUnwrap(icon.tiffRepresentation)))
            XCTAssertEqual(pixels.colorAt(x: pixels.pixelsWide / 4, y: pixels.pixelsHigh / 4)?.alphaComponent, 0)
            XCTAssertEqual(pixels.colorAt(x: pixels.pixelsWide * 3 / 4, y: pixels.pixelsHigh * 3 / 4)?.alphaComponent, 1)
        }
    }
}

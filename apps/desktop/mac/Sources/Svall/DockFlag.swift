import AppKit

/// The running instance's Dock icon. Always draw over the bundled artwork so changing or removing
/// a flag leaves no trace of the previous one.
enum DockFlag {
    private static let artwork = Bundle.main.url(forResource: "Svall", withExtension: "icns").flatMap(NSImage.init(contentsOf:))

    static func apply(initials: String, colour: String) {
        NSApp.applicationIconImage = artwork.flatMap { icon(over: $0, initials: initials, colour: colour) }
    }

    static func icon(over base: NSImage, initials: String, colour: String) -> NSImage? {
        guard (1...2).contains(initials.utf8.count), initials.utf8.allSatisfy({ (65...90).contains($0) || (48...57).contains($0) }),
              colour.utf8.count == 7, colour.first == "#", colour.dropFirst().allSatisfy(\.isHexDigit),
              let rgb = Int(colour.dropFirst(), radix: 16) else { return nil }
        let red = CGFloat(rgb >> 16) / 255, green = CGFloat((rgb >> 8) & 255) / 255, blue = CGFloat(rgb & 255) / 255
        let fill = NSColor(srgbRed: red, green: green, blue: blue, alpha: 1)
        let rim = NSColor(srgbRed: 30 / 255, green: 42 / 255, blue: 56 / 255, alpha: 1)
        func linear(_ c: CGFloat) -> CGFloat { c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        let luminance = 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
        let ink = luminance > 0.205 ? NSColor(srgbRed: 16 / 255, green: 27 / 255, blue: 39 / 255, alpha: 1) : NSColor.white

        // The icon's 1024 grid has a 100 unit margin. Let the flag hang slightly over its lower right edge.
        let pair = initials.count == 2
        let width: CGFloat = pair ? 448 : 334
        let flag = NSRect(x: 971 - width, y: 62, width: width, height: 318)
        return NSImage(size: NSSize(width: 1024, height: 1024), flipped: false) { bounds in
            base.draw(in: bounds)
            let path = NSBezierPath(roundedRect: flag, xRadius: 113, yRadius: 113)
            fill.setFill()
            path.fill()
            rim.setStroke()
            path.lineWidth = 24
            path.stroke()

            let font = NSFont.systemFont(ofSize: pair ? 221 : 245, weight: .heavy)
            let text = NSAttributedString(string: initials, attributes: [.font: font, .foregroundColor: ink, .kern: -7])
            let scale = min(1, (width - 60) / text.size().width)
            NSGraphicsContext.saveGraphicsState()
            let transform = NSAffineTransform()
            transform.translateX(by: flag.midX, yBy: flag.midY)
            transform.scale(by: scale)
            transform.concat()
            text.draw(at: NSPoint(x: -text.size().width / 2, y: -font.capHeight / 2 + font.descender))
            NSGraphicsContext.restoreGraphicsState()
            return true
        }
    }
}

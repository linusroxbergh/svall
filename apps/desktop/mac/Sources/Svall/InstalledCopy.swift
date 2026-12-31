import AppKit

/// The copy dragged to Applications, which an app opened from its disk image (or from wherever macOS moved it to run it)
/// opens in its place, and the copy that runs this Mac's fleets, which any other copy opens in its place.
enum InstalledCopy {
    private static let folders = [URL(fileURLWithPath: "/Applications"), FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications")]
    private static let node = "/Contents/Helpers/node"

    /// Hands over to the copy in Applications when this app runs from a read-only volume, or asks for the drag when there is
    /// none yet, and quits either way. Hands over as well to another copy whose node the private fleet's launchd job runs the
    /// daemons on: a window from this one would show those daemons, on that copy's release, and update only itself. False
    /// when this app runs where it is.
    static func handOver() -> Bool {
        let me = Bundle.main.bundleURL
        if (try? me.resourceValues(forKeys: [.volumeIsReadOnlyKey]))?.volumeIsReadOnly == true {
            if let copy = instead(of: me) { open(copy) } else { askForDrag() }
            return true
        }
        guard let id = Bundle.main.bundleIdentifier, let copy = runner(plist: FleetDaemon.plistPath(label: id + ".svalld"), me: me),
              let theirs = Bundle(url: copy), theirs.bundleIdentifier == id, signedAlike(copy, me) else { return false }
        NSLog("svall: %@ runs the fleets, so it opens instead of %@", copy.path, me.path)
        if build(theirs) < build(.main) {
            NSAlert.tell("Another copy of Svall runs your fleets",
                         "\(copy.path) (\(version(theirs))) runs this Mac's fleets, so it opens instead. This copy is newer (\(version(.main))): update Svall there, or replace that copy with this one.")
        }
        open(copy)
        return true
    }

    /// The app whose node the launchd job at `plist` runs the daemon on, when it is still on disk and another one than `me`.
    static func runner(plist: String, me: URL) -> URL? {
        guard let program = (NSDictionary(contentsOfFile: plist)?["ProgramArguments"] as? [String])?.first, program.hasSuffix(node),
              FileManager.default.isExecutableFile(atPath: program) else { return nil }
        let app = URL(fileURLWithPath: String(program.dropLast(node.count)))
        return app.resolvingSymlinksInPath().path == me.resolvingSymlinksInPath().path ? nil : app
    }

    /// The copy to open instead of the app at `me`: one in `folders` under its name, with its bundle id, at least its build
    /// (an older install is not opened in place of the newer image), and signed as it is.
    private static func instead(of me: URL) -> URL? {
        guard let mine = Bundle(url: me) else { return nil }
        return folders.map { $0.appendingPathComponent(me.lastPathComponent) }.first { url in
            guard url.standardizedFileURL != me.standardizedFileURL, let copy = Bundle(url: url),
                  copy.bundleIdentifier == mine.bundleIdentifier, build(copy) >= build(mine) else { return false }
            return signedAlike(url, me)
        }
    }

    /// Opens `copy` and quits. The copy carries the download's quarantine, so macOS would ask again what the user just
    /// answered for this one; it is signed as this app is, so the quarantine is cleared first.
    private static func open(_ copy: URL) {
        releaseFromQuarantine(copy)
        // without it LaunchServices takes this app, running under the copy's bundle id, for the copy and opens nothing
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        NSWorkspace.shared.openApplication(at: copy, configuration: config) { _, error in
            DispatchQueue.main.async {
                if let error {
                    NSAlert.tell("Svall could not open the copy in Applications", "\(error.localizedDescription) Open Svall from your Applications folder.")
                }
                NSApp.terminate(nil)
            }
        }
    }

    private static func askForDrag() {
        NSAlert.tell("Move Svall to Applications", "Drag Svall to the Applications folder, then open it from there.")
        NSApp.terminate(nil)
    }

    /// Whether `copy` passes the designated requirement of the app at `me` (the same team and bundle id, or for an ad-hoc
    /// build the same code) with every sealed file and nested bundle intact, as `codesign --verify --deep --strict` checks.
    private static func signedAlike(_ copy: URL, _ me: URL) -> Bool {
        var mine: SecStaticCode?, theirs: SecStaticCode?, requirement: SecRequirement?
        guard SecStaticCodeCreateWithPath(me as CFURL, [], &mine) == errSecSuccess, let mine,
              SecCodeCopyDesignatedRequirement(mine, [], &requirement) == errSecSuccess, let requirement,
              SecStaticCodeCreateWithPath(copy as CFURL, [], &theirs) == errSecSuccess, let theirs else { return false }
        return SecStaticCodeCheckValidity(theirs, SecCSFlags(rawValue: kSecCSCheckNestedCode | kSecCSStrictValidate), requirement) == errSecSuccess
    }

    private static func releaseFromQuarantine(_ bundle: URL) {
        removexattr(bundle.path, "com.apple.quarantine", XATTR_NOFOLLOW)
        guard let files = FileManager.default.enumerator(at: bundle, includingPropertiesForKeys: nil) else { return }
        for case let url as URL in files { removexattr(url.path, "com.apple.quarantine", XATTR_NOFOLLOW) }
    }

    private static func build(_ bundle: Bundle) -> Int {
        Int(bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") ?? 0
    }

    private static func version(_ bundle: Bundle) -> String {
        bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
    }
}

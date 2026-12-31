import AppKit

/// The copy dragged to Applications, which an app opened from its disk image (or from wherever macOS moved it to run it)
/// opens in its place, and the copy that runs a fleet's daemon, which any other copy opens in its place for that fleet.
enum InstalledCopy {
    private static let folders = [URL(fileURLWithPath: "/Applications"), FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications")]
    private static let node = "/Contents/Helpers/node"

    enum Destination: Equatable { case here, copy(URL), drag }

    /// Opens the copy this launch belongs to and quits, or asks for the drag to Applications and quits; false when this app
    /// runs where it is.
    static func handOver() -> Bool {
        let me = Bundle.main.bundleURL
        switch destination(me: me, bare: SvallHome.bare, plist: FleetDaemon.plist, readOnly: readOnly, installed: instead(of:), alike: alike) {
        case .here: return false
        case .drag: askForDrag()
        case .copy(let copy):
            NSLog("svall: %@ opens instead of %@", copy.path, me.path)
            if !readOnly(me), let theirs = Bundle(url: copy), build(theirs) < build(.main) {
                NSAlert.tell("Another copy of Svall runs this fleet",
                             "\(copy.path) (\(version(theirs))) runs this fleet's background service, so it opens instead. This copy is newer (\(version(.main))): update Svall there, or replace that copy with this one.")
            }
            open(copy)
        }
        return true
    }

    /// Where a launch of the app at `me` goes. A launch that names no fleet, from a read-only volume, goes to the copy
    /// `installed` in Applications, or to the drag there. Any other goes to the copy whose node the launchd job at `plist`,
    /// this window's fleet's, runs the daemon on, when that is another one, `alike` and not on a read-only volume: a window
    /// from this copy would show that copy's daemon, on its release, and update only itself.
    static func destination(me: URL, bare: Bool, plist: String?, readOnly: (URL) -> Bool, installed: (URL) -> URL?, alike: (URL, URL) -> Bool) -> Destination {
        if bare, readOnly(me) { return installed(me).map(Destination.copy) ?? .drag }
        guard let plist, let copy = runner(plist: plist, me: me), !readOnly(copy), alike(copy, me) else { return .here }
        return .copy(copy)
    }

    /// The app whose node the launchd job at `plist` runs the daemon on, when it is still on disk and another one than `me`.
    static func runner(plist: String, me: URL) -> URL? {
        guard let program = (NSDictionary(contentsOfFile: plist)?["ProgramArguments"] as? [String])?.first, program.hasSuffix(node),
              FileManager.default.isExecutableFile(atPath: program) else { return nil }
        let app = URL(fileURLWithPath: String(program.dropLast(node.count)))
        return app.resolvingSymlinksInPath().path == me.resolvingSymlinksInPath().path ? nil : app
    }

    private static func readOnly(_ app: URL) -> Bool {
        (try? app.resourceValues(forKeys: [.volumeIsReadOnlyKey]))?.volumeIsReadOnly == true
    }

    private static func alike(_ copy: URL, _ me: URL) -> Bool {
        Bundle(url: copy)?.bundleIdentifier == Bundle(url: me)?.bundleIdentifier && signedAlike(copy, me)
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

    /// Opens `copy` on this launch's fleet and quits. The copy carries the download's quarantine, so macOS would ask again
    /// what the user just answered for this one; it is signed as this app is, so the quarantine is cleared first.
    private static func open(_ copy: URL) {
        releaseFromQuarantine(copy)
        let config = NSWorkspace.OpenConfiguration()
        // without it LaunchServices takes this app, running under the copy's bundle id, for the copy and opens nothing
        config.createsNewApplicationInstance = true
        config.environment = ProcessInfo.processInfo.environment.filter { $0.key == "SVALL_HOME" || $0.key == Updates.handoff }
        NSWorkspace.shared.openApplication(at: copy, configuration: config) { _, error in
            DispatchQueue.main.async {
                if let error {
                    NSAlert.tell("Svall could not open its other copy", "\(error.localizedDescription) Open Svall from \(copy.deletingLastPathComponent().path).")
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

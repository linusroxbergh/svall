import AppKit
import Sparkle

/// Sparkle's updater, in a build whose Info.plist names a feed (Svall Dev has none), run by the private fleet's window, or by
/// the fleet window it opened as it quit: every fleet's window is its own instance, and one updater per Mac is enough.
final class Updates: NSObject, SPUUpdaterDelegate, SPUStandardUserDriverDelegate {
    static let shared = Updates()
    static let handoff = "SVALL_UPDATER"
    private static let quitForUpdate = Notification.Name((Bundle.main.bundleIdentifier ?? "svall") + ".quit-for-update")
    private let me = String(ProcessInfo.processInfo.processIdentifier)
    private var controller: SPUStandardUpdaterController?
    /// The build an install the user chose is putting in place.
    private var installing: String?
    /// The version the last probe of the feed found, until the user has looked at it in Sparkle's window.
    private(set) var waiting: String? { didSet { onWaiting?(waiting) } }
    var onWaiting: ((String?) -> Void)?
    var onQuit: (() -> Void)?

    private override init() {
        super.init()
        // the other fleets' windows run from the bundle an update replaces, so they quit before it is installed.
        // anything local can post this, so the pid it names must be another running Svall's
        DistributedNotificationCenter.default().addObserver(forName: Self.quitForUpdate, object: nil, queue: .main) { [weak self, me] note in
            guard let from = note.object as? String, from != me, let pid = pid_t(from),
                  NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == Bundle.main.bundleIdentifier else { return }
            self?.onQuit?()
        }
        guard Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") != nil,
              SvallHome.isPrivate || ProcessInfo.processInfo.environment[Self.handoff] != nil else { return }
        controller = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: self, userDriverDelegate: self)
        // Sparkle's own scheduled checks are off (SUEnableAutomaticChecks): one that finds an update holds it until the user acts,
        // so a later release never replaces it. A probe ends with its answer, and runs every SUScheduledCheckInterval
        guard let updater = controller?.updater else { return }
        probe()
        RunLoop.main.add(Timer(timeInterval: updater.updateCheckInterval, repeats: true) { [weak self] _ in self?.probe() }, forMode: .common)
    }

    private func probe() {
        guard let updater = controller?.updater, !updater.sessionInProgress else { return }
        updater.checkForUpdateInformation()
    }

    func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) { waiting = item.displayVersionString }

    func updaterDidNotFindUpdate(_ updater: SPUUpdater) { waiting = nil }

    // the other fleets' windows run from the bundle the install replaces, so it waits until they have quit; past a minute (a
    // window asking about unsaved changes) it goes ahead anyway
    func updater(_ updater: SPUUpdater, shouldPostponeRelaunchForUpdate item: SUAppcastItem, untilInvokingBlock installHandler: @escaping () -> Void) -> Bool {
        guard !others.isEmpty else { return false }
        NSLog("update: waiting for %d other windows to quit", others.count)
        DistributedNotificationCenter.default().postNotificationName(Self.quitForUpdate, object: me, userInfo: nil, deliverImmediately: true)
        let deadline = Date().addingTimeInterval(60)
        let timer = Timer(timeInterval: 0.2, repeats: true) { [self] timer in
            guard others.isEmpty || Date() > deadline else { return }
            timer.invalidate()
            NSLog("update: installing with %d other windows open", others.count)
            installHandler()
        }
        RunLoop.main.add(timer, forMode: .common)
        return true
    }

    private var others: [NSRunningApplication] {
        NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "").filter { $0.processIdentifier != getpid() }
    }

    func updater(_ updater: SPUUpdater, willInstallUpdate item: SUAppcastItem) {
        // Sparkle quits this window to install, after the user chose to
        NSApplication.quietQuit = true
        installing = item.versionString
    }

    // Sparkle's agent relaunches once the one window it picked when the installer started has quit, which can be another
    // fleet's: then it installs and relaunches while this window is still up, and nothing opens. So this window opens it too
    func updaterWillRelaunchApplication(_ updater: SPUUpdater) {
        guard let installing else { return }
        do { try Self.openAfterQuit(pid: getpid(), app: Bundle.main.bundlePath, version: installing) } catch { NSLog("update: no reopen after the quit: %@", "\(error)") }
    }

    /// Opens `app` once `pid` is gone and the bundle there is build `version`, or after `wait` seconds without it; an open
    /// of an app that is already running brings it forward.
    @discardableResult
    static func openAfterQuit(pid: pid_t, app: String, version: String, wait: Int = 120, open: [String] = ["/usr/bin/open"]) throws -> Process {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = ["-c", """
            pid=$1 app=$2 v=$3 n=$(($4 * 5)); shift 4
            while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
            while [ "$n" -gt 0 ] && [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$app/Contents/Info.plist" 2>/dev/null)" != "$v" ]; do sleep 0.2; n=$((n - 1)); done
            exec "$@" "$app"
            """, "sh", String(pid), app, version, String(wait)] + open
        try p.run()
        return p
    }

    var running: Bool { controller != nil }

    var menuItem: NSMenuItem? {
        guard let controller else { return nil }
        let item = NSMenuItem(title: "Check for Updates…", action: #selector(SPUStandardUpdaterController.checkForUpdates(_:)), keyEquivalent: "")
        item.target = controller
        return item
    }

    /// Checks the feed again and brings up Sparkle's window for the newest version.
    func install() { controller?.checkForUpdates(nil) }

    func standardUserDriverDidReceiveUserAttention(forUpdate update: SUAppcastItem) { waiting = nil }

    /// The notes hold a heading per release, newest first; the dialog shows the releases above the installed version.
    func standardUserDriverWillShowReleaseNotesText(_ notes: NSAttributedString, forUpdate update: SUAppcastItem, withBundleDisplayVersion installed: String, bundleVersion: String) -> NSAttributedString? {
        let text = notes.string as NSString
        var end = 0
        text.enumerateSubstrings(in: NSRange(location: 0, length: text.length), options: .byLines) { line, range, _, stop in
            guard let line, line.range(of: #"^\d+(\.\d+)+$"#, options: .regularExpression) != nil,
                  SUStandardVersionComparator.default.compareVersion(installed, toVersion: line) != .orderedAscending else { return }
            end = range.location
            stop.pointee = true
        }
        // a heading starts its own line, after the newline that ends the release above it
        return end > 0 ? notes.attributedSubstring(from: NSRange(location: 0, length: end - 1)) : nil
    }
}

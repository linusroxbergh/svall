import AppKit
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate {
    private var window: NSWindow!
    private var webView: DropWebView!
    private var router: ShellRouter?
    private var assets: WebAssets?
    private var pageCrashedAt: Date?
    // a second Uninstall… while the first run quits the other windows would race it
    private var uninstalling = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        // opened in the disk image's window, Svall runs the copy dragged to Applications, never itself, and a fleet's window
        // runs from the copy that runs its daemon
        if InstalledCopy.handOver() { return }
        guard SvallHome.claim() else { NSApp.terminate(nil); return }
        let runtime: GhosttyRuntime
        do { runtime = try GhosttyRuntime() } catch {
            NSAlert.tell("The terminal could not start", "Ghostty failed to set up (\(error)), so Svall cannot open.")
            NSApp.terminate(nil)
            return
        }
        for e in runtime.configErrors { NSLog("ghostty config: %@", e) }
        let web = Bundle.main.resourceURL?.appendingPathComponent("web")
        let bundled = web.map { FileManager.default.fileExists(atPath: $0.path) } ?? false
        // the page asks for the daemon once its script runs; asking now has it listening sooner. A window with no page never asks
        if Self.devURL != nil || bundled { FleetDaemon.start() }

        // a fleet has one window, so View carries none of AppKit's tab items
        NSWindow.allowsAutomaticWindowTabbing = false
        let menu = AppMenu()
        let quitItem = buildMenu(menu)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
                          styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        window.delegate = self
        // below this the board, the map and the side panels no longer fit beside each other
        window.contentMinSize = NSSize(width: 900, height: 560)
        window.title = SvallHome.displayName
        // the titlebar carries the page's own panel colour, tokens.css --sea-0, instead of the system chrome
        window.titlebarAppearsTransparent = true
        window.backgroundColor = NSColor(srgbRed: 0x1E / 255, green: 0x2A / 255, blue: 0x38 / 255, alpha: 1)
        window.appearance = NSAppearance(named: .darkAqua)
        window.center()
        window.setFrameAutosaveName(SvallHome.frameAutosaveName)
        let content = window.contentView!

        let config = WKWebViewConfiguration()
        let bridge = Bridge()
        config.userContentController.add(bridge, name: Bridge.handlerName)
        // every fleet's window shares one localStorage, so the page keys its settings by the fleet's home
        if let home = try? JSONEncoder().encode((SvallHome.path as NSString).standardizingPath), let json = String(data: home, encoding: .utf8) {
            config.userContentController.addUserScript(WKUserScript(source: "window.__svallHome = \(json);", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        config.userContentController.addUserScript(WKUserScript(source: "window.__svallVariant = \(AppRuntime.cli == nil ? "\"dev\"" : "\"release\"");", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        // A renamed fleet should have the right Dock flag even while the daemon is offline.
        if let name = SvallHome.fleetName, let json = try? JSONEncoder().encode(name) {
            config.userContentController.addUserScript(WKUserScript(source: "window.__svallFleetName = \(String(decoding: json, as: UTF8.self));", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        // a launch that named no fleet offers the others
        if SvallHome.bare {
            config.userContentController.addUserScript(WKUserScript(source: "window.__svallBare = true;", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        if bundled, let dir = web {
            let assets = WebAssets(root: dir)
            self.assets = assets
            config.setURLSchemeHandler(assets, forURLScheme: WebAssets.scheme)
        }
        // a hidden page, minimised or behind a sleeping display, is slowed rather than suspended, so it still follows the fleet
        config.preferences.inactiveSchedulingPolicy = .throttle
#if DEBUG
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
#endif
        webView = DropWebView(frame: content.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        content.addSubview(webView)

        router = ShellRouter(runtime: runtime, bridge: bridge, container: content, webView: webView, quitItem: quitItem, menu: menu)

        var missingBundle = false
        if let url = Self.devURL {
            webView.load(URLRequest(url: url))
        } else if assets != nil {
            webView.load(URLRequest(url: AppRuntime.needsSetup ? URL(string: WebAssets.start.absoluteString + "?setup=1")! : WebAssets.start))
        } else {
            NSLog("no web bundle in %@ and no SVALL_DEV_URL", Bundle.main.resourceURL?.path ?? "")
            missingBundle = true
        }

        window.makeKeyAndOrderFront(nil)
        NSApp.activate()

        // a set-up app brings its hooks and plists up to date with this build, and restarts older daemons, without asking.
        // one window per Mac does it: every fleet's window is its own instance, and two refreshes would race on launchd
        if SvallHome.isPrivate, !AppRuntime.needsSetup, AppRuntime.cli != nil {
            AppRuntime.run(["setup", "--if-needed", "--json", "--login-shell"]) { ok, text in if !ok { NSLog("setup refresh: %@", text) } }
        }

        // last, as the alert holds up whatever comes after it until it is answered
        if missingBundle {
            NSAlert.tell("The web bundle is missing", "This build has no web/ folder in its Resources. Run pnpm desktop:install to add it.")
        }
    }

#if DEBUG
    private static let devURL = ProcessInfo.processInfo.environment["SVALL_DEV_URL"].flatMap { URL(string: $0) }
#else
    private static let devURL: URL? = nil
#endif

    // the page holds the daemon token and opens terminals, so it may only be the app's bundle or the dev server
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        let own = url?.scheme == WebAssets.scheme && url?.host == WebAssets.start.host
        let dev = Self.devURL.map { url?.scheme == $0.scheme && url?.host == $0.host && url?.port == $0.port } ?? false
        if !own && !dev { NSLog("blocked navigation to %@", ExternalURL.redacted(url)) }
        decisionHandler(own || dev ? .allow : .cancel)
    }

    // the webview reloads on a dev-server restart; surfaces belong to the old page
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        router?.reset()
    }

    // a page whose process died, to memory pressure, a crash or a WebKit update, is loaded again
    // rather than leaving the terminals floating over a blank window; one that dies again soon after asks first
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        NSLog("the page's web process ended")
        router?.reset()
        if let last = pageCrashedAt, Date().timeIntervalSince(last) < 30 {
            let alert = NSAlert()
            alert.messageText = "The page keeps crashing"
            alert.informativeText = "Its web process stopped again within 30 seconds of the last reload."
            alert.addButton(withTitle: "Reload")
            alert.addButton(withTitle: "Quit")
            NSApp.activate()
            if alert.runModal() != .alertFirstButtonReturn { router?.quit(quietly: true); return }
        }
        pageCrashedAt = Date()
        webView.reload()
    }

    // Edit menu key equivalents are what make copy/paste work in the webview's text fields.
    // Quit carries the chord the page quits with, which the router keeps current.
    private func buildMenu(_ commands: AppMenu) -> NSMenuItem {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About Svall", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        if let item = Updates.shared.menuItem { appMenu.addItem(item) }
        appMenu.addItem(.separator())
        appMenu.addItem(commands.command("Settings…", "toggleSettings"))
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide Svall", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let others = appMenu.addItem(withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        others.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        if AppRuntime.cli != nil {
            let uninstall = appMenu.addItem(withTitle: "Uninstall Svall…", action: #selector(uninstall(_:)), keyEquivalent: "")
            uninstall.target = self
        }
        let quit = appMenu.addItem(withTitle: "Quit Svall", action: #selector(quit(_:)), keyEquivalent: "")
        quit.target = self
        appItem.submenu = appMenu

        main.addItem(commands.fileItem)

        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        main.addItem(commands.viewItem)
        main.addItem(commands.goItem)

        // no ⌘M: the page toggles map and board with it
        let windowItem = NSMenuItem(); main.addItem(windowItem)
        let windows = NSMenu(title: "Window")
        windows.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "")
        windows.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windows.addItem(.separator())
        windows.addItem(withTitle: "Bring All to Front", action: #selector(NSApplication.arrangeInFront(_:)), keyEquivalent: "")
        windowItem.submenu = windows
        NSApp.windowsMenu = windows
        main.addItem(commands.helpItem)

        NSApp.mainMenu = main
        return quit
    }

    @objc private func uninstall(_ sender: Any?) {
        guard !uninstalling else { return }
        let alert = NSAlert()
        alert.messageText = "Uninstall Svall?"
        alert.informativeText = "This stops every fleet (running agents end), removes Svall's hooks from Claude Code and Codex and its OpenCode plugin, its background service and the svall command, then moves Svall to the Trash."
        let purge = NSButton(checkboxWithTitle: "Also delete fleet data (~/.svall…), with the copies of your own agent files in mirror-backup", target: nil, action: nil)
        alert.accessoryView = purge
        alert.addButton(withTitle: "Uninstall")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        let forget = purge.state == .on
        uninstalling = true
        AppRuntime.run(["uninstall", "--json", "--from-app", "--login-shell"] + (forget ? ["--purge"] : [])) { [self] ok, text in
            guard ok else {
                uninstalling = false
                NSAlert.tell("Uninstall stopped", text)
                return
            }
            NSWorkspace.shared.recycle([Bundle.main.bundleURL]) { _, error in
                DispatchQueue.main.async {
                    if let error {
                        NSAlert.tell("Svall could not move itself to the Trash", "Everything else is uninstalled. Drag Svall to the Trash yourself. (\(error.localizedDescription))")
                    }
                    if forget { Self.forgetAfterQuit(text) }
                    self.router?.quit(quietly: true)
                }
            }
        }
    }

    /// Deletes the Library data the uninstall's report names once this process is gone, as a running app would write it back.
    /// The defaults go through `defaults`, as cfprefsd keeps them in memory.
    private static func forgetAfterQuit(_ report: String) {
        guard let id = Bundle.main.bundleIdentifier else { return }
        let library = (try? JSONSerialization.jsonObject(with: Data(report.utf8)) as? [String: Any])?["library"] as? [String]
        if library == nil { NSLog("uninstall: its report names no Library data to delete") }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = ["-c", "pid=$1 id=$2; shift 2; while kill -0 \"$pid\" 2>/dev/null; do sleep 0.2; done; defaults delete \"$id\"; rm -rf \"$@\"",
                       "sh", String(ProcessInfo.processInfo.processIdentifier), id] + (library ?? [])
        try? p.run()
    }

    @objc private func quit(_ sender: Any?) {
        if let router { router.quit() } else { NSApp.terminate(nil) }
    }

    // the one window is the app: closing it quits, through the same question as ⌘Q, so Cancel keeps it open
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        quit(sender)
        return false
    }

    // the page saves what it can and names what a quit would drop, and a quit the user started waits on a yes;
    // a logout or shutdown names its reason, and an install or uninstall marks its quit in the home
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let system = NSAppleEventManager.shared().currentAppleEvent?.attributeDescriptor(forKeyword: AEKeyword(kAEQuitReason)) != nil
        let scripted = SvallHome.takeQuietQuit()
        let confirm = !NSApplication.quietQuit && !system && !scripted
        NSApplication.quietQuit = false
        guard let router else { return .terminateNow }
        return router.askToQuit(confirm: confirm) { NSApp.reply(toApplicationShouldTerminate: $0) }
    }

    func applicationWillTerminate(_ notification: Notification) {
        router?.closeAll()
        SvallHome.release()
    }
}

extension NSAlert {
    /// A message with only an OK button, in front of every other app.
    static func tell(_ message: String, _ detail: String) {
        let alert = NSAlert()
        alert.messageText = message
        alert.informativeText = detail
        NSApp.activate()
        alert.runModal()
    }
}

extension NSApplication {
    // the app's own quits (an update, an uninstall, the picker handing over) skip the question the user's get
    static var quietQuit = false
}

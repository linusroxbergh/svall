import Foundation

struct LineBuffer {
    private var data = Data()

    mutating func take(_ chunk: Data) -> [String] {
        data.append(chunk)
        var lines: [String] = []
        while let end = data.firstIndex(of: 0x0A) {
            lines.append(String(decoding: data[data.startIndex..<end], as: UTF8.self))
            data.removeSubrange(data.startIndex...end)
        }
        return lines
    }

    /// The child is gone: bytes after the last newline are a line too.
    mutating func end() -> [String] {
        defer { data.removeAll() }
        return data.isEmpty ? [] : [String(decoding: data, as: UTF8.self)]
    }
}

struct StderrTail {
    private var buffer = LineBuffer()
    private let limit: Int
    private(set) var lines: [String] = []

    init(limit: Int = 5) { self.limit = limit }

    mutating func take(_ chunk: Data) { keep(buffer.take(chunk)) }
    mutating func end() { keep(buffer.end()) }

    private mutating func keep(_ new: [String]) {
        let said = new.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        lines = Array((lines + said).suffix(limit))
    }
}

enum BundledSvall {
    /// A shipped app carries the release in its bundle; a dev build has none, and `SVALL_HELPER` points it at a checkout.
    static func locate(environment: [String: String] = ProcessInfo.processInfo.environment,
                       resourcePath: String? = Bundle.main.resourcePath) -> String? {
        [resourcePath.map { $0 + "/release/bin/svall" }, environment["SVALL_HELPER"]]
            .compactMap { $0 }
            .first { FileManager.default.isExecutableFile(atPath: $0) }
    }
}

/// The host operations the page may ask the shell to run, and nothing else.
enum HostOp: String, Decodable {
    case add, doctor, upgrade, rollback, remove, home, homeRetry = "home-retry", homeAbort = "home-abort", homeCrew = "home-crew", join
}

struct HostArgs: Decodable, Equatable {
    let name: String
    var ssh: String?
    var forget: Bool?
    var asHome: Bool?
    // a person's choice that what mission control's robots run is interrupted, for a home move or bringing them back
    var interrupt: Bool?
    // what a join leaves the fleet of its home: `none`, or cores and MiB as `11,95232M`, either part empty for no limit on it
    var limits: String?
}

extension String {
    /// Whether the whole value is what an anchored pattern allows.
    func allowed(by pattern: String) -> Bool { range(of: pattern, options: .regularExpression) != nil }
}

/// A machine's registry name: the only name `svall host` takes for one.
let machineNamePattern = "^[a-z][a-z0-9-]{0,31}$"

/// A machine's id, as the protocol holds one: `svall host` resolves it as it does a name, which a registry may hold differently.
let machineIdPattern = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"

/// An ssh destination the app hands to ssh: never one that reads as a flag.
let sshDestinationPattern = "^[A-Za-z0-9][A-Za-z0-9._@:\\[\\]-]*$"

/// A join's `--limits`, or `none` for `--no-limits`.
let limitsPattern = "^(none|[1-9][0-9]{0,3},([1-9][0-9]{2,7}M)?|,[1-9][0-9]{2,7}M)$"

/// The argv of `svall host <op> … --json`, or of what `svall fleet` does to the fleet as a whole. The page never passes argv: it names an operation and its
/// arguments, and every one of them is held to the flag it belongs to before it becomes a word here.
enum HostCommand {
    static func arguments(op: HostOp, args: HostArgs) -> [String]? {
        guard args.limits == nil || op == .join else { return nil }
        switch op {
        case .home:
            guard args.ssh == nil, args.forget == nil, args.asHome == nil, args.name.allowed(by: machineNamePattern) else { return nil }
            return ["--json", "fleet", "home", "set", args.name] + (args.interrupt == true ? ["--interrupt-after", "0"] : [])
        case .homeCrew:
            guard args.name.isEmpty, args.ssh == nil, args.forget == nil, args.asHome == nil else { return nil }
            return ["--json", "fleet", "home", "crew-back"] + (args.interrupt == true ? ["--interrupt-after", "0"] : [])
        case .homeRetry, .homeAbort:
            guard args.name.isEmpty, args.ssh == nil, args.forget == nil, args.asHome == nil, args.interrupt == nil else { return nil }
            return ["--json", "fleet", "home", op == .homeRetry ? "retry" : "abort"]
        case .join:
            guard args.name.isEmpty, args.forget == nil, args.asHome == nil, args.interrupt == nil, let ssh = args.ssh, ssh.allowed(by: sshDestinationPattern) else { return nil }
            guard let limits = args.limits else { return ["--json", "fleet", "join", ssh] }
            guard limits.allowed(by: limitsPattern) else { return nil }
            return ["--json", "fleet", "join", ssh] + (limits == "none" ? ["--no-limits"] : ["--limits", limits])
        default: break
        }
        guard args.interrupt == nil else { return nil }
        guard args.name.allowed(by: machineNamePattern) || args.name.allowed(by: machineIdPattern) else { return nil }
        // a rollback is the upgrade command's
        var argv = ["host", op == .rollback ? "upgrade" : op.rawValue, args.name]
        switch op {
        case .add:
            guard let ssh = args.ssh, args.forget == nil,
                  ssh.allowed(by: sshDestinationPattern) else { return nil }
            argv += ["--ssh", ssh]
            if args.asHome == true { argv.append("--as-home") }
        case .remove:
            guard args.ssh == nil, args.asHome == nil else { return nil }
            if args.forget == true { argv.append("--forget") }
        case .doctor, .upgrade:
            guard args.ssh == nil, args.forget == nil, args.asHome == nil else { return nil }
            // a check prints its steps as it goes, as the others do, ahead of the report it ends with
            if op == .doctor { argv.append("--steps") }
        case .rollback:
            guard args.ssh == nil, args.forget == nil, args.asHome == nil else { return nil }
            argv.append("--rollback")
        case .home, .homeRetry, .homeAbort, .homeCrew, .join:
            return nil
        }
        return argv + ["--json"]
    }
}

/// One run of the bundled `svall host …`, killed when the page cancels or the window goes.
final class HostProcess {
    /// A setup row's consent checkbox: the item's fields, whether they are ticked, and what ticking copies; a key row's
    /// name and the fields ticked so far, none where the item travels whole.
    struct Tick: Decodable, Equatable {
        let item: String
        let fields: [String]
        let on: Bool
        let preview: [String]
        var name: String? = nil
        var ticked: [String]? = nil
    }

    /// What will not work on the machine yet, by name.
    struct Gap: Decodable, Equatable {
        let name: String
        let what: String
    }

    /// A machine's size and the limits a connect offers its fleet, while none is set.
    struct Offer: Decodable, Equatable {
        struct Size: Decodable, Equatable { let cores: Int; let memoryMb: Int }
        struct Limits: Decodable, Equatable { var cpus: Int? = nil; var memoryMb: Int? = nil }
        let size: Size
        let suggested: Limits
    }

    struct Step: Decodable, Equatable {
        let step: String, status: String
        let detail: String?, action: String?
        // a next command toward `action`'s fix, for the user to run on the machine; more steps may remain
        var run: String? = nil
        // what a window says in place of `action`, where a button stands for the command
        var say: String? = nil
        // the port a login on the machine is forwarded through, and the consent a row asks for
        var forward: Int? = nil
        var tick: Tick? = nil
        var gap: Gap? = nil
        // that this Mac has the variable the row is about, to copy from
        var here: Bool? = nil
        // what a tool said, word for word
        var raw: String? = nil
        var offer: Offer? = nil
    }

    /// The result a run that went its whole way ends with, which the page has no row for.
    private struct Ended: Decodable { let result: String }

    private let child: LineChild
    // a failed row says why the run ended, as does a warned one with something to do, which its exit code may be for, or its result; a note does not
    private var saidWhy = false

    var onStep: (Step) -> Void = { _ in }
    var onExit: (Int32) -> Void = { _ in }

    init(executable: String, arguments: [String]) {
        child = LineChild(executable: executable, arguments: arguments)
    }

    var isRunning: Bool { child.isRunning }

    func start() throws {
        child.onLine = { [weak self] line in self?.take(line) }
        child.onExit = { [weak self] status, said in self?.finish(status, said: said) }
        try child.start()
    }

    /// The page gave up on this run; the child holds an ssh master, so it is not left behind. `wait` returns once it is gone.
    func cancel(wait: Bool = true) {
        if wait { child.stop() } else { child.stopSoon() }
    }

    /// A line that is no step, as the result or report a run ends with, is not the page's.
    private func take(_ line: String) {
        let data = Data(line.utf8)
        if let step = try? JSONDecoder().decode(Step.self, from: data) { send(step) }
        else if (try? JSONDecoder().decode(Ended.self, from: data)) != nil { saidWhy = true }
    }

    private func send(_ step: Step) {
        if step.status == "fail" || (step.status == "warn" && (step.run != nil || step.action != nil)) { saidWhy = true }
        onStep(step)
    }

    /// The end of the run, after its last line: a run that failed with nothing to show for it leaves the user what the
    /// command itself said, behind a sentence of its own.
    private func finish(_ status: Int32, said: [String]) {
        if status != 0, !saidWhy, !said.isEmpty {
            onStep(Step(step: "svall", status: "fail", detail: "svall stopped without saying why", action: nil, raw: said.joined(separator: "\n")))
        }
        onExit(status)
    }
}

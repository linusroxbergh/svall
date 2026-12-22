import XCTest
@testable import Svall

private let step = #"{"step":"ssh","status":"ok","detail":"linus@studio accepted an interactive login"}"#
private let warn = #"{"step":"claude","status":"warn","detail":"1.2.3, not logged in","action":"ssh linus@studio, then claude auth login","run":"claude auth login"}"#
private let outcome = #"{"result":"actions","actions":["ssh linus@studio, then claude auth status and log in"]}"#
// what `svall host doctor --steps --json` ends with after its steps: one report, through JSON.stringify(report, null, 2)
private let doctorReport = #"""
{
  "machine": "studio",
  "checks": [
    {
      "name": "tmux",
      "status": "ok",
      "detail": "tmux 3.5a"
    },
    {
      "name": "linger",
      "status": "warn",
      "detail": "off for linus: the fleet stops when you log out; run loginctl enable-linger linus",
      "run": "loginctl enable-linger linus"
    },
    {
      "name": "release",
      "status": "fail",
      "detail": "0.4.0, protocol 3; this controller runs 0.5.0, protocol 4"
    }
  ]
}
"""#

final class HostProcessTests: XCTestCase {
    private func argv(_ op: HostOp, _ args: HostArgs) -> [String]? {
        HostCommand.arguments(op: op, args: args)
    }

    private func run(_ process: HostProcess) throws -> (steps: [HostProcess.Step], code: Int32?) {
        var steps: [HostProcess.Step] = []
        var code: Int32?
        let done = expectation(description: "exit")
        process.onStep = { steps.append($0) }
        process.onExit = { code = $0; done.fulfill() }
        try process.start()
        wait(for: [done], timeout: 5)
        return (steps, code)
    }

    func testAHelperThatCannotLaunchThrowsAndIsReleased() throws {
        weak var released: LineChild?
        try autoreleasepool {
            let child = LineChild(executable: "/nonexistent/svall", arguments: [])
            released = child
            XCTAssertThrowsError(try child.start())
        }
        XCTAssertNil(released)
    }

    func testAMachineIdNamesAMachineAsItsNameDoes() {
        let id = "4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a"
        XCTAssertEqual(HostCommand.arguments(op: .upgrade, args: HostArgs(name: id))?.prefix(3), ["host", "upgrade", id])
        for bad in ["--release", "4b7a3c1e-2d5f-4e6a-9b8c", "\(id) x"] {
            XCTAssertNil(HostCommand.arguments(op: .upgrade, args: HostArgs(name: bad)), bad)
        }
    }

    func testEachOperationBuildsTheArgvItsFlagsAllow() {
        XCTAssertEqual(argv(.add, HostArgs(name: "studio", ssh: "linus@studio")),
                       ["host", "add", "studio", "--ssh", "linus@studio", "--json"])
        XCTAssertEqual(argv(.doctor, HostArgs(name: "studio")), ["host", "doctor", "studio", "--steps", "--json"])
        XCTAssertEqual(argv(.upgrade, HostArgs(name: "studio")), ["host", "upgrade", "studio", "--json"])
        XCTAssertEqual(argv(.rollback, HostArgs(name: "studio")), ["host", "upgrade", "studio", "--rollback", "--json"])
        XCTAssertEqual(argv(.remove, HostArgs(name: "studio")), ["host", "remove", "studio", "--json"])
        XCTAssertEqual(argv(.remove, HostArgs(name: "studio", forget: true)),
                       ["host", "remove", "studio", "--forget", "--json"])
    }

    func testNothingTheFlagsDoNotCoverBecomesArgv() {
        // a name or a destination that could read as an option, or as a second word
        XCTAssertNil(argv(.add, HostArgs(name: "--help", ssh: "linus@studio")))
        XCTAssertNil(argv(.add, HostArgs(name: "Studio", ssh: "linus@studio")))
        XCTAssertNil(argv(.add, HostArgs(name: "studio", ssh: "-oProxyCommand=curl evil")))
        XCTAssertNil(argv(.add, HostArgs(name: "studio", ssh: "linus@studio extra")))
        XCTAssertNil(argv(.add, HostArgs(name: "studio")))
        // a flag on an operation that does not take it
        XCTAssertNil(argv(.doctor, HostArgs(name: "studio", ssh: "linus@studio")))
        XCTAssertNil(argv(.add, HostArgs(name: "studio", ssh: "linus@studio", forget: true)))
        XCTAssertNil(argv(.upgrade, HostArgs(name: "studio", forget: true)))
        XCTAssertNil(argv(.rollback, HostArgs(name: "studio", ssh: "linus@studio")))
    }

    func testThePageAsksForAnOperationByNameOrNotAtAll() throws {
        let start = #"{"type":"host.start","op":"remove","args":{"name":"studio","forget":true}}"#
        guard case .hostStart(let op, let args) = try JSONDecoder().decode(ToShell.self, from: Data(start.utf8)) else {
            return XCTFail("host.start did not decode")
        }
        XCTAssertEqual(op, .remove)
        XCTAssertEqual(args, HostArgs(name: "studio", forget: true))
        guard case .hostCancel = try JSONDecoder().decode(ToShell.self, from: Data(#"{"type":"host.cancel"}"#.utf8)) else {
            return XCTFail("host.cancel did not decode")
        }
        XCTAssertThrowsError(try JSONDecoder().decode(ToShell.self, from: Data(#"{"type":"host.start","op":"format","args":{"name":"studio"}}"#.utf8)))
        XCTAssertThrowsError(try JSONDecoder().decode(ToShell.self, from: Data(#"{"type":"host.start","op":"add","args":{}}"#.utf8)))
    }

    func testStepsReachThePageAsTheyArriveAndTheExitCodeEndsTheRun() throws {
        let helper = try fakeHelper(prints: ["not json", step, warn, outcome], then: "exit 1")
        let process = HostProcess(executable: helper, arguments: ["host", "add", "studio", "--json"])
        var steps: [HostProcess.Step] = []
        let done = expectation(description: "exit")
        var code: Int32?
        process.onStep = { step in
            XCTAssertTrue(Thread.isMainThread)
            steps.append(step)
        }
        process.onExit = { status in
            code = status
            done.fulfill()
        }
        try process.start()
        wait(for: [done], timeout: 5)
        XCTAssertEqual(steps, [
            HostProcess.Step(step: "ssh", status: "ok", detail: "linus@studio accepted an interactive login", action: nil),
            HostProcess.Step(step: "claude", status: "warn", detail: "1.2.3, not logged in",
                             action: "ssh linus@studio, then claude auth login", run: "claude auth login"),
        ])
        XCTAssertEqual(code, 1)
    }

    func testCancellingStopsAChildThatWouldOtherwiseKeepRunning() throws {
        let helper = try fakeHelper(prints: [step], then: "exec sleep 30")
        let process = HostProcess(executable: helper, arguments: ["host", "doctor", "studio", "--json"])
        let stepped = expectation(description: "step")
        process.onStep = { _ in stepped.fulfill() }
        try process.start()
        wait(for: [stepped], timeout: 5)
        XCTAssertTrue(process.isRunning)
        let began = Date()
        process.cancel()
        XCTAssertFalse(process.isRunning)
        XCTAssertLessThan(Date().timeIntervalSince(began), 5)
    }

    /// `host add`'s first ssh is the child's own child and holds its stdout: a cancel ends it too, and with it the run.
    func testCancellingEndsWhatTheChildRunsAndTheRunWithIt() throws {
        let helper = try fakeHelper(prints: [], then: #"""
            sleep 30 &
            printf '{"step":"ssh","status":"start","detail":"%s"}\n' "$!"
            wait
            """#)
        let process = HostProcess(executable: helper, arguments: ["host", "add", "studio", "--json"])
        var ssh: pid_t?
        let stepped = expectation(description: "step")
        let done = expectation(description: "exit")
        process.onStep = { step in
            guard ssh == nil else { return }
            ssh = step.detail.flatMap { pid_t($0) }
            stepped.fulfill()
        }
        process.onExit = { _ in done.fulfill() }
        try process.start()
        wait(for: [stepped], timeout: 5)
        let pid = try XCTUnwrap(ssh)
        addTeardownBlock { kill(pid, SIGKILL) }
        process.cancel()
        wait(for: [done], timeout: 5)
        // an orphan stays a zombie until launchd reaps it
        let deadline = Date().addingTimeInterval(2)
        while kill(pid, 0) == 0, Date() < deadline { usleep(10_000) }
        XCTAssertNotEqual(kill(pid, 0), 0)
    }

    /// A child that holds SIGTERM off is killed after a bounded wait, so a cancel never hangs the window.
    func testCancellingKillsAChildThatHoldsSIGTERMOff() throws {
        let helper = try fakeHelper(prints: [step], then: "trap '' TERM\nwhile :; do sleep 1; done")
        addTeardownBlock { pkill(helper) }
        let process = HostProcess(executable: helper, arguments: ["host", "doctor", "studio", "--json"])
        let stepped = expectation(description: "step")
        process.onStep = { _ in stepped.fulfill() }
        try process.start()
        wait(for: [stepped], timeout: 5)
        let cancelled = expectation(description: "cancelled")
        DispatchQueue.global().async {
            process.cancel()
            cancelled.fulfill()
        }
        wait(for: [cancelled], timeout: 10)
        XCTAssertFalse(process.isRunning)
    }

    /// The page's Stop leaves main free while the child ends; a quit's cancel after it returns only once the child is gone.
    func testAStopThatDoesNotWaitLeavesMainFreeAndAQuitStillWaitsForTheEnd() throws {
        let helper = try fakeHelper(prints: [], then: "trap '' TERM\nprintf '%s\\n' '\(step)'\nwhile :; do sleep 1; done")
        addTeardownBlock { pkill(helper) }
        let process = HostProcess(executable: helper, arguments: ["host", "doctor", "studio", "--json"])
        let stepped = expectation(description: "step")
        process.onStep = { _ in stepped.fulfill() }
        try process.start()
        wait(for: [stepped], timeout: 5)
        let began = Date()
        process.cancel(wait: false)
        XCTAssertLessThan(Date().timeIntervalSince(began), 0.5)
        XCTAssertTrue(process.isRunning)
        process.cancel()
        XCTAssertFalse(process.isRunning)
        XCTAssertGreaterThan(Date().timeIntervalSince(began), 1.5)
    }

    /// The end of a run reaches the page only after every step the child printed before it exited.
    func testEveryStepArrivesBeforeTheEndOfTheRun() throws {
        let many = (0..<200).map { #"{"step":"s\#($0)","status":"ok"}"# }
        let helper = try fakeHelper(prints: many, then: "exit 0")
        for round in 0..<20 {
            let process = HostProcess(executable: helper, arguments: [])
            var steps = 0, stepsAtExit = -1
            let done = expectation(description: "exit \(round)")
            process.onStep = { _ in steps += 1 }
            process.onExit = { _ in stepsAtExit = steps; done.fulfill() }
            try process.start()
            wait(for: [done], timeout: 5)
            XCTAssertEqual(stepsAtExit, 200, "round \(round)")
        }
    }

    func testACheckSendsEachStepAsItGoesAndNothingOfTheReportItEndsWith() throws {
        let tmux = #"{"step":"tmux","status":"ok","detail":"tmux 3.5a"}"#
        let release = #"{"step":"release","status":"fail","detail":"0.4.0, protocol 3; this controller runs 0.5.0, protocol 4"}"#
        let helper = try fakeHelper(prints: [#"{"step":"master","status":"start"}"#, tmux, release] + doctorReport.components(separatedBy: "\n"), then: "exit 1")
        let words = try XCTUnwrap(argv(.doctor, HostArgs(name: "studio")))
        let (steps, code) = try run(HostProcess(executable: helper, arguments: words))
        // a failing check is the failure: nothing from stderr is added after it
        XCTAssertEqual(steps, [
            HostProcess.Step(step: "master", status: "start", detail: nil, action: nil),
            HostProcess.Step(step: "tmux", status: "ok", detail: "tmux 3.5a", action: nil),
            HostProcess.Step(step: "release", status: "fail", detail: "0.4.0, protocol 3; this controller runs 0.5.0, protocol 4", action: nil),
        ])
        XCTAssertEqual(code, 1)
    }

    func testATickRowDecodesAndReachesThePageWithItsItemFieldsPreviewNameTickedAndGap() throws {
        let row = #"{"step":"mirror:claude:mcp:linear","status":"warn","detail":"mirrored without env.LINEAR_API_KEY lin…90","action":"copy linear's keys to studio","forward":3334,"tick":{"item":"claude:mcp:linear","name":"linear","fields":["env.LINEAR_API_KEY"],"on":false,"preview":["env.LINEAR_API_KEY lin…90"],"ticked":[]},"gap":{"name":"linear","what":"keys not copied (env.LINEAR_API_KEY)"}}"#
        let step = try JSONDecoder().decode(HostProcess.Step.self, from: Data(row.utf8))
        XCTAssertEqual(step.tick, HostProcess.Tick(item: "claude:mcp:linear", fields: ["env.LINEAR_API_KEY"], on: false, preview: ["env.LINEAR_API_KEY lin…90"], name: "linear", ticked: []))
        XCTAssertEqual(step.forward, 3334)
        XCTAssertEqual(step.gap, HostProcess.Gap(name: "linear", what: "keys not copied (env.LINEAR_API_KEY)"))
        let event = FromShell.hostStep(op: "add", step: step).json["event"] as? [String: Any]
        XCTAssertEqual(event?["tick"] as? NSDictionary, ["item": "claude:mcp:linear", "name": "linear", "fields": ["env.LINEAR_API_KEY"], "on": false, "preview": ["env.LINEAR_API_KEY lin…90"], "ticked": [String]()])
        XCTAssertEqual(event?["forward"] as? Int, 3334)
        XCTAssertEqual(event?["gap"] as? NSDictionary, ["name": "linear", "what": "keys not copied (env.LINEAR_API_KEY)"])
    }

    func testWhatAToolSaidReachesThePageWithItsStep() throws {
        let row = #"{"step":"tailscale","status":"fail","detail":"Tailscale is not running on studio","raw":"Command failed: tailscale status --json"}"#
        let step = try JSONDecoder().decode(HostProcess.Step.self, from: Data(row.utf8))
        XCTAssertEqual(step.raw, "Command failed: tailscale status --json")
        let event = FromShell.hostStep(op: "add", step: step).json["event"] as? [String: Any]
        XCTAssertEqual(event?["raw"] as? String, "Command failed: tailscale status --json")
    }

    func testALimitsOfferReachesThePageWithTheMachinesSizeAndWhatItSuggests() throws {
        let row = #"{"step":"limits","status":"warn","detail":"studio has 12 cores and 94 GB","offer":{"size":{"cores":12,"memoryMb":96256},"suggested":{"memoryMb":95232}}}"#
        let step = try JSONDecoder().decode(HostProcess.Step.self, from: Data(row.utf8))
        XCTAssertEqual(step.offer, HostProcess.Offer(size: .init(cores: 12, memoryMb: 96256), suggested: .init(memoryMb: 95232)))
        let event = FromShell.hostStep(op: "add", step: step).json["event"] as? [String: Any]
        XCTAssertEqual(event?["offer"] as? NSDictionary, ["size": ["cores": 12, "memoryMb": 96256], "suggested": ["memoryMb": 95232]])
        XCTAssertNil((FromShell.hostStep(op: "add", step: HostProcess.Step(step: "ssh", status: "ok", detail: nil, action: nil)).json["event"] as? [String: Any])?["offer"])
    }

    func testAJoinCarriesItsLimitsAndNoOtherRunTakesThem() {
        let join = { (limits: String) in HostCommand.arguments(op: .join, args: HostArgs(name: "", ssh: "ada@studio", limits: limits)) }
        XCTAssertEqual(join("11,95232M"), ["--json", "fleet", "join", "ada@studio", "--limits", "11,95232M"])
        XCTAssertEqual(join(",2048M"), ["--json", "fleet", "join", "ada@studio", "--limits", ",2048M"])
        XCTAssertEqual(join("4,"), ["--json", "fleet", "join", "ada@studio", "--limits", "4,"])
        XCTAssertEqual(join("none"), ["--json", "fleet", "join", "ada@studio", "--no-limits"])
        for bad in [",", "0,1024M", "11,93G", "11,10M", "--no-limits", "11,95232M --as-home"] { XCTAssertNil(join(bad), bad) }
        XCTAssertNil(HostCommand.arguments(op: .add, args: HostArgs(name: "studio", ssh: "ada@studio", asHome: true, limits: "none")))
    }

    func testAVariableRowCarriesThatThisMacHasItToThePage() throws {
        let row = #"{"step":"mirror:var:X","status":"warn","detail":"ad reads X, which is not set on studio","action":"set X on studio","run":"svall worker env X","gap":{"name":"X","what":"not set; ad reads it"},"here":true}"#
        let step = try JSONDecoder().decode(HostProcess.Step.self, from: Data(row.utf8))
        XCTAssertEqual(step.here, true)
        let event = FromShell.hostStep(op: "doctor", step: step).json["event"] as? [String: Any]
        XCTAssertEqual(event?["here"] as? Bool, true)
        let plain = try JSONDecoder().decode(HostProcess.Step.self, from: Data(#"{"step":"ssh","status":"ok"}"#.utf8))
        XCTAssertNil((FromShell.hostStep(op: "doctor", step: plain).json["event"] as? [String: Any])?["here"])
    }

    func testStderrIsKeptInWholeLinesAcrossChunksAndUpToTheLastByte() throws {
        let tail = [
            "printf 'Warning: Permanently added studio to the list of known hosts.\\n' >&2",
            "printf 'svall: could not open a master to linus@studio:' >&2",
            "sleep 0.3",
            "printf ' Permission denied (publickey).' >&2",
            "exit 1",
        ].joined(separator: "\n")
        let helper = try fakeHelper(prints: [], then: tail)
        let (steps, _) = try run(HostProcess(executable: helper, arguments: ["host", "doctor", "studio", "--json"]))
        XCTAssertEqual(steps, [HostProcess.Step(step: "svall", status: "fail", detail: "svall stopped without saying why", action: nil, raw: [
            "Warning: Permanently added studio to the list of known hosts.",
            "svall: could not open a master to linus@studio: Permission denied (publickey).",
        ].joined(separator: "\n"))])
    }

    func testTheStderrTailIsBounded() {
        var tail = StderrTail(limit: 2)
        tail.take(Data("one\ntwo\nthree\nfo".utf8))
        tail.take(Data("ur".utf8))
        XCTAssertEqual(tail.lines, ["two", "three"])
        tail.end()
        XCTAssertEqual(tail.lines, ["three", "four"])
    }

    func testWhatTheChildSaysOnStderrIsKeptWhenNoStepFailed() throws {
        let helper = try fakeHelper(prints: [step], then: "echo 'svall: no registry at ~/.config/svall' >&2\nexit 1")
        let process = HostProcess(executable: helper, arguments: ["host", "doctor", "studio", "--json"])
        var steps: [HostProcess.Step] = []
        let done = expectation(description: "exit")
        process.onStep = { steps.append($0) }
        process.onExit = { _ in done.fulfill() }
        try process.start()
        wait(for: [done], timeout: 5)
        XCTAssertEqual(steps.last, HostProcess.Step(step: "svall", status: "fail", detail: "svall stopped without saying why",
                                                    action: nil, raw: "svall: no registry at ~/.config/svall"))
    }

    func testARunThatEndsOnARowToFixOrItsResultIsNotSaidToHaveStoppedWithoutWhy() throws {
        let toFix = #"{"step":"linger","status":"warn","detail":"off: the fleet stops when you log out","action":"sudo loginctl enable-linger linus","run":"sudo loginctl enable-linger linus"}"#
        let noise = "echo 'Warning: Permanently added studio to the list of known hosts.' >&2\nexit 1"
        let (steps, code) = try run(HostProcess(executable: try fakeHelper(prints: [toFix], then: noise), arguments: ["host", "doctor", "studio", "--json"]))
        XCTAssertEqual(steps.map(\.step), ["linger"])
        XCTAssertEqual(code, 1)
        let (ended, _) = try run(HostProcess(executable: try fakeHelper(prints: [step, outcome], then: noise), arguments: ["host", "add", "studio", "--json"]))
        XCTAssertEqual(ended.map(\.step), ["ssh"])
    }

    func testANoteThenAnExitThatSaysNothingKeepsWhatTheCommandSaid() throws {
        let note = #"{"step":"mirror:unchecked","status":"warn","detail":"not checked"}"#
        let helper = try fakeHelper(prints: [note], then: "echo 'svall: TypeError: cannot read the rows' >&2\nexit 1")
        let (steps, _) = try run(HostProcess(executable: helper, arguments: ["host", "add", "studio", "--json"]))
        XCTAssertEqual(steps.last, HostProcess.Step(step: "svall", status: "fail", detail: "svall stopped without saying why", action: nil, raw: "svall: TypeError: cannot read the rows"))
    }

    func testTheStepsAndTheEndOfARunAreWhatThePageIsSent() {
        let step = HostProcess.Step(step: "ssh", status: "warn", detail: "slow", action: "try again")
        XCTAssertEqual(FromShell.hostStep(op: "add", step: step).json as NSDictionary,
                       ["type": "host.step", "op": "add",
                        "event": ["step": "ssh", "status": "warn", "detail": "slow", "action": "try again"]] as NSDictionary)
        let login = HostProcess.Step(step: "claude", status: "warn", detail: "not logged in", action: "ssh studio, then claude auth login", run: "claude auth login")
        XCTAssertEqual((FromShell.hostStep(op: "add", step: login).json["event"] as? [String: Any])?["run"] as? String, "claude auth login")
        XCTAssertEqual(FromShell.hostStep(op: "doctor", step: HostProcess.Step(step: "machine", status: "ok", detail: nil, action: nil)).json as NSDictionary,
                       ["type": "host.step", "op": "doctor", "event": ["step": "machine", "status": "ok"]] as NSDictionary)
        XCTAssertEqual(FromShell.hostDone(op: "add", code: 1).json as NSDictionary,
                       ["type": "host.done", "op": "add", "code": 1] as NSDictionary)
    }

    func testHomeMoveAndJoinArguments() {
        XCTAssertEqual(HostCommand.arguments(op: .home, args: HostArgs(name: "studio")), ["--json", "fleet", "home", "set", "studio"])
        XCTAssertEqual(HostCommand.arguments(op: .home, args: HostArgs(name: "local")), ["--json", "fleet", "home", "set", "local"])
        XCTAssertNil(HostCommand.arguments(op: .home, args: HostArgs(name: "--force")))
        XCTAssertNil(HostCommand.arguments(op: .home, args: HostArgs(name: "studio", ssh: "a@b")))
        XCTAssertEqual(HostCommand.arguments(op: .homeRetry, args: HostArgs(name: "")), ["--json", "fleet", "home", "retry"])
        XCTAssertEqual(HostCommand.arguments(op: .homeAbort, args: HostArgs(name: "")), ["--json", "fleet", "home", "abort"])
        XCTAssertNil(HostCommand.arguments(op: .homeAbort, args: HostArgs(name: "studio")))
        XCTAssertEqual(HostCommand.arguments(op: .homeCrew, args: HostArgs(name: "")), ["--json", "fleet", "home", "crew-back"])
        XCTAssertNil(HostCommand.arguments(op: .homeCrew, args: HostArgs(name: "studio")))
        XCTAssertEqual(HostCommand.arguments(op: .join, args: HostArgs(name: "", ssh: "ada@studio")), ["--json", "fleet", "join", "ada@studio"])
        XCTAssertNil(HostCommand.arguments(op: .join, args: HostArgs(name: "", ssh: "-oProxyCommand=x")))
        XCTAssertNil(HostCommand.arguments(op: .join, args: HostArgs(name: "")))
        XCTAssertEqual(HostCommand.arguments(op: .add, args: HostArgs(name: "studio", ssh: "ada@studio", asHome: true)), ["host", "add", "studio", "--ssh", "ada@studio", "--as-home", "--json"])
        XCTAssertNil(HostCommand.arguments(op: .upgrade, args: HostArgs(name: "studio", asHome: true)))
    }

    func testMissionControlIsInterruptedOnlyOnThePagesChoiceAndOnlyWhereItMoves() throws {
        let start = #"{"type":"host.start","op":"home","args":{"name":"studio","interrupt":true}}"#
        guard case .hostStart(let op, let args) = try JSONDecoder().decode(ToShell.self, from: Data(start.utf8)) else { return XCTFail("host.start did not decode") }
        XCTAssertEqual(HostCommand.arguments(op: op, args: args), ["--json", "fleet", "home", "set", "studio", "--interrupt-after", "0"])
        XCTAssertEqual(HostCommand.arguments(op: .homeCrew, args: HostArgs(name: "", interrupt: true)), ["--json", "fleet", "home", "crew-back", "--interrupt-after", "0"])
        XCTAssertEqual(HostCommand.arguments(op: .home, args: HostArgs(name: "studio", interrupt: false)), ["--json", "fleet", "home", "set", "studio"])
        XCTAssertNil(HostCommand.arguments(op: .homeRetry, args: HostArgs(name: "", interrupt: true)))
        XCTAssertNil(HostCommand.arguments(op: .homeAbort, args: HostArgs(name: "", interrupt: true)))
        XCTAssertNil(HostCommand.arguments(op: .join, args: HostArgs(name: "", ssh: "ada@studio", interrupt: true)))
        XCTAssertNil(HostCommand.arguments(op: .doctor, args: HostArgs(name: "studio", interrupt: true)))
    }

    func testWhatAWindowSaysInPlaceOfACommandReachesThePage() throws {
        let row = #"{"step":"adopt","status":"fail","detail":"studio did not take the fleet: rolledback","action":"svall fleet home abort, or svall fleet home retry","say":"Close to finish the move or call it off"}"#
        let step = try JSONDecoder().decode(HostProcess.Step.self, from: Data(row.utf8))
        let event = FromShell.hostStep(op: "home", step: step).json["event"] as? [String: Any]
        XCTAssertEqual(event?["say"] as? String, "Close to finish the move or call it off")
        XCTAssertEqual(event?["action"] as? String, "svall fleet home abort, or svall fleet home retry")
    }
}
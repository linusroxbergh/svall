import Darwin

// MARK: agent-hook.mjs

let KEEP = ["hook_event_name", "agent_id", "session_id", "transcript_path", "notification_type", "message", "background_tasks", "cwd", "model", "prompt", "prompt_id", "turn_id", "tool_name", "task_id", "tool_input"]
let ASKS = ["command", "file_path", "url"]
let WAITS = [text("SessionStart"), text("UserPromptSubmit")]
let ONCE = [text("PreToolUse"), text("PostToolUse"), text("PostToolUseFailure")]
let RETRIES = 8
// all hookLine reads of a payload; the rest, a tool's response above all, is only read through
let READ = Keep.only(Dictionary(uniqueKeysWithValues: (KEEP + ["last_assistant_message", "error", "source"]).map { ($0, Keep.all) }).merging([
    "tool_input": .only(["description": .all, "command": .all, "questions": .all, "file_path": .all, "url": .all]),
    "tool_response": .only(["taskId": .all]),
]) { $1 })

/// a ?? b: b where a is null or missing.
func given(_ a: JSON?, _ b: @autoclosure () -> JSON?) -> JSON? {
    if case .null? = a { return b() }
    return a ?? b()
}

func hookLine(_ h: JSON, robotId: Text, term: Bool, backend: String, pid: Double?) -> Bytes {
    let event = h["hook_event_name"]?.string
    var message = h["message"]
    // codex says what it asks permission for inside tool_input, and its own questions are a tool's input
    if !(message?.truthy ?? false) {
        let input = h["tool_input"]
        var why: JSON?
        if event == text("PermissionRequest") {
            why = given(given(input?["description"], input?["command"]), h["tool_name"])
        } else if event == text("PreToolUse") && h["tool_name"]?.string == text("request_user_input") {
            let questions = input?["questions"]
            var first = questions?["0"]
            if case .array(let items)? = questions { first = items.first }
            why = first?["question"]
        }
        var said = why?.string
        if case .array(let items)? = why { said = join(items, " ") }
        if let said, !said.isEmpty { message = .string(Array(said.prefix(500))) }
    }
    // Claude Code's StopFailure names the API error that ended the turn, and carries the text it showed for it
    if event == text("StopFailure") && !(message?.truthy ?? false) {
        let last = h["last_assistant_message"]
        if let said = ((last?.truthy ?? false) ? last : h["error"])?.string, !said.isEmpty { message = .string(Array(said.prefix(500))) }
    }
    // a Monitor's task is listed at Stop as a shell like any other, so the id it started is what tells them apart
    var taskId = h["task_id"]
    if event == text("PostToolUse") && h["tool_name"]?.string == text("Monitor"), case .string? = h["tool_response"]?["taskId"] {
        taskId = h["tool_response"]?["taskId"]
    }
    // a permission request keeps of its input only the command, file or URL it asks to use, clipped; any other event none of it
    var asks: [(key: Text, value: JSON)] = []
    for k in ASKS where event == text("PermissionRequest") {
        var v = h["tool_input"]?[k]
        if case .array(let items)? = v { v = .string(join(items, " ")) }
        if let s = v?.string, !s.isEmpty { asks.append((text(k), .string(Array(s.prefix(500))))) }
    }
    var hook: [(key: Text, value: JSON)] = []
    for k in KEEP {
        guard var v = k == "message" ? message : k == "task_id" ? taskId : k == "tool_input" ? (asks.isEmpty ? nil : .object(asks)) : h[k] else { continue }
        if k == "prompt", case .string(let s) = v { v = .string(Array(s.prefix(4000))) }
        hook.append((text(k), v))
    }
    if event == text("SessionStart") && h["source"]?.string == text("compact") {
        hook.append((text("source"), .string(text("compact"))))
    }
    if !term && h["agent_id"]?.truthy != true && event == text("Stop"), let said = h["last_assistant_message"]?.string {
        hook.append((text("last_assistant_message"), .string(Array(said.prefix(4000)))))
    }
    var out: [(key: Text, value: JSON)] = [(text("robotId"), .string(robotId))]
    if term { out.append((text("term"), .number(2))) }
    out.append((text("backend"), .string(text(backend))))
    if let pid { out.append((text("pid"), .number(pid))) }
    if wantsContext(h, term) { out.append((text("contextReply"), .bool(true))) }
    out.append((text("hook"), .object(hook)))
    return line(.object(out))
}

func wantsContext(_ h: JSON, _ term: Bool) -> Bool {
    !term && h["agent_id"]?.truthy != true && h["hook_event_name"]?.string == text("PostToolUse")
}

func gaveUpLately(_ down: Bytes) -> Bool {
    var st = stat()
    guard cString(down, { stat($0, &st) }) == 0 else { return false }
    let mtime = Double(st.st_mtimespec.tv_sec) * 1000 + Double(st.st_mtimespec.tv_nsec) / 1e6
    return (now() * 1000).rounded(.down) - mtime < 60_000
}

/// Hands the line over and, for the events the daemon answers, prints its answer.
func talk(_ fd: Int32, _ out: Bytes, _ event: Text?, _ contextReply: Bool) -> Never {
    guard writeAll(fd, out), let event, contextReply || WAITS.contains(event) else { exit(0) }
    var buf = Bytes()
    var chunk = Bytes(repeating: 0, count: 1 << 16)
    while true {
        let n = chunk.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
        if n < 0 && errno == EINTR { continue }
        if n <= 0 { exit(0) }
        let from = buf.count
        buf += chunk[..<n]
        guard let nl = buf[from...].firstIndex(of: 0x0A) else { continue }
        // the reply is in hand: stop racing the safety timer against a large write
        exitAfter(0)
        close(fd)
        if let context = Parser.parse(Array(buf[..<nl]))?["additionalContext"], context.truthy {
            var reply = Bytes()
            stringify(.object([(text("hookSpecificOutput"), .object([(text("hookEventName"), .string(event)), (text("additionalContext"), context)]))]), &reply)
            _ = writeAll(1, reply)
        }
        exit(0)
    }
}

func hook(home: Bytes, robotId: Text, term: Bool, backend: String, pid: Double?) -> Never {
    exitAfter(1.5)
    let h = Parser.parse(readAll(0), keep: READ) ?? .object([])
    // the script throws on a payload of null before it writes anything
    if case .null = h { exit(0) }
    let event = h["hook_event_name"]?.string
    let out = hookLine(h, robotId: robotId, term: term, backend: backend, pid: pid)
    let sock = join(home, "hooks.sock"), down = join(home, "hooks.down")
    // a daemon restarting has no socket for a second or two, so a refused connect is tried again, for up to 2 s;
    // a tool call is not, nor any event within a minute of one giving up
    var tries = 0
    while true {
        let (fd, error) = connectTo(sock)
        if fd >= 0 { talk(fd, out, event, wantsContext(h, term)) }
        if tries >= RETRIES {
            let fd = cString(down) { open($0, O_WRONLY | O_CREAT | O_TRUNC, 0o666) }
            if fd >= 0 { close(fd) }
        }
        if tries >= RETRIES || event.map(ONCE.contains) == true || (error != ENOENT && error != ECONNREFUSED) || gaveUpLately(down) { exit(0) }
        exitAfter(1.5)
        // usleep oversleeps by about a quarter here; poll keeps to the 250 ms
        _ = poll(nil, 0, 250)
        tries += 1
    }
}

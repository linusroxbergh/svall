# Svall

> [!NOTE]
> **Alpha**: early and changing fast. Expect rough edges.

A macOS map of your Claude Code, Codex and OpenCode agents. Every terminal is a
robot on an island, so you can see at a glance which agents are working,
waiting on you or done.

![The map: islands of robots, the islands panel and the phone's QR code on the left, and a phone showing the same fleet as a list](assets/svall_overview.jpg)

![A robot's Claude Code session on the left and its browser on a GitHub issue on the right](assets/svall_browser.jpg)

- Islands group your robots, say one per project, on a map, and a board
  sorts them into columns by stage.
  Each card shows its agent's status, context use, model and links such as its
  PR and ticket.
- Each terminal is a tmux window. Quitting a fleet's window stops its
  terminals; its next start resumes the agents not idle past their limit, and
  opening a robot resumes any other, with `claude --resume`, `codex resume` or
  `opencode -s`.
- Right-click an idle or finished robot and choose **Archive**. It leaves its
  island and the board. Switch to **Archive** at the top of the sidebar to
  search conversations, edit summaries and copy file paths. Files stay in
  your project. With the scribe enabled, it drafts a summary for you.
  Restore to the original island or choose another one. Opening the terminal
  resumes the session on its original machine. If the agent's session file
  has expired, you can still read the conversation in Archive. To delete a
  saved conversation and its robot notes permanently, click **Delete** beside
  Restore, right-click the sidebar row or press ⌘W. Confirm with **Delete**,
  press ⌘W again or cancel with Esc.
- Give an island instructions and attach links, files or folders to islands
  and robots. Agents leave notes for the next agent. Each session starts with a short brief
  of all of it, plus its repository, PR and ticket, and gets
  a diff when any of it changes. The brief also tells the agent when to hand
  work to a new robot.
- Resources lists the instructions, skills, subagents, commands, MCP servers,
  plugins, hooks and settings that Claude Code and Codex give your agents, and
  opens each in an editor.
- Every terminal has a browser, a file editor and the working tree's changes
  beside it.
- The scribe, a background run of your own agent CLI, names each robot and
  keeps its note up to date.
- Mission control, the fixed island at the bottom of the map, has buttons that
  start a helper agent that updates or reports on the fleet.
- A macOS banner tells you when an agent is blocked or done. A blocked one has
  Approve and Deny on it.
- Your phone gets the fleet and any terminal over Tailscale, with push
  notifications.
- The `svall` CLI scripts the fleet: make robots, send prompts, wait for
  them.

## Quickstart

The way to run Svall all day is on an always-on Linux server, with your Mac
connected to it: robots keep working there while the Mac sleeps. The first run
asks where your fleet should run. **A server, set up now** needs Tailscale on
both machines; see [a fleet whose home is a server](docs/remote-machines/home.md).
**This Mac** needs no server, and is what the steps below go on to, and a fleet
there can move to a server later.

You need an Apple Silicon Mac on macOS 15 or newer, and the Claude Code CLI,
the Codex CLI or OpenCode. The Claude and Codex desktop apps don't install the
CLIs.

1. Install the [Claude Code CLI](https://code.claude.com/docs/en/setup), which
   works with a Claude subscription or an Anthropic API key, or the
   [Codex CLI](https://learn.chatgpt.com/docs/codex/cli) 0.156 or newer, which
   works with an OpenAI API key alone, or [OpenCode](https://opencode.ai/v2/docs/)
   2.0.22 or newer, which runs on OpenCode Zen's free models without an account
   or on any provider you sign in to. See [Using API keys](#using-api-keys).

2. Download Svall from [svall.dev](https://svall.dev) and drag `Svall.app` to
   Applications, or run:

       curl -fsSL https://svall.dev/install.sh | sh

   The script installs to `/Applications`, or `~/Applications` when that isn't
   writable, or `$SVALL_INSTALL_DIR`. It checks the download's checksum,
   developer signature and Apple notarization, then opens the app.

3. Open Svall. The setup screen lists the agents it found and asks for your
   projects folder. **Review changes** lists the files it will write. If it
   finds none of the three CLIs, it shows how to install one and checks again
   when you return. Its hooks do nothing outside Svall;
   [What setup changes](#what-setup-changes) has the details. If
   `~/.local/bin` isn't on your PATH, setup adds it to your shell's startup
   file so the `svall` command works, or shows the line to add where it can't.

4. A new fleet opens with Island 1 holding one robot, a shell in your
   projects folder, and a short tour of the map. The shell becomes an agent
   when you type `claude`, `codex` or `opencode`. `+ New island` on mission
   control, the island at the bottom, makes another, and Cmd+T another robot. With more
   than one CLI installed, the app asks which one the scribe and mission
   control run. Change it later in Settings or with `svall agent codex`.

## Using Svall

### Using API keys

Svall has no AI account or billing of its own. The provider whose key you use
bills the calls.

For Claude Code, put an
[Anthropic API key](https://platform.claude.com/settings/keys) in the private
fleet's `.env` (another fleet's is `~/.svall-<fleet>/.env`):

    mkdir -p ~/.svall
    touch ~/.svall/.env
    chmod 600 ~/.svall/.env
    nano ~/.svall/.env

Add `ANTHROPIC_API_KEY=your-key` on its own line, and keep the key out of any
repository and your shell history. New robot shells and the Claude scribe
read it, and it signs Claude Code in; `svall doctor` shows whether it did. A
shell that is already running keeps its old environment, so after changing the
file, create a new robot or revive a dormant one. Claude Code may ask once
before it uses the key; see its
[environment variable reference](https://code.claude.com/docs/en/env-vars).

For Codex, sign the CLI in with an
[OpenAI API key](https://platform.openai.com/api-keys) before you start a Codex
robot. With `OPENAI_API_KEY` set in your normal terminal, run:

    printenv OPENAI_API_KEY | codex login --with-api-key
    codex login status

An `OPENAI_API_KEY` in the fleet's `.env` reaches new robot shells, but
Codex doesn't log in from it. See the
[Codex authentication guide](https://learn.chatgpt.com/docs/auth).

For OpenCode, sign in to a provider with `opencode auth login`. An
`ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in the fleet's `.env` also reaches new
robot shells, but not the OpenCode scribe.

The scribe and mission control use the main agent by default, so a Codex-only
install needs no Claude login. In **Settings → The fleet → Scribe**, choose a
separate agent or **Follow main agent**. The scribe remembers your model for
each agent.

The Usage panel shows Claude and Codex plan
limits, and, for a Claude login billed per token rather than a subscription,
Claude Code's tokens today and over the last 7 days on every machine, with what
they cost at API list prices.

### Codex and OpenCode

A Codex or OpenCode robot gets the same status, context gauge, revive, brief
and scribe as a Claude Code one. Codex runs only hooks you trust: choose "Trust
all and continue" on its startup dialog, or trust the hook later with `/hooks`,
and do so again whenever it changes. Until then the robot stays a plain shell
with a warning. [docs/agents.md](docs/agents.md) covers what Svall changes in
how each agent runs.

### Updating

Svall checks for updates on its own. When one is out, the private fleet's window
shows a blue dot on the sidebar's Settings button, and Settings ends with an
Update button. In that window, Svall → Check for Updates… checks now. Installing
quits every Svall window, which stops each fleet; a robot picks up where it
left off when you open it.

### Uninstalling

Svall → Uninstall Svall… stops every fleet and its tmux server, removes the
hooks (your own statusline stays), the launchd agents, the `svall` command, its
PATH block in your shell's startup file and each fleet's phone link, and moves
the app to the Trash. The settings and startup file backups stay. With "Also delete fleet data"
ticked, it deletes `~/.svall`, the other fleets' homes and the app's preferences, sign-ins and caches in `~/Library` too.
`~/.config/svall`, with this Mac's machine id, machines and keys, stays either way.

`svall uninstall` does the same from a terminal, but deletes the app instead of
moving it to the Trash, and asks before deleting it or the fleets. `--purge`
deletes them without asking.

A step that fails doesn't stop the rest: Svall says what it could not do, keeps
the app and the fleet data, and `svall uninstall` exits 1.

With [remote machines](docs/remote-machines/README.md), move each robot back
to this Mac and remove each machine with `svall host remove <name>` first:
`svall uninstall` on the Mac leaves Svall running on them.

### When something breaks

Choose Help → Send Feedback… in the app, describe what happened and send it.
The report can carry diagnostics, which **See what's sent** shows before you send.

`svall doctor` checks what the fleet needs and prints the end of the daemon's
log, `~/.svall/svalld.log`. It names your home and paths, so read it before
pasting it into an issue on
[linusroxbergh/svall](https://github.com/linusroxbergh/svall/issues).

If a new robot's terminal takes seconds to show its prompt, zsh is usually
rebuilding its completion cache. Homebrew's `brew shellenv` exports `FPATH`, so
shells that Claude Code starts rewrite `~/.zcompdump`. Add this line to the end
of `~/.zshrc`:

```zsh
typeset +x FPATH
```

### Migrating from Herdr

Ask your agent to move your Herdr workspaces into Svall.
`~/.config/herdr/session.json`, or `sessions/<name>/session.json` there for a
named session, lists each workspace with its folder, and each agent pane with
its folder and session id. Each workspace becomes an island, and each agent pane
a robot that resumes its conversation:

```sh
svall island create "<workspace>"
svall robot new --island <id> --cwd <folder> --command "claude --resume <session id>"
```

Close the panes in Herdr first, so one session doesn't run in both.

## Build from source (Svall Dev)

A checkout builds `Svall Dev.app`, which runs beside the release without
touching its fleets. [`CONTRIBUTING.md`](CONTRIBUTING.md#build-from-source-svall-dev)
has the steps.

## Concepts

- **Fleet**: one daemon, one tmux server, one window. `svall` opens the
  private fleet, and `svall work` opens a separate fleet named `work`, offering
  to create it the first time. In the app, the File menu lists this Mac's
  fleets and makes new ones, Cmd+Shift+O picks one from the keyboard, and
  Settings renames a fleet. The Dock icon shows the initials of a named
  fleet (`work` gets **W**, `work-server` gets **WS**). When this Mac has more
  than one fleet, the unnamed private fleet gets **P**. In Settings → The
  fleet → Dock flag, change the initials and colour on this Mac or clear the
  initials to hide the flag.
- **Island**: a group of robots. Mission control is the fixed one at the
  bottom.
- **Robot**: one terminal. Type `claude`, `codex` or `opencode` in it and
  the map tracks the agent: `working`, `idle`, `blocked` (waiting on you) or
  `done`. An agent idle or done for 12 hours is closed to free its memory and
  resumes when you open its terminal; Settings → close idle agents after
  changes the wait or turns it off. After a quit or restart, agents still
  inside that wait resume on their own.
- **Scribe**: about a minute after an agent stops with new work, and every ten
  minutes or so while it keeps working, a headless `claude -p`, `codex exec`
  or `opencode run` writes the robot's name, note and links, and the
  island's description. Notes you wrote stay, and a name you gave only gains a
  PR or ticket id. Passes start at most once a minute, so a busy fleet can run 60 an
  hour, and each costs money on an API key. A new fleet asks before turning the
  scribe on, and you can turn it off in Settings. With board placing on, the
  same pass also moves the robot to the board column that fits, unless you
  placed it by hand.

## The desktop app

- **Map**: double-click a card to open its terminal; Cmd+Enter switches
  between half and full size. Drag cards between islands, onto another card to
  swap them, or onto water to make a new island. Drag an island's label to move
  it and its corner to resize it. On mission control, `arrange` packs the fleet
  into the window, and `update info`, `status` and `retro` start a helper agent.
  A retro reads what your agents did over a span and proposes changes to your
  skills, reviews and instructions; it shows its cost and asks before it runs.
- **Board** (Cmd+M, or the Map/Board switch at the top left): every robot as a
  card in a column: To do, In progress, In review and Done until you rename,
  reorder, add or delete them. Drag a card, or right-click → Move to, to place
  it; its agent is told nothing. A card names its island, and the bar filters
  by island and by robots that need you; its Auto-place chip says whether the
  scribe places robots, and its Place now has the scribe place them at once,
  dormant robots from the transcripts they left.
- **Sidebar**: islands as a folder tree. Drag robots and islands to move or
  reorder them. A starred robot also stands in Starred at the top, newest
  first; drag there to star one at a spot or to reorder.
- **Side card** (Cmd+I): the robot's Leader toggle, note,
  context, docs, last prompts, model, directory and context use.
- **Browser** (Cmd+2): tabs survive a relaunch, and the agent sees their
  addresses. Sign in once per fleet by importing Chrome's cookies, or fill
  logins from 1Password with the key button by the address bar once you turn it
  on in Settings and install the 1Password CLI.
- **Files** (Cmd+3): an editor for the robot's directory. A file the agent
  rewrites reloads unless you have changed it.
- **Changes** (Cmd+4): each file's diff against HEAD, or against the point
  where the branch left main.
- **Asks** (Cmd+5): Svall tells each robot to save questions, decisions and
  actions it needs from you and to ask in chat too. Saved questions appear
  immediately, even with the scribe off. They stay open across turns and
  restarts until the robot resolves them or you dismiss them. A question
  mentioned only in chat won't appear here. What you send goes into its
  prompt as yours, and its reply shows below. Use × beside a question or
  **Dismiss all** to drop open questions without sending anything. Your draft
  and any queued message stay in place. A robot with open asks needs you,
  like an unread or blocked one.
- **Resources** (Cmd+Shift+R, or the lighthouse islet on the map): what `~/.claude`,
  `~/.codex`, the fleet's docs and each repository give your agents.
  `~/.claude.json` and `~/.codex/auth.json` hold tokens and never open.
- **Settings** (Cmd+,): this machine, browser, keyboard, notifications, phone,
  and the fleet's name, main agent, scribe, their models and idle timeout.
  With keep Mac awake on, a server an agent leaves running keeps the Mac awake
  up to 30 minutes after an agent last did something, and so does a robot
  waiting on you or your phone when set to need you; each fleet sets its own.
  Work in worktrees tells each agent in a git repo to make a worktree for its
  task and leave the main checkout alone unless you say so. Once the agent
  verifies that the work was merged and deployed successfully, it should
  remove the worktree it created and keep the branch. If the worktree is
  still in use, holds local work or needs to stay for another strong reason,
  the agent should explain why it kept it.
  `Usage`, next to it, shows the plan limits of your running agents without using any, each
  under the login it belongs to, then, on a Claude login billed per token, Claude Code's tokens and their cost today and over the last 7 days.

### Keyboard

Terminals are Ghostty surfaces and read your Ghostty config. The app takes the
chords below and passes everything else to the terminal. Rebind or clear any of
them under *Keyboard* in Settings. The keys are the Mac's: every fleet and both
builds read them from `~/.config/svall/bindings.json`. A chord your Ghostty config
binds when Svall first launches on the Mac stays with Ghostty until you claim it there.

| Keys | Action | Keys | Action |
| --- | --- | --- | --- |
| Cmd+T | New robot | Cmd+W | Close the card or robot |
| Cmd+J | Next robot | Cmd+K | Previous robot |
| Cmd+Shift+J | Next island | Cmd+M | Map or board |
| Cmd+I | Side card | Cmd+Enter | Card size |
| Cmd+1 to 5 | Terminal, browser, files, changes, asks | Cmd+B | Browser beside the terminal |
| Cmd+L | Address bar | Cmd+G | Prompt mission control |
| Cmd+Shift+R | Resources | Cmd+Shift+P | Every command, by name |
| Cmd+, | Settings | Cmd+- / = / 0 | Zoom |
| Cmd+Shift+A | Arrange the fleet | Cmd+U | First link beside the terminal |
| Cmd+Shift+O | Open a fleet | Cmd+Q | Quit |
| Cmd+Shift+S | Sidebar and side card | | |

With an island or one of its robots selected and no terminal open, the arrow
keys move between that island's robots.

Clicking a link asks whether to open it in the robot's browser or
yours, and selecting text copies it. With Shift held, a selection or middle-click
goes to Ghostty instead of tmux: the selection copies and the middle-click pastes,
unless your Ghostty config's `copy-on-select` or `middle-click-action` says
otherwise. A robot on a [remote machine](#remote-machines) copies through OSC 52,
which your Ghostty config's `clipboard-write` governs: `ask` asks at every copy,
and `deny` drops it. Terminals attach to tmux, so Ghostty's `initial-command`
and `input` are ignored.

## The `svall` CLI

    svall status                                  # every island and robot
    svall island create feature
    svall robot new --island feature --cwd ~/repo --claude
    svall robot run <id> "review the failing tests in src/api"
    svall robot wait <id> --until done,blocked     # exits 0 on a match, 2 on timeout, 3 when it has no terminal
    svall robot read <id> --status                 # current state and open asks without a transcript
    svall robot read <id> --transcript             # up to 10,000 characters of recent messages
    svall robot read <id> --transcript --detail tools --chars 20000
    svall robot read <id> --last-user              # latest user-side request, even outside the window
    svall robot read <id> --last                   # its agent's final answer, in full
    svall robot send "<name>" "<text>"             # from inside a robot, by name or id
    svall robot new ... --run "<prompt>" --report  # from inside a robot: it hears when that one is done, blocked or stops
    svall robot workers [id]                      # direct workers and robots reporting to the caller or id
    svall robot leadership                        # preview Leader instructions and limits
    svall robot revive <id>                        # a dormant robot, resumed
    svall robot show <id>                          # the brief its agent gets
    svall robot ask --title "Launch" --question "Ship today?" --recommendation "Wait for QA."
    svall robot resolve 1                         # from the same robot, once answered or no longer needed
    svall robot asks <id> [--clear]                # open questions for you, or drop them

- Run `svall robot handover <id>` to ask for a fresh session on the same robot.
  At a safe checkpoint the agent runs `svall robot handover --note "goal, changes, checks, next steps"`
  as its last command and ends the turn. Keep secrets out of notes. Check progress
  with `svall robot handover <id> --status`. Use `--history` to find earlier
  sessions and `svall robot read <id> --transcript --previous <session>` to read one.
  History stays on the original machine. The robot keeps its worktree, role,
  asks, messages and pending reports. OpenCode 2 chooses its own model.
  If a switch stalls, check the terminal for work in progress and follow
  the status message before running `svall robot handover <id> --recover`.
  Settings lets you
  adjust or disable the first terminal's once-per-session context reminder
  (60% by default). A reminder never schedules a handover.
- Robots start without the Leader role by default. Select Leader in the app or
  use `--leader` with `svall robot new` or `svall robot update <id>`.
  A robot can also start a leader, or make itself one when its task needs
  several robots. A crown marks leaders. By default they let workers work independently and
  hand over to a fresh session at the next safe checkpoint after the context
  reminder if work remains. Leaders keep workers for pending follow-up, then
  delete their own finished workers unless a specific future task calls for
  archiving them. In Settings → Leaders you can preview instructions, turn off
  the built-in text and add your own.
  Leaders and their workers share a limit of eight unarchived robots they
  start per island by default. Merges, releases and deployments still require
  separate authorization.
- Start with messages for context. Add `--detail tools` for commands, outcomes
  and short previews, or `--detail full` for recorded input and output.
  `--chars` sets the limit (1–100000). Large entries can span pages.
  Known secrets are masked on a best-effort basis. Treat the result as
  sensitive. OpenCode keeps only the first 2000 characters of each tool field.
  A user-side request can also come from `robot run`.
- With `--transcript --json`, pass the returned `before` to `--before` for
  older context until it is null. Use `--after <end>` for new activity or
  `--after <start> --before <end> --detail full` to inspect the same interval.
  Keep the lower bound fixed while paging. Restart without cursors if the
  session was replaced. For the previous transcript format or older daemons
  use `--transcript --lines 50`.
- A name works wherever an id does. `--json` prints machine-readable output,
  `-p <fleet>` targets another fleet, and `--term 2` a split robot's second
  terminal.
- `island create` and `island update` take `--instructions` for agents on the island.
  Both commands and `robot update` accept `--context "<url or ~/path>[ label]"`
  for links, files or folders. Use `--pin <ref>` to mark one to read first.
- `robot new --leader` starts a leader. Use `robot update <id> --leader` or
  `--no-leader` to change the role; only you can remove it. Edit shared
  guidance in Settings → Leaders.
- `svall <command> --help` lists the rest.

## Phone

    svall mobile          # on, as it is from the start, and print the QR
    svall mobile off      # stays off through restarts and updates (also a switch in settings)

- Open the link on your phone, then choose Share → Add to Home Screen. You get
  every island and robot as a list, starred ones first, and a
  robot's terminal full screen with Esc, Tab, Shift-Tab, Ctrl-C, arrows and
  Return above a prompt field; `⋯` lists the agent's other keys and slash
  commands, and the empty field's keyboard button types straight into the
  terminal. A prompt typed under the list starts a mission control robot on
  it, as Cmd+G does on the Mac, and the island's `…` has its buttons.
- `⚙` → *Notify this phone* sends a push when an agent is blocked or done,
  unless that robot is open on your phone's screen. Tap a blocked one to
  approve or deny it. From then on the Home Screen icon counts the robots that
  need you.
- The page and its pushes work while Svall is open on that fleet, since its
  daemon serves them. While the Mac is off, each
  [worker](docs/remote-machines/README.md) serves its own robots, and holds
  the Mac's push keys and the phone's devices for that;
  `svall host consent <machine> phone off` stops it.
- The tailnet needs MagicDNS and HTTPS certificates turned on in Tailscale's
  admin console. The certificate puts the Mac's tailnet name in a public log.
- Only your own tailnet login gets in, on a phone that opened the QR code's
  link or the copied one; no token reaches the phone. To let others in, list
  their logins and yours in `mobile.logins` and restart the daemon. To unpair
  every phone, delete `mobile-pass` in the fleet's folder and restart it; a
  Home Screen app is then removed and added again from the QR code's link.
- Each fleet is its own Home Screen app, on its own port;
  [`mobile.httpsPort`](docs/configuration.md) says which.

## Remote machines

To run Svall all day, install it on a server and connect your Mac: the first run offers it, and the fleet's home then runs there
while the Mac sleeps. See [a fleet whose home is a server](docs/remote-machines/home.md).

A robot can also run on an always-on Linux machine, a worker of your fleet,
and keep working there while the Mac sleeps: **Move to** the machine on its
card, or `svall robot move <id> --machine <name>`, carries its conversation,
branch, commits and uncommitted changes there and back.
[docs/remote-machines](docs/remote-machines/README.md) covers the machine it
needs (Ubuntu, at any account you reach with ssh), adding it with
`svall host add`, and moving robots.

## Configuration

A fleet keeps everything in its home: `~/.svall` for the private fleet
and `~/.svall-<name>` for the others, unless `SVALL_HOME` says otherwise.
[docs/configuration.md](docs/configuration.md) lists the keys of its
`fleet.json` and `node.json`, and what mission control's folder keeps.

## What setup changes

The setup screen runs `svall setup`, which also works without the app
(`--check` only checks). It changes nothing while something it needs is
missing. For each agent you leave on, it writes the files below, and for each
one you turn off it takes them out:

- `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`, on Linux
  the one your login shell sets): a hook on Claude Code's session, prompt,
  tool, permission, notification, subagent and stop events, which exits before
  starting Node outside a robot, and a statusline wrapper that keeps your
  own statusline running inside it.
- `~/.codex/hooks.json` (or `$CODEX_HOME/hooks.json`): the same hook.
- `~/.config/opencode/plugins/svall.js` (or under `$XDG_CONFIG_HOME`): Svall's
  OpenCode plugin.
- With *Let robots run svall without asking* on, as it is by default:
  `permissions.allow` rules in that Claude Code file, with
  `~/.claude/svall-permissions.json` recording which rules are Svall's, and
  `~/.codex/rules/svall.rules` for Codex. They hold for every Claude Code and
  Codex session on this machine, in a robot or not; OpenCode robots get the
  same rules in their environment. Without asking, an agent may then read the
  fleet's status, robots and islands, save and resolve questions, start,
  message, wait for, change and move robots (to another machine too), create,
  change and arrange islands, run a scribe sweep, and plan, run and mark a
  retro. Turning it off in Settings takes the rules out.

A change to the Claude Code or Codex file keeps a `.bak-<time>` copy, the
newest three per file. Setup and uninstall rewrite the file only when its
settings change, keeping its key order, indent, line endings and final
newline, and a file of plain ASCII in plain ASCII; in a file of several
lines, an array or object written on one line comes back spread over several.
Each start of the app puts back hooks that are missing or out of date, so to
keep an agent's hooks out, leave it off on the setup screen or run
`svall setup --agents <list>`. Setup also writes:

- `~/Library/LaunchAgents/io.github.linusroxbergh.svall.svalld*.plist`, one per
  fleet, which the app uses to start each daemon.
- `~/.local/bin/svall`: a shim into `Svall.app`. A file there that Svall did not
  write is left alone, and setup says so.
- On a Mac where `~/.local/bin` isn't on your PATH, a marked block that adds it
  to `~/.zshrc`, bash's startup file (`~/.bash_profile`, or the `~/.bash_login`
  or `~/.profile` you have instead) or `~/.config/fish/conf.d/svall.fish`,
  whichever your shell reads. A file that was already there keeps up to three
  `.bak-<time>` copies beside it. `svall uninstall` takes the block out and
  leaves the copies.
- `~/.svall` and `~/.svall-<name>`: each fleet's state, config, log, hook
  scripts and tmux server; mission control's folder is `~/.svall/home` unless
  `home.cwd` names another, and a new profile fleet's is `~/.svall-<name>/home`.

Svall Dev writes the same under `.svall-dev`, `svall-dev` and
`io.github.linusroxbergh.svall.dev.svalld*`, and neither variant's hook acts on
the other's fleets.

## What leaves your Mac

Svall has no telemetry, analytics or crash reporting. Besides what your agents
send:

- The scribe sends the end of each agent's transcript to Claude, Codex or
  OpenCode's provider on your login or API key, with the names, notes, links,
  directories and branches of its island's robots, and the names of the
  fleet's other robots. Archiving a robot sends its conversation, its second
  terminal's too, or the start and end of a long one, for the summary.
- Mission control's buttons start the main agent, and the Usage panel asks
  Claude Code for your plan's limits. The Claude scribe and the Usage panel get
  every value in the fleet's `.env`. To price your tokens, each daemon
  downloads [LiteLLM's public model price list](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json)
  from GitHub once a day while the panel is opened; the request carries nothing
  of yours.
- A retro sends compacted excerpts of your agents' sessions in its span, with
  the tokens it recognizes masked, and the comments on their PRs, which it
  reads with `gh`, to the main agent's provider.
- For each robot in a repository, the daemon runs `gh pr view` to find its
  branch's PR.
- The daemon serves the fleet to your tailnet with `tailscale serve` until `svall mobile off`. The
  key the proxy reaches the daemon by is on `tailscale serve`'s command line, where other
  users on the Mac can read it in `ps` while it runs, and in the serve config.
  It opens nothing by itself: a phone also has to hold the pass from the QR
  code, which stays in a cookie on the phone.
- A robot's browser starts on google.com, and `svall doctor` runs
  `gh auth status`.
- A report sent from Send Feedback goes to svall.dev, which sees your IP
  address, and is filed in a private repository only the maintainer reads.
  Diagnostics are optional, and **See what's sent** shows them before you send:
  versions, your agents and the end of the daemon's log, which can name your
  robots, islands and repos, with your home written as `~`.
- Svall checks `https://svall.dev/appcast.xml` for updates, which tells
  svall.dev your IP address and the version you run, and downloads an update
  from its GitHub release. Svall Dev doesn't.
- A move copies a robot's agent session, branch and changes, and your agent
  configuration with only the keys you tick, over ssh to the Linux machine you
  added.
- Push notifications go through your phone's push service: Apple's, Google's
  or Mozilla's. The robot's name and prompt, the command, file or URL a blocked
  agent asks to use, and how many robots need you, are encrypted for your phone;
  the service sees when a push is sent, and the page's address unless
  `mobile.pushContact` names another contact.

Importing Chrome's cookies sends nothing, but it signs the fleet's browser in
to every site the Chrome profile is signed in to.

## Contributing

[`CONTRIBUTING.md`](CONTRIBUTING.md) covers building from source, the tests
and how Svall works. There is no CLA.

## License

Copyright (C) 2026 Linus Roxbergh. GPL-3.0-or-later, see [`LICENSE`](LICENSE).
The GPL grants no rights to the name "Svall" or its icon as trademarks, see
[`TRADEMARK.md`](TRADEMARK.md).

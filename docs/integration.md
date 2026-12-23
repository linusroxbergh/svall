# Integration runs

The unit suites (`pnpm test`) drive robot moves against fakes on one disk, and
`packages/svalld/test/placement/faults.test.ts` crashes either daemon on both edges of every step of a move, of the
worker's outbox and of the home's apply of it. The runs below drive Svall on real machines: Linux containers with real
sshd, tmux, Git and systemd.

## Robot placement between two machines

`pnpm integration:placement` (`scripts/integration/robot-placement.mjs`) moves robots between two Ubuntu 24.04
containers, a home and the worker `svall host add` makes of the other, and checks every step on both.

### Run it

It needs Docker and the checkout's own `pnpm install`. On a Mac, colima or Docker Desktop both work:

```sh
colima start                                   # if Docker is not already running
pnpm integration:placement --out /tmp/robot-placement
```

| Option | What it does |
| --- | --- |
| `--archive <file>` | Use this companion archive instead of building one from the checkout. |
| `--image <tag>` | Use this machine image instead of building one from `scripts/integration/Dockerfile`. |
| `--out <dir>` | Where the logs go (default a new folder under the system temp folder, named when the run starts). |
| `--steps <spec>` | `all` (default) or a list of step numbers such as `1,5`. The fixture always runs, and a step also runs the steps whose robots it works with. |
| `--scenarios <spec>` | The faults of step 5: `all` (default), `none`, `kill`, `drop`, or a list such as `kill@rest,drop@commit`. |
| `--points <regex>` | Run only the faults of step 17 whose name matches: `out` or `back`, then a boundary, `crew`, `link` or `tar`. |
| `--keep` | Leave the containers running afterwards, to look around with `docker exec -it -u svall <prefix>-local bash -l`; the run ends by naming the prefix. |
| `--prefix <name>` | Name the containers `<name>-local`, `<name>-remote`, step 19's `<name>-server` and steps 21 and 24's `<name>-box`, and the network `<name>-it` (default `svall-<id>`, unique to the run, so runs can share the Docker host). A name already in use is refused. |

The script builds the companion archive for the Docker host's architecture (`scripts/build-companion.mjs`), and
`apps/desktop/web/dist-mobile` first if it is missing. It exits 0 when every check passed. Each step prints `PASS`, or
one `FAIL` line per failed check, and the run stops at the first failed step. The output folder holds `run.log`, every
docker command and its output; a `.summary.json` per move step 5 drives, with the fault, the phase it landed at and the
result; `home-down.watch.ndjson`, the robot as the home's API showed it while it came back in step 4; and the tail of
each machine's daemon and unit logs.

A run removes only the containers and network it made. An interrupted run removes nothing, and neither does `--keep`; with
no other run going, this clears what they left, the fresh-install run's machines included:

```sh
docker rm -f $(docker ps -aq --filter label=svall.integration.run)
docker network prune --filter label=svall.integration.run
```

### The machines

| | `<prefix>-local` | `<prefix>-remote` |
| --- | --- | --- |
| Plays | the home, as a Mac | the worker |
| Installed by | `svall setup --release <archive> --allow-unsigned` | `svall host add remote --ssh svall@<prefix>-remote --release <archive> --allow-unsigned` from local |
| Runs | the fleet's svalld as a systemd user unit, and every `svall` the run types | `svalld --worker` as a systemd user unit with linger, and the bare repository both machines fetch from |

- **Two homes.** The account is `svall` on both, at `/Users/svall` on local, as on a Mac, and `/home/svall` on remote,
  so each move relocates every path from one home to the other. Local reaches remote with its own key, made when the
  run starts.
- **Node.** Local has no Node on PATH, and remote has one only in an interactive shell, the stand-in nvm's (below).
  The release brings its own. The harness keeps a copy of the release's node at `/opt/it/node`, which the mocked
  agents and the in-machine checks (`scripts/integration/machine.mjs`) run on.
- **Tailscale.** The containers have no tailnet, so `tailscale` is a double that answers its version and nothing else.
- **Mocked Claude.** `scripts/integration/claude.mjs` is a hook-speaking Claude. It posts its hooks to
  `$SVALL_HOME/hooks.sock` and keeps a Claude Code 2.1.x transcript. As Claude Code does after its folder moved, it
  resumes a session from the transcript under its cwd's slug, or else the newest of that id in another project folder.
  On local, `~/.local/bin/claude` execs node on it, so `ps` shows `node …/claude.mjs`, which the rest classifier reads
  as Claude. On remote it is where `npm i -g` under nvm puts Claude Code: `~/.nvm/versions/node/v22.11.0/bin/claude`,
  a `#!/usr/bin/env node` script beside a `node`, on a PATH only `~/.bashrc`'s nvm lines set, so `host add` must find
  it through the login shell, and `ps` shows `node …/bin/claude`. There is no Codex or `gh`, so `host add` advises
  installing them.
- **The fixture.** Repo `~/src/app` on local, whose remote is a bare repository on remote, with a stash, a linked
  worktree `~/src/app-wt` holding staged, unstaged and untracked changes, `.env` and `Deploy.KEY`, main with changes
  of its own and an ignored `node_modules/`, and a worktree `~/src/app-faults` with a commit not on the remote. Three
  Claude robots run in them: `agent` in `app-wt`, `kanban` on main and `faults` in `app-faults`.

### What it checks

1. **Move the dirty robot.** `agent` moves to remote. The sheet says `.env stays here` and that remote clones the
   repository. On remote the worktree has the branch, commits, index, status and files the Mac's had, without `.env`
   and `Deploy.KEY`, and the agent resumes its session there; the Mac's worktree is kept as it was and locked `moved
   to remote <move id>`, and the stash stays on the Mac. A turn on remote reaches the home's state and transcript.
2. **Move the robot on main.** `kanban` moves, and the move converts main into a worktree on a new branch `kanban`,
   staged and unstaged apart, leaving main clean with its stash; `node_modules` is named and never travels.
3. **Worker restart.** A restart of the worker's unit keeps each agent's process. One that stops tmux too, as a
   reboot does, ends them, and the robots inside the idle limit resume there on their own.
4. **Home down during work.** With the home's unit stopped, two turns typed on remote wait in its outbox. Once the
   home starts, it takes each once and in order, from its first answer on.
5. **The fault matrix**, below.
6. **Return through a dirty Mac worktree.** A return refuses an edit made on the Mac since the move, with its exact
   sentence. Once it is undone, `agent` comes back with the worker's commit and changes, `.env` and `Deploy.KEY`
   still on the Mac, the Mac's worktree unlocked, the worker's locked, and the session as the worker left it.
7. **A reviewer started while the Mac sleeps.** With the home stopped, `svall` on remote, as `kanban`'s agent would
   run it there, starts a reviewer and four more robots and refuses a sixth, and the worker journals each; the home
   applies them in order once it is back, each in a cell of its own.
8. **The scribe over a robot on the worker.** A sweep from the home notes `kanban`, read on remote.
9. **A docs conflict.** `kanban`'s notes changed on both machines while apart keep the Mac's text, with remote's as a
   conflict copy named in the robot's note.
10. **Files over the link.** The home reads `kanban`'s branch, changed files and a file on remote, and a write is
    refused read-only.
11. **A delete while the worker is down.** With remote stopped, `kanban` keeps the last screen remote sent, and the
    home closes the reviewer at once. Once remote is back the reviewer's window is gone, neither state holds it, and
    its worktree is locked `closed robot <id>`.
12. **The agent setup mirror.** The home's Claude has two MCP servers with keys and one that reads a variable. One
    key is ticked for remote and the variable set there with `svall worker env`; a robot moves there; the key is
    unticked while it runs. No file on remote ever holds a key not ticked.
13. **The user's ssh config.** Local's `~/.ssh/config` for remote forwards an agent, binds a port on local and runs a
    `RemoteCommand`, its `Host *` forwards a port a listener on local already holds and runs a command of its own, and
    the home restarts under it. The link comes up, its master binds nothing and forwards the agent to no session on it,
    even one that asks; a terminal's attach, over the master or as a login of its own, gets no agent, runs its own
    command and binds nothing; and `host add` of remote again passes, its probe over a forward past the held port.
14. **A robot started on the worker comes home.** `svall robot new` on remote starts `scout` in a worktree of its
    own there, which commits and changes files; moved to the Mac, it lands in a new worktree of the Mac's clone at
    the same place, with the worker's commit, changes and session, the Mac's main checkout still on `main`, and its
    worktree on remote locked.
15. **A dial-out worker.** Local's ssh to remote is blocked first, so the link can only come from remote. Over remote's
    own ssh to local, `svall fleet enroll-worker` there records remote as a worker that dials in and prints its token,
    which goes on stdin to `svall worker enroll --home-ssh` on remote. The link comes up over the socket sshd makes in
    local's fleet home, `srw-------`. The first push since remote began to dial keeps the file of its own that it replaces
    under `mirror-backup/<date>/`, owner-only, which `fs.read` refuses as it reads the agent setup beside it, and leaves a file only remote has; a second push keeps no copy; a
    `machines.copySetupFrom` from a window on local lands remote's file on local and keeps what it replaced there. A server such a copy brings reads its variable from local's `.env`, in a robot local starts after it, and a push that fails on remote is told by `home.setup` there until one lands. `faults` moves to remote and `svall status` on local shows it there, and a restart
    of remote's daemon and then of local's each relinks, local's with no new dial. A window's side of remote's daemon names its home, reaches its API over the forward it makes, holds the last screen of a robot on the home, and with local's daemon killed and its port file left answers unreachable, until it is back. With remote's dial cut and its tunnel killed, local marks remote
    unreachable, and links again once remote can dial. With remote's master frozen, which ssh alone feels, sshd's old
    listener still takes local's next stream, which no hello answers; within seconds of remote's next dial, local gives
    that stream up and links. With local's daemon stopped, a socket removed under remote's live master is bound again at
    its next beat, the socket a killed tunnel leaves refuses, and remote's next dial replaces it. `faults` then moves back.
    A window's daemon side runs here too: remote's daemon names local as its home and how to reach it, local's API answers as the home over the
    forward it makes, with each machine's role, and no log there holds local's token.
16. **The home moves to remote.** Local's ssh in from remote is blocked first, so what links them after can only be
    local's dial. A fleet past what a move carries is refused at the check, with nothing moved. Mission control's robot
    goes first with the move engine, with the phone local serves with no one asking, then `svall fleet home set remote`: both
    machines keep their tmux windows, one daemon answers as the home and the other as its worker, the phone serves from
    remote under the same pass and logins and local's link serves at most as remote's fallback, a push subscription and the pass came along, local
    keeps its old state and docs, and nothing staged stays on either machine. The check names a path of `fleet.json` that
    remote says it lacks and passes, and not one it has; that path goes in as `~/…`, a repo's notes take the name its path
    has on remote, and `svall --host remote status` on local lists every robot. The agent setup follows the home: what a
    Copy wrote on local before it left is copied before the first push takes it, a change on remote lands on local with
    that copy standing and a file only local has staying, a Copy from local lands on remote, which keeps what it
    replaced, and a seed of a home that holds a setup is refused. Then `agent`, in a clone, which went through the move
    as local's robot at the generation it had, moves to remote and back from the home. Each way the home's record at the
    next generation, both journals, its worktree, one agent on its session, one window and a turn through the home hold.
17. **The home move's fault matrix**, below.
18. **The home comes back.** `svall fleet home set local` from local: the check names a path that local says it lacks
    and passes, the repo's notes go by local's path again, remote is a worker again with its robots, a change
    on local lands on remote, a Copy from remote lands on local, which keeps what it replaced, then a robot moves each
    way on the home that came back.
19. **A machine set up first takes a join.** `svall -p joined fleet join` on remote makes a fleet that holds nothing,
    whose first start gave it an id of its own, a worker
    of the home on local, under the home's fleet id, ending on its first snapshot; a fleet that holds anything is
    refused. Then a third machine of no fleet, `<prefix>-server`: `svall -p mac2 host add --as-home` from local leaves it a
    home and enrols no one, `svall -p mac2 fleet join` makes local's empty fleet its worker, and the server reaches it over
    that dial. A server as a real setup leaves it holds no agent setup: the join says so and copies nothing, the server
    pushes nothing over local, and a seed through the Copy lands, after which it holds one. A fleet on remote joins the same
    server: it reaches both over their dials, and again past its restart, and that one is then removed.
20. **Terminals across a dropped master.** A window on local holds three terminals attached to robots on the home on
    remote the way the app attaches them, over local's ssh master, and a tmux on local stands in for the terminal. The
    master is killed: every terminal ends, the daemon opens the master again, each comes back to its own pane with its
    process unchanged, and an OSC 52 copy in a far pane reaches the terminal.
23. **What the fleet may use of remote.** `host add` left no limit. `svall host limits remote --cpus 1 --memory 1G` on
    local puts both in the cgroup of remote's unit (`cpu.max`, `memory.max`, and `memory.swap.max` 0) and in its unit file with no restart, and
    more cores than remote has is refused. A process in a robot's pane there, marked as the one to stop first, takes
    memory until the kernel kills it; the daemon, tmux and every other pane run on, a window on the home hears
    `machines.limitHit` naming remote, and `host limits` and `svall doctor` count the hit, each daemon answering for its own machine. The default then holds through adding remote again, which
    shows the limit and asks nothing, and, when steps 16 and 18 run, through the home's move to remote and back.
24. **A machine added with its limit.** `svall host add limited --limits 1,1G` from local makes a fresh machine,
    `<prefix>-box`, a worker, and its `limits` step sets them without asking. There `node.json` holds them, the unit
    file has `CPUQuota=100%`, `MemoryMax=1024M` and `MemorySwapMax=0`, its cgroup the same, and `svall fleet limits`
    says `applied`; all of it holds again after `svall host upgrade limited`. The machine is then forgotten and removed.

Steps 1, 2, 5, 6, 14 and 16 also check that the bare repository on remote is untouched: a move never pushes.

### The fault matrix

Step 5 moves `faults` out to remote and back with a fault at each phase of a move, in both directions: 6 phases, 2
faults and 2 directions, 24 moves. Before each, `faults` is moved to the side the move starts from.

| Phase | Commit | A fault there ends the move |
| --- | --- | --- |
| `rest` | pre | aborted: the robot runs where it was |
| `bundle` | pre | aborted |
| `prepare` | pre | aborted, but a drop on the way back, where the prepare is this Mac's own, ends done |
| `commit` | post | done: the robot runs on the destination |
| `activate` | post | done |
| `release` | post | done |

- **Home kill.** The trigger stops the home's daemon at the first write of the move's journal at that phase, then
  SIGKILLs it; systemd starts it again, and the move goes on from its journal.
- **Link drop.** A root agent on remote (`machine.mjs link`) drops every packet to and from port 22 with iptables, and
  the harness restores the link once the move's `svall` gives up or ends.
- **The trigger.** `machine.mjs drive` runs `svall robot move` on local and watches `journal/moves` there, stopping the
  daemon at each journal write until it has read the phase, so the fault lands at that phase.
- **Afterwards**, once the move has ended, by itself or after `--retry` or a restart: both journals end `done` or
  `aborted` as above; the robot runs on one machine alone, with one agent on its session and one window, and both
  machines' records agree. An aborted move leaves the source's worktree unlocked and as it was, and no worktree of
  the move on the destination.

### The home move's fault matrix

Step 17 kills a process at each operation boundary of a home move, in both directions, then does what a person does:
starts what the kill left down and runs `svall fleet home retry` or `abort`, in turn, until the move is over. A boundary
the run never reached fails it. The kills come from a `home-fault` file in the fleet home, read only where
`SVALL_HOME_FAULTS=1`, which the image sets for commands, ssh and the daemon's unit.

| Direction | Where | Boundaries |
| --- | --- | --- |
| local to remote | remote's `fleet adopt` | `adopt.staging`, `staged`, `stopped`, `installing`, `file`, `dropped`, `registry`, `installed`, `started`, `committed` |
| local to remote | local's driver | `move.paused`, `move.marked`, `move.joined`, each with the phone on |
| local to remote | local's daemon | `mark.written`, `enrol.written`, `join.kept`, `state`, `docs`, `worker`, `done` |
| remote to local | local's driver | `deliver.owed`, `move.marked`, and each `adopt.*` as above, which runs there |
| remote to local | local's daemon | `deliver.told` |
| remote to local | remote's daemon | `mark.written`, `enrol.written`, each `join.*` |

- **A kill in the recovery of a kill**, each way: `restore.restarting`, `restore.file` and `restore.done` past
  `adopt.dropped`, `abort.recorded` past `adopt.stopped`.
- **A driver killed past its copy** (`move.copied`), going out, with the phone on. Nothing is marked, so its daemon thaws and
  serves again with no one asking. What it staged stays on remote, closed to a typed `svall fleet adopt`, until the next move
  gives it up.
- **Mission control comes back**, each way: its robot goes ahead, the move stops at `adopt.stopped` and is called off, the
  robot stays where it went, and `svall fleet home crew-back` returns it to the home in the same conversation.
- **A link drop between mark and adopt**, each way, ended by retry and by abort. The driver stands still at `move.marked`,
  local's packets to remote's port 22 are dropped, and it goes on. Going out, local stays frozen and remote takes nothing.
  Coming back, local takes the fleet and owes remote the outcome, and remote stays frozen until the link returns.
- **A kill inside the tar's extraction**, each way: a `tar` standing in on that machine unpacks one file, then kills itself
  and the `svall` that ran it. Nothing is marked, so the old home goes on as the home. A driver that died with its tar
  leaves the half unpacked folder, which a retry calls off on finding the old home never frozen.
- **A delayed adopt against an abort.** A status on an id never heard of, from no home named, waits and writes nothing. From
  the home the machine serves it refuses the id for good, and the adopt that comes later is refused. Then the same with a real
  archive: `svall fleet export` on local, a stage on remote and an abort from local's id, which takes the archive with it. An
  adopt with the move's key and a second stage then answer `not-adopted`.
- **Afterwards**: exactly one daemon answers as the home and the other names it; every window on either machine stands;
  no marker, owed outcome or staged folder stays; every journal of a move ends `done` or `aborted`, or holds `released` alone
  on an old home the move let go; the home holds the fleet's `push.json` and pass; and the home's phone link serves, the other machine's at most as its fallback.

A move needs the daemons it moves between, so a failed check does not stop a step: a run that seems to hang there is
often a failed drive waiting to settle, and `run.log` says which. `--points` narrows the matrix while working on one.

### The CI job

`.github/workflows/ci.yml` job `placement` runs `pnpm integration:placement` on `ubuntu-24.04`, which is x86-64. When
it fails, it scans the output folder with `release-scan.mjs --secrets-only` and uploads it only if the scan passed.

The run uses the Docker host's own architecture: arm64 on an Apple Silicon Mac, x86-64 on the runner. It cannot run
under user-mode emulation, such as Docker's qemu binfmt on an arm64 host. There every process reads as
`qemu-x86_64`, so the rest classifier finds every terminal busy and every move refuses. An x86-64 run needs an x86-64
Docker host, such as a full-system x86-64 VM (see [x86-64 on an Apple Silicon Mac](#x86-64-on-an-apple-silicon-mac)).

### What this run does not cover

- **Mac ↔ Linux.** The home here runs the Linux companion build, and GitHub's macOS runners cannot run Linux
  containers. The Mac's launchd, the app and Mac-to-Linux paths are covered by a manual run on real machines.
- **Real agents.** Real Claude Code, Codex and OpenCode need logins. The mocked Claude speaks the same hooks and
  transcript layout; `pnpm compat` checks each new release's session layout and flags.
- **Other agents' moves.** The run moves Claude robots only: the mocked OpenCode (`scripts/integration/opencode.mjs`)
  answers just the version and login probes, and `packages/svalld/test/placement/move.test.ts` moves an OpenCode
  session against fakes.
- **Tailscale.** The containers talk over the docker network.
- **Fresh installs.** Installing on a clean machine with no Node, `host upgrade` and `setup --rollback` are the
  fresh-install run's, below. `host upgrade --rollback` runs in neither.

## Fresh installs

`scripts/integration/fresh-install.sh` provisions a clean Ubuntu 24.04 machine as a user does: with the controller
the Mac app carries, from the companion archive that controller's manifest pins. `host add` makes the machine a worker
of the controller's fleet, then the run upgrades it to a second release and rolls it back.

### Run it

```sh
colima start                                   # if Docker is not already running
scripts/integration/fresh-install.sh --out /tmp/fresh-install
```

| Option | What it does |
| --- | --- |
| `--release <dir>`, `--upgrade <dir>` | Use these two releases, each a folder `scripts/release-build.sh` wrote, instead of building both from the checkout. Only macOS builds them, so elsewhere both are needed. A release built with `--url-base http://127.0.0.1:<port>/<path>` is served from its folder and downloaded, one built with `--url-base companions` carries its companions as Svall.app does, and any other is installed by path. |
| `--out <dir>` | Where the logs go (default a new folder under the system temp folder). |
| `--prefix <name>` | Name the machine `<name>` (default `svall-fresh-<id>`, unique to the run). A name already in use is refused. |
| `--keep` | Leave the machine running, and the controller's home and ssh files in place. |

Without `--release`, the script builds the checkout twice with `scripts/release-build.sh`: as its `git describe`
name, carrying its companions as Svall.app does, and as that name with `-next`, pinning its companions on a free
loopback port, so `host add` takes the app's route and `host upgrade` downloads. The machine runs on the Docker host's
own architecture, as the placement run's do. It exits 0 when every check passed, and prints `PASS` or its `FAIL` lines
per step, like the placement run. The output folder holds `run.log`, the NDJSON of `host add` and `host upgrade`, the
JSON of the rollback and of each `host doctor`, a `.machine.json` per stage with what the checks read on the machine,
`served.log` with each download, and `machine.log` with the units' logs.

### What it checks

1. **The controller the app carries.** Each release folder holds the controller tree, packed as
   `svall-controller-<version>-darwin-<arch>.tar.gz`, and the companion archives. The run unpacks the tree and
   checks that its manifest pins this architecture's companion archive by name and digest.
   - On a Mac the tree runs through its own shim and Node.
   - A Linux runner cannot run the Mac's Node, so there the tree's `lib/svall.mjs` runs on the runner's Node 24,
     with `SVALL_RELEASE_ROOT` at the tree: the same code, manifest and signers.
2. **A clean machine.** It is the `machine` stage of `scripts/integration/Dockerfile`: systemd, polkit, sshd, tmux
   3.4, Git and the `tailscale` double, and no Node.
   - The run makes one account whose home is the controller's home, a folder of its own under `/var/tmp` on both. It
     is short enough for the fleet's socket paths, which hold at most 107 bytes, and outside `/tmp`, which the
     machine empties when it starts again.
   - The account logs in with a key made for the run, and lingering is off.
   - No `node` exists anywhere on the machine, and the home holds only Ubuntu's skeleton.
   - ssh from the host reads only the run's own files. A wrapper first on the controller's PATH runs ssh with `-F` on
     a config that names the run's key and known_hosts, and no agent.
3. **`svall host add`** from the first release.
   - A release whose manifest pins its companion on this host's loopback takes no `--release`: the controller looks
     the companion up in its manifest, downloads it from the run's server, checks its digest and caches it. The
     release step names that URL, and the cached file is the pinned companion.
   - A release that carries its companions, as Svall.app does, takes the same route from its own tree: the release step
     names the companion's `file:` URL inside it.
   - Any other release is installed by path, with `--release` and `--allow-unsigned` only for an unsigned build.
   - Whichever route, the release step says whether the release is signed, as its manifest does.
   - Every step is `ok` but the advice a fresh machine gets: Claude Code, Codex, OpenCode and `gh` not installed,
     `versions` skipped with no agent to compare, and `mirror:unchecked`, as no daemon runs on the controller. The
     linger step turns lingering on, and the tmux step finds the release's own. The limits step sets no limit, with no
     one to ask, and hands the app the machine's size and the default it asks with.
   - The enrol step makes the machine a worker of the controller's private fleet, whose `fleet.json` the run writes
     first, as Svall's first start does.
   - The JSON result's `actions` are exactly the three installs, the things the text line `fresh has 3 things to fix`
     counts, and its `setup` the one `mirror:unchecked` row; `gh` is advice and counts for none.
4. **A restart with no login.**
   - The private fleet's svalld unit, which runs the worker, is active and enabled.
   - It runs the release's own Node (`/proc/<pid>/exe`), with `SVALL_RELEASE_ROOT` at `releases/<version>`.
   - `current` and `~/.local/bin/svall` lead to that release.
   - There is no `node` outside the releases and no `pnpm-workspace.yaml` anywhere.
   - `svall host doctor` fails nothing, and its systemd, worker, linger, svalld, release and home checks are `ok`.
     The release check names the release the machine runs and whether the machine reports it signed, as the
     manifest does.
5. **`svall host upgrade`** from the second release's controller, by the same route rule as step 3: every step is
   `ok` but enrol, which finds the machine this fleet's worker already, there is no rollback, and step 4's checks pass
   against the second release, with both releases kept.
6. **`svall setup --rollback`**, run over ssh on the machine: `current` goes back to the first release, the unit
   restarts, setup itself finds the fleet's daemon answering from that release, and step 4's checks pass against the
   first release. `host doctor` from the first release's controller agrees.
7. **Made home by adopt.** The far half of a home move on the machine as a worker: `svall fleet export` on the controller,
   which runs no daemon, with the hash of a key in its manifest, then `svall fleet adopt --stage` over ssh. `svall fleet adopt`
   with no key on stdin installs nothing; with the key the machine answers as the fleet's home, with no `worker.json` and no
   `--worker` in its unit.
8. **`svall host upgrade` of that home** to the second release: the machine stays the home, enrolled as nothing, runs
   that release, and a robot started there keeps its window and its process.

### x86-64 on an Apple Silicon Mac

The fresh-install run does not work under Docker's user-mode emulation (see above). A full-system x86-64 VM runs it,
slowly:

```sh
brew install qemu lima-additional-guestagents
colima start -p x64 --arch x86_64 --vm-type qemu --cpus 8 --memory 8
DOCKER_CONTEXT=colima-x64 scripts/integration/fresh-install.sh --out /tmp/fresh-install-x64
colima delete -p x64
```

## Release builds and the archive scan

`scripts/release-build.sh --out <dir> --version <id> --url-base <url>` builds what a release publishes, on macOS
only, as the controller build is:

- the phone bundle, then both companion archives;
- the controller tree, whose manifest names each companion at `<url>/<archive>` with its digest, packed as
  `svall-controller-<id>-darwin-<arch>.tar.gz`.

With `SVALL_RELEASE_KEY` set, every manifest is signed; without it, every manifest is marked unsigned. A key
`scripts/release/allowed_signers` does not list stops the build before any archive is built. The script ends by scanning
the three archives, and a hit fails it.

`scripts/release-build.sh --sign <key> --out <dir>` signs, in place, the archives a build without the key left in
`<dir>`. It takes no `--version` or `--url-base`. It signs the companions first, as the controller's manifest pins
their archives' digests. Each archive is checked as an installer checks an unsigned one, loses its unsigned mark, and
is signed and packed again.

`scripts/release-scan.mjs [--secrets-only] <archive or folder>...` exits 1 on any of:

- **Secrets:** private keys, including one inlined in a bundle with escaped line breaks; Anthropic, OpenAI, GitHub,
  AWS, Slack, Google, npm and Tailscale keys; and JWTs, such as Codex's login tokens. Files named like credentials
  count too, such as `.credentials.json`, Codex's `auth.json`, `id_ed25519`, `*.pem`, `.npmrc` and `.env`. The report
  names the rule, never the secret.
- **Developer paths:** any `/Users/` path, and the builder's home, checkout and temp folder. A folder of one
  component, such as `/tmp`, names nobody and is not looked for. In `node/`, the upstream runtime whose digest the
  build checked, only the builder's own paths count, as Node's own builds carry their build machine's `/Users/admin`.
- **Checkout dependencies:**
  - a module the bundles or hooks import or require that is not a Node builtin and not inside the release, including
    one a dependency only tries for, as Node would look for it in every folder above the release;
  - a link out of the release;
  - a `node_modules` or `.git` folder.

`--secrets-only` is for logs, which name their machine's paths by design: it keeps the secrets rules, file names
included, and drops the rest.

## The release workflow

`.github/workflows/release.yml` runs on a tag `v[0-9]*`:

| Job | Runner | What it does |
| --- | --- | --- |
| `key` | `ubuntu-24.04` | Checks the key before anything is built: an OpenSSH key without a passphrase whose public half is in `scripts/release/allowed_signers`. Says whether the tag is signed. |
| `tmux` | `ubuntu-24.04` (x64), `ubuntu-24.04-arm` (arm64) | Builds the tmux each Linux companion carries, in an Ubuntu 22.04 container on its own architecture. |
| `build` | `macos-latest` | Needs `key` and `tmux`, and never holds the key. Runs `release-build.sh` twice: for the tag, and as `<tag>-next`, the release the fresh installs upgrade to, which is never published and pins its companions at `http://127.0.0.1:8765/upgrade`. Restores no cache on a signed tag, so a signed release downloads its own pinned Node. Passes both to the other jobs as workflow artifacts, kept for one day. |
| `sign` | `macos-latest` | Runs only with the key. Signs both builds' archives with `release-build.sh --sign` and puts them back in place of the unsigned ones. |
| `fresh-install` | `ubuntu-24.04` (x64), `ubuntu-24.04-arm` (arm64) | Needs `build`, and `sign` unless a run without the key skips it. Runs `fresh-install.sh` with both releases. `host add` installs the tag's companion by path, as its GitHub URL does not resolve before publish; `host upgrade` downloads the `-next` companion from the run's loopback server. |
| `publish` | `ubuntu-24.04` | Needs `key` and `fresh-install`. With the key, it lists every archive in `SHA256SUMS`, signs that with `ssh-keygen -Y sign`, checks the signature against the committed `scripts/release/allowed_signers`, and adds the archives, `SHA256SUMS` and its signature to the tag's GitHub release, which `pnpm release` made with the DMG. For a tag pushed without one, it creates the release itself, kept off Latest since it has no DMG. Without the key, or for a tag with a `-`, it notes that the dry run passed, and uploads nothing. |

- **Signing.** The `SVALL_RELEASE_KEY` secret holds the private key. Only one step in each of the `key`, `sign` and
  `publish` jobs names it, never one in `build`, so nothing `pnpm install` or the bundlers run can read it. Each such
  step writes it to a 0600 file and deletes it when the step ends. The `sign` job signs the manifests inside the
  archives before any other job takes them, so the archives the jobs test are the ones published. Every action runs
  at a pinned commit.
- **The signers.** `scripts/release/allowed_signers` lists the release key and its offline backup. The `key` job
  fails at once, naming the file, when the secret is not an OpenSSH key without a passphrase or its public half is not
  listed there. See [Release integrity](security/workers.md#release-integrity) for retiring a key.
- **Dry run.** A tag in a repository without the secret builds and fresh-installs everything, and
  uploads nothing. A tag with a `-`, such as `v1.0.0-test1`, does the same, signed when the secret is there.
- **Logs.** A failed job's logs are scanned with `--secrets-only` before they are uploaded, and a hit keeps them back.

### What only a real runner can prove

Actions jobs do not start on this repository (billing), so these steps have run only as the local scripts they call:

- the upload: `gh release create` with the job's token, and a signed tag end to end;
- the native x86-64 and arm64 Linux runners;
- workflow artifacts passing from the macOS jobs to the Linux jobs;
- the `sign` job's upload over the build's artifacts, and the fresh-install job running when a run without the key skips it;
- the fresh-install job's server on the runner's `127.0.0.1:8765`, which needs nothing else listening there;
- the Mac controller's `svall.mjs` on a Linux runner's Node, which has run only on a Mac's Node;
- the build on a macOS runner, which downloads the pinned Node on a cache miss.

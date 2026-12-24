# Moving a robot

Each robot runs on one machine: the fleet's home, or a Linux machine [added as a worker](setup.md) of the fleet. A new robot starts on the home, or on a
worker you choose in **New robot** ([what the window shows](home.md#what-the-window-shows)). The home is this Mac unless the fleet has
[a home on a server](home.md); sentences quoted here are as a Mac home shows them. A robot you
move to a worker keeps its conversation, its branch, its commits and its uncommitted changes, and keeps working while
the home is away. The fleet stays on the home: its islands, map, notes, phone and mission control. A worker runs robots
and nothing else, and keeps its own clone of each repository its robots work in.

Robots on different machines share islands, cards, the map, the board and the keyboard flow. A robot on a worker names
its machine on its board card, token, sidebar row, side card and terminal card, and keeps its board column; `svall robot run`, `read`, `wait` and
`revive` reach it there, and its terminal attaches over the home's own ssh connection to the worker. Its Files,
Changes and Resources read its files on the worker, read-only: it edits them in its terminal, and **Shell on linus-vault**, on
its card and each pane's machine line (**Open terminal** on the shelf's foot), opens a terminal on the worker with a `cd` to its folder typed at
the prompt: press Return to go there. Finder is not offered: a path there can name another file here, so the app's shell
opens one only for this machine. A file or folder in the robot's context opens the same terminal; a path added to it,
`~` included, is looked for on the worker, as its files are read there, so the worker must be reachable for that edit. The Usage
panel counts the robots on each worker too, read on the worker where their
transcripts are, and shows each login's limits under its email: a worker logged in to another Claude Code or Codex
account than the home's adds that account's limits beside the home's, and machines on one account show it once. A
worker that does not answer within 5 seconds is left out, and the home's own limits still show. The
scribe names, notes and links a robot on a worker, and places it on the board, as it does one here: the home asks, the
worker reads the transcript, and the home writes the answer.

A file dropped on a robot's terminal has its path typed at the prompt, as Ghostty types a drop, several files' paths on
one line; an agent that reads image paths, as Claude Code does, attaches the image. For a robot on a worker the file
goes there first, through the home's daemon and its link to the worker, and lands in a folder of its own in
`/tmp/svall-drop-<uid>` there, readable by you alone; its path there is what is typed. **⌃V** in that terminal, while
what you copied is an image and no text, does the same with the image as `pasted-image-<date>-<time>.png`, where the
agent would look for it in the worker's clipboard, which a server has none of. ⌘V, and a paste of text, are never sent
anywhere. Each file may be at most 100 MB, and a folder is not sent; a drop to a robot that is moving, or on a worker
the home cannot reach, says so ("linus-vault is not reachable") and types nothing, as does one the worker has no room
for in `/tmp`. A drop folder there is removed a week after it came, when the next drop lands.

## Moving one

On the robot's card, choose **Move to linus-vault** (one for each worker that answers), or **Move to** the home's name, **Move to this Mac** where this Mac is the home, on a
robot that runs elsewhere. The sheet says in one line what travels, such as

> session 564 KB · branch kanban: 2 commits not on origin, 3 changed files · storefront on linus-vault: will clone (first time)

and **Move** runs it. Moving back, the line counts what comes back from the worker the same way. While the move runs,
the sheet shows a line for each step as it happens: check, rest, pack, carry, land and start. A step that fails says so
in one sentence, with **Check again** when the move was refused, else **Try again**: before the robot lands it is back
where it was, and after, the move goes on from the step that stopped. A move that went through ends with **Done**. From a terminal:

```sh
svall robot move <id> --machine linus-vault    # to the worker
svall robot move <id> --machine local          # to this machine
```

It prints the sheet's line, then the move's id once the robot is the destination's. A refused move exits 2 with the
reason and the action. To a worker, it lists between them what of the robot's [agent
setup](setup.md#your-agent-setup-on-the-machine) will not work there yet: its agent's servers (yours, its plugins' and
those of the project it works in), its agent's config file, and the variables, logins and programs those need, each
with the one thing to do, as `svall host doctor` lists them; `--json` gives them as `setup`:

```
2 parts of kanban's agent setup will not work on linus-vault yet:
  linear  keys not copied (env.LINEAR_API_KEY)  → svall host consent linus-vault claude:mcp:linear on
  notion  not logged in                         → ssh -L 3118:localhost:3118 ada@vault, then MCP_OAUTH_CALLBACK_PORT=3118 claude, /mcp
```

What runs only on a Mac, or you ticked as not needed there, ends the list in one line and is not counted.

`--interrupt-after <duration>` (such as `30s`, or `0`) interrupts what still runs after that long, `--carry <file>`
takes a credential file such as `.env` along, `--own-worktree` gives a robot on a main checkout its own worktree
(check 3), and `--retry` runs the robot's current move again from the step it stopped at.

In the app, once the robot lands with one of them to do, the move sheet's done line says "kanban runs on linus-vault.
2 parts of its agent setup are not there yet.", and its **Show** opens the Machines panel on **Agent setup on
linus-vault**: kanban's rows first under **For kanban**, the rest of the machine's under **Other agents and projects**. The
home reads them over its link, without a check of the machine, which **Check again** runs. With the sheet closed, or for a
move from elsewhere, a toast says "kanban is on linus-vault. 2 parts of its agent setup are not there yet.", and **Show**
does the same. While it runs there, the card's machine line ends in
**Agent setup · 2 missing**, which opens the same list: each row with its copy box, its terminal, a field for a variable, or
a box that says the machine does not need a program. The card counts what kanban's own agent and folders read; the panel's
fold counts the whole machine's and says how many are kanban's.

While it moves the card says "moving" and its terminal "moving to linus-vault…", or "The move to linus-vault stopped"
with **Try again**; opening a terminal, a revive, `svall robot run` and closing the robot are refused with "moving to
linus-vault". A move that stopped once the robot was the destination's lets you close it
([below](#when-something-goes-wrong)). Then the card names the machine, and the terminal reopens on the other machine
with the same conversation, in the robot's folder there.

## The checks

Every check is about this robot alone. A move that cannot happen shows every check that failed, each with its reason
and its own button or action, the first with its details behind it; `svall robot move` prints them one under the other.

1. **The worker is reachable and runs this release.** "linus-vault is not reachable; try again when it is awake".
   One that does not answer in time: "linus-vault did not answer; try again; if it keeps happening, Check it under Machines".
   "linus-vault runs X, this Mac Y; upgrade it under Machines", whose button **Upgrade linus-vault** upgrades it from
   the sheet and checks again, or "update svall on this Mac" when the worker's is the newer. A worker whose state schema or link protocol is not the home's stays linked, with its ssh connection
   and the terminals on it, but nothing else passes until it is upgraded, and its robots show unknown; two builds of
   one release that differ so say "linus-vault runs a different build; upgrade it under Machines". The home greets
   it again every 5 minutes and after `svall host upgrade`.
2. **The robot's agent is installed and logged in there, at the same version or newer.** "Claude Code is not installed on
   linus-vault", "linus-vault runs Claude Code 2.1.299, this Mac 2.1.300; update Claude Code on linus-vault", "Claude
   Code is not logged in on linus-vault; log in to Claude Code there", each with the terminal button but the update, whose button
   **Update Claude Code** runs it there from the sheet and checks again. An OpenCode logged in on neither
   machine runs on a model that needs no login, and passes.
3. **The robot stands in a Git worktree on a branch, or on a main checkout that the move converts.** On a main
   checkout the sheet says so ("your 3 changed files in svall's main checkout move to a new branch kanban"): after
   you confirm and the agent rests, the move makes a worktree under `.claude/worktrees/<robot>` on a new branch
   `<robot>`, carries main's index, working-tree changes and untracked files into it, staged against unstaged as they
   were, and leaves main clean on its branch. The stash list is never touched, and a folder found at that place once
   the move gets there stops it with main as it was. A robot that shares its main checkout
   with another gets its own worktree at main's HEAD instead, which leaves main as it is, since neither robot alone
   can claim its changes: the sheet ticks **Give it its own worktree: two robots share svall's main checkout** and
   says so ("it leaves svall's main checkout for a new branch kanban; the checkout keeps its 3 changed files").
   Unticked, the box stays where it is and **Move** waits for it, as the move refuses without it: "Two robots share svall's
   main checkout; give it its own worktree". The worktree starts at
   the commit the check found, whatever the robot that stays commits meanwhile; the offer is refused while another
   robot moves out of that checkout ("board is moving out of svall's main checkout; wait for the move to finish") or
   for a robot whose folder that commit lacks ("web/new is not in svall's last commit; commit it first"). "kanban is
   on a detached HEAD; check out a branch first". A merge, cherry-pick, revert or rebase under way, or a file marked
   assume-unchanged, refuses, as the move carries none of it: "/Users/ada/code/app/.claude/worktrees/kanban is in the
   middle of a merge; finish or abort it first". A robot on a main checkout given its own worktree moves anyway, and
   main keeps its operation. A robot in no repository, such as a shell in `~`, skips checks 3 to 6 and moves with its
   session only.
4. **The repository is known to the worker.** At the main checkout's place there (`/Users/ada/code/app` on the Mac is
   `/home/ada/code/app` on the worker) it has a clone of the same repository, or nothing and a remote it can fetch
   from with its own credentials. "svall has no remote; push svall to a remote first". "linus-vault cannot read
   github.com/ada/svall; log gh in there", with the terminal button. A shallow clone on the home refuses, as its
   oldest commit is not the root commit a full clone there holds: "svall is a shallow clone; git -C
   '/Users/ada/code/svall' fetch --unshallow". A path in the way is refused with its path, and nothing there is ever
   reset or deleted to make room.
5. **No other robot, on any machine, is on this branch of this repository.** "board is on kanban too; put one of
   them on another branch first". A branch of its name on the worker, checked out or not, that holds commits the
   robot's lacks refuses too: "linus-vault has a branch kanban with commits this one lacks; merge or rename it there
   first". The move checks it again where it applies the branch, and fails before its commit.
6. **What travels fits, and carries no tracked credential.** The patches, untracked files and carried commits come
   to at most 100 MB. An untracked file in the worktree named like a credential in any case (`.env*`, `*.pem`,
   `id_rsa*`, `id_ed25519*`, `id_ecdsa*`, `id_dsa*`, `*.tfvars`, `*.key`, `.netrc`) stays here unless you tick
   **copy .env to linus-vault** in the sheet (`--carry`); the
   CLI names it: ".env stays here". A tracked one that changed cannot stay behind: "untrack or revert .env first". Nor
   can one a carried commit holds, even if a later commit removes it: ".env is in commits that would travel with the
   branch; rewrite them without .env first". A tracked one's deletion travels, as does a change to a tracked template
   (`.env.example`, `.env.sample`, `.env.template`). A robot given its own worktree (check 3) carries none of main's changes, so there only a carried commit
   holding one refuses, and the sheet names main's credential files: ".env stays in svall's main checkout".
7. **The agent is idle, or you choose Interrupt it now.** "kanban is working; interrupt it now". "A command is
   running; move anyway and it ends". In the app the sheet ticks the box for it, **Interrupt it now: kanban is
   working** or **Move anyway and end it: a command is running**, and **Move** takes it; unticked, the box stays where it is and
   **Move** waits for it. A robot waiting on a question moves too: it resumes idle, and asks again when prompted.

Mission control's robots stay on the home and have no move button.

## What travels

- **The session.** Claude Code's transcript and session folder, Codex's rollout, and OpenCode's session, written out
  of OpenCode on the machine it leaves and read into OpenCode where it lands. Each lands at the same place under the
  agent's home there, and the agent resumes it in the robot's folder.
- **The branch.** The commits the worker's clone lacks, as a Git bundle; the staged and the unstaged changes, each
  applied as they were; and the untracked files Git does not ignore, with their modes and links. The first move into a
  repository clones it on the worker from its remote, and carries only the commits the clone does not hold.
- **The agent's setup.** Before every move, and each time it links to the worker, the home copies its agent setup
  there, one way and only what changed since the last copy. That is Claude's `settings.json`, `CLAUDE.md`, `skills/`,
  `rules/`, `agents/`, `commands/`, `keybindings.json`, plugins and the MCP servers in `~/.claude.json`; Codex's
  `config.toml`, `AGENTS.md` and `~/.agents/skills`; OpenCode's config, commands, skills, agents, plugins and
  `AGENTS.md`; and the fleet's agent profiles. A key in them, such as an MCP server's `env` value, travels only once
  you tick it for that worker; until then the rest travels without it. A file whose keys Svall cannot leave out, such
  as a plugin's LSP config with a key in its `env` or a subagent defining an MCP server with one, stays on the home
  until you tick it, and then travels as it is. Logins never travel. Nor do Claude Code's `hooks` and `statusLine` settings, which
  stay as the machine has them, its `env` values until you tick them (a ticked one never replaces a value the machine
  set itself), the settings that run a program for a key (`apiKeyHelper`, `awsCredentialExport`,
  `awsAuthRefresh`, `otelHeadersHelper`), or a git login in a plugin marketplace's URL. Nor does a credential file in
  those folders or behind a link from them, named in any case: `.netrc`, `.git-credentials`, `.npmrc`, `.pypirc`,
  `.pgpass`, `.vault-token`, `.env*`, `*.pem`, `*.key`, `*.tfvars`, `*.p12`, `*.pfx`, `AuthKey_*.p8`, `id_rsa*`,
  `id_ed25519*`, `id_ecdsa*`, `id_dsa*`, `credentials.json`, `credentials.toml`, `token.json`, `token.pickle`,
  `service-account.json`, `client_secret_*.json`, Docker's `config.json`, gh's `hosts.yml`, or anything under `.aws`,
  `.ssh`, `.gnupg`, `.kube`, `.azure` or gcloud's `~/.config/gcloud`, wherever a link puts those. A file under
  `mirror-overrides/` in the fleet's home on the worker (`~/.svall` for the private fleet, `~/.svall-<fleet>` for
  another) is merged last and wins. See
  [Your agent setup on the machine](setup.md#your-agent-setup-on-the-machine).
- **Trust of the folder.** The first move into a clone on the worker trusts its main checkout, and so every worktree in
  it, in the agent's own settings there (Claude's `~/.claude.json`, Codex's `config.toml`), while no agent of that kind
  runs there; otherwise the agent's "Trust this folder?" question is answered for it as it opens, Enter only once the
  trusting choice is marked. A question it cannot read so is yours: the robot's note says its terminal asks. Mission
  control's folder is trusted so wherever its robots land, on the home coming back too, and on the home a robot coming
  back has its question answered so. Bypass-mode consent
  and Codex's trust of Svall's hooks are yours to give, once per machine.

## What stays

- The worktree the robot left, kept and locked (`git worktree lock`, with the reason `moved to linus-vault <move id>`).
  Nothing in it is changed or deleted.
- Stashes, refs other than the branch, and ignored files, such as `node_modules` ("node_modules is not carried"):
  dependencies and build output are the destination's to rebuild.
- A credential file you did not tick.

A move never pushes: commits travel in the bundle, and the remote's branches are as you left them.

## Moving back

Moving back is the same move the other way. The worktree the robot left on the home is compared with what the move
recorded:

- A branch that moved refuses: "kanban moved on this Mac since the move; merge or rename it".
- Another branch of the robot's branch's name on the home, holding commits the worker's lacks, refuses: "this Mac has
  a branch fix-login with commits this one lacks; merge or rename it there first".
- A branch on the home that git cannot keep beside the robot's, one spelled the same but for case, which macOS's file
  system takes for one, or one whose name is a folder of the other's, refuses: "this Mac has a branch Fix-login, which
  it cannot keep beside fix-login; rename one of them first".
- A worktree that changed refuses: "changes on this Mac in /Users/ada/code/app/.claude/worktrees/kanban since the
  move; stash or commit them". It is looked at again right before it is reset.
- An OpenCode session the home's OpenCode went on with refuses: "OpenCode went on with session ses_… on this Mac
  since the move; save it with opencode session export, then delete it". A move out refuses the same way for the
  worker's copy.
- A git operation under way in the worktree there, or a file marked assume-unchanged, refuses as check 3 does on the
  way out.
- An agent working there, or a command running in its shell there, refuses as check 7 does on the way out: "kanban is
  working; interrupt it now", "A command is running; move anyway and it ends". Choosing it (`--interrupt-after`)
  interrupts what still runs there after that long, then rests it.
- The robot's agent on the home refuses as check 2 does the worker's: "Claude Code is not installed on this Mac; on this
  Mac, run curl -fsSL https://claude.ai/install.sh | bash", "This Mac runs Claude Code 2.1.299, linus-vault 2.1.300; on
  this Mac, run claude update", "Claude Code is not logged in on this Mac; on this Mac, run claude auth login". Run it in a
  terminal here, then **Check again**.
- A worker that sends no sheet of what comes back refuses: "linus-vault did not answer the move sheet in 30 s; try
  again", or on a release without one, "linus-vault runs a release without move.sheet; upgrade it under Machines".

Otherwise the worktree is reset to the commit it was left at, unlocked, and the robot's work from the worker is
applied to it: its commits, its staged and unstaged changes and its untracked files. The worktree it leaves on the
worker is then locked the same way, and the next move there takes it back by the same rules.

A robot started on the worker, one that went on in another worktree there, or one whose worktree on the home is gone
and no longer listed by git comes back into a new worktree of the home's clone, at the place the worker's has in its
clone, and its work is applied to it the same way. A worktree it left elsewhere on the home is unlocked and kept as it
is; one whose folder is gone stays locked, so no prune drops git's record of a copy moved elsewhere. Before anything
moves, the way back refuses:

- A robot in the worker clone's main checkout: "scout works in app's main checkout on linus-vault; give it its own
  worktree on linus-vault first".
- No clone at that place: "app is not cloned on this Mac; git clone 'git@github.com:ada/app.git' '/Users/ada/code/app'".
  On a far home, **New robot** on the robot's island clones it there ([A fleet whose home is a server](home.md#what-the-window-shows)).
- Something else there: "/Users/ada/code/app on this Mac is not a clone of app; move it out of the way first".
- A shallow clone of app there: "app is a shallow clone; git -C '/Users/ada/code/app' fetch --unshallow".
- A folder at the worktree's place: "/Users/ada/code/app/.claude/worktrees/scout on this Mac is in the way; move it out
  of the way first".
- A worktree git still lists at that place, or on the robot's branch, whose folder is gone, the one the robot left
  included: "git on this Mac still lists /Users/ada/code/app/.claude/worktrees/kanban, whose folder is gone; git
  worktree repair <its new place> if you moved it, else git worktree unlock '/Users/ada/code/app/.claude/worktrees/kanban'
  && git worktree remove '/Users/ada/code/app/.claude/worktrees/kanban'", the unlock only for a locked one. Git cannot
  tell a folder moved from one deleted, so the way back leaves its record alone.
- The robot's branch checked out on the home, its main checkout included, or being rebased or bisected there: "scout
  is checked out in /Users/ada/code/app on this Mac; check out another branch there first". The way back never changes
  a checkout's branch here.

## While the home is away

A robot on a worker keeps working while the home is out of reach, and `svall` in its terminal answers from
the worker:

- `svall robot new` starts the robot on the same worker, the home awake or not; mission control is refused: "mission
  control stays on this Mac; start it on another island". While the home is away, `--cwd` must be inside a clone the
  worker has ("/home/ada/notes is not in a clone on linus-vault; while this Mac is away a new robot starts in one"), the robot's note says
  "started on linus-vault while this Mac was away", and the worker starts at most five robots until the home answers
  again; the sixth: "linus-vault has started 5 robots since this Mac last answered; wait for it".
- `svall robot update` changes the name, note, context and instructions of a robot on the worker; `svall robot seen`,
  `svall robot close` and `svall robot run`, `send` and `read` reach the robots on it. `--report` on `robot new` or
  `robot send` gets the sentence below, as the home keeps the reports.
- `svall island create` makes an island on the worker, and `svall island update` changes an island's name and
  description; folding or unfolding one is taken too. `svall island delete` deletes an island no robot stands on in the
  fleet as the worker holds it; its docs stay until the home takes the delete. Mission control, a new island with
  `--context`, and any other change to an island get the sentence below.
- `svall status`, `robot show` and the other reads answer from the fleet as the home last sent it, with the worker's
  changes the home has yet to take over it.

With **Phone while this Mac is off** ticked for a worker ([how](setup.md#the-phone-while-the-home-is-off)), the phone
keeps working too. Its Home Screen app keeps a copy of its page; when the home does not answer within 2.5 seconds, it
opens that copy and connects to the worker's own phone link, in the same app and without pairing again. Through the
worker:

- its robots work as usual: terminal, keys, prompts, approve and deny, revive, and a new robot in the folder of a robot
  there;
- every other robot shows unknown, its terminal keeping the last screen under "ada-mac is asleep" or "studio is not
  reachable", and the header reads "on linus-vault · ada-mac asleep";
- islands can be made there, and renamed, folded and deleted, as `svall island` does on the worker; mission control
  shows open, neither folded nor edited;
- what only the home answers is hidden: mission control, notification settings, and closing, notes and docs of robots
  elsewhere;
- the worker sends the notifications for its own robots, as it does whenever it serves the phone.

Once the home answers again, the phone is the home's again.

Everything else is refused with "linus-vault cannot reach this Mac right now; try again when it is awake": moves,
browser tabs, a robot's figure or island, and calls about robots on other machines. A worker takes the home as away
once 45 seconds pass with nothing from it.

The worker journals each change in order until the home takes it; `journal/applied.ndjson` in its Svall home lists
the last 500 the home has acknowledged, with what each changed. A note set with `svall robot update` or in the app holds
at most 16,384 characters and a text typed into a robot at most 262,144, on either machine, so that each change fits
the 2 MiB a link carries at once. One still over it, such as a context with very long labels, is refused on the worker:
"this change is 2400000 bytes, over the 2097152 the link to ada-mac carries". Once the fleet it last sent is an hour old, a robot's
brief there says so under its heading: "context as of 2026-10-26T06:12:00.000Z; ada-mac is not reachable".

Once the home answers, what the worker did lands here once each, in the order it was done:

- A robot started there keeps its cell, or stands elsewhere on its island when another robot took that cell meanwhile.
  One whose island was deleted here, or is full, stands on the island "recovered from linus-vault", its worktree and
  transcript left as they are.
- An island made there keeps its id, so a robot started on it there stands on it here. Where another island took its
  place meanwhile it goes to the nearest free one, and a name another island has here gets a number: "docs 2".
- A field changed here since keeps the home's value, and the note names the worker's: "linus-vault set note to
  "reviewing" while this Mac slept; it had changed here since". So does a name another robot has taken meanwhile:
  "linus-vault set name to "kb2" while this Mac slept; another robot has that name here".
- An island's name, description and fold follow the same rule. An island has no note, so svalld's log names the
  worker's value: "linus-vault: island docs: linus-vault set description to "specs" while this Mac slept; it had changed
  here since". A change to an island deleted here is dropped, the log saying so.
- An island deleted there goes here with its docs, after the closes the worker made before it. One a robot stands on
  here stays, and the log says why: "linus-vault: island.delete mu_3k9x0q2m7a not applied: island docs is not empty".
- A file or folder added to a robot's context there is kept as the worker found it, `~` as the worker's home, whether or
  not the home has it.
- A doc changed both there and here, such as a robot's `notes.md`, keeps the home's text. The worker's lands beside
  it as `<name>.<machine>.<id>.conflict.md`, and the note of each robot on the worker it concerns names it:
  "robots/c_4f2k9a/notes.md changed on both linus-vault and this Mac; linus-vault's version is kept as
  notes.linus-vault.mu_3k9x0q2m7a.conflict.md". Its next changes there go into that copy until the worker has the
  home's text. A doc deleted there and changed here stays: "linus-vault deleted robots/c_4f2k9a/notes.md, which changed
  here since; it stays". A copy's name keeps to the 100 bytes a tar carries: a longer one is cut and ends in a short
  hash of the doc's path, and a copy in a folder too deep for a tar goes a folder up, the note naming where. A doc over
  1 MB, or with a name a tar cannot carry (over 100 bytes), stays on the machine it is on, the log saying so; on a
  worker it also keeps from that worker any doc of the home's in its place: at its path, under it, or at a folder above
  it.
- A file made a folder, or a folder made a file, on one machine is taken by the other where that path has not changed
  there since. Where it has, the home keeps its own, and the worker's doc lands beside the file or folder in its way,
  named for its path from there, and the robot's note names it: "linus-vault wrote robots/c_4f2k9a/plan/a.md, but
  robots/c_4f2k9a/plan is a file on this Mac; linus-vault's version is kept as
  robots/c_4f2k9a/plan-a.4be0c1.linus-vault.mu_3k9x0q2m7a.conflict.md". A file made a folder, or a folder a file, on a
  worker before it ran this release drains too, but leaves such a copy and a note behind.
- A doc in a folder that is a link out of the home's docs reaches a worker, but nothing it changes there is written or
  removed through the link: its text is kept as such a copy beside the link, and the note names it.
- A change the home cannot apply is skipped, and the robot's note says why. So is a report on a robot that the home
  cannot read: "linus-vault sent a report on this robot that this Mac cannot read; it was skipped: …".
- A robot started on a branch another robot of the same repository works on, on either machine, says so in its note:
  "shares branch kb with board".

## When something goes wrong

- **Before the robot is the destination's** (a failed check of the files, a lost connection, a crash), the robot
  reopens where it was, with its window, and the destination removes what it prepared, but for an OpenCode session it
  read in, which the next move there replaces. A main checkout the move converted stays converted, and the robot
  reopens in its new worktree. When Svall cannot tell that what the robot ran before has ended, such as its OpenCode
  server, the robot stays dormant instead, and its terminal says why; revive it or move it again. A link to the worker
  that drops before the carry is waited for up to a minute, and the move goes on once it is back and the agent setup the
  link sends then has gone or failed.
- **After it is**, a crash on either machine resumes the move from its journal; the robot never reopens on the machine
  it left. An agent that does not start there shows its error in its terminal with **Try again**, or
  `svall robot move <id> --retry`, which starts it without moving it again. When the worker is gone for good, close the
  robot instead: its move ends, and the worktree it left on the home stays, locked, as the move left it. A worker that
  does come back closes its half and keeps its worktree, locked. `git worktree unlock <path>` frees either. While
  **Try again** runs, closing is refused.
- **A step the worker does not finish in time** says which: "linus-vault did not finish unpacking kanban in 15 min; try
  again".
- **A worker the home cannot reach**: its robots show the status unreachable, their cards "linus-vault is not reachable"
  (or "runs a different build; upgrade it under Machines") under the machine line with **Check linus-vault**, which opens
  the Machines panel on a check of it, and their terminals "linus-vault is not
  reachable" with the screen the worker last sent after the robot's turn under it; a worker on another build shows
  that screen under its own sentence. The phone reaches a robot on a worker through the home, its terminal and
  questions included; while the home has lost the worker, the phone shows that screen under the same sentence:
  "linus-vault is not reachable", or "linus-vault runs a different build; upgrade it under Machines". The robots keep
  running there, and are never marked dormant for being out of reach. Once the worker answers again, what they did
  meanwhile comes home in order and the terminals attach again. When ssh refuses the home's login or the worker's
  host key, the home stops trying, as a login refused every minute can get an account banned, and svalld's log says why.
  It asks once more after a wake or a network change, at least ten minutes after the last refusal. To fix it, run `ssh <destination>` once in a terminal on the home,
  then **Check**, which tries the link again and says what ssh said; starting the home's daemon tries again too.
- **A worker that reboots**: as on a Mac, its robots that were at rest inside the idle limit resume there on their own,
  and the rest stay dormant and revive from their cards. Restarting its Svall service alone leaves them running.

## Limitations

- Stashes, refs other than the branch, and ignored files in the worktree stay on the machine they were on.
- Context items of kind file or folder outside the worktree do not exist on the other machine.
- No platform or filter checks: a robot whose work needs Xcode moves and finds out.
- A second terminal moves as a shell in the same worktree; a command running in it ends.
- While the home is off, the phone reaches only the robots of a worker with **Phone while this Mac is off** ticked, one
  worker at a time.
- Robots move one at a time; an island does not move as a whole.
- A dev server a robot runs on a worker is not forwarded to this Mac. Forward the port by hand to open it in the app's browser.
- A worker that disappears for good: its robots stay unknown until you close them.
- The scribe passes a robot on a worker only while the home is awake to ask for it.
- A restart of the home's daemon forgets the last screen a worker sent until the worker is back.
- A question an agent had open does not survive a move: the agent resumes idle and asks again.
- The conversation travels whole: anything the agent pasted or printed in it, a key included, is in the transcript
  on both machines.
- sshd allows ten sessions per connection by default: the link's stream, each terminal and each file read share the
  daemon's one master, and a terminal past that opens an ssh login of its own.

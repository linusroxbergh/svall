import { Command, Option } from 'commander';
import type { Client } from '../client.js';
import type { There } from '../commands/host.js';
import { contextOptions } from './context.js';
import { lazy } from './lazy.js';

const REPORT_HELP = 'notify you automatically when the other robot finishes, gets blocked or stops';

/** `there`: how a machine is reached from this Mac's terminal, for the commands a move's list names. */
export function robotCommands(connect: () => Promise<Client>, json: () => boolean, there: (machine: string) => There | Promise<There>): Command {
  const run = lazy(() => import('../commands/robot.js').then((m) => m.robotActions(connect, json, there)));
  const cmd = new Command('robot').alias('char').description('manage robots');

  cmd.command('list').description("list every robot, or one island's").option('--island <id>').option('--started-by <id>', 'only the robots that robot started')
    .action(run('list'));

  cmd.command('workers [id]').description('show the robots started by or reporting to this robot (or id), with the current report recipient')
    .addHelpText('after', '\nOne snapshot. State and context are for terminal 1, with terminal 2 shown separately. Use --report on new or send for alerts.')
    .action(run('workers'));

  cmd.command('new').description('make a robot: a terminal on an island')
    .requiredOption('--island <id>').requiredOption('--cwd <path>')
    .option('--name <name>')
    .addOption(new Option('--agent [name]', 'start claude, codex or opencode in its terminal; without a name, the main agent').conflicts(['claude', 'codex', 'opencode', 'command']))
    .addOption(new Option('--claude', 'the same as --agent claude').conflicts(['codex', 'opencode', 'command']))
    .addOption(new Option('--codex', 'the same as --agent codex').conflicts(['opencode', 'command']))
    .addOption(new Option('--opencode', 'the same as --agent opencode').conflicts('command'))
    .option('--command <cmd>').option('--cell <x,y>')
    .option('--run <text>', 'type text and Enter once the agent has started; starts the main agent unless --agent or --command says otherwise; exits 2 when it could not be sent')
    .option('--leader', 'make it a leader, which coordinates workers of its own: for a goal that needs several robots')
    .option('--report', `with --run, ${REPORT_HELP}`)
    .option('--machine <name>', 'start it on that machine of the fleet, or local for this one; --cwd is then an absolute path there')
    .addHelpText('after', `
Handing work to a new robot:
  svall robot new --island <id> --cwd <path> --name "<name>" --run "<prompt>" --report
  - It starts on this machine. Pass --machine only when the user names one or the task clearly needs it, as a macOS-only step does. svall status --json lists the others under machines.
  - The Work in worktrees setting tells robots in git repos to create a worktree for each task. After verifying the merge and deployment, they remove it or explain why it needs to stay.
  - --cwd can name an existing worktree if its branch is the work and no other agent is using it.
  - The prompt is all it knows: goal, paths, links, what done looks like.
  - Leaders and their workers can use --command "<agent> --model <name>" with the agent’s effort flags to choose a model and effort for the task. Otherwise the agent’s defaults apply.
  - Names: at most 24 characters, lower case: PR or ticket id, area, task, one or two words each: "#472 auth review", not "#472 deep review".
  - New island: svall island create "<name>" --description "<one line>".
  - --report: svalld types '[svall] robot "<name>" …' into your prompt line when it is done, blocked or stops, so skip routine updates and polling. Leaders keep their workers for pending follow-up, then use svall robot close <id> to delete finished workers. Archive only for a specific future task.
  - One overview: svall robot workers [id] lists direct workers and robots reporting to you.
  - Read once when you need context: svall robot read <id> --status for state or --transcript for recent messages.
  - Check execution with --transcript --detail tools or full. Find its cwd and branch in svall status --json.
  - Assign follow-up work with svall robot send "<name>" "<task>" --report. Read the full answer with svall robot read "<name>" --last.
  - Write ids out: a command holding $SVALL_ROBOT_ID asks the user for permission.`)
    .action(run('new'));

  cmd.command('move <id>').description('move a robot to another island or cell, or to run on another machine; a refused move exits 2')
    .option('--island <id>').option('--cell <x,y>', 'omit it and the daemon picks a free cell')
    .addOption(new Option('--machine <name>', 'a machine under Machines, or local for this machine; prints what travels, then moves it').conflicts(['island', 'cell']))
    .addOption(new Option('--interrupt-after <duration>', 'interrupt what still runs after this long, e.g. 30s or 0').conflicts('island'))
    .addOption(new Option('--carry <file>', 'take a credential file such as .env along; repeatable').argParser((v: string, acc: string[] = []) => [...acc, v]).conflicts('island'))
    .addOption(new Option('--own-worktree', 'on a main checkout, move into a new worktree of its own at HEAD; the checkout keeps its changes').conflicts(['island', 'carry']))
    .addOption(new Option('--retry', 'run on the move the robot is in, from the step it stopped at').conflicts(['island', 'cell', 'machine', 'carry', 'interruptAfter', 'ownWorktree']))
    .action(run('move'));

  cmd.command('run <id> <text...>').description("type text into a robot's terminal, then Enter; prints delivered or queued, exits 2 when refused").option('--no-enter', 'leave the text in the prompt line, where runs after it queue until it is sent or cleared').option('--term <n>', 'terminal to type into: 1 (default) or 2')
    .allowUnknownOption()
    .addHelpText('after', '\nPut -- before text that contains flags, e.g. svall robot run <id> -- use --json.')
    .action(run('run'));

  cmd.command('send <to> <text...>').description('message another robot as this one. Prints delivered, queued or held. Exits 2 when refused')
    .option('--report', REPORT_HELP)
    .allowUnknownOption()
    .addHelpText('after', '\nUse the robot name or id for <to>.\nUse --report to request a report from the recipient. If they requested one from you, your final answer triggers it automatically.\nPut -- before text that contains flags, e.g. svall robot send "<name>" -- use --json.')
    .action(run('send'));

  cmd.command('read <id>').description("read a robot's screen, status, conversation or last answer")
    .option('--transcript', 'recent messages in chronological order')
    .addOption(new Option('--status', 'state, blockers and open asks without reading history').conflicts(['transcript', 'last', 'lastUser', 'lines']))
    .addOption(new Option('--last', "the final message of the agent's newest turn, in full").conflicts('transcript'))
    .addOption(new Option('--last-user', 'latest user-side request, even outside the recent window').conflicts(['transcript', 'last', 'lines']))
    .addOption(new Option('--detail <level>', 'messages (default), tools with previews, or full recorded text').choices(['messages', 'tools', 'full']))
    .option('--chars <n>', 'character limit for --transcript or --last-user (default 10000, max 100000)')
    .option('--previous <session>', 'with --transcript, read a session listed by handover --history')
    .option('--before <cursor>', 'read older history up to this position')
    .option('--after <cursor>', 'read changes since this position')
    .option('--lines <n>', 'screen lines (default 50), or legacy turns with --transcript')
    .option('--term <n>', 'terminal to read: 1 (default) or 2')
    .addHelpText('after', `
Start with messages for context. Fetch earlier history or tool details only when needed.
  svall robot read <id> --transcript --json
  svall robot read <id> --transcript --before <before> --chars 20000
  svall robot read <id> --transcript --after <start> --before <end> --detail tools
Keep --after fixed when paging a range. Full includes recorded commands and results, subject to redaction and provider limits.`)
    .action(run('read'));

  cmd.command('wait <id>').description('wait for a status; exits 0 on a match, 2 on timeout, 3 when the robot has no terminal (deleted or dormant)').requiredOption('--until <statuses>').option('--timeout <seconds>', '', '600').option('--term <n>', 'terminal to wait on: 1 (default) or 2')
    .action(run('wait'));

  cmd.command('leadership').description('preview fleet Leader instructions and delegation limits')
    .addOption(new Option('--agree').hideHelp()) // accepted for older scripts, no longer needed
    .action(run('leadership'));

  contextOptions(cmd.command('update <id>').description("change a robot's name, note, island, context or Leader role")
    .option('--leader', 'make this robot a leader; a robot can make only itself one').option('--no-leader', 'remove its Leader role (user only)')
    .option('--name <n>').option('--note <n>').option('--note-file <path>', 'read the note from a file, for text a shell would mangle')
    .option('--island <id>'))
    .action(run('update'));

  cmd.command('show <id>').description('print the brief the agent gets').action(run('show'));

  cmd.command('ask').description("save one question in this robot's Questions pane and print its number")
    .requiredOption('--title <text>', 'short label, up to 80 characters')
    .requiredOption('--question <text>', 'what the user needs to decide or do, including any conditions')
    .option('--recommendation <text>', 'what you would do and why')
    .action(run('ask'));

  cmd.command('resolve [number]').description("mark one of this robot's asks answered or no longer needed; without a number, list its open asks")
    .action(run('resolve'));

  cmd.command('asks <id>').description("print a robot's open questions for you")
    .option('--clear', 'drop them all and take back your message on them while it waits')
    .action(run('asks'));

  cmd.command('seen <id>').description("mark a robot's last turn seen: done turns idle").action(run('seen'));

  cmd.command('handover [id]').description('ask the agent to prepare a fresh session, defaulting to this robot')
    .addOption(new Option('--note <text>', 'continue from this checkpoint, or read it from stdin with -').conflicts(['noteFile', 'history', 'status', 'recover']))
    .addOption(new Option('--note-file <path>', 'read the checkpoint from a file').conflicts(['history', 'status', 'recover']))
    .addOption(new Option('--history', 'list saved checkpoints and previous transcript paths').conflicts(['status', 'recover']))
    .addOption(new Option('--status', 'show handover progress or failure').conflicts('recover'))
    .option('--recover', 'recheck a stalled switch before restoring its original session')
    .addHelpText('after', 'At a safe checkpoint, run svall robot handover --note "<goal, changes, tests, next steps>" as your last command, then end the turn. Keep secrets out of the note.')
    .action(run('handover'));

  cmd.command('revive <id>').description("resume a dormant robot's session in a new terminal")
    .option('--fresh', "start a new session instead, told what the one that could not resume held; that session's files stay")
    .option('--term <n>', 'with --fresh, the terminal: 1 (default) or 2')
    .action(run('revive'));

  cmd.command('archive <id>').description('retire a finished robot and keep its conversation for restore').action(run('archive'));

  cmd.command('close <id>').description('delete a robot, its terminal and its docs').action(run('close'));

  return cmd;
}

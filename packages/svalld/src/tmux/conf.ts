import type { Config } from '../config.js';

// a tmux before 3.<minor>; a version that does not parse (master) counts as newer
function before3(version: string, minor: number): boolean {
  const m = /(\d+)\.(\d+)/.exec(version);
  return !!m && (Number(m[1]) < 3 || (Number(m[1]) === 3 && Number(m[2]) < minor));
}

// extended-keys-format, which Shift+Enter depends on, arrived in tmux 3.5
export function tmuxTooOld(version: string): boolean {
  return before3(version, 5);
}

export type TmuxEnv = { platform?: NodeJS.Platform; tmuxVersion?: string };

export function tmuxConfText(config: Config, env: TmuxEnv = {}): string {
  const platform = env.platform ?? process.platform;
  const lines: (string | undefined)[] = [
    'set -s exit-empty off',
    'set -s escape-time 0',
    'set -g prefix None',
    'set -g destroy-unattached off',
    'set -g detach-on-destroy on',
    'set -g default-terminal "xterm-256color"',
    // With only the control client attached, tmux answers OSC 10 and 11 with black for both. Codex blends
    // those colours for its status text at startup, so give it the terminal's --ink and --surface-0.
    'set -gw window-style "fg=#F4EEDF,bg=#172029"',
    'set -as terminal-features ",xterm-256color:RGB"',
    // tmux passes OSC 8 links on only to a terminal it knows takes them; codex marks its links with nothing else
    'set -as terminal-features "xterm*:hyperlinks"',
    'set -g default-size 120x40',
    'set -g window-size latest',
    'set -g allow-rename off',
    'set -g automatic-rename off',
    'set -g remain-on-exit off',
    'set -g history-limit 20000',
    'set -g status off',
    'set -g mouse on',
    // marking text with the mouse copies it: on macOS every copy binding pipes through this command
    platform === 'darwin' ? 'set -g copy-command "pbcopy"' : undefined,
    // and only through it, as Ghostty's clipboard-write = ask would ask again for tmux's OSC 52 copy. On Linux the
    // terminal attached over ssh takes them as OSC 52: `on` passes the pane's own (Claude Code's) too, `external` not
    platform === 'darwin' ? 'set -s set-clipboard off' : 'set -s set-clipboard on',
    // each copy also stays a paste buffer while the server runs, which no pane reads back with an OSC 52 query; tmux
    // before 3.7 has no such option, and answers one from the top buffer
    platform === 'darwin' || (env.tmuxVersion && before3(env.tmuxVersion, 7)) ? undefined : 'set -s get-clipboard off',
    // a pane that asks for modified keys (Claude Code does) gets Shift+Enter as CSI 13;2u instead of a bare CR
    'set -s extended-keys on',
    // tmux before 3.5 does not know this option and fails source-file on it; only Shift+Enter is lost
    env.tmuxVersion && tmuxTooOld(env.tmuxVersion) ? undefined : 'set -s extended-keys-format csi-u',
    // Codex on Linux can leave modified keys disabled. Send CSI u directly there so Enter alone submits.
    'bind-key -n S-Enter if-shell -F "#{==:#{pane_current_command},codex}" "send-keys -H 1b 5b 31 33 3b 32 75" "send-keys S-Enter"',
  ];
  if (config.shell) lines.push(`set -g default-shell "${config.shell}"`);
  return lines.filter((l) => l !== undefined).join('\n') + '\n';
}

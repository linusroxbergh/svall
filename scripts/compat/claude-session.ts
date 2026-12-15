import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CLAUDE_SESSION_ID = 'a921c813-18c2-449e-985d-c2a215e6970e';

// Claude's bundled bytecode does not preserve the JS path expressions. --init-only runs SessionStart without a model call.
export function claudeTranscript(binary: Buffer): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'svall-claude-session-')));
  try {
    const bin = path.join(dir, 'claude');
    const config = path.join(dir, 'config');
    const payload = path.join(dir, 'session.json');
    const settings = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: '/bin/cat > session.json' }] }] } };
    fs.writeFileSync(bin, binary, { mode: 0o700 });
    execFileSync(bin, [
      '--print', '--init-only', '--session-id', CLAUDE_SESSION_ID,
      '--setting-sources', '', '--settings', JSON.stringify(settings),
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--tools', '',
    ], {
      cwd: dir,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: dir,
        CLAUDE_CONFIG_DIR: config,
        ANTHROPIC_API_KEY: 'svall-compat',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_AUTOUPDATER: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20_000,
      killSignal: 'SIGKILL',
    });
    if (!fs.existsSync(payload)) throw new Error('Claude Code session probe did not receive a SessionStart hook');
    const event = JSON.parse(fs.readFileSync(payload, 'utf8')) as { session_id?: unknown; transcript_path?: unknown };
    if (event.session_id !== CLAUDE_SESSION_ID) throw new Error('Claude Code session probe received an unexpected session_id');
    const transcript = event.transcript_path;
    return typeof transcript === 'string' && path.isAbsolute(transcript) ? path.relative(config, transcript) : '';
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

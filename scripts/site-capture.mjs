// Takes the landing page's eight shots and makes the views with site-shots.mjs: the fleet's app window in six layouts that
// `svall app show` sets, then its phone page's fleet list and a robot's terminal in Playwright's iPhone WebKit.
// `pnpm site:capture [robot] [--profile demo] [--file src/App.tsx] [--phone-robot <robot>]`, with the robot's terminal,
// browser tab and repo as they should show. It brings the window to the front for about 15 s; hands off meanwhile.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('..', import.meta.url));
const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: { profile: { type: 'string', default: 'demo' }, file: { type: 'string', default: 'src/App.tsx' }, 'phone-robot': { type: 'string' } },
});
const robot = positionals[0] ?? 'flaky e2e';
const svall = (...args) => execFileSync('svall', ['-p', o.profile, ...args], { encoding: 'utf8' });
// app show runs from this checkout, as the release fleet's CLI, so the redacted QR is drawn as the checkout draws it
const show = (...args) => execFileSync(path.join(root, 'node_modules/.bin/tsx'), [path.join(root, 'packages/cli/src/main.ts'), '-p', o.profile, 'app', 'show', ...args],
  { encoding: 'utf8', env: { ...process.env, SVALL_VARIANT: 'release' } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the window's content size; site-shots.mjs scales every capture to 2400 px wide, so a larger window shows more, smaller
const SIZE = '1800,1119';
// for the panes to settle and the native terminal and browser to draw
const SETTLE_MS = 1500;
const BASE = ['--card', 'half', '--left', 'terminal', '--ratio', '0.5', '--sidebar', 'show', '--side-card', 'show', '--view', 'map', '--panel', 'none', '--size', SIZE];
const VIEWS = [
  ['browser', ['--right', 'browser']],
  ['files', ['--right', 'files', '--tree', 'show', '--file', o.file]],
  ['markdown', ['--right', 'files', '--tree', 'hide', '--file', 'README.md', '--preview']],
  ['board', ['--view', 'board', '--card', 'closed']],
  ['map', ['--card', 'closed']],
  ['phone', ['--card', 'closed', '--panel', 'phone', '--redact', 'https://svall.dev']],
];

// the window's title shows only to a process with Screen Recording, which screencapture needs as well
function findWindow() {
  const title = ` · ${o.profile}`;
  const js = `ObjC.import('CoreGraphics'); JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, 0)))
    .filter((w) => w.kCGWindowLayer === 0 && w.kCGWindowName?.endsWith(${JSON.stringify(title)})).map((w) => ({ id: w.kCGWindowNumber, pid: w.kCGWindowOwnerPID })))`;
  const found = JSON.parse(execFileSync('osascript', ['-l', 'JavaScript', '-e', js], { encoding: 'utf8' }));
  if (found.length !== 1) throw new Error(found.length ? `${found.length} windows end in${title}` : `no window ends in${title}: is Screen Recording on for this terminal?`);
  return found[0];
}

// each fleet's window is its own instance of the app, so it is brought forward by its process; an inactive one shows grey lights
const front = (pid) => execFileSync('osascript', ['-l', 'JavaScript', '-e',
  `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).activateWithOptions($.NSApplicationActivateAllWindows)`]);
const frontmost = () => Number(execFileSync('osascript', ['-l', 'JavaScript', '-e',
  `ObjC.import('AppKit'); $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier`], { encoding: 'utf8' }));

// a fleet's first questions open over the window until they are answered
const state = JSON.parse(svall('--json', 'status'));
const asks = [state.scribeAsk && 'the scribe', state.placingAsk && "the board's placing"].filter(Boolean);
if (asks.length) throw new Error(`answer the question about ${asks.join(' and ')} in the app first: it covers the window`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'site-capture-'));
const shots = [];

let enabled = false;
let panel = false;
try {
  // the phone panel and the phone page both need the link on; the page pairs from the link's fragment, as a phone opening the QR does
  const readMobile = `
    import { Client, withClient } from './packages/cli/src/client.ts';
    import { resolveTarget } from './packages/cli/src/target.ts';
    import { resolvePaths } from './packages/svalld/src/paths.ts';
    import fs from 'node:fs';
    const { home } = resolveTarget({ profile: ${JSON.stringify(o.profile)} });
    const file = resolvePaths(home).phoneFallbacks;
    const off = fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).off === true;
    withClient(() => Client.connect(home), c => c.call('mobile.get', {}))
      .then(({ serving, pair, error, pageMissing }) => console.log(JSON.stringify({ serving, pair, error, pageMissing, off })), e => { console.error(e.message); process.exitCode = 1; });
  `;
  const mobile = JSON.parse(execFileSync(path.join(root, 'node_modules/.bin/tsx'), ['-e', readMobile], {
    cwd: root, encoding: 'utf8', env: { ...process.env, SVALL_VARIANT: 'release' },
  }));
  if (mobile.error) throw new Error(mobile.error);
  if (mobile.serving && mobile.pageMissing) throw new Error('the phone page is missing: pnpm --filter @svall/desktop-web build:mobile');
  // an off is lasting and clears the phones' notifications, so it is put back only where the switch was off, not where the link had yet to come on
  enabled = !mobile.serving && mobile.off;
  const { pair } = !mobile.serving ? JSON.parse(svall('--json', 'mobile', 'on')) : mobile;
  // opening the fleet brings its window to the front, and WebKit draws nothing in a window that is covered
  svall();
  await sleep(2000);
  const { id, pid } = findWindow();
  for (const [name, flags] of VIEWS) {
    if (name === 'phone') panel = true;
    show(robot, ...BASE, ...flags);
    front(pid);
    await sleep(SETTLE_MS);
    // another app taking the front while the panes settle would grey the lights, so the window is brought back first
    for (let i = 0; frontmost() !== pid; i++) {
      if (i === 5) throw new Error('the fleet window would not stay in front; keep off the keyboard and mouse');
      front(pid);
      await sleep(500);
    }
    const to = path.join(tmp, `${shots.length + 1}-${name}.png`);
    execFileSync('screencapture', ['-x', '-o', `-l${id}`, to]);
    shots.push(to);
  }
  show(robot, '--panel', 'none');
  panel = false;

  const { webkit, devices } = createRequire(path.join(root, 'apps/desktop/web/package.json'))('@playwright/test');
  const browser = await webkit.launch();
  try {
    // the whole screen, as the phone on the page shows it, rather than what Safari's bars leave
    const page = await browser.newPage({ ...devices['iPhone 15'], viewport: { width: 393, height: 852 }, colorScheme: 'dark' });
    await page.goto(pair);
    const row = page.locator('.row-main', { hasText: o['phone-robot'] ?? robot });
    await row.waitFor();
    await sleep(SETTLE_MS);
    shots.push(path.join(tmp, '6-phone-list.png'));
    await page.screenshot({ path: shots.at(-1) });
    await row.click();
    await page.locator('.xterm').waitFor();
    await sleep(SETTLE_MS);
    shots.push(path.join(tmp, '7-phone-terminal.png'));
    await page.screenshot({ path: shots.at(-1) });
  } finally {
    await browser.close();
  }

  execFileSync('node', [path.join(root, 'scripts/site-shots.mjs'), ...shots], { stdio: 'inherit' });
} finally {
  try {
    if (panel) show(robot, '--panel', 'none');
  } finally {
    try {
      if (enabled) svall('--json', 'mobile', 'off');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
}

import type { Page } from '@playwright/test';
import { WebSocketServer } from 'ws';
import { emptyState, PROTOCOL_VERSION } from '@svall/protocol';
import { expect, test } from './fixtures.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { SETTINGS_KEY } from '../src/store/index.js';

const ME = '11111111-1111-4111-8111-111111111111';
const STUDIO = '22222222-2222-4222-8222-222222222222';
const ISLAND = { id: 'i_a', name: 'app', description: '', instructions: '', context: [], position: { x: 0, y: 0 }, size: { w: 6, h: 4 }, seed: 1 };
const fleet = { ...emptyState(), scribeAsk: undefined, placingAsk: undefined, islands: { ...emptyState().islands, i_a: ISLAND }, machines: {} };

type Calls = { method: string; params: { cwd?: string; machine?: string } }[];

// a daemon as the page meets it: it greets a token and answers each method by `answer`, or with nothing to say
async function daemon(answer: (method: string, params: { cwd?: string; machine?: string }) => unknown, state: object = fleet) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  const calls: Calls = [];
  wss.on('connection', (ws) => ws.on('message', async (raw) => {
    const msg = JSON.parse(raw.toString()) as { id?: number; method?: string; params?: { cwd?: string; machine?: string }; token?: string };
    if (msg.token !== undefined) { ws.send(JSON.stringify({ id: 0, result: { ok: true, protocol: PROTOCOL_VERSION } })); return; }
    calls.push({ method: msg.method!, params: msg.params ?? {} });
    const said = msg.method === 'state.get' ? state : await answer(msg.method!, msg.params ?? {});
    const data = (said as { data?: unknown } | undefined)?.data;
    ws.send(JSON.stringify({ id: msg.id, ...(said instanceof Error ? { error: { code: said.name, message: said.message, ...(data !== undefined && { data }) } } : { result: said ?? {} }) }));
  }));
  return {
    port: (wss.address() as { port: number }).port,
    calls,
    made: () => calls.filter((c) => c.method === 'robot.create').map((c) => c.params.cwd),
    close: async () => { for (const ws of wss.clients) ws.terminate(); await new Promise((r) => wss.close(r)); },
  };
}

const notAFolder = (cwd?: string) => Object.assign(new Error(`cwd ${cwd} is not a directory`), { name: 'not_a_folder', data: { kind: cwd?.endsWith('.txt') ? 'file' : 'missing' } });
const defaults = { cwd: '/nowhere', home: '/nowhere' };
const many = Array.from({ length: 24 }, (_, i) => ({ path: `/home/linus/code/a-rather-long-clone-name-${i}`, clone: true }));

// the home's list waits on `listed` when one is given
async function farHome(listed?: Promise<void>, state?: object) {
  const home = await daemon(async (m, p) => (m === 'workspace.clones' ? (await listed, { machine: STUDIO, folders: many, defaults })
    : m === 'robot.create' ? (p.cwd === '/home/linus/x' || p.cwd === '/home/linus/f.txt' ? notAFolder(p.cwd) : { id: 'c_new' }) : undefined), state);
  const local = await daemon((m) => (m === 'fleet.home' ? { machine: STUDIO, name: 'studio', mine: false, me: ME }
    : m === 'home.connection' ? { machine: STUDIO, name: 'studio', state: 'connected', ssh: 'linus@studio', controlSocket: '/tmp/m', port: home.port, token: 't' }
    : m === 'workspace.clones' ? { machine: ME, folders: [{ path: '/Users/ada/app', clone: true }, { path: '/Users/ada/notes', clone: false }], defaults } : undefined));
  return { home, local };
}

async function open(page: Page, port: number): Promise<void> {
  await page.addInitScript(({ key, value }) => {
    try { if (localStorage.getItem(key) === null) localStorage.setItem(key, value); } catch { /* seeded where there is a store */ }
  }, { key: SETTINGS_KEY, value: JSON.stringify(DEFAULT_SETTINGS) });
  await page.goto(`/?port=${port}&token=t&view=board`);
  await expect(page.getByTestId('board')).toBeVisible();
}

const picks = (page: Page) => page.getByTestId('new-robot-folders').locator('[data-testid^="new-robot-pick-"]');
// the list opens under the folder the dialog stands on
const openList = (page: Page) => page.getByTestId('new-robot-at').click();

test('a window on a far home starts a robot in one of the home\'s folders, its list opened inside the dialog, and hears a typed path refused', async ({ page }) => {
  let read = () => {};
  const { home, local } = await farHome(new Promise((r) => { read = r; }));
  try {
    await open(page, local.port);
    await expect.poll(() => home.calls.some((c) => c.method === 'state.get')).toBe(true);
    await page.keyboard.press('Meta+t');
    await expect(page.getByTestId('new-robot-where')).toHaveText('Folder on studio');
    // one line stands where the folder will while the list is read, so the buttons under it stay where they are
    await expect(page.getByTestId('new-robot-reading')).toHaveText('Reading studio\'s folders…');
    // measured once the dialog has risen into place
    await page.locator('.modal.dialog').evaluate(async (e) => { await Promise.all(e.getAnimations().map((a) => a.finished)); });
    const create = async () => (await page.getByTestId('new-robot-create').boundingBox())!.y;
    const before = await create();
    read();
    await expect(page.getByTestId('new-robot-at')).toHaveText('~/code/a-rather-long-clone-name-0');
    expect(await create()).toBe(before);
    await openList(page);
    await expect(picks(page)).toHaveCount(24);
    await expect(page.getByTestId('new-robot-folder')).toBeHidden();
    expect(local.calls.filter((c) => c.method === 'workspace.clones')).toEqual([]);

    // two dozen long paths scroll inside the list, which stays in the dialog, which stays on the screen
    const dialog = (await page.locator('.modal.dialog').boundingBox())!;
    const list = (await page.getByTestId('new-robot-folders').boundingBox())!;
    expect(list.x + list.width).toBeLessThanOrEqual(dialog.x + dialog.width);
    expect(list.y + list.height).toBeLessThanOrEqual(dialog.y + dialog.height);
    expect(dialog.y + dialog.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    // and each stays a line of its own to read, for the list to scroll past
    expect((await picks(page).first().boundingBox())!.height).toBeGreaterThanOrEqual(20);
    expect(await page.getByTestId('new-robot-folders').evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);

    await page.getByTestId('new-robot-other').click();
    await expect(page.getByTestId('new-robot-folder')).toBeFocused();
    await page.keyboard.type('/home/linus/x');
    await page.getByTestId('new-robot-create').click();
    await expect(page.getByTestId('new-robot-refused')).toHaveText('No such folder on studio');
    await page.getByTestId('new-robot-folder').fill('/home/linus/f.txt');
    await page.getByTestId('new-robot-create').click();
    await expect(page.getByTestId('new-robot-refused')).toHaveText('That is a file, not a folder');
    await expect(page.getByTestId('new-robot')).toBeVisible();

    await page.getByTestId('new-robot-pick-/home/linus/code/a-rather-long-clone-name-1').click();
    await page.getByTestId('new-robot-create').click();
    await expect(page.getByTestId('new-robot')).toBeHidden();
    expect(home.made()).toEqual(['/home/linus/x', '/home/linus/f.txt', '/home/linus/code/a-rather-long-clone-name-1']);
    expect(local.made()).toEqual([]);
  } finally {
    await home.close();
    await local.close();
  }
});

test('the + beside an island with no robot there asks for the folder when the home refuses its default, and the robot goes to the column asked from', async ({ page }) => {
  const { home, local } = await farHome(undefined, { ...fleet, defaultCwd: '/home/linus/x' });
  try {
    await open(page, local.port);
    await expect.poll(() => home.calls.some((c) => c.method === 'state.get')).toBe(true);
    const column = fleet.columns[1]!.id;
    await page.getByTestId(`col-new-${column}`).click();
    await expect(page.getByTestId('new-robot-where')).toHaveText('Folder on studio');
    expect(home.made()).toEqual(['/home/linus/x']);
    await openList(page);
    await page.getByTestId('new-robot-pick-/home/linus/code/a-rather-long-clone-name-1').click();
    await page.getByTestId('new-robot-create').click();
    await expect(page.getByTestId('new-robot')).toBeHidden();
    expect(home.made()).toEqual(['/home/linus/x', '/home/linus/code/a-rather-long-clone-name-1']);
    expect(local.made()).toEqual([]);
    await expect.poll(() => home.calls.filter((c) => c.method === 'robot.place').map((c) => c.params)).toEqual([{ id: 'c_new', columnId: column }]);
  } finally {
    await home.close();
    await local.close();
  }
});

test('when the home goes the open dialog lists this Mac\'s clones, and says whose they are', async ({ page }) => {
  const { home, local } = await farHome();
  try {
    await open(page, local.port);
    await expect.poll(() => home.calls.some((c) => c.method === 'state.get')).toBe(true);
    await page.keyboard.press('Meta+t');
    await expect(page.getByTestId('new-robot-where')).toHaveText('Folder on studio');
    await home.close();
    await expect(page.getByTestId('new-robot-where')).toHaveText('Folder on this Mac');
    await expect(page.getByTestId('new-robot-away')).toHaveText('studio is not reachableThis robot starts on this Mac.');
    await openList(page);
    await expect(picks(page)).toHaveText(['/Users/ada/app'].map((p) => p.replace('/Users/ada', '~')));
    await expect(page.getByTestId('new-robot-pick-/Users/ada/app')).toHaveAttribute('aria-selected', 'true');
  } finally {
    await local.close();
  }
});

test('the arrow keys never leave the chosen folder under the pinned Other folder… or its shadow', async ({ page }) => {
  const { home, local } = await farHome();
  try {
    await open(page, local.port);
    await expect.poll(() => home.calls.some((c) => c.method === 'state.get')).toBe(true);
    await page.keyboard.press('Meta+t');
    await openList(page);
    await expect(picks(page)).toHaveCount(many.length);
    await picks(page).first().focus();
    const other = page.getByTestId('new-robot-other');
    for (let row = 1; row <= 6; row++) {
      await page.keyboard.press('ArrowDown');
      const chosen = picks(page).nth(row);
      await expect(chosen).toHaveAttribute('aria-selected', 'true');
      const [box, pinned] = [(await chosen.boundingBox())!, (await other.boundingBox())!];
      // the shadow reaches a few pixels above the pinned row
      expect(box.y + box.height).toBeLessThanOrEqual(pinned.y - 4);
    }
  } finally {
    await home.close();
    await local.close();
  }
});

test('a Mac home with a worker that answers asks which machine, keeps its size between them, and starts the robot on the one chosen', async ({ page }) => {
  const VAULT = '33333333-3333-4333-8333-333333333333';
  const there = { path: '/home/linus/app', clone: true, remote: 'git@github.com:a/app.git', from: ME };
  const home = await daemon((m, p) => (m === 'fleet.home' ? { machine: ME, name: 'mac', mine: true, me: ME }
    : m === 'workspace.clones' ? (p.machine ? { machine: VAULT, folders: [there], defaults, start: there.path } : { machine: ME, folders: [{ path: '/Users/ada/app', clone: true }], defaults, start: '/Users/ada/app' })
    : m === 'robot.create' ? { id: 'c_new' } : undefined), { ...fleet, machines: { [VAULT]: { name: 'linus-vault', reachable: true, since: 0 } } });
  try {
    await open(page, home.port);
    await page.keyboard.press('Meta+t');
    await expect(page.getByTestId('new-robot-machine-home')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('new-robot-at')).toHaveText('~/app');
    await page.locator('.modal.dialog').evaluate(async (e) => { await Promise.all(e.getAnimations().map((a) => a.finished)); });
    const size = async () => JSON.stringify(await page.locator('.modal.dialog').boundingBox());
    const before = await size();
    await page.keyboard.type('far');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId(`new-robot-machine-${VAULT}`)).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('new-robot-where')).toHaveText('Folder on linus-vault');
    await expect(page.getByTestId('new-robot-at')).toHaveText('~/app will clone (first time)');
    expect(await size()).toBe(before);
    // a machine's name and the folder under it start on one edge
    const edge = (testid: string) => page.getByTestId(testid).evaluate((e) => { const c = getComputedStyle(e); return e.getBoundingClientRect().left + parseFloat(c.borderLeftWidth) + parseFloat(c.paddingLeft); });
    expect(Math.abs(await edge('new-robot-at') - await edge('new-robot-machine-home'))).toBeLessThan(0.5);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('new-robot')).toBeHidden();
    expect(home.calls.filter((c) => c.method === 'robot.create').map((c) => c.params)).toEqual([expect.objectContaining({ name: 'far', cwd: there.path, remote: there.remote, machine: VAULT })]);
  } finally {
    await home.close();
  }
});

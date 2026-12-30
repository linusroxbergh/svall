import type { Page } from '@playwright/test';
import type { SetupRow } from '@svall/protocol';
import { expect, nativeShell, rewrite, sent, seed, test, unplace, VAULT, type Svall } from './fixtures.js';

test.afterEach(async ({ svall }) => { await unplace(svall); });

const fakeShell = (page: Page, svall: Svall) =>
  nativeShell(page, { port: svall.port, token: svall.token, info: { type: 'shell.info', home: '/tmp/fleet-x', log: [], op: false } });

test('a placed robot names its machine on its card, row, panes and token, offers Move to this Mac, and a not-reachable terminal and shell when the link is down', async ({ page, svall }) => {
  const id = await seed(svall, false, (c) => { c.machine = VAULT; });
  await fakeShell(page, svall);
  await svall.open();
  await expect(page.getByTestId(`kc-${id}`)).toHaveAttribute('data-status', 'unknown');
  await expect(page.getByTestId(`kc-machine-${id}`)).toHaveText('on linus-vault');
  await expect(page.getByTestId(`sb-machine-${id}`)).toHaveText('on linus-vault');
  await page.getByTestId(`kc-${id}`).dblclick();
  await expect(page.getByTestId('terminal-unreachable')).toHaveText('linus-vault is not reachable');
  await expect(page.getByTestId('away-check')).toHaveText('Check linus-vault');
  await expect(page.getByTestId('pane-left-machine')).toHaveText('Runs on linus-vault');
  expect((await sent(page)).some((m) => m.type === 'term.show' && m.id === id)).toBe(false);

  const card = page.getByTestId('side-card');
  await expect(card.getByTestId('side-status')).toContainText('Not reachable');
  await expect(card.getByTestId('side-machine')).toHaveText('Runs on linus-vault');
  await expect(card.getByTestId('side-away')).toHaveText('linus-vault is not reachable');
  // one row at the foot: a check of the machine where Open terminal stands, Resources, then the rest in ⋯
  const box = async (t: string) => (await card.getByTestId(t).boundingBox())!;
  const [check, res, more] = await Promise.all(['side-away-run', 'side-resources', 'side-more'].map(box));
  await expect(card.getByTestId('side-away-run')).toHaveText('Check linus-vault');
  expect(new Set([check, res, more].map((b) => Math.round(b.y + b.height / 2))).size).toBe(1);
  expect(check.x < res.x && res.x < more.x).toBe(true);
  await expect(card.getByTestId('side-cwd')).toHaveAttribute('data-tip', 'Copy linus-vault:/tmp');
  // a shell there and the move, in the menu and on the pane strip, open onto nothing while the machine is out of reach
  await card.getByTestId('side-more').click();
  await expect(page.getByTestId('menu-move-home')).toHaveText('Move to this Mac…linus-vault is not reachable');
  await expect(page.getByTestId('menu-folder')).toHaveText('Terminal on linus-vaultlinus-vault is not reachable');
  for (const row of [page.getByTestId('menu-folder'), page.getByTestId('menu-move-home')]) {
    await expect(row).toHaveAttribute('aria-disabled', 'true');
    await expect(row.locator('.ctx-why')).toHaveText('linus-vault is not reachable');
  }
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pane-left-terminal-there')).toBeDisabled();
  await expect(page.getByTestId('pane-left-terminal-there')).toHaveAttribute('data-tip', 'linus-vault is not reachable');

  // a neighbour here, to hold the placed robot's card up against
  const here = await svall.api.call('robot.create', { islandId: (await svall.api.call('state.get', {})).robots[id].islandId, cwd: '/tmp', name: 'bo' });
  await svall.open('map');
  await expect(page.getByTestId(`token-${id}`)).toHaveAttribute('data-status', 'unknown');
  await expect(page.getByTestId(`token-machine-${id}`)).toHaveText('on linus-vault');
  // the band tops the card and takes nothing from it: the figure, the foot and the printed frame sit as on its neighbour
  // read from layout, which a hover's or a selection's transform leaves alone
  const paper = (c: string) => page.getByTestId(`token-${c}`).locator('.card').evaluate((el) => {
    const px = (v: string) => parseFloat(v);
    const card = getComputedStyle(el);
    return { stage: px(getComputedStyle(el.querySelector('.stage')!).height), bottom: px(card.marginTop) + px(card.height), frame: px(getComputedStyle(el, '::before').top) };
  });
  const [placed, plain] = [await paper(id), await paper(here.id)];
  const band = await page.getByTestId(`token-machine-${id}`).evaluate((el) => parseFloat(getComputedStyle(el).height));
  expect(placed.stage).toBeCloseTo(plain.stage, 1);
  expect(placed.bottom).toBeCloseTo(plain.bottom, 1);
  expect(placed.frame).toBeCloseTo(plain.frame + band, 1);
});

test('a placed robot\'s Files and Changes say its machine is not reachable while the link is down', async ({ page, svall }) => {
  const id = await seed(svall, false, (c) => { c.machine = VAULT; });
  await svall.open();
  await page.getByTestId(`kc-${id}`).dblclick();
  for (const kind of ['files', 'changes']) {
    await page.getByTestId(`pane-left-${kind}`).click();
    await expect(page.getByTestId('pane-elsewhere').locator('.away-says > span').first()).toHaveText('linus-vault is not reachable');
    await expect(page.getByTestId('pane-elsewhere').getByTestId('away-check')).toHaveText('Check linus-vault');
  }
});

test('the card greys while moving, and the terminal shows Try again on an activate error', async ({ page, svall }) => {
  const id = await seed(svall, true, (c) => {
    c.machine = VAULT;
    c.moving = { id: 'mv_0123456789', to: VAULT, phase: 'activate', error: 'claude exited back to its shell' };
  });
  await fakeShell(page, svall);
  await svall.open('map');
  await expect(page.getByTestId(`token-${id}`)).toHaveAttribute('data-status', 'moving');
  await expect(page.getByTestId(`token-${id}`).locator('.card')).toHaveCSS('filter', /grayscale/);

  await svall.open();
  await expect(page.getByTestId(`kc-${id}`)).toHaveAttribute('data-status', 'moving');
  await page.getByTestId(`kc-${id}`).dblclick();
  const moving = page.getByTestId('terminal-moving');
  await expect(moving).toContainText('The move to linus-vault stopped');
  await expect(moving.getByTestId('move-error')).toHaveText('claude exited back to its shell');
  await expect(moving.getByTestId('move-retry')).toHaveText('Try again');
  await page.getByTestId('side-card').getByTestId('side-more').click();
  await expect(page.locator('[data-testid^="menu-move-"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('mission control has no move button; a refusal shows one sentence and one button', async ({ page, svall }) => {
  const id = await seed(svall, true);
  const crew = await svall.api.call('robot.create', { islandId: 'home', cwd: '/tmp', name: 'crew' });
  await fakeShell(page, svall);
  await svall.open();
  await page.getByTestId(`sb-robot-${crew.id}`).click();
  await expect(page.getByTestId('side-card').getByTestId('side-name')).toHaveValue('crew');
  await page.getByTestId('side-card').getByTestId('side-more').click();
  await expect(page.locator('[data-testid^="menu-move-"]')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.getByTestId(`sb-robot-${id}`).click();
  await expect(page.getByTestId('side-card').getByTestId('side-machine')).toHaveCount(0);
  await page.getByTestId('side-card').getByTestId('side-more').click();
  await page.getByTestId(`menu-move-${VAULT}`).click();
  const sheet = page.getByTestId('move-sheet');
  await expect(sheet.getByTestId('move-title')).toHaveText('Move ada to linus-vault');
  // the daemon's own first check: no link to the machine
  await expect(sheet.getByTestId('move-refusal').locator('.said > div > span').first()).toHaveText('linus-vault is not reachable');
  await expect(sheet.locator('.acts button')).toHaveText(['Cancel', 'Check again']);
  await expect(sheet.getByTestId('move-go')).toHaveCount(0);
});

test('a robot sharing a main checkout gets its own worktree in the one sheet, and moves with it', async ({ page, svall }) => {
  const id = await seed(svall, true);
  // svalld behind the page, but for the move's check and start, which answer as for a robot sharing svall's main checkout
  const asked: { method: string; params: { ownWorktree?: boolean } }[] = [];
  await page.routeWebSocket((url) => url.port === String(svall.port), (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw)) as { id?: number; method?: string; params: { ownWorktree?: boolean } };
      if (m.method !== 'robot.moveCheck' && m.method !== 'robot.moveTo') { server.send(raw); return; }
      asked.push({ method: m.method, params: m.params });
      const sheet = {
        sessionBytes: 0, branch: 'ada', commits: 0, changedFiles: 0, untrackedFiles: 0, clone: 'warm', credentialFiles: [], stays: [], interrupts: false, question: false,
        converts: { main: '/Users/ada/svall', branch: 'ada', changed: 3, keep: true }, notInRepo: false,
      };
      const result = m.method === 'robot.moveTo' ? { moveId: 'mv_0123456789' } : m.params.ownWorktree
        ? { ok: true, sheet } : { ok: false, refusal: { reason: "Two robots share svall's main checkout", action: 'Give it its own worktree', details: [] } };
      ws.send(JSON.stringify({ id: m.id, result }));
    });
  });
  await svall.open();
  await page.getByTestId(`sb-robot-${id}`).click();
  await page.getByTestId('side-card').getByTestId('side-more').click();
  await page.getByTestId(`menu-move-${VAULT}`).click();
  const sheet = page.getByTestId('move-sheet');
  await expect(sheet.getByTestId('move-converts')).toHaveText("it leaves svall's main checkout for a new branch ada; the checkout keeps its 3 changed files");
  await expect(sheet.getByTestId('move-refusal')).toHaveCount(0);
  await expect(sheet.getByLabel(/^Give it its own worktree/)).toBeChecked();
  await sheet.getByTestId('move-go').click();
  await expect(sheet.getByTestId('move-through')).toHaveText('ada runs on linus-vault');
  expect(asked.at(-1)).toEqual({ method: 'robot.moveTo', params: { id, machine: VAULT, ownWorktree: true } });
});

test('a move runs in its sheet, one line per step as it gets there, and a failure names its step with one button', async ({ page, svall }) => {
  const id = await seed(svall, true);
  // the daemon answers all but the move, which this page's link to it fakes: its check passes, its phases come as
  // patches of the robot's mark, and its answer comes once asked
  const fake: { page?: (m: unknown) => void; moveTo?: number } = {};
  await page.routeWebSocket((url) => url.port === String(svall.port), (ws) => {
    const daemon = ws.connectToServer();
    fake.page = (m) => ws.send(JSON.stringify(m));
    ws.onMessage((m) => {
      const req = JSON.parse(String(m)) as { id?: number; method?: string };
      if (req.method === 'robot.moveCheck') {
        return fake.page!({ id: req.id, result: { ok: true, sheet: { sessionBytes: 0, branch: '', commits: 0, changedFiles: 0, untrackedFiles: 0, clone: 'warm', credentialFiles: [], stays: [], interrupts: false, question: false, notInRepo: true } } });
      }
      if (req.method === 'robot.moveTo') { fake.moveTo = req.id; return; }
      daemon.send(m);
    });
  });
  await svall.open();
  const mark = (phase: string) => fake.page!({ event: 'state.patch', data: { ops: [{ op: 'add', path: `/robots/${id}/moving`, value: { id: 'mv_0123456789', to: VAULT, phase } }] } });
  await page.getByTestId(`sb-robot-${id}`).click();
  await page.getByTestId('side-card').getByTestId('side-more').click();
  await page.getByTestId(`menu-move-${VAULT}`).click();
  const sheet = page.getByTestId('move-sheet');
  await sheet.getByTestId('move-go').click();
  await expect(sheet.getByTestId('move-step-check')).toHaveText('Checking…');
  await expect.poll(() => fake.moveTo).toBeDefined();

  mark('rest');
  mark('bundle');
  await expect(sheet.getByTestId('move-step-pack')).toHaveText('Bundling conversation…');
  await expect(sheet.getByTestId('move-step-rest')).toHaveText('Put ada to sleep');
  await expect(sheet.getByTestId('move-step-rest')).toHaveAttribute('data-state', 'done');
  await expect(sheet.getByTestId('move-bar').locator('i')).toHaveCount(6);

  mark('prepare');
  fake.page!({ event: 'state.patch', data: { ops: [{ op: 'remove', path: `/robots/${id}/moving` }] } });
  fake.page!({ id: fake.moveTo, error: { code: 'not_reachable', message: 'linus-vault is not reachable', data: { phase: 'prepare', moveId: 'mv_0123456789' } } });
  await expect(sheet.getByTestId('move-step-carry').locator('.said > div > span').first()).toHaveText('linus-vault is not reachable; ada is back on this Mac');
  await expect(sheet.getByTestId('move-step-carry')).toHaveAttribute('data-state', 'failed');
  await expect(sheet.getByTestId('move-step-land')).toHaveCount(0);
  await expect(sheet.locator('.acts button')).toHaveText(['Close', 'Try again']);
  await expect(sheet.getByTestId('move-step-carry').locator('details')).toHaveCount(0);
});

test('a robot that lands on a machine says what of its agent setup is not there yet, and its card counts it and opens the Machines panel on it', async ({ page, svall }) => {
  const rows: SetupRow[] = [
    {
      key: 'claude:mcp:linear', status: 'warn', detail: 'copied without its keys (env.LINEAR_API_KEY lin…90)', action: "copy linear's keys to linus-vault",
      tick: { item: 'claude:mcp:linear', fields: ['env.LINEAR_API_KEY'], on: false, preview: ['env.LINEAR_API_KEY lin…90'], ticked: [] }, gap: { name: 'linear', what: 'keys not copied (env.LINEAR_API_KEY)' },
    },
    {
      key: 'oauth:claude:mcp:notion', status: 'warn', detail: 'then /mcp and sign in to notion', action: 'log in once on linus-vault', run: 'MCP_OAUTH_CALLBACK_PORT=3118 claude', forward: 3118,
      gap: { name: 'notion', what: 'not logged in' },
    },
  ];
  // svalld behind the page, but for machines.setup, which answers as linus-vault's mirror would for this robot
  const asked: unknown[] = [];
  await page.routeWebSocket((url) => url.port === String(svall.port), (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw)) as { id?: number; method?: string; params?: unknown };
      if (m.method !== 'machines.setup') { server.send(raw); return; }
      asked.push(m.params);
      ws.send(JSON.stringify({ id: m.id, result: { rows } }));
    });
  });
  const id = await seed(svall, true, (c) => { c.moving = { id: 'mv_0123456789', to: VAULT, phase: 'activate' }; });
  await fakeShell(page, svall);
  await svall.open();
  await expect(page.getByTestId(`kc-${id}`)).toHaveAttribute('data-status', 'moving');
  await rewrite(svall, (s) => { delete s.robots[id].moving; s.robots[id].machine = VAULT; });

  const toast = page.getByTestId('toast');
  await expect(toast).toContainText('ada is on linus-vault. 2 parts of its agent setup are not there yet.', { timeout: 15_000 });
  expect(asked).toContainEqual({ machine: VAULT, robot: id });
  await page.getByTestId(`sb-robot-${id}`).click();
  const card = page.getByTestId('side-card');
  await expect(card.locator('[data-section="robot.machine"]')).toHaveCount(0);
  // the count ends the machine's line, on one row with it
  const link = card.getByTestId('side-setup');
  await expect(link).toHaveText('Agent setup · 2 missing');
  const [line, count] = [(await card.getByTestId('side-machine').boundingBox())!, (await link.boundingBox())!];
  expect(Math.abs((line.y + line.height / 2) - (count.y + count.height / 2))).toBeLessThanOrEqual(1);
  expect(count.x).toBeGreaterThan(line.x + line.width);
  await link.click();
  await expect(page.getByTestId('host-machine')).toHaveText('Agent setup on linus-vault');
  await expect(page.getByTestId('host-step-mirror:claude:mcp:linear')).toBeVisible();
  expect((await sent(page)).some((m) => m.type === 'host.start')).toBe(false);
});

test('a placed robot keeps its Resources button', async ({ page, svall }) => {
  const id = await seed(svall, true, (c) => { c.machine = VAULT; });
  await svall.open();
  await page.getByTestId(`sb-robot-${id}`).click();
  await expect(page.getByTestId('side-resources')).toBeVisible();
});

// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { MachineId } from '@svall/protocol';
import { dockFlag, followDockFlag } from '../../src/dockFlag.js';
import { fleet } from '../fixtures.js';
import { bridge, call, freshStore, sent, shell, store } from './harness.js';
import { FleetUpgradeSheet } from '../../src/FleetUpgradeSheet.js';
import { followFleetUpgrade } from '../../src/fleetUpgrade.js';

call.mockImplementation(() => Promise.resolve({ serving: false, logins: [], phones: [] }));
bridge.present = true;
vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { SettingsCard } = await import('../../src/SettingsCard.js');
const { isVeiled } = await import('../../src/selectors.js');
const { dropBuffer, getBuffer, isDirty } = await import('../../src/ide/buffers.js');
const { openFile, saveFile } = await import('../../src/ide/files.js');
const { deps } = await import('../../src/boot.js');

beforeEach(() => {
  freshStore();
});

// a Linux machine's row reads its limits
const NO_LIMIT = { size: { cores: 4, memoryMb: 8192 }, suggested: {}, limits: {}, state: 'none' };
const show = (pane: string) => fireEvent.click(screen.getByTestId(`settings-tab-${pane}`));

// the app's webview refuses to navigate away from the app, so an outside link goes through the shell
test('the Tailscale link in the phone tip opens in the default browser', async () => {
  render(<SettingsCard />);
  show('phone');
  const link = await screen.findByRole('link', { name: 'Tailscale' });
  expect(fireEvent.click(link)).toBe(false);
  expect(sent).toContainEqual({ type: 'openUrl', url: 'https://tailscale.com/download' });
});

test('the phone tip asks for Tailscale on the home: this Mac on the home, and by its name in a window on a worker', async () => {
  render(<SettingsCard />);
  show('phone');
  const tip = (await screen.findByRole('link', { name: 'Tailscale' })).parentElement!;
  expect(tip.textContent).toContain('needs Tailscale on this Mac and the phone.');
  act(() => store.getState().setVia({ machine: '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId, home: '0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f' as MachineId, name: 'studio', online: true }));
  expect(tip.textContent).toContain('needs Tailscale on studio and the phone.');
});

test('the fleet name saves on Enter and retitles the window, and a name that will not do says why and is not sent', async () => {
  render(<SettingsCard />);
  show('fleet');
  const input = screen.getByTestId('set-fleet-name') as HTMLInputElement;
  expect(['autocapitalize', 'autocorrect', 'spellcheck', 'autocomplete'].map((a) => input.getAttribute(a))).toEqual(['off', 'off', 'false', 'off']);
  input.focus();
  fireEvent.change(input, { target: { value: 'Big Base' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.getByTestId('set-fleet-name-error').textContent).toMatch(/lowercase/);
  expect(call).not.toHaveBeenCalledWith('fleet.rename', expect.anything());
  input.focus();
  fireEvent.change(input, { target: { value: 'base' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(sent).toContainEqual({ type: 'retitle' }));
  expect(call).toHaveBeenCalledWith('fleet.rename', { name: 'base' });
  expect(screen.queryByTestId('set-fleet-name-error')).toBeNull();
});

test('the unnamed private fleet starts without a flag and the first two nonempty parts supply initials', () => {
  const { settings } = store.getState();
  expect(dockFlag('/me/.svall', undefined, settings).initials).toBe('');
  expect(dockFlag('/me/.svall-dev-work-server', undefined, settings).initials).toBe('WS');
  expect(dockFlag('/me/.svall', 'work--2-west', settings).initials).toBe('W2');
});

test('the private Dock initials are blank without a placeholder until there is another fleet', () => {
  store.getState().setShell({ home: '/Users/ada/.svall', log: [], op: false });
  followDockFlag(store, bridge);
  render(<SettingsCard />);
  show('fleet');
  const field = screen.getByLabelText('Dock initials') as HTMLInputElement;
  const initials = () => [field.value, sent.filter((m) => m.type === 'dock.flag').at(-1)?.initials];
  expect(field.hasAttribute('placeholder')).toBe(false);
  expect(initials()).toEqual(['', '']);
  act(() => store.getState().setMultipleFleets(true));
  expect(initials()).toEqual(['P', 'P']);
  fireEvent.change(field, { target: { value: 'x' } });
  act(() => store.getState().setMultipleFleets(false));
  expect(initials()).toEqual(['X', 'X']);
  fireEvent.change(field, { target: { value: '' } });
  act(() => store.getState().setMultipleFleets(true));
  expect(initials()).toEqual(['', '']);
  fireEvent.click(screen.getByRole('button', { name: 'Reset to automatic' }));
  expect(initials()).toEqual(['P', 'P']);
  act(() => store.getState().setMultipleFleets(false));
  expect(initials()).toEqual(['', '']);
});

test('the Dock follows the fleet name until overridden, including a blank flag, and can return to automatic', () => {
  store.getState().setShell({ home: '/Users/ada/.svall-work', log: [], op: false });
  const sheet = document.createElement('style');
  sheet.textContent = fs.readFileSync(path.join(__dirname, '../../src/tokens.css'), 'utf8');
  document.head.append(sheet);
  followDockFlag(store, bridge);
  render(<SettingsCard />);
  show('fleet');
  const field = screen.getByLabelText('Dock initials') as HTMLInputElement;
  const flag = () => sent.filter((m) => m.type === 'dock.flag').at(-1);
  expect(flag()).toEqual({ type: 'dock.flag', initials: 'W', colour: '#80dce2' });
  act(() => store.getState().setFleet({ ...fleet(), name: 'work-server' }));
  expect(field.value).toBe('WS');
  field.setSelectionRange(1, 1);
  expect(fireEvent.mouseUp(field)).toBe(false);
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, 2]);
  fireEvent.click(screen.getByRole('button', { name: 'Apricot' }));
  expect(flag()).toEqual({ type: 'dock.flag', initials: 'WS', colour: '#ffac71' });
  fireEvent.change(field, { target: { value: 'z2' } });
  fireEvent.change(screen.getByLabelText('Custom Dock colour'), { target: { value: '#001234' } });
  act(() => store.getState().setFleet({ ...fleet(), name: 'north' }));
  expect(field.value).toBe('Z2');
  expect(flag()).toEqual({ type: 'dock.flag', initials: 'Z2', colour: '#001234' });
  fireEvent.change(field, { target: { value: '' } });
  expect(flag()?.initials).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Reset to automatic' }));
  expect(flag()).toEqual({ type: 'dock.flag', initials: 'N', colour: '#80dce2' });
  sheet.remove();
});

const checked = (id: string) => screen.getByTestId(id).getAttribute('aria-checked');

test('the notifications switch asks macOS the first time, and reads on once macOS allows it', () => {
  render(<SettingsCard />);
  show('machine');
  expect(checked('set-notify')).toBe('false');
  fireEvent.click(screen.getByTestId('set-notify'));
  expect(sent).toContainEqual({ type: 'notify.enable' });
  expect(store.getState().settings.notifications.on).toBe(true);
  expect(checked('set-notify')).toBe('false');
  act(() => store.getState().setNotifyPermission('granted'));
  expect(checked('set-notify')).toBe('true');
  expect(checked('set-notify-sound')).toBe('true');
});

test('sound and the two events are switched one by one', () => {
  store.getState().setNotifyPermission('granted');
  store.getState().setSettings({ notifications: { on: true, sound: true, statuses: ['blocked', 'done'] } });
  render(<SettingsCard />);
  show('machine');
  fireEvent.click(screen.getByTestId('set-notify-done'));
  expect(store.getState().settings.notifications.statuses).toEqual(['blocked']);
  fireEvent.click(screen.getByTestId('set-notify-sound'));
  expect(store.getState().settings.notifications.sound).toBe(false);
  fireEvent.click(screen.getByTestId('set-notify'));
  expect(store.getState().settings.notifications.on).toBe(false);
  expect(screen.queryByTestId('set-notify-sound')).toBeNull();
  expect(sent).not.toContainEqual({ type: 'notify.enable' });
});

test('turned off in System Settings, the switch is off and says why, and the card\'s button goes there', () => {
  store.getState().setNotifyPermission('denied');
  render(<SettingsCard />);
  show('machine');
  expect(screen.getByTestId('set-notify-denied')).toBeTruthy();
  const sw = screen.getByTestId('set-notify') as HTMLButtonElement;
  expect([sw.disabled, sw.dataset.tip]).toEqual([true, 'macOS has them off for Svall; turn them on in System Settings']);
  expect(checked('set-notify')).toBe('false');
  fireEvent.click(screen.getByTestId('set-notify-settings'));
  expect(sent).toContainEqual({ type: 'notify.settings' });
  act(() => store.getState().setNotifyPermission('unknown'));
  expect([sw.disabled, sw.hasAttribute('data-tip')]).toEqual([false, false]);
});

test('outside the app there is no shell to post banners or hold the Mac awake, so neither shows', () => {
  bridge.present = false;
  try {
    render(<SettingsCard />);
    expect(screen.queryByTestId('set-notify')).toBeNull();
    expect(screen.queryByTestId('set-keep-awake')).toBeNull();
  } finally {
    bridge.present = true;
  }
});

test('outside the app the config files and the cookie import are off, each saying why', () => {
  bridge.present = false;
  try {
    render(<SettingsCard />);
    const off = (id: string) => [screen.getByTestId(id).hasAttribute('disabled'), screen.getByTestId(id).getAttribute('data-tip')];
    expect([off('settings-ghostty'), off('settings-fleet')]).toEqual([[true, 'Works only in the Svall app.'], [true, 'Works only in the Svall app.']]);
    show('browser');
    expect(off('settings-cookies')).toEqual([true, 'Works only in the Svall app.']);
  } finally {
    bridge.present = true;
  }
});

test('keep Mac awake holds while agents work or need you until another is picked', () => {
  render(<SettingsCard />);
  const pick = screen.getByTestId('set-keep-awake') as HTMLSelectElement;
  expect(pick.value).toBe('needs');
  fireEvent.change(pick, { target: { value: 'off' } });
  expect(store.getState().settings.keepAwake).toBe('off');
});

test('the zoom tip names the keys as bound, and leaves out one that is unbound', () => {
  render(<SettingsCard />);
  const tip = () => document.getElementById('set-tip-zoom')!.textContent;
  expect(tip()).toBe('⌘− and ⌘+ scale the map, panels and terminal text. ⌘0 sets 100%.');
  act(() => store.getState().setSettings({ bindings: { zoomIn: 'cmd+shift+i', zoomReset: null } }));
  expect(tip()).toBe('⌘− and ⌘⇧I scale the map, panels and terminal text.');
  act(() => store.getState().setSettings({ bindings: { zoomOut: null } }));
  expect(tip()).toBe('Scales the map, panels and terminal text. ⌘0 sets 100%.');
});

test('the worktree switch reads the fleet and flips it', () => {
  call.mockClear();
  render(<SettingsCard />);
  show('fleet');
  const sw = () => screen.getByTestId('set-worktrees');
  expect(sw().getAttribute('aria-checked')).toBe('true');
  fireEvent.click(sw());
  expect(call).toHaveBeenCalledWith('worktrees.set', { enabled: false });
  act(() => store.getState().setFleet({ ...fleet(), worktreesOff: true }));
  expect(sw().getAttribute('aria-checked')).toBe('false');
  fireEvent.click(sw());
  expect(call).toHaveBeenCalledWith('worktrees.set', { enabled: true });
});

test('context reminders default to 60% and step by five across the fleet, down to off', () => {
  call.mockClear();
  render(<SettingsCard />);
  show('fleet');
  const level = () => screen.getByTestId('context-notice-level').textContent;
  expect(level()).toBe('60%');
  fireEvent.click(screen.getByTestId('context-notice-more'));
  expect(call).toHaveBeenCalledWith('contextNotice.set', { pct: 65 });
  // a share set off the steps moves to the nearest step either side
  act(() => store.getState().setFleet({ ...fleet(), contextNoticePct: 73 }));
  expect(level()).toBe('73%');
  fireEvent.click(screen.getByTestId('context-notice-less'));
  expect(call).toHaveBeenCalledWith('contextNotice.set', { pct: 70 });
  act(() => store.getState().setFleet({ ...fleet(), contextNoticePct: 5 }));
  fireEvent.click(screen.getByTestId('context-notice-less'));
  expect(call).toHaveBeenCalledWith('contextNotice.set', { pct: 0 });
  act(() => store.getState().setFleet({ ...fleet(), contextNoticePct: 0 }));
  expect(level()).toBe('off');
  expect((screen.getByTestId('context-notice-less') as HTMLButtonElement).disabled).toBe(true);
});

test('dormancy steps two hours at a time from 2 to 48, then never', () => {
  call.mockClear();
  render(<SettingsCard />);
  show('fleet');
  expect(screen.getByTestId('dormancy-level').textContent).toBe('12 hours');
  fireEvent.click(screen.getByTestId('dormancy-more'));
  expect(call).toHaveBeenCalledWith('dormancy.set', { hours: 14 });
  fireEvent.click(screen.getByTestId('dormancy-less'));
  expect(call).toHaveBeenCalledWith('dormancy.set', { hours: 10 });
  act(() => store.getState().setFleet({ ...fleet(), dormantAfterHours: 2 }));
  expect(screen.getByTestId('dormancy-level').textContent).toBe('2 hours');
  expect((screen.getByTestId('dormancy-less') as HTMLButtonElement).disabled).toBe(true);
  act(() => store.getState().setFleet({ ...fleet(), dormantAfterHours: 48 }));
  expect(screen.getByTestId('dormancy-level').textContent).toBe('2 days');
  fireEvent.click(screen.getByTestId('dormancy-more'));
  expect(call).toHaveBeenCalledWith('dormancy.set', { hours: 0 });
  call.mockClear();
  act(() => store.getState().setFleet({ ...fleet(), dormantAfterHours: 0 }));
  expect(screen.getByTestId('dormancy-level').textContent).toBe('never');
  expect((screen.getByTestId('dormancy-more') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByTestId('dormancy-less'));
  expect(call).toHaveBeenCalledWith('dormancy.set', { hours: 48 });
});

test('a wait off the steps moves to the nearest step either side', () => {
  call.mockClear();
  act(() => store.getState().setFleet({ ...fleet(), dormantAfterHours: 72 }));
  render(<SettingsCard />);
  show('fleet');
  expect(screen.getByTestId('dormancy-level').textContent).toBe('3 days');
  fireEvent.click(screen.getByTestId('dormancy-less'));
  expect(call).toHaveBeenCalledWith('dormancy.set', { hours: 48 });
  fireEvent.click(screen.getByTestId('dormancy-more'));
  expect(call).toHaveBeenCalledWith('dormancy.set', { hours: 0 });
});

test('main agent picks between the CLIs svalld finds', () => {
  act(() => store.getState().setFleet({ ...fleet(), mainAgent: 'claude', agentsFound: ['claude', 'codex'] }));
  render(<SettingsCard />);
  show('fleet');
  const pick = screen.getByTestId('set-main-agent') as HTMLSelectElement;
  expect(pick.value).toBe('claude');
  fireEvent.change(pick, { target: { value: 'codex' } });
  expect(call).toHaveBeenCalledWith('mainAgent.set', { agent: 'codex' });
});

test('the scribe can follow the main agent or stay on a specific installed agent, even the current main one', () => {
  const f: ReturnType<typeof fleet> = { ...fleet(), mainAgent: 'codex', agentsFound: ['claude', 'codex'], scribeAgent: 'claude', scribeAgentPinned: true };
  act(() => store.getState().setFleet(f));
  render(<SettingsCard />);
  show('fleet');
  const pick = screen.getByTestId('set-scribe-agent') as HTMLSelectElement;
  expect(pick.value).toBe('claude');
  expect(pick.options[0].text).toBe('Follow main agent (Codex)');
  expect(within(pick).getByRole('option', { name: /^OpenCode/ })).toHaveProperty('disabled', true);
  fireEvent.change(pick, { target: { value: 'codex' } });
  expect(call).toHaveBeenLastCalledWith('scribeAgent.set', { agent: 'codex' });
  act(() => store.getState().setFleet({ ...f, scribeAgent: 'codex', scribeModel: 'gpt-6-luna' }));
  expect(pick.value).toBe('codex');
  expect(screen.getByTestId('set-scribe-model')).toHaveProperty('value', 'gpt-6-luna');
  fireEvent.change(pick, { target: { value: '' } });
  expect(call).toHaveBeenLastCalledWith('scribeAgent.set', { agent: null });
  act(() => store.getState().setFleet({ ...f, scribeAgent: 'codex', scribeAgentPinned: false }));
  expect(pick.value).toBe('');
});

test("mission control's and the scribe's model pick among their CLI's models or the default, and are not offered for a CLI whose models Settings does not list", () => {
  const f = fleet();
  act(() => store.getState().setFleet({ ...f, mainAgent: 'claude', agentsFound: ['claude', 'codex'], home: { ...f.home, model: 'opus' }, scribeAgent: 'claude', scribeModel: 'claude-haiku-4-5' }));
  render(<SettingsCard />);
  show('fleet');
  const crew = screen.getByTestId('set-home-model') as HTMLSelectElement;
  expect(crew.value).toBe('opus');
  expect([...crew.options].map((o) => o.text)).toEqual(['default', 'haiku', 'sonnet', 'opus', 'fable']);
  fireEvent.change(crew, { target: { value: 'sonnet' } });
  expect(call).toHaveBeenCalledWith('model.set', { of: 'home', agent: 'claude', model: 'sonnet' });
  fireEvent.change(crew, { target: { value: '' } });
  expect(call).toHaveBeenLastCalledWith('model.set', { of: 'home', agent: 'claude', model: undefined });
  // a model fleet.json names that Settings does not list stays shown as the one set
  const scribe = screen.getByTestId('set-scribe-model') as HTMLSelectElement;
  expect(scribe.value).toBe('claude-haiku-4-5');
  expect([...scribe.options].map((o) => o.value)).toEqual(['', 'claude-haiku-4-5', 'haiku', 'sonnet', 'opus', 'fable']);
  fireEvent.change(scribe, { target: { value: 'opus' } });
  expect(call).toHaveBeenCalledWith('model.set', { of: 'scribe', agent: 'claude', model: 'opus' });
  // a codex crew on its own model, and an opencode scribe, whose model is its provider's
  act(() => store.getState().setFleet({ ...f, mainAgent: 'codex', agentsFound: ['codex', 'opencode'], home: { ...f.home, command: 'codex' }, scribeAgent: 'opencode', scribeAgentPinned: true }));
  const codex = screen.getByTestId('set-home-model') as HTMLSelectElement;
  expect(codex.value).toBe('');
  expect([...codex.options].map((o) => o.text)).toEqual(["Codex's own", 'gpt-6-luna', 'gpt-6-astra', 'gpt-6-sol']);
  expect(screen.queryByTestId('set-scribe-model')).toBeNull();
});

test('main agent disables a CLI svalld does not find', () => {
  act(() => store.getState().setFleet({ ...fleet(), mainAgent: 'claude', agentsFound: ['claude'] }));
  render(<SettingsCard />);
  show('fleet');
  const codex = within(screen.getByTestId('set-main-agent')).getByRole('option', { name: /^Codex/ }) as HTMLOptionElement;
  expect(codex.disabled).toBe(true);
  expect(codex.textContent).toBe('Codex (not found: install it, then svall-dev setup)');
});

test('an update that waits leads the General pane with its version and a primary button, and its nav entry wears a dot', () => {
  render(<SettingsCard />);
  expect(screen.queryByTestId('set-update')).toBeNull();
  act(() => store.getState().setUpdate('0.2.1'));
  expect(screen.getByRole('tabpanel').textContent).toContain('Svall 0.2.1 is available');
  expect(screen.getByTestId('settings-tab-machine').querySelector('i')).not.toBeNull();
  const update = screen.getByTestId('set-update');
  expect([update.textContent, update.classList.contains('pri')]).toEqual(['Update to 0.2.1', true]);
  fireEvent.click(update);
  expect(sent).toContainEqual({ type: 'update.install' });
  act(() => store.getState().setUpdate(undefined));
  expect(screen.queryByTestId('set-update')).toBeNull();
  expect(screen.getByTestId('settings-tab-machine').querySelector('i')).toBeNull();
});

test('the keyboard pane lists the shortcuts in place, and leaving it while a row waits stops the listening', () => {
  render(<SettingsCard />);
  show('keyboard');
  fireEvent.click(screen.getByTestId('key-quit'));
  expect(store.getState().capturingKey).toBe('quit');
  expect(screen.getByTestId('key-quit').textContent).toBe('press a key');
  show('machine');
  expect(screen.queryByTestId('key-quit')).toBeNull();
  expect(store.getState().capturingKey).toBeUndefined();
});

test('a press anywhere but the waiting row stops the listening, so the next chord is not taken', () => {
  act(() => store.getState().toggleSettings(true));
  render(<SettingsCard />);
  show('keyboard');
  const quit = screen.getByTestId('key-quit');
  for (const away of [() => fireEvent.pointerDown(document.body), () => act(() => shell({ type: 'shell.pressedAway' }))]) {
    fireEvent.click(quit);
    fireEvent.pointerDown(quit);
    expect(store.getState().capturingKey).toBe('quit');
    away();
    expect(store.getState().capturingKey).toBeUndefined();
    expect(quit.textContent).not.toBe('press a key');
    // the press answered the row, and the sheet stays
    expect(store.getState().settingsOpen).toBe(true);
  }
});

test('a press on a terminal around the sheet closes it as the scrim does, and nothing opens or closes it while a machine\'s terminal is in use', () => {
  act(() => store.getState().toggleSettings(true));
  render(<SettingsCard />);
  act(() => shell({ type: 'shell.pressedAway' }));
  expect(store.getState().settingsOpen).toBe(false);

  act(() => { store.getState().toggleSettings(true, 'machines'); store.getState().toggleHost(true, 'studio'); store.getState().openHostTerminal('studio', 'claude auth login'); });
  expect(store.getState().hostTerminal).toBeDefined();
  act(() => shell({ type: 'shell.pressedAway' }));
  act(() => store.getState().toggleSettings());
  act(() => store.getState().toggleUsage(true));
  expect(store.getState()).toMatchObject({ settingsOpen: true, usageOpen: false, hostOpen: true });
  act(() => store.getState().closeHostTerminal());
  act(() => store.getState().toggleSettings());
  expect(store.getState().settingsOpen).toBe(false);
  // and one in its own dialog, opened with the sheet shut, keeps the sheet shut
  act(() => { store.getState().toggleHost(true, 'studio'); store.getState().openHostTerminal('studio', 'claude auth login'); store.getState().toggleSettings(true); });
  expect(store.getState().settingsOpen).toBe(false);
});

test('robot motion starts on, and its switch turns the stored setting off', () => {
  render(<SettingsCard />);
  expect(checked('set-robot-motion')).toBe('true');
  fireEvent.click(screen.getByTestId('set-robot-motion'));
  expect(store.getState().settings.robotMotion).toBe(false);
  expect(checked('set-robot-motion')).toBe('false');
});

test('Machines asks the fleet again after a list that failed, showing this Mac\'s registry and why meanwhile', async () => {
  vi.useFakeTimers();
  try {
    let fails = true;
    call.mockImplementation((method: string) => {
      if (method !== 'machines.list') return Promise.resolve({});
      return fails ? Promise.reject(new Error('svalld connection closed')) : Promise.resolve({ machines: [
        { id: 'bbbbbbbb-0000-4000-8000-000000000000', name: 'studio', role: 'home', reachable: true, robots: 7 },
      ] });
    });
    act(() => {
      store.getState().setVia({ machine: 'aaaaaaaa-0000-4000-8000-000000000000' as never, home: 'bbbbbbbb-0000-4000-8000-000000000000' as never, name: 'studio', online: true });
      store.getState().setStatus('online');
      store.getState().setMachines([{ id: 'cccccccc-0000-4000-8000-000000000000', name: 'box', ssh: 'ada@box', platform: 'linux-x64' }] as never);
    });
    render(<SettingsCard />);
    show('machines');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.queryByTestId('machine-studio')).toBeNull();
    expect(screen.queryByTestId('machines-reading')).toBeNull();
    expect(screen.queryByTestId('machine-box')).not.toBeNull();
    expect(screen.getByTestId('machines-error').textContent).toContain("The fleet's machines could not be read");
    expect(screen.getByTestId('machines-reload').textContent).toBe('Try again');
    fails = false;
    fireEvent.click(screen.getByTestId('machines-reload'));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.queryByTestId('machine-studio')).not.toBeNull();
    expect(screen.queryByTestId('machines-error')).toBeNull();
  } finally {
    vi.useRealTimers();
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('Phone reads the link before it shows its switch, which never reads off while it does not know', async () => {
  let answer!: (m: unknown) => void;
  try {
    call.mockImplementation((m: string) => (m === 'mobile.get' ? new Promise((r) => { answer = r; }) : Promise.resolve({})));
    render(<SettingsCard />);
    show('phone');
    expect(screen.getByTestId('set-mobile-reading').textContent).toBe('Reading the phone link…');
    expect(screen.queryByTestId('set-mobile')).toBeNull();
    await act(async () => answer({ serving: true, url: 'https://mac.ts.net:8443', port: 8443, logins: ['ada@github'], phones: [] }));
    expect(screen.queryByTestId('set-mobile-reading')).toBeNull();
    expect(checked('set-mobile')).toBe('true');
    cleanup();
    freshStore();
    call.mockImplementation((m: string) => (m === 'mobile.get' ? Promise.reject(new Error('not connected')) : Promise.resolve({})));
    render(<SettingsCard />);
    show('phone');
    // a read that failed leaves the switch to try
    await screen.findByTestId('set-mobile');
    expect(checked('set-mobile')).toBe('false');
  } finally {
    call.mockImplementation(() => Promise.resolve({ serving: false, logins: [], phones: [] }));
  }
});

test('Phone says why a home move left the link off, beside the switch that turns it on again', async () => {
  call.mockImplementation((m: string) => Promise.resolve(m === 'mobile.get' ? { serving: false, url: '', port: 8443, logins: [], phones: [], reason: 'Access denied' } : {}));
  render(<SettingsCard />);
  fireEvent.click(screen.getByTestId('settings-tab-phone'));
  expect(await screen.findByText('Access denied')).toBeTruthy();
  expect(screen.getByTestId('set-mobile')).toBeTruthy();
  expect(screen.queryByTestId('set-mobile-blocked')).toBeNull();
});

test('a window on a far home adds a machine there, and acts on that home\'s workers, but for making one its home', async () => {
  const HOME = 'bbbbbbbb-0000-4000-8000-000000000000';
  const BOX = 'cccccccc-0000-4000-8000-000000000000';
  try {
    call.mockImplementation((method: string) => Promise.resolve(method === 'machines.list' ? { machines: [{ id: HOME, name: 'studio', role: 'home', reachable: true, robots: 1 }, { id: BOX, name: 'box', role: 'worker', reachable: true, robots: 2 }] } : {}));
    act(() => {
      store.getState().setVia({ machine: 'aaaaaaaa-0000-4000-8000-000000000000' as never, home: HOME as never, name: 'studio', online: true });
      store.getState().setStatus('online');
      store.getState().setMachines([{ id: HOME, name: 'studio', ssh: 'ada@studio', platform: 'linux-x64' }, { id: BOX, name: 'box', ssh: 'ada@box', platform: 'linux-x64', far: true }] as never);
    });
    render(<SettingsCard />);
    show('machines');
    await screen.findByTestId('machine-box');
    expect(screen.getByTestId('machine-add')).toBeTruthy();
    const row = screen.getByTestId('machine-box');
    expect(row.querySelector('[data-testid="machine-doctor"]')).not.toBeNull();
    fireEvent.click(row.querySelector('[data-testid="machine-more"]')!);
    expect(row.querySelector('[data-testid="machine-upgrade"]')!.textContent).toBe("Upgrade to studio's release");
    expect(row.querySelector('[data-testid="machine-remove"]')).not.toBeNull();
    expect(row.querySelector('[data-testid="machine-make-home"]')).toBeNull();
    call.mockImplementation((method: string) => Promise.resolve(method === 'machines.list' ? { machines: [{ id: BOX, name: 'box', role: 'worker', reachable: false, robots: 2, joining: 'No route to host' }] } : {}));
    act(() => store.getState().setFleet({ ...store.getState().fleet, machines: { [BOX]: { name: 'box', reachable: false, since: 1 } } } as never));
    const joining = await screen.findByTestId('machine-joining-box');
    // a machine still owed its join says so first, though it is not reachable either
    expect([...joining.children].map((c) => c.textContent)).toEqual(['has not joined yet', 'No route to host']);
    // and keeps, as on a Mac home, its address, its Check and a ⋯ that can forget it
    expect(row.querySelector('.machine-meta')!.textContent).toBe('ada@box · 2 robots');
    expect(row.querySelector('[data-testid="machine-doctor"]')).not.toBeNull();
    // its ⋯ still open from above
    expect(row.querySelector('[data-testid="machine-forget"]')).not.toBeNull();
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('a window standing in for its home keeps its Phone pane, which says the home is away, and offers no Add machine', async () => {
  try {
    act(() => {
      store.getState().setVia({ machine: 'aaaaaaaa-0000-4000-8000-000000000000' as never, home: 'bbbbbbbb-0000-4000-8000-000000000000' as never, name: 'studio' });
      store.getState().setStatus('online');
    });
    render(<SettingsCard />);
    show('phone');
    expect(screen.getByTestId('set-mobile-away').textContent).toBe('studio is not reachable; its phone link shows once it is.');
    expect(call).not.toHaveBeenCalledWith('mobile.get', expect.anything());
    expect(screen.queryByTestId('set-mobile')).toBeNull();
    show('machines');
    expect(screen.queryByTestId('machine-add')).toBeNull();
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('a far home that calls itself otherwise than this Mac\'s registry is shown by the registry\'s name and acted on by its id: checked, opened, and brought back', async () => {
  const ME = 'aaaaaaaa-0000-4000-8000-000000000000';
  const HOME = 'bbbbbbbb-0000-4000-8000-000000000000';
  call.mockImplementation((method: string) => Promise.resolve(method === 'machines.list' ? { machines: [
    { id: HOME, name: 'vps-1234', role: 'home', platform: 'linux', reachable: true, robots: 7 },
    { id: ME, name: 'mac', role: 'worker', platform: 'darwin', reachable: true, robots: 3 },
  ] } : method === 'machines.limits' ? NO_LIMIT : {}));
  try {
    act(() => {
      store.getState().setVia({ machine: ME as never, home: HOME as never, name: 'vps-1234', online: true });
      store.getState().setStatus('online');
      store.getState().setMachines([{ id: HOME, name: 'studio', ssh: 'ada@studio', platform: 'linux-x64' }] as never);
    });
    render(<SettingsCard />);
    show('machines');
    const row = await screen.findByTestId('machine-studio');
    fireEvent.click(row.querySelector('[data-testid="machine-more"]')!);
    expect((row.querySelector('[data-testid="machine-terminal"]') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(row.querySelector('[data-testid="machine-bring-back"]')!);
    expect(store.getState().homeSheet).toEqual({ to: HOME, name: 'studio', back: true });
    fireEvent.click(row.querySelector('[data-testid="machine-doctor"]')!);
    expect(sent).toContainEqual({ type: 'host.start', op: 'doctor', args: { name: HOME } });
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('Machines names each machine\'s role from the fleet, the home first and a worker that dials in too, and the far home\'s row alone has its actions, of what this Mac\'s registry lists', async () => {
  const ME = 'aaaaaaaa-0000-4000-8000-000000000000';
  const HOME = 'bbbbbbbb-0000-4000-8000-000000000000';
  const DIAL = 'cccccccc-0000-4000-8000-000000000000';
  const LINUX = 'dddddddd-0000-4000-8000-000000000000';
  call.mockImplementation((method: string) => Promise.resolve(method === 'machines.list' ? { machines: [
    { id: HOME, name: 'studio', role: 'home', platform: 'linux', reachable: true, robots: 7 },
    { id: ME, name: 'mac', role: 'worker', platform: 'darwin', reachable: true, robots: 3 },
    { id: DIAL, name: 'laptop', role: 'worker', platform: 'darwin', dialsIn: true, reachable: false, robots: 1 },
    { id: LINUX, name: 'vault', role: 'worker', platform: 'linux', reachable: true, robots: 0 },
  ] } : method === 'machines.limits' ? NO_LIMIT : {}));
  try {
    act(() => {
      store.getState().setVia({ machine: ME as never, home: HOME as never, name: 'studio', online: true });
      store.getState().setStatus('online');
      store.getState().setMachines([{ id: HOME, name: 'studio', ssh: 'ada@studio', platform: 'linux-x64' }] as never);
    });
    render(<SettingsCard />);
    show('machines');
    await screen.findByTestId('machine-studio');
    const rows = [...screen.getByTestId('machines').querySelectorAll('.machine')];
    expect(rows.map((r) => r.getAttribute('data-role'))).toEqual(['home', 'worker', 'worker', 'worker']);
    const line = (name: string, part: string) => screen.getByTestId(`machine-${name}`).querySelector(part)?.textContent;
    expect([line('studio', '.badge'), line('studio', '.machine-meta')]).toEqual(['Home', 'ada@studio · 7 robots']);
    expect([line('mac', 'b'), line('mac', '.badge'), line('mac', '.machine-meta')]).toEqual(['This Mac', 'Worker', '3 robots']);
    expect(screen.getByTestId('machine-studio').querySelector('.badge')!.getAttribute('data-tip')).toBe('Holds the fleet and starts new robots.');
    expect(screen.getByTestId('machine-mac').querySelector('.badge')!.getAttribute('data-tip')).toBe('Runs robots moved to it.');
    expect(line('laptop', '.machine-meta')).toBe('connects out to studio · 1 robot');
    expect(screen.getByTestId('machine-laptop').querySelector('.machine-meta')!.getAttribute('data-tip')).toBe('laptop connects to studio; nothing connects in.');
    // no route in this Mac's registry says nothing of who opens the link
    expect(line('vault', '.machine-meta')).toBeUndefined();
    // the far home has its Check and ⋯ from this window; a worker of it is that home's to manage
    expect(screen.getByTestId('machine-studio').querySelector('[data-testid="machine-doctor"]')).not.toBeNull();
    expect(screen.getByTestId('machine-mac').querySelector('[data-testid="machine-doctor"]')).toBeNull();
    // the home's row by the name this Mac knows it by, as its menu and sheet go
    act(() => store.getState().setMachines([{ id: HOME, name: 'box', ssh: 'ada@studio', platform: 'linux-x64' }] as never));
    expect(screen.getByTestId('machine-box').querySelector('.machine-meta')!.textContent).toBe('ada@studio · 7 robots');
    expect(screen.queryByTestId('machine-studio')).toBeNull();
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('Machines lists every machine with its ssh, its release and last check, each with its own actions, and Add machine last', () => {
  store.getState().setShell({ home: '/Users/ada/.svall', log: [], op: false });
  render(<SettingsCard />);
  show('machines');
  expect(sent).toContainEqual({ type: 'host.list' });
  act(() => store.getState().setMachines([
    { name: 'mac', id: 'm0', platform: 'darwin-arm64' },
    { name: 'trift', id: 'm1', ssh: 'ada@trift', platform: 'linux-x64', check: { at: Date.UTC(2026, 9, 21, 12, 0), failed: 0, warned: 2, release: '0.13.0' } },
    { name: 'studio', id: 'm2', ssh: 'ada@studio', platform: 'linux-arm64' },
  ]));
  // this Mac is no machine to act on
  expect(screen.queryByTestId('machine-mac')).toBeNull();
  const trift = screen.getByTestId('machine-trift');
  expect(trift.textContent).toContain('ada@trift');
  expect(trift.textContent).toContain('release 0.13.0');
  expect(trift.textContent).toContain('2 warnings');
  expect(screen.getByTestId('machine-studio').textContent).toContain('not checked yet');
  // a rollback is offered only by the upgrade whose own rollback failed
  expect(trift.querySelector('[data-testid="machine-rollback"]')).toBeNull();

  fireEvent.click(trift.querySelector('[data-testid="machine-doctor"]')!);
  expect(sent).toContainEqual({ type: 'host.start', op: 'doctor', args: { name: 'trift' } });
  expect(store.getState().hostOpen).toBe(true);
  expect(store.getState().hostMachine).toBe('trift');
  // the machine's flow stands in the pane; Back leaves its run going
  act(() => store.getState().toggleHost(false));

  // one run at a time
  fireEvent.click(screen.getByTestId('machine-studio').querySelector('[data-testid="machine-more"]')!);
  expect((screen.getByTestId('machine-studio').querySelector('[data-testid="machine-forget"]') as HTMLButtonElement).disabled).toBe(true);
  act(() => { store.getState().hostDone('doctor', 0); store.getState().toggleHost(false); });
  fireEvent.click(screen.getByTestId('machine-studio').querySelector('[data-testid="machine-forget"]')!);
  expect(store.getState().hostConfirm).toEqual({ name: 'studio', forget: true });
  expect(store.getState().hostMachine).toBe('studio');

  act(() => store.getState().toggleHost(false));
  fireEvent.click(screen.getByTestId('machine-add'));
  expect(store.getState().hostOpen).toBe(true);
  expect(store.getState().hostMachine).toBeUndefined();
});

test('Machines says when the list could not be read, and offers to read it again', () => {
  store.getState().setShell({ home: '/Users/ada/.svall', log: [], op: false });
  render(<SettingsCard />);
  show('machines');
  act(() => store.getState().setMachines([], 'svall host list exited with code 1'));
  expect(screen.getByTestId('machines-error').textContent).toContain('svall host list exited with code 1');
  sent.length = 0;
  fireEvent.click(screen.getByTestId('machines-reload'));
  expect(sent).toEqual([{ type: 'host.list' }]);
});

const kickers = () => [...document.querySelectorAll('.set-group > .kicker')].map((k) => k.firstChild!.textContent);
const tipOf = (id: string) => document.getElementById(`set-tip-${id}`)!.textContent;

test('each pane is groups of rows under their names, and an action is a row with its button at the right', () => {
  store.getState().setNotifyPermission('denied');
  store.getState().setUpdate('0.2.1');
  render(<SettingsCard />);
  // the update and the notifications are groups of General, not panes of a row each
  expect(kickers()).toEqual(['Update', 'Display', 'Map', 'Notifications', 'Power', 'Config files']);
  expect([...document.querySelectorAll('.set-group')[2].querySelectorAll('.row > span')].map((r) => r.firstChild!.textContent))
    .toEqual(['Arrange islands on their own', 'Links beside robots', 'Robot motion', 'Usage meter']);
  for (const [id, label, info] of [['settings-ghostty', 'Ghostty config', 'Terminal font, colours and cursor.'], ['settings-fleet', 'Fleet config', 'Mission control, fleet defaults, scribe and phone logins.']]) {
    const open = screen.getByTestId(id);
    expect([open.textContent, open.className, open.closest('.row')!.firstChild!.firstChild!.textContent]).toEqual(['Open', 'btn sm', label]);
    expect(open.closest('.row')!.querySelector('[role="tooltip"]')!.textContent).toBe(info);
  }
  // with a way to the fleet's config, nothing holds the button back to say why
  expect(screen.getByTestId('settings-fleet').hasAttribute('data-tip')).toBe(false);
  show('browser');
  expect(kickers()).toEqual(['Sign-ins']);
  expect(screen.getByTestId('set-1password-needs').textContent).toBe("Needs the 1Password CLI: brew install 1password-cli, then switch on Integrate with 1Password CLI in 1Password's Developer settings.");
  expect(screen.getByTestId('settings-cookies').textContent).toBe('Import');
  act(() => store.getState().setShell({ home: '/Users/ada/.svall', log: [], op: true }));
  expect(screen.queryByTestId('set-1password-needs')).toBeNull();
  show('keyboard');
  // the shortcuts by what they act on, under what they reach, which is said first
  expect(kickers()).toEqual(['Robots', 'Islands and views', 'Panes', 'Browser', 'Window']);
  expect(document.querySelector('.key-scope + .set-group')).not.toBeNull();
  expect(document.querySelector('.key-scope')!.textContent).toContain('Unlisted ⌘ chords go to the terminal.');
  // a chord is a keycap each for ⌘, ⇧ and its key, which still reads as one chord
  const arrange = screen.getByTestId('key-arrange');
  expect([[...arrange.querySelectorAll('kbd')].map((k) => k.textContent), arrange.textContent]).toEqual([['⌘', '⇧', 'A'], '⌘⇧A']);
  show('machine');
  const denied = screen.getByTestId('set-notify-denied');
  expect([denied.className, denied.firstChild!.textContent, denied.querySelector('b')!.firstChild!.textContent]).toEqual(['row', 'macOS', 'off for Svall']);
  expect(within(denied).getByTestId('set-notify-settings').textContent).toBe('Open System Settings');
  show('fleet');
  expect(kickers()).toEqual(['Fleet', 'Dock flag', 'New robots', 'Scribe', 'Idle robots']);
  // the help mark is named for its heading, not the Reset to automatic beside it
  expect(screen.getByTestId('set-info-dock-flag').getAttribute('aria-label')).toBe('About Dock flag');
  const permissions = screen.getByRole('switch', { name: 'Let robots run svall without asking' });
  expect(permissions.closest('.row')!.firstChild!.firstChild!.textContent).toBe('Run svall without asking');
  expect(document.querySelector('.set-win .desc, .set-win .opens')).toBeNull();
});

test('Keyboard\'s rows read in sentence case, as the palette names them', () => {
  render(<SettingsCard />);
  show('keyboard');
  const labels = [...document.querySelectorAll('.set-group .row > span:first-child')].map((r) => r.textContent);
  expect(labels.slice(0, 3)).toEqual(['New robot…', 'Ask mission control…', 'Close']);
  expect(labels).toContain('Quit Svall');
});

test('the pane\'s cut edge fades while more of it lies below, and not once it is scrolled to its end', () => {
  render(<SettingsCard />);
  const panel = screen.getByTestId('settings-panel');
  const size = (top: number) => {
    Object.defineProperties(panel, { scrollHeight: { value: 900, configurable: true }, clientHeight: { value: 500, configurable: true }, scrollTop: { value: top, configurable: true } });
    fireEvent.scroll(panel);
  };
  size(0);
  expect(panel.getAttribute('data-more')).toBe('true');
  size(400);
  expect(panel.getAttribute('data-more')).toBe('false');
});

test('an Info tip that would reach the next group\'s heading opens upward over its own rows', () => {
  render(<SettingsCard />);
  const mark = screen.getByTestId('set-info-keep-awake');
  const row = mark.closest('.row') as HTMLElement;
  const tip = document.getElementById('set-tip-keep-awake')!;
  const next = row.closest('.set-group')!.nextElementSibling!;
  const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 600, width: 600, height: bottom - top, x: 0, y: top, toJSON() {} }) as DOMRect;
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this === row ? box(300, 330) : this === next ? box(340, 420) : this.classList.contains('side') ? box(0, 600) : box(0, 0);
  });
  Object.defineProperty(tip, 'offsetParent', { configurable: true, get: () => row });
  Object.defineProperty(tip, 'scrollHeight', { configurable: true, get: () => 60 });
  try {
    act(() => { fireEvent.focus(mark); });
    expect(tip.dataset.place).toBe('up');
  } finally { rect.mockRestore(); }
});

test('an Info tip opens once the pointer rests on its mark, not as it passes over', () => {
  vi.useFakeTimers();
  try {
    render(<SettingsCard />);
    const mark = screen.getByTestId('set-info-keep-awake');
    const tip = document.getElementById('set-tip-keep-awake')!;
    fireEvent.pointerEnter(mark);
    act(() => { vi.advanceTimersByTime(200); });
    fireEvent.pointerLeave(mark);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(tip.dataset.open).toBe('false');
    fireEvent.pointerEnter(mark);
    act(() => { vi.advanceTimersByTime(300); });
    expect(tip.dataset.open).toBe('true');
  } finally { vi.useRealTimers(); }
});

test('an Info tip starts at its mark, kept inside its row, and covers no more than its words', () => {
  render(<SettingsCard />);
  const mark = screen.getByTestId('set-info-keep-awake');
  const row = mark.closest('.row') as HTMLElement;
  const tip = document.getElementById('set-tip-keep-awake')!;
  const box = (left: number, width: number, top = 300) => ({ top, bottom: top + 30, left, right: left + width, width, height: 30, x: left, y: top, toJSON() {} }) as DOMRect;
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this === row ? box(100, 500) : this === mark ? box(240, 18) : this.classList.contains('side') ? box(0, 800, 0) : box(0, 0, 0);
  });
  Object.defineProperty(tip, 'offsetParent', { configurable: true, get: () => row });
  Object.defineProperty(tip, 'offsetWidth', { configurable: true, get: () => 280 });
  try {
    act(() => { fireEvent.focus(mark); });
    expect([tip.style.left, tip.style.height]).toEqual(['140px', '']);
  } finally { rect.mockRestore(); }
});

test('an Info says what a control is for in two sentences at most', async () => {
  render(<SettingsCard />);
  expect(tipOf('keep-awake')).toBe('Stops idle sleep while robots work, so they keep running and your phone reaches the fleet. The screen still dims and locks, and nothing is held on battery.');
  show('fleet');
  expect(screen.getByTestId('set-info-dormancy').getAttribute('aria-label')).toBe('About Sleep idle robots after');
  expect(tipOf('dormancy')).toBe('Frees memory. Opening the terminal wakes it and resumes the conversation; robots with background work stay up.');
  expect(tipOf('scribe')).toBe('Updates names, notes and links after an agent stops. Each pass is one headless Claude Code call.');
  expect(tipOf('placing')).toBe("Each scribe pass also picks the robot's board column. A robot moved by hand is left alone.");
  expect(tipOf('main-agent')).toBe('The default for mission control, new robots and the scribe. You can choose a separate agent for the scribe below.');
  expect(tipOf('worktrees')).toBe('Agents create a worktree for each task and leave the main checkout alone. After verifying the merge and deployment, they remove their worktree unless they have a strong reason to keep it.');
  call.mockImplementation(() => Promise.resolve({ serving: false, url: '', port: 0, logins: [], phones: [] }));
  show('phone');
  await screen.findByTestId('set-mobile');
  expect(tipOf('phone')).toBe('Reachable only on your tailnet; needs Tailscale on this Mac and the phone. After switching it off, turn notifications on again on each phone.');
});

test('the scribe\'s failure names the machine its pass failed on and offers its terminal there, and the agent that failed', () => {
  const W = 'cccccccc-0000-4000-8000-000000000000';
  act(() => store.getState().setVia({ machine: 'aaaaaaaa-0000-4000-8000-000000000000' as never, home: 'bbbbbbbb-0000-4000-8000-000000000000' as never, name: 'studio', online: true }));
  render(<SettingsCard />);
  show('fleet');
  const said = () => screen.getByTestId('set-scribe-error');
  // a pass on the home, a far one, logs in there
  act(() => store.getState().setFleet({ ...fleet(), scribeError: { message: 'claude -p failed: Not logged in', at: 1 } }));
  expect(said().querySelector('.said > div > span')!.textContent).toBe('Claude Code is not logged in on studio');
  expect(within(said()).getByRole('button', { name: 'Open terminal' })).toBeTruthy();
  expect(within(said()).queryByTestId('said-copy')).toBeNull();
  // one a worker made fails on that worker, by the agent named in the failed command, whatever the scribe runs now
  act(() => store.getState().setFleet({ ...fleet(), scribeAgent: 'claude', machines: { [W]: { name: 'box', reachable: true, since: 1 } }, scribeError: { message: 'codex exec failed: Not logged in', at: 1, machine: W } } as never));
  expect(said().querySelector('.said > div > span')!.textContent).toBe('Codex is not logged in on box');
  expect(said().querySelector('.set-note')!.textContent).toBe('Log in once: codex login');
  fireEvent.click(within(said()).getByRole('button', { name: 'Open terminal' }));
  expect(store.getState().hostMachine).toBe('box');
  expect(store.getState().hostTerminal).toMatchObject({ run: 'codex login' });
  act(() => { store.getState().closeHostTerminal(); store.getState().toggleHost(false); });
  // and one this Mac made, as a worker, is this Mac's to copy
  act(() => store.getState().setFleet({ ...fleet(), scribeError: { message: 'codex exec failed: Not logged in', at: 1, machine: 'aaaaaaaa-0000-4000-8000-000000000000' } } as never));
  expect(said().querySelector('.said > div > span')!.textContent).toBe('Codex is not logged in on this Mac');
  expect(within(said()).getByTestId('said-copy')).toBeTruthy();
});

test('a token in the scribe\'s failure is masked in its line, its fix and the words behind details', () => {
  render(<SettingsCard />);
  show('fleet');
  for (const message of ['claude -p failed: Not logged in · token=sk-ant-0123456789', 'claude -p exited 1: refused --token sk-ant-0123456789', 'the scribe stopped token=sk-ant-0123456789: Command failed: claude -p exited 1 --token sk-ant-0123456789']) {
    act(() => store.getState().setFleet({ ...fleet(), scribeError: { message, at: 1 } }));
    const failure = screen.getByTestId('set-scribe-error');
    expect(failure.textContent, message).not.toContain('sk-ant-0123456789');
    expect(failure.querySelector('.modal-more-body')!.textContent, message).toContain('…');
  }
});

test('a fleet name that will not do is said in a note under its row, and the last scribe failure keeps a tool\'s words behind details', () => {
  act(() => store.getState().setFleet({ ...fleet(), scribeError: { message: 'the scribe stopped: Command failed: claude -p exited 1', at: 1 } }));
  render(<SettingsCard />);
  show('fleet');
  const input = screen.getByTestId('set-fleet-name') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'Big Base' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.blur(input);
  const error = screen.getByTestId('set-fleet-name-error');
  expect([error.className, error.previousElementSibling!.contains(input)]).toEqual(['set-note fleet-error', true]);
  const failure = screen.getByTestId('set-scribe-error');
  expect(within(failure).getByText('the scribe stopped')).toBeTruthy();
  expect(failure.querySelector('details')!.textContent).toBe('DetailsCommand failed: claude -p exited 1');
  // an agent refused for want of a login is said in Svall's words, with its login to copy, the agent's own words behind details
  act(() => store.getState().setFleet({ ...fleet(), scribeError: { message: 'claude -p failed: Not logged in · Please run /login', at: 1 } }));
  expect(screen.getByTestId('set-scribe-error').querySelector('.said > div > span')!.textContent).toBe('Claude Code is not logged in on this Mac');
  expect(screen.getByTestId('set-scribe-error').querySelector('.set-note')!.textContent).toBe('Log in once: claude auth login');
  expect(screen.getByTestId('set-scribe-error').querySelector('.set-note code')!.textContent).toBe('claude auth login');
  expect(within(screen.getByTestId('set-scribe-error')).getByTestId('said-copy')).toBeTruthy();
  expect(screen.getByTestId('set-scribe-error').querySelector('details')!.textContent).toBe('Detailsclaude -p failed: Not logged in · Please run /login');
  // under its row, which says when, not beside it
  expect(screen.getByTestId('set-scribe-error').closest('.row')).toBeNull();
  expect(screen.getByTestId('set-scribe-error-at').textContent).toBe(new Date(1).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }));
  act(() => store.getState().setFleet({ ...fleet(), scribeError: { message: 'codex exec exited 1', at: 1 } }));
  expect(screen.getByTestId('set-scribe-error').querySelector('.said > div > span')!.textContent).toBe("Codex did not finish the scribe's last pass");
});

describe('the sheet', () => {
  test('is a modal dialog, and veils the terminals on every pane but the one whose sliders set their opacity', () => {
    act(() => store.getState().toggleSettings(true));
    render(<SettingsCard />);
    const sheet = screen.getByTestId('settings');
    expect(sheet.getAttribute('role')).toBe('dialog');
    expect(sheet.getAttribute('aria-modal')).toBe('true');
    expect(screen.queryByTestId('settings-grip')).toBeNull();
    expect(store.getState().settingsPane).toBe('machine');
    expect(isVeiled(store.getState())).toBe(false);
    for (const tab of screen.getAllByRole('tab').map((t) => t.dataset.testid!.replace('settings-tab-', ''))) {
      fireEvent.click(screen.getByTestId(`settings-tab-${tab}`));
      expect(isVeiled(store.getState()), tab).toBe(tab !== 'machine');
    }
    act(() => store.getState().toggleSettings(false));
    expect(isVeiled(store.getState())).toBe(false);
  });

  test('opened on a pane veils from the start, and a machine\'s flow stands in the pane with Back to it', () => {
    act(() => store.getState().toggleSettings(true, 'machines'));
    expect(isVeiled(store.getState())).toBe(true);
    render(<SettingsCard />);
    expect(screen.getByTestId('settings-tab-machines').getAttribute('aria-selected')).toBe('true');
    act(() => store.getState().toggleHost(true));
    const page = within(screen.getByTestId('settings-panel')).getByTestId('host-setup');
    expect(within(page).getByTestId('host-machine').textContent).toBe('Add a machine');
    fireEvent.click(within(page).getByTestId('host-close'));
    expect(store.getState().hostOpen).toBe(false);
    expect(store.getState().settingsOpen).toBe(true);
    expect(screen.queryByTestId('host-setup')).toBeNull();
  });
});

test('the panes are tabs that Up, Down, Home and End move through, and the panel is labelled by its tab', () => {
  render(<SettingsCard />);
  const tab = (p: string) => screen.getByTestId(`settings-tab-${p}`);
  const tabs = screen.getAllByRole('tab');
  expect(tabs.map((t) => t.tabIndex)).toEqual(tabs.map((t) => (t === tab('machine') ? 0 : -1)));
  tab('machine').focus();
  fireEvent.keyDown(tab('machine'), { key: 'ArrowDown' });
  expect([tab('browser').getAttribute('aria-selected'), document.activeElement]).toEqual(['true', tab('browser')]);
  expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tab('browser').id);
  expect(tab('browser').tabIndex).toBe(0);
  fireEvent.keyDown(tab('browser'), { key: 'End' });
  expect(document.activeElement).toBe(tabs.at(-1));
  expect(tabs.at(-1)!.getAttribute('aria-selected')).toBe('true');
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(tab('machine'));
  fireEvent.keyDown(tab('machine'), { key: 'ArrowUp' });
  expect(document.activeElement).toBe(tabs.at(-1));
  fireEvent.keyDown(document.activeElement!, { key: 'Home' });
  expect([document.activeElement, tab('machine').getAttribute('aria-selected')]).toEqual([tab('machine'), 'true']);
});

describe('Phone', () => {
  const SERVING = { serving: true, url: 'https://mac.ts.net:8443', pair: 'https://mac.ts.net:8443/#p=x', port: 8443, logins: ['ada@github'], phones: [], qr: 'data:image/png;base64,AA' };
  const answer = (status: object, set?: () => Promise<unknown>) => call.mockImplementation((m: string) => (m === 'mobile.get' ? Promise.resolve(status) : m === 'mobile.set' && set ? set() : Promise.resolve({})));
  afterEach(() => { call.mockImplementation(() => Promise.resolve({})); vi.useRealTimers(); });

  test('the address the clipboard refuses says why, and never copied', async () => {
    answer(SERVING);
    // a page without the shell copies through the browser, which may refuse
    bridge.present = false;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('Write permission denied.')) }, configurable: true });
    try {
      render(<SettingsCard />);
      show('phone');
      const url = await screen.findByTestId('set-mobile-url');
      await act(async () => { fireEvent.click(url); });
      expect(url.textContent).not.toBe('copied');
      expect(store.getState().toast).toMatchObject({ text: 'Not copied: Write permission denied.', tone: 'error' });
    } finally { Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }); bridge.present = true; }
  });

  test('is rows under Phone link: the switch, the address that copies the pairing link, who is connected and who can be, and the QR alone with how to use it', async () => {
    answer(SERVING);
    render(<SettingsCard />);
    show('phone');
    const url = await screen.findByTestId('set-mobile-url');
    expect(kickers()).toEqual(['Phone link']);
    expect([...document.querySelectorAll('.set-group .row > span')].map((r) => r.firstChild!.textContent)).toEqual(['Phone link', 'Address', 'Connected', 'Who can connect']);
    expect(screen.getByTestId('set-mobile-here').textContent).toBe('nobody');
    expect(screen.getByTestId('set-mobile-logins').textContent).toBe('ada@github');
    // the address shows once: the QR beside its note has no link of its own
    expect(screen.queryByTestId('mobile-url')).toBeNull();
    expect(document.querySelector('.set-qr img.mob-qr')).not.toBeNull();
    expect(document.querySelector('.set-qr .set-note')!.textContent).toBe("Scan the code with your phone's camera, tap Share, then Add to Home Screen, and open Svall from the new icon.");
    vi.useFakeTimers();
    await act(async () => { fireEvent.click(url); });
    expect(sent).toContainEqual({ type: 'copy', text: 'https://mac.ts.net:8443/#p=x' });
    expect(url.textContent).toBe('copied');
    act(() => { vi.advanceTimersByTime(1500); });
    expect(url.textContent).toBe('https://mac.ts.net:8443');
    expect(url.querySelector('svg')).not.toBeNull();
  });

  test('a screenshot\'s redaction still greys the address and logins after the pane was left and shown again', async () => {
    answer({ ...SERVING, phones: [{ login: 'ada@github', since: Date.now() }] });
    act(() => store.getState().setPhoneRedact('data:image/png;base64,BB'));
    render(<SettingsCard />);
    show('phone');
    await screen.findByTestId('set-mobile-url');
    show('machine');
    show('phone');
    await screen.findByTestId('set-mobile-url');
    expect(store.getState().phoneRedact).toBe('data:image/png;base64,BB');
    for (const id of ['set-mobile-url', 'set-mobile-logins']) expect(screen.getByTestId(id).textContent, id).not.toContain('ada@github');
    expect(screen.getByTestId('set-mobile-url').querySelector('.mob-mask')).not.toBeNull();
  });

  test('a screenshot\'s redaction greys the address, who is connected and who can be, as in the dock', async () => {
    answer({ ...SERVING, phones: [{ login: 'ada@github', since: Date.now() }] });
    render(<SettingsCard />);
    show('phone');
    await screen.findByTestId('set-mobile-url');
    act(() => store.getState().setPhoneRedact('data:image/png;base64,BB'));
    for (const id of ['set-mobile-url', 'set-mobile-here', 'set-mobile-logins']) {
      expect(screen.getByTestId(id).querySelector('.mob-mask'), id).not.toBeNull();
      expect(screen.getByTestId(id).textContent, id).not.toContain('ada@github');
      expect(screen.getByTestId(id).textContent, id).not.toContain('mac.ts.net');
    }
    expect(document.querySelector<HTMLImageElement>('.set-qr img')!.src).toBe('data:image/png;base64,BB');
  });

  test('a problem the pane says is not said again by a toast; one no pane says, as when the pane closed while it started, is, with its fix and Copy details', async () => {
    const off = { serving: false, url: '', port: 0, logins: [], phones: [] };
    const denied = { ...off, error: 'Tailscale on this Mac does not let Svall share this fleet', fix: 'Run once on this Mac: sudo tailscale set --operator=$USER', run: 'sudo tailscale set --operator=$USER', raw: 'Access denied' };
    let started!: (m: unknown) => void;
    answer(off, () => new Promise((r) => { started = r; }));
    const { unmount } = render(<SettingsCard />);
    show('phone');
    fireEvent.click(await screen.findByTestId('set-mobile'));
    await act(async () => { started(denied); });
    expect(await screen.findByTestId('mobile-problem')).toBeTruthy();
    expect(store.getState().toast).toBeUndefined();
    act(() => store.getState().setMobile(off));
    fireEvent.click(screen.getByTestId('set-mobile'));
    unmount();
    await act(async () => { started(denied); });
    expect(store.getState().toast).toMatchObject({ text: `${denied.error}.`, fix: denied.fix, run: denied.run, raw: denied.raw, tone: 'error' });
  });

  test('says nobody can connect yet with no login, and nothing of an address or a QR while off', async () => {
    answer({ serving: false, url: '', port: 0, logins: [], phones: [] });
    render(<SettingsCard />);
    show('phone');
    expect((await screen.findByTestId('set-mobile-logins')).textContent).toBe('nobody yet');
    expect(screen.queryByTestId('set-mobile-url')).toBeNull();
    expect(document.querySelector('.set-qr')).toBeNull();
  });

  test('says the first start can take a while only while the switch turns the link on', async () => {
    let started!: (m: unknown) => void;
    answer({ serving: false, url: '', port: 0, logins: [], phones: [] }, () => new Promise((r) => { started = r; }));
    render(<SettingsCard />);
    show('phone');
    await screen.findByTestId('set-mobile-logins');
    expect(screen.queryByTestId('set-mobile-starting')).toBeNull();
    fireEvent.click(screen.getByTestId('set-mobile'));
    expect(screen.getByTestId('set-mobile-starting').textContent).toBe('Starting; the first time can take a few minutes.');
    await act(async () => { started(SERVING); });
    expect(screen.queryByTestId('set-mobile-starting')).toBeNull();
  });

  test('a link that cannot start says so in Svall\'s words, with what to do and a tool\'s words behind details', async () => {
    answer({ serving: false, url: '', port: 0, logins: [], phones: [], error: 'Tailscale on this Mac does not let Svall share this fleet', fix: 'Run once: sudo tailscale set --operator=$USER', raw: 'Access denied: serve config denied' });
    render(<SettingsCard />);
    show('phone');
    const problem = await screen.findByTestId('mobile-problem');
    expect(screen.getByTestId('set-mobile-blocked').textContent).toBe('unavailable');
    expect(within(problem).getByText('Tailscale on this Mac does not let Svall share this fleet')).toBeTruthy();
    expect(within(problem).getByText('Run once: sudo tailscale set --operator=$USER').className).toBe('set-note');
    expect(problem.querySelector('details')!.textContent).toBe('DetailsAccess denied: serve config denied');
    // under the rows, as the pane's last word
    expect(problem.closest('.rows')!.lastElementChild).toBe(problem);
  });
});

describe('Machines', () => {
  const HOME = 'bbbbbbbb-0000-4000-8000-000000000000';
  const W = 'cccccccc-0000-4000-8000-000000000000';
  afterEach(() => call.mockImplementation(() => Promise.resolve({})));
  const open = async (list: object[], registry: object[]) => {
    call.mockImplementation((m: string) => Promise.resolve(m === 'machines.list' ? { machines: list } : {}));
    act(() => { store.getState().setStatus('online'); store.getState().setMachines(registry as never); });
    render(<SettingsCard />);
    show('machines');
    await screen.findByTestId(`machine-${(list[0] as { name: string }).name}`);
  };
  const dot = (name: string) => screen.getByTestId(`machine-${name}`).querySelector('.machine-dot');
  const said = (name: string) => screen.getByTestId(`machine-${name}`).querySelector('.machine-said')?.textContent;

  test('is a group whose heading says what home and worker mean and offers Add machine, with a note when there is no other machine', () => {
    render(<SettingsCard />);
    show('machines');
    const kicker = document.querySelector('.set-group > .kicker')!;
    expect(kicker.firstChild!.textContent).toBe('Machines');
    expect(tipOf('machines')).toBe('The home holds the fleet and starts new robots. A worker runs robots moved to it.');
    expect(kicker.contains(screen.getByTestId('machine-add'))).toBe(true);
    // the help mark is named for the heading alone, not the button beside it
    expect(screen.getByTestId('set-info-machines').getAttribute('aria-label')).toBe('About Machines');
    act(() => store.getState().setMachines([]));
    // with none yet, adding one is the pane's one action, under what a machine is for
    const empty = screen.getByTestId('machines-empty');
    expect(empty.firstChild!.textContent).toBe("No other machine yet. A Linux machine can run this fleet's robots while this Mac sleeps, or run the whole fleet.");
    const add = within(empty).getByTestId('machine-add');
    expect([add.textContent, add.className]).toEqual(['Add a machine…', 'btn pri']);
    expect(kicker.querySelector('[data-testid="machine-add"]')).toBeNull();
    expect(screen.queryByText('another machine')).toBeNull();
  });

  test('a machine\'s dot says whether it answers, and its last line the one thing to know: since when it is away, an upgrade, its last check', async () => {
    const since = Date.UTC(2026, 10, 10, 9, 30);
    await open([
      { id: HOME, name: 'mac', role: 'home', reachable: true, robots: 2 },
      { id: W, name: 'vault', role: 'worker', reachable: false, since, robots: 1 },
      { id: 'dddddddd-0000-4000-8000-000000000000', name: 'box', role: 'worker', reachable: true, robots: 0 },
    ], [{ name: 'vault', id: W, ssh: 'ada@vault', platform: 'linux-x64' }, { name: 'box', id: 'dddddddd-0000-4000-8000-000000000000', ssh: 'ada@box', platform: 'linux-x64', check: { at: since, failed: 0, warned: 1, release: '0.9.4' } },
      { name: 'spare', id: 'eeeeeeee-0000-4000-8000-000000000000', ssh: 'ada@spare', platform: 'linux-x64' }]);
    expect([dot('mac')!.getAttribute('aria-label'), dot('vault')!.getAttribute('aria-label'), dot('box')!.getAttribute('aria-label')]).toEqual(['reachable', 'not reachable', 'reachable']);
    // a machine on this Mac's list but not in this fleet has no link to tell of
    expect(dot('spare')).toBeNull();
    const at = new Date(since).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    expect(said('vault')).toBe(`not reachable since ${at}Removed it by hand?Forget`);
    // the machine that does not answer has Check as its way on, and a Forget of its own
    expect(within(screen.getByTestId('machine-vault')).getByTestId('machine-doctor').className).toBe('btn sm pri');
    expect(within(screen.getByTestId('machine-box')).getByTestId('machine-doctor').className).toBe('btn sm');
    fireEvent.click(screen.getByTestId('machine-forget-vault'));
    expect(store.getState().hostConfirm).toMatchObject({ name: 'vault', forget: true });
    expect(said('box')).toBe(`checked ${at} · 1 warning`);
    expect(screen.getByTestId('machine-box').querySelector('.machine-meta')!.textContent).toBe('ada@box · release 0.9.4');
    expect(said('spare')).toBe('not checked yet');
    // the home says nothing while all is well
    expect(said('mac')).toBeUndefined();
    act(() => store.getState().setFleet({ ...store.getState().fleet, machines: { [W]: { name: 'vault', reachable: false, since, mismatch: true } } } as never));
    await waitFor(() => expect(dot('vault')!.getAttribute('aria-label')).toBe('needs an upgrade'));
    expect(said('vault')).toBe('needs an upgrade');
  });

  // the fleet as this window holds it, which the release advice reads: the workers' records and a far home's answer
  const held = (list: { id: string; name: string; role: string; release?: string; reachable: boolean }[]) => act(() => {
    store.getState().setFleet({ ...store.getState().fleet, machines: Object.fromEntries(list.filter((m) => m.role === 'worker').map((m) => [m.id, { name: m.name, reachable: m.reachable, since: 0, release: m.release }])) } as never);
    const home = list.find((m) => m.role === 'home');
    if (store.getState().via && home) store.getState().setHome({ name: home.name, state: 'connected', release: home.release });
  });
  // whether the ⋯ menu of a row offers an upgrade
  const menuUpgrades = (name: string) => {
    fireEvent.click(within(screen.getByTestId(`machine-${name}`)).getByTestId('machine-more'));
    const offered = !!within(screen.getByTestId(`machine-${name}`)).queryByTestId('machine-upgrade');
    fireEvent.click(within(screen.getByTestId(`machine-${name}`)).getByTestId('machine-more'));
    return offered;
  };

  test("a machine on another release than this Mac's is marked, an older one with Upgrade on its row, and one that dials in shows its release", async () => {
    const B = 'dddddddd-0000-4000-8000-000000000000';
    const N = 'eeeeeeee-0000-4000-8000-000000000000';
    act(() => store.getState().setRelease('v1.8.0'));
    const list = [
      { id: HOME, name: 'mac', role: 'home', reachable: true, robots: 0, release: 'v1.8.0' },
      { id: W, name: 'vault', role: 'worker', reachable: true, robots: 0, release: 'v1.5.0' },
      { id: B, name: 'laptop', role: 'worker', dialsIn: true, reachable: true, robots: 0, release: 'v1.8.0' },
      { id: N, name: 'next', role: 'worker', reachable: true, robots: 0, release: 'v1.9.0' },
    ];
    held(list);
    await open(list, [{ name: 'vault', id: W, ssh: 'ada@vault', platform: 'linux-x64' }, { name: 'laptop', id: B, platform: 'darwin-arm64' }, { name: 'next', id: N, ssh: 'ada@next', platform: 'linux-x64' }]);
    expect([dot('mac'), dot('vault'), dot('laptop'), dot('next')].map((d) => d!.getAttribute('aria-label'))).toEqual(['reachable', 'needs an upgrade', 'reachable', 'runs a newer release']);
    expect(said('vault')).toBe("needs an upgrade to v1.8.0, this Mac's release");
    expect(said('next')).toBe("runs a newer release than this Mac's v1.8.0; update Svall here");
    expect(screen.getByTestId('machine-laptop').querySelector('.machine-meta')!.textContent).toBe('connects out to this Mac · release v1.8.0');
    const row = within(screen.getByTestId('machine-vault'));
    expect([row.getByTestId('machine-upgrade-now').className, row.getByTestId('machine-doctor').className]).toEqual(['btn sm pri', 'btn sm']);
    expect(within(screen.getByTestId('machine-next')).queryByTestId('machine-upgrade-now')).toBeNull();
    // the ⋯ menu goes by the same advice: no upgrade that would take the newer one back
    expect([menuUpgrades('vault'), menuUpgrades('next')]).toEqual([true, false]);
    fireEvent.click(row.getByTestId('machine-upgrade-now'));
    expect(sent).toContainEqual({ type: 'host.start', op: 'upgrade', args: { name: 'vault' } });
  });

  test('offers one upgrade of every machine behind this Mac it reaches, once there is more than one', async () => {
    const B = 'dddddddd-0000-4000-8000-000000000000';
    act(() => { store.getState().setRelease('v1.8.0'); store.getState().setFleet({ ...store.getState().fleet, machines: { [W]: { name: 'vault', reachable: true, since: 0, release: 'v1.5.0' } } } as never); });
    const rows = [{ name: 'vault', id: W, ssh: 'ada@vault', platform: 'linux-x64' }, { name: 'box', id: B, ssh: 'ada@box', platform: 'linux-x64' }];
    await open([{ id: HOME, name: 'mac', role: 'home', reachable: true, robots: 0, release: 'v1.8.0' }, { id: W, name: 'vault', role: 'worker', reachable: true, robots: 0, release: 'v1.5.0' },
      { id: B, name: 'box', role: 'worker', reachable: true, robots: 0, release: 'v1.7.0' }], rows);
    expect(screen.queryByTestId('machines-upgrade-all')).toBeNull();
    act(() => store.getState().setFleet({ ...store.getState().fleet, machines: { [W]: { name: 'vault', reachable: true, since: 0, release: 'v1.5.0' }, [B]: { name: 'box', reachable: true, since: 0, release: 'v1.7.0' } } } as never));
    const unfollow = followFleetUpgrade({ store, bridge }, { storage: undefined, locks: undefined, me: 'w' });
    const all = screen.getByTestId('machines-upgrade-all');
    expect(all.textContent).toBe('2 machines run an older release than this MacUpgrade all…');
    fireEvent.click(within(all).getByRole('button'));
    expect(store.getState().fleetUpgrade).toMatchObject({ release: 'v1.8.0', state: 'asking', machines: [{ name: 'vault' }, { name: 'box' }] });
    // the ask from Machines goes with Esc, the focus back on its button
    within(all).getByRole('button').focus();
    const { unmount } = render(<FleetUpgradeSheet />);
    fireEvent.keyDown(screen.getByTestId('fleet-upgrade').querySelector('.modal')!, { key: 'Escape' });
    expect(store.getState().fleetUpgrade).toBeUndefined();
    await waitFor(() => expect(document.activeElement).toBe(within(screen.getByTestId('machines-upgrade-all')).getByRole('button')));
    unmount();
    // while it runs, the banner has it, and Machines offers none of its own
    act(() => store.getState().setFleetUpgrade({ id: 'r', release: 'v1.8.0', machines: [{ id: W, name: 'vault', home: false }], at: 0, state: 'running' }));
    expect(screen.queryByTestId('machines-upgrade-all')).toBeNull();
    unfollow();
  });

  test('a newer worker on another protocol reads as newer, with no Upgrade, which would take it back', async () => {
    act(() => { store.getState().setRelease('v1.8.0'); store.getState().setFleet({ ...store.getState().fleet, machines: { [W]: { name: 'vault', reachable: false, since: 0, mismatch: true, release: 'v1.9.0' } } } as never); });
    await open([{ id: HOME, name: 'mac', role: 'home', reachable: true, robots: 0, release: 'v1.8.0' }, { id: W, name: 'vault', role: 'worker', reachable: false, robots: 0, release: 'v1.9.0' }],
      [{ name: 'vault', id: W, ssh: 'ada@vault', platform: 'linux-x64' }]);
    expect(dot('vault')!.getAttribute('aria-label')).toBe('runs a newer release');
    expect(said('vault')).toBe("runs a newer release than this Mac's v1.8.0; update Svall here");
    expect(within(screen.getByTestId('machine-vault')).queryByTestId('machine-upgrade-now')).toBeNull();
    expect(menuUpgrades('vault')).toBe(false);
  });

  test("a worker behind a home that is ahead of this Mac is upgraded to the home's release, which it takes", async () => {
    act(() => { store.getState().setRelease('v1.8.0'); store.getState().setVia({ machine: 'ffffffff-0000-4000-8000-000000000000' as MachineId, home: HOME as MachineId, name: 'studio', online: true }); });
    const list = [
      { id: HOME, name: 'studio', role: 'home', reachable: true, robots: 0, release: 'v1.9.0' },
      { id: W, name: 'vault', role: 'worker', reachable: true, robots: 0, release: 'v1.8.0' },
    ];
    held(list);
    await open(list, [{ name: 'studio', id: HOME, ssh: 'ada@studio', platform: 'linux-x64' }, { name: 'vault', id: W, ssh: 'ada@vault', platform: 'linux-x64', far: true }]);
    expect(dot('studio')!.getAttribute('aria-label')).toBe('runs a newer release');
    expect(said('vault')).toBe("needs an upgrade to v1.9.0, studio's release");
    expect(within(screen.getByTestId('machine-vault')).getByTestId('machine-upgrade-now')).toBeTruthy();
    expect([menuUpgrades('studio'), menuUpgrades('vault')]).toEqual([false, true]);
  });

  test("a worker behind this Mac waits for its home to be upgraded first, as it takes the home's release", async () => {
    act(() => { store.getState().setRelease('v1.8.0'); store.getState().setVia({ machine: 'ffffffff-0000-4000-8000-000000000000' as MachineId, home: HOME as MachineId, name: 'studio', online: true }); });
    const list = [
      { id: HOME, name: 'studio', role: 'home', reachable: true, robots: 0, release: 'v1.5.0' },
      { id: W, name: 'vault', role: 'worker', reachable: true, robots: 0, release: 'v1.7.0' },
    ];
    held(list);
    await open(list, [{ name: 'studio', id: HOME, ssh: 'ada@studio', platform: 'linux-x64' }, { name: 'vault', id: W, ssh: 'ada@vault', platform: 'linux-x64', far: true }]);
    expect(said('studio')).toBe("needs an upgrade to v1.8.0, this Mac's release");
    expect(said('vault')).toBe('needs an upgrade, once studio has one');
    expect(within(screen.getByTestId('machine-studio')).getByTestId('machine-upgrade-now')).toBeTruthy();
    expect(within(screen.getByTestId('machine-vault')).queryByTestId('machine-upgrade-now')).toBeNull();
    expect([menuUpgrades('studio'), menuUpgrades('vault')]).toEqual([true, false]);
  });

  test('Forget on a machine that does not answer keeps the refusals of the ⋯ menu, saying why', async () => {
    await open([{ id: W, name: 'vault', role: 'worker', reachable: false, robots: 0 }], [{ name: 'vault', id: W, ssh: 'ada@vault', platform: 'linux-x64', unreadWorker: 'worker.json' }]);
    const forget = screen.getByTestId('machine-forget-vault') as HTMLButtonElement;
    expect([forget.disabled, forget.dataset.tip]).toEqual([true, 'Cannot read worker.json, which may name this machine; fix it']);
    fireEvent.click(forget);
    expect(store.getState().hostConfirm).toBeUndefined();
  });

  test('a gone worker with no ssh route, one only the fleet records or one that dialled in, is offered Forget, by its id where no registry lists it', async () => {
    const M = 'dddddddd-0000-4000-8000-000000000000';
    await open([
      { id: HOME, name: 'mac', role: 'home', reachable: true, robots: 2 },
      { id: W, name: 'vault', role: 'worker', reachable: false, since: 1, release: '0.27.0', robots: 0 },
      { id: M, name: 'laptop', role: 'worker', dialsIn: true, reachable: false, since: 1, robots: 0 },
    ], [{ name: 'laptop', id: M, platform: 'darwin' }]);
    expect(within(screen.getByTestId('machine-vault')).queryByTestId('machine-more')).toBeNull();
    fireEvent.click(screen.getByTestId('machine-forget-vault'));
    expect(store.getState().hostConfirm).toEqual({ name: 'vault', forget: true, id: W });
    fireEvent.click(screen.getByTestId('machine-forget-laptop'));
    expect(store.getState().hostConfirm).toEqual({ name: 'laptop', forget: true });
  });

  test('a worker only the fleet records keeps Forget off while robots are recorded there', async () => {
    await open([{ id: HOME, name: 'mac', role: 'home', reachable: true, robots: 0 }, { id: W, name: 'vault', role: 'worker', reachable: false, robots: 2 }], []);
    const forget = screen.getByTestId('machine-forget-vault') as HTMLButtonElement;
    expect([forget.disabled, forget.dataset.tip]).toEqual([true, '2 robots are recorded there; delete them first']);
  });

  test('a token in what a worker\'s join try said is masked behind details', async () => {
    await open([
      { id: HOME, name: 'mac', role: 'home', reachable: true, robots: 2 },
      { id: W, name: 'atlas', role: 'worker', reachable: false, robots: 0, joining: 'atlas did not take the enrolment', raw: 'svall worker enroll exited 1: refused token=0123456789abcdef' },
    ], [{ name: 'atlas', id: W, ssh: 'ada@atlas', platform: 'linux-x64' }]);
    const raw = screen.getByTestId('machine-joining-atlas').querySelector('.modal-more-body')!.textContent;
    expect(raw).toBe('svall worker enroll exited 1: refused token=…');
  });

  test('a worker not joined yet has no dot, and says why in the home\'s words with what to check, a warning, ssh\'s words behind details', async () => {
    await open([
      { id: HOME, name: 'mac', role: 'home', reachable: true, robots: 2 },
      { id: W, name: 'atlas', role: 'worker', reachable: false, robots: 0, joining: 'atlas is not reachable from this Mac; check that it is on and on Tailscale', raw: 'ssh: connect to host atlas port 22: Operation timed out' },
    ], [{ name: 'atlas', id: W, ssh: 'ada@atlas', platform: 'linux-x64' }]);
    expect(dot('atlas')).toBeNull();
    const joining = screen.getByTestId('machine-joining-atlas');
    const said = joining.querySelector('.said')!;
    expect(said.getAttribute('data-mark')).toBe('warn');
    expect(said.querySelector('.said > div > span')!.textContent).toBe('atlas is not reachable from this Mac');
    expect(said.querySelector('.set-note')!.textContent).toBe('Check that it is on and on Tailscale');
    expect(said.querySelector('.modal-more-body')!.textContent).toBe('ssh: connect to host atlas port 22: Operation timed out');
  });

  test('what a check found opens the Check sheet, which checks again to list it; the home says its own once a check found something', async () => {
    const at = Date.UTC(2026, 10, 10, 9, 30);
    await open([
      { id: HOME, name: 'studio', role: 'home', reachable: true, robots: 2 },
      { id: W, name: 'box', role: 'worker', reachable: true, robots: 0 },
    ], [{ name: 'studio', id: HOME, ssh: 'ada@studio', platform: 'linux-x64', check: { at, failed: 1, warned: 0 } },
      { name: 'box', id: W, ssh: 'ada@box', platform: 'linux-x64', check: { at, failed: 0, warned: 2 } }]);
    const when = new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    expect(said('box')).toBe(`checked ${when} · 2 warnings`);
    expect(said('studio')).toBe(`checked ${when} · 1 check failed`);
    sent.length = 0;
    fireEvent.click(within(screen.getByTestId('machine-box')).getByRole('button', { name: '2 warnings' }));
    expect(store.getState().hostMachine).toBe('box');
    expect(sent).toContainEqual(expect.objectContaining({ type: 'host.start', op: 'doctor', args: { name: 'box' } }));
  });

  test('the registry\'s machines wait for the fleet\'s list, so no row shifts in or changes later', async () => {
    let answer!: (r: unknown) => void;
    call.mockImplementation((m: string) => (m === 'machines.list' ? new Promise((r) => { answer = r; }) : Promise.resolve({})));
    act(() => { store.getState().setStatus('online'); store.getState().setMachines([{ name: 'vault', id: W, ssh: 'ada@vault', platform: 'linux-x64' }] as never); });
    render(<SettingsCard />);
    show('machines');
    await act(async () => {});
    expect(screen.getByTestId('machines-reading').textContent).toBe('Reading the machines…');
    expect(screen.queryByTestId('machine-vault')).toBeNull();
    await act(async () => answer({ machines: [{ id: HOME, name: 'mac', role: 'home', reachable: true, robots: 1 }, { id: W, name: 'vault', role: 'worker', reachable: true, robots: 0 }] }));
    expect(screen.queryByTestId('machines-reading')).toBeNull();
    expect(screen.getByTestId('machine-vault').getAttribute('data-role')).toBe('worker');
  });

  test('both lists failing are one error with one Try again that reads both, and Add machine is off saying why', async () => {
    call.mockImplementation((m: string) => (m === 'machines.list' ? Promise.reject(new Error('the fleet did not answer')) : Promise.resolve({})));
    act(() => store.getState().setStatus('online'));
    render(<SettingsCard />);
    show('machines');
    act(() => store.getState().setMachines([], 'svall host list exited 1: bad registry'));
    await waitFor(() => expect(screen.getByTestId('machines-error').querySelector('.said > div > span')!.textContent).toBe('The machines could not be read'));
    expect(screen.getAllByTestId('machines-error')).toHaveLength(1);
    expect(screen.getByTestId('machines-error').querySelector('.modal-more-body')!.textContent).toBe('svall host list exited 1: bad registry\n\nthe fleet did not answer');
    const add = screen.getByTestId('machine-add') as HTMLButtonElement;
    expect([add.disabled, add.dataset.tip]).toEqual([true, "This Mac's list of machines could not be read"]);
    sent.length = 0;
    call.mockClear();
    fireEvent.click(screen.getByTestId('machines-reload'));
    expect(sent).toContainEqual({ type: 'host.list' });
    await waitFor(() => expect(call).toHaveBeenCalledWith('machines.list', {}));
  });

  test('Try again reads Trying… until the list it asked for answers, the same failure included', () => {
    render(<SettingsCard />);
    show('machines');
    const fail = () => act(() => store.getState().setMachines([], 'svall host list exited 1'));
    fail();
    const again = () => screen.getByTestId('machines-reload') as HTMLButtonElement;
    fireEvent.click(again());
    expect([again().textContent, again().disabled]).toEqual(['Trying…', true]);
    fail();
    expect([again().textContent, again().disabled]).toEqual(['Try again', false]);
  });

  test("Try again reads Trying… until the fleet's list answers", async () => {
    let refuse!: (e: Error) => void;
    call.mockImplementation((m: string) => (m === 'machines.list' ? new Promise((_, no) => { refuse = no; }) : Promise.resolve({})));
    act(() => { store.getState().setStatus('online'); store.getState().setMachines([]); });
    render(<SettingsCard />);
    show('machines');
    await act(async () => refuse(new Error('the fleet did not answer')));
    fireEvent.click(screen.getByTestId('machines-reload'));
    expect(screen.getByTestId('machines-reload').textContent).toBe('Trying…');
    await act(async () => refuse(new Error('the fleet did not answer')));
    expect(screen.getByTestId('machines-reload').textContent).toBe('Try again');
  });

  test("a run's machine says what is done to it, which opens the panel on it; one being added says so under the list", async () => {
    await open([
      { id: HOME, name: 'mac', role: 'home', reachable: true, robots: 2 },
      { id: W, name: 'box', role: 'worker', reachable: true, robots: 0 },
    ], [{ name: 'box', id: W, ssh: 'ada@box', platform: 'linux-x64' }]);
    act(() => store.getState().hostStarted('upgrade', { name: 'box' }));
    expect(said('box')).toBe('Upgrading box…');
    fireEvent.click(screen.getByTestId('machine-running'));
    expect(store.getState()).toMatchObject({ hostOpen: true, hostMachine: 'box' });
    act(() => { store.getState().toggleHost(false); store.getState().hostDone('upgrade', 0); store.getState().hostStarted('add', { name: 'spare', ssh: 'ada@spare' }); store.getState().toggleHost(false); });
    expect(said('box')).toBe('not checked yet');
    expect(screen.getByTestId('machine-running').textContent).toBe('Adding spare…');
    fireEvent.click(screen.getByTestId('machine-add'));
    expect(store.getState().hostMachine).toBe('spare');
    act(() => { store.getState().toggleHost(false); store.getState().hostDone('add', 1); });
    expect(screen.queryByTestId('machine-running')).toBeNull();
  });

  test("a run that names its machine by id is on that machine's row; Add machine during a run that is no add waits for the form", async () => {
    await open([
      { id: HOME, name: 'mac', role: 'home', reachable: true, robots: 2 },
      { id: W, name: 'box', role: 'worker', reachable: true, robots: 0 },
    ], [{ name: 'box', id: W, ssh: 'ada@box', platform: 'linux-x64' }]);
    act(() => store.getState().hostStarted('upgrade', { name: W }));
    expect(said('box')).toBe('Upgrading box…');
    fireEvent.click(screen.getByTestId('machine-running'));
    expect(store.getState()).toMatchObject({ hostOpen: true, hostMachine: 'box' });
    act(() => store.getState().toggleHost(false));
    fireEvent.click(screen.getByTestId('machine-add'));
    expect(store.getState()).toMatchObject({ hostOpen: true, hostMachine: undefined });
  });

  test('a list that cannot be read is said, with Try again at the right', () => {
    render(<SettingsCard />);
    show('machines');
    act(() => store.getState().setMachines([], 'svall host list exited 1: ssh: connect to host'));
    const error = screen.getByTestId('machines-error');
    expect(within(error).getByText("This Mac's list of machines could not be read")).toBeTruthy();
    expect(error.querySelector('details')!.textContent).toBe('Detailssvall host list exited 1: ssh: connect to host');
    expect(error.lastElementChild!.contains(screen.getByTestId('machines-reload'))).toBe(true);
    // a list that could not be read says nothing of there being no other machine
    expect(screen.queryByTestId('machines-empty')).toBeNull();
  });
});

const FAR_ME = 'aaaaaaaa-0000-4000-8000-000000000000';
const FAR_HOME = 'bbbbbbbb-0000-4000-8000-000000000000';
const CLAUDE = 'r:/home/ada/.claude';
const claude = {
  rootId: CLAUDE, root: '/home/ada/.claude', name: 'Claude', tier: 'global', islandIds: [], robotIds: [],
  groups: [{ kind: 'skills', items: [{ id: 's', name: 'review', reveal: '/x', target: 'folder', open: { rootId: CLAUDE, path: 'skills/review/SKILL.md' } }] }],
};
const tickRow = { key: 'claude:mcp:linear', status: 'warn', tick: { item: 'claude:mcp:linear', fields: ['env.KEY'], on: false, preview: ['env.KEY lin…90'] } };

function farWindow(answers: Record<string, (params: any) => unknown>, o: { follows?: boolean } = {}) {
  const follows = o.follows ?? true;
  call.mockImplementation((method: string, params: unknown) => {
    const answer = answers[method];
    return answer ? Promise.resolve().then(() => answer(params)) : Promise.resolve({});
  });
  act(() => {
    store.getState().setVia({ machine: FAR_ME as never, home: FAR_HOME as never, name: 'studio', ...(follows && { online: true as const }) });
    store.getState().setHome({ name: 'studio', state: follows ? 'connected' : 'unreachable', ...(follows && { master: { ssh: 'ada@studio', controlSocket: '/s' } }) });
    store.getState().setStatus('online');
  });
}
const SETUP = { 'home.setup': () => ({ rows: [tickRow] }), 'resources.get': () => ({ sources: [claude] }), 'fs.list': () => ({ entries: [{ name: 'style.md', kind: 'file' }] }) };

test('a far home\'s pane opens its files in the shelf, and one it has not as an unsaved buffer that only a save writes', async () => {
  try {
    farWindow({
      ...SETUP,
      'fs.list': (p: { path: string }) => ({ entries: p.path === 'rules' ? [{ name: 'style.md', kind: 'file' }, { name: 'deep', kind: 'dir' }] : [{ name: 'more.md', kind: 'file' }] }),
      'fs.read': () => { throw Object.assign(new Error('/home/ada/.claude is gone'), { code: 'not_found' }); },
      'fs.write': () => ({ mtimeMs: 5 }),
    });
    render(<SettingsCard />);
    show('setup');
    expect(screen.getByTestId('setup-lives').firstChild!.textContent).toBe('On studio');
    expect(screen.queryByTestId('setup-away')).toBeNull();
    expect((await screen.findByTestId('setup-open-skills')).getAttribute('aria-label')).toMatch(/^Open /);
    expect(screen.getByTestId('setup-files').textContent).toContain('skills · 1');
    await screen.findByTestId('setup-open-rules/style.md');
    await screen.findByTestId('setup-open-rules/deep/more.md');
    fireEvent.click(screen.getByTestId('setup-open-settings.json'));
    await waitFor(() => expect(store.getState().resourcesShown).toEqual({ rootId: CLAUDE, path: 'settings.json' }));
    expect(store.getState().resourcesOpen).toBe(true);
    expect(store.getState().settingsOpen).toBe(false);
    const seeded = getBuffer(CLAUDE, 'settings.json')!;
    expect([seeded.state.doc.toString(), seeded.mtimeMs, isDirty(seeded)]).toEqual(['{}\n', 0, false]);
    expect(call).not.toHaveBeenCalledWith('fs.write', expect.anything());
    // an untouched seed is no file, and a typed one is
    const files = { api: { call: call as never }, store: store as never };
    await saveFile(files, CLAUDE, 'settings.json');
    expect(call).not.toHaveBeenCalledWith('fs.write', expect.anything());
    seeded.state = seeded.state.update({ changes: { from: 0, insert: ' ' } }).state;
    await saveFile(files, CLAUDE, 'settings.json');
    expect(call).toHaveBeenCalledWith('fs.write', { id: CLAUDE, path: 'settings.json', text: ' {}\n', mtimeMs: 0, root: undefined });
    dropBuffer(CLAUDE, 'settings.json');
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('past six rules the rules fold behind one line, and rules that cannot be read are said in the group, not in a toast', async () => {
  try {
    const rules = Array.from({ length: 7 }, (_, i) => ({ name: `r${i}.md`, kind: 'file' }));
    farWindow({ ...SETUP, 'fs.list': () => ({ entries: rules }) });
    render(<SettingsCard />);
    show('setup');
    const fold = await screen.findByTestId('setup-rules-fold');
    expect([fold.textContent, fold.getAttribute('aria-expanded')]).toEqual(['7 rules', 'false']);
    expect(screen.queryByTestId('setup-open-rules/r0.md')).toBeNull();
    fireEvent.click(fold);
    expect(screen.getByTestId('setup-open-rules/r6.md')).toBeTruthy();
    cleanup();
    farWindow({ ...SETUP, 'fs.list': () => { throw new Error('ssh: connect to host studio port 22: timed out'); } });
    render(<SettingsCard />);
    show('setup');
    const failed = await screen.findByTestId('setup-rules-failed');
    expect([failed.className, failed.querySelector('.said')!.getAttribute('data-mark'), failed.querySelector('.said > div > span')!.textContent]).toEqual(['set-said', 'fail', 'The rules on studio could not be read']);
    expect(failed.querySelector('.modal-more-body')!.textContent).toBe('ssh: connect to host studio port 22: timed out');
    expect(store.getState().toast).toBeUndefined();
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('while the home\'s files are on their way the group says so, in the place they will take', () => {
  try {
    farWindow({ ...SETUP, 'resources.get': () => new Promise(() => {}) });
    render(<SettingsCard />);
    show('setup');
    const group = screen.getByTestId('setup-lives').parentElement!;
    expect(group.querySelector('.rows .move-spin')!.parentElement!.textContent).toBe("Reading studio's files…");
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('the pane\'s ticks go to this Mac\'s daemon, and the copy to the home, naming this Mac and what it replaced there', async () => {
  try {
    farWindow({
      ...SETUP,
      'home.setupConsent': () => ({ rows: [{ ...tickRow, tick: { ...tickRow.tick, on: true } }] }),
      'machines.copySetupFrom': () => ({ sent: 3, backup: '/home/ada/.svall/mirror-backup/2026-11-04' }),
    });
    render(<SettingsCard />);
    show('setup');
    const sw = await screen.findByTestId('setup-tick-claude:mcp:linear');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    await waitFor(() => expect(screen.getByTestId('setup-tick-claude:mcp:linear').getAttribute('aria-checked')).toBe('true'));
    expect(call).toHaveBeenCalledWith('home.setupConsent', { item: 'claude:mcp:linear', fields: ['env.KEY'], on: true });
    const copy = screen.getByTestId('setup-copy');
    expect(copy.closest('.row')!.firstChild!.textContent).toBe('This Mac → studio');
    expect(copy.textContent).toBe('Copy now');
    fireEvent.click(copy);
    expect(call).toHaveBeenCalledWith('machines.copySetupFrom', { machine: FAR_ME });
    const copied = await screen.findByTestId('setup-copied');
    expect(copied.querySelector('.said')!.getAttribute('data-mark')).toBe('ok');
    expect(copied.querySelector('.said > div > span')!.textContent).toBe('Copied to studio');
    expect(copied.querySelector('.set-note')!.textContent).toBe(`Kept in studio's backup from ${new Date(2026, 10, 4).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}: the files the copy replaced.`);
    expect(copied.querySelector('[data-tip]')!.getAttribute('data-tip')).toBe('/home/ada/.svall/mirror-backup/2026-11-04');
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

const twoKeys = { key: 'claude:mcp:two', status: 'warn', tick: { item: 'claude:mcp:two', fields: ['env.A', 'env.B'], on: false, preview: ['env.A a…1', 'env.B b…2'], ticked: ['env.A'] } };

test('a row of several keys has a switch for each and says when it is partly on, and each switch says only its own field', async () => {
  try {
    farWindow({
      ...SETUP,
      'home.setup': () => ({ rows: [twoKeys] }),
      'home.setupConsent': () => ({ rows: [{ ...twoKeys, tick: { ...twoKeys.tick, ticked: [] } }] }),
    });
    render(<SettingsCard />);
    show('setup');
    const a = await screen.findByTestId('setup-tick-claude:mcp:two#env.A');
    const b = screen.getByTestId('setup-tick-claude:mcp:two#env.B');
    expect([a.getAttribute('aria-checked'), b.getAttribute('aria-checked')]).toEqual(['true', 'false']);
    expect([a.getAttribute('aria-label'), b.getAttribute('aria-label')]).toEqual(["Send claude:mcp:two's A to studio", "Send claude:mcp:two's B to studio"]);
    expect(a.closest('.row')!.firstChild!.textContent).toBe("claude:mcp:two's A a…1");
    expect(a.closest('.row')!.classList.contains('set-sub')).toBe(true);
    // the item's own row names it once and says how many of its keys are on
    const partial = screen.getByTestId('setup-partial-claude:mcp:two');
    expect([partial.closest('.row')!.firstChild!.textContent, partial.textContent]).toEqual(['claude:mcp:two', '1 of 2 on']);
    expect(screen.queryByTestId('setup-tick-claude:mcp:two')).toBeNull();
    fireEvent.click(a);
    expect(call).toHaveBeenCalledWith('home.setupConsent', { item: 'claude:mcp:two', fields: ['env.A'], on: false });
    await waitFor(() => expect(screen.getByTestId('setup-partial-claude:mcp:two').textContent).toBe('0 of 2 on'));
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('an item that travels whole keeps one box', async () => {
  try {
    const whole = { key: 'claude:mcp:odd', status: 'warn', tick: { item: 'claude:mcp:odd', fields: ['command', 'sandbox'], on: false, preview: ['command', 'sandbox'] } };
    farWindow({ ...SETUP, 'home.setup': () => ({ rows: [whole] }) });
    render(<SettingsCard />);
    show('setup');
    fireEvent.click(await screen.findByTestId('setup-tick-claude:mcp:odd'));
    expect(call).toHaveBeenCalledWith('home.setupConsent', { item: 'claude:mcp:odd', fields: ['command', 'sandbox'], on: true });
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('a key unticked, and what was ticked whole before a move, are said by the pane\'s one sentence, no Copy runs by itself, and what a tick went over is named with the folder', async () => {
  try {
    const on = { ...tickRow, tick: { ...tickRow.tick, on: true, ticked: ['env.KEY'] } };
    farWindow({ ...SETUP, 'home.setup': () => ({ rows: [on], backup: '/b', replaced: ['linear'] }), 'home.setupConsent': () => ({ rows: [{ ...tickRow, tick: { ...tickRow.tick, ticked: [] } }], backup: '/b', replaced: ['linear'] }) });
    render(<SettingsCard />);
    show('setup');
    fireEvent.click(await screen.findByTestId('setup-tick-claude:mcp:linear'));
    expect(document.getElementById('set-tip-setup-keys')!.textContent).toBe('A key stays on this Mac unless you switch it on for studio; switched off, it leaves studio at the next copy. A server or file sent whole stays until you remove it on studio.');
    expect(call).not.toHaveBeenCalledWith('machines.copySetupFrom', expect.anything());
    expect((await screen.findByTestId('setup-replaced')).textContent).toBe("Also in it: this Mac's own linear.");
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('Copy waits for the rows and for each tick, and stays off with the failure shown until a check answers', async () => {
  try {
    let answerRows: ((r: unknown) => void) | undefined;
    farWindow({
      ...SETUP,
      'home.setup': () => new Promise((r) => { answerRows = r; }),
      'home.setupConsent': () => { throw new Error('the consent file cannot be written'); },
    });
    render(<SettingsCard />);
    show('setup');
    const copy = screen.getByTestId('setup-copy') as HTMLButtonElement;
    expect(copy.disabled).toBe(true);
    await waitFor(() => expect(answerRows).toBeDefined());
    act(() => answerRows!({ rows: [tickRow] }));
    await waitFor(() => expect(copy.disabled).toBe(false));
    fireEvent.click(screen.getByTestId('setup-tick-claude:mcp:linear'));
    expect(copy.disabled).toBe(true);
    expect((await screen.findByTestId('setup-failed')).textContent).toContain('the consent file cannot be written');
    expect(copy.disabled).toBe(true);
    answerRows = undefined;
    fireEvent.click(screen.getByTestId('setup-retry'));
    await waitFor(() => expect(answerRows).toBeDefined());
    act(() => answerRows!({ rows: [tickRow] }));
    await waitFor(() => expect(screen.queryByTestId('setup-failed')).toBeNull());
    expect(copy.disabled).toBe(false);
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('a push from the home that failed here is said under the home, what to expect under it and what went wrong behind details', async () => {
  try {
    farWindow({ ...SETUP, 'home.setup': () => ({ rows: [], pushFailed: "EACCES: permission denied, open '/Users/ada/.claude/settings.json'" }) });
    render(<SettingsCard />);
    show('setup');
    const failed = await screen.findByTestId('setup-push-failed');
    expect(failed.closest('.set-group')!.contains(screen.getByTestId('setup-lives'))).toBe(true);
    expect(within(failed).getByText("This Mac's agents still run the setup from before studio's last change")).toBeTruthy();
    expect(within(failed).getByText('Svall sends it again the next time this Mac links to studio').className).toBe('set-note');
    expect(failed.querySelector('.modal-more-body')!.textContent).toBe("EACCES: permission denied, open '/Users/ada/.claude/settings.json'");
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('until home.setup answers, a line says this Mac\'s agent setup is being read where its keys and backup will show', async () => {
  try {
    let answerRows: ((r: unknown) => void) | undefined;
    farWindow({ ...SETUP, 'home.setup': () => new Promise((r) => { answerRows = r; }) });
    render(<SettingsCard />);
    show('setup');
    const reading = screen.getByTestId('setup-reading');
    expect([reading.textContent, !!reading.querySelector('.move-spin')]).toEqual(["Reading this Mac's agent setup…", true]);
    await waitFor(() => expect(answerRows).toBeDefined());
    act(() => answerRows!({ rows: [tickRow], backup: '/Users/ada/.svall/mirror-backup/2026-11-04' }));
    await screen.findByTestId('setup-keys');
    expect(screen.getByTestId('setup-backup')).toBeTruthy();
    expect(screen.queryByTestId('setup-reading')).toBeNull();
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('a home.setup that fails says this Mac\'s setup could not be read, its words behind details, and leaves Copy off saying why', async () => {
  try {
    farWindow({ ...SETUP, 'home.setup': () => { throw new Error('this Mac\'s daemon did not answer'); } });
    render(<SettingsCard />);
    show('setup');
    const failed = await screen.findByTestId('setup-failed');
    expect(failed.querySelector('.said > div > span')!.textContent).toBe("This Mac's agent setup could not be read");
    expect(failed.querySelector('.modal-more-body')!.textContent).toBe("this Mac's daemon did not answer");
    expect(screen.queryByTestId('setup-reading')).toBeNull();
    const copy = screen.getByTestId('setup-copy') as HTMLButtonElement;
    expect([copy.disabled, copy.dataset.tip]).toEqual([true, "This Mac's agent setup could not be read"]);
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('the pane is four groups, and what a copy sends and a backup holds wait behind their Infos', async () => {
  try {
    farWindow({ ...SETUP, 'home.setup': () => ({ rows: [tickRow], backup: '/Users/ada/.svall/mirror-backup/2026-11-04' }) });
    render(<SettingsCard />);
    show('setup');
    await screen.findByTestId('setup-backup');
    expect([...document.querySelectorAll('.set-group > .kicker')].map((k) => k.firstChild!.textContent)).toEqual(['On studio', 'Copy from this Mac', 'Keys', 'Replaced on this Mac']);
    expect(document.getElementById('set-tip-setup-copy')!.textContent).toBe("Sends what changed on this Mac since the last copy; nothing is removed on studio except keys you switch off. The first copy replaces same-named files there and keeps the old ones in studio's backup folder.");
    expect(document.getElementById('set-tip-setup-backup')!.textContent).toContain('Put back what you want before you copy.');
    const folder = screen.getByTestId('setup-backup-show').closest('.row')!.firstChild as HTMLElement;
    const day = new Date(2026, 10, 4).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    expect([folder.textContent, folder.getAttribute('data-tip')]).toEqual([`backup from ${day}`, '/Users/ada/.svall/mirror-backup/2026-11-04']);
    expect(document.querySelector('.set-win .desc, .set-win .opens')).toBeNull();
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('with no backup named the pane has no group for one', async () => {
  try {
    farWindow(SETUP);
    render(<SettingsCard />);
    show('setup');
    await screen.findByTestId('setup-tick-claude:mcp:linear');
    expect(screen.queryByTestId('setup-backup')).toBeNull();
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('a copy says what a tick went over on the home and what an untick left there', async () => {
  try {
    farWindow({
      ...SETUP,
      'machines.copySetupFrom': () => ({ sent: 1, backup: '/home/ada/.svall/mirror-backup/2026-11-04', replaced: ['linear'], left: ['odd'] }),
    });
    render(<SettingsCard />);
    show('setup');
    await screen.findByTestId('setup-tick-claude:mcp:linear');
    fireEvent.click(screen.getByTestId('setup-copy'));
    const copied = await screen.findByTestId('setup-copied');
    expect(copied.querySelector('.set-note')!.textContent).toBe(`Kept in studio's backup from ${new Date(2026, 10, 4).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}: linear. Left as edited on studio: odd.`);
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('a refused copy says why, and the pane names the folder the first push kept on this Mac', async () => {
  try {
    farWindow({
      ...SETUP,
      'home.setup': () => ({ rows: [], backup: '/Users/ada/.svall/mirror-backup/2026-11-04' }),
      'machines.copySetupFrom': () => { throw new Error('studio is not reachable'); },
    });
    render(<SettingsCard />);
    show('setup');
    expect((await screen.findByTestId('setup-backup')).textContent).toContain('Replaced on this Mac');
    fireEvent.click(screen.getByTestId('setup-backup-show'));
    expect(sent).toContainEqual({ type: 'openFolder', path: '/Users/ada/.svall/mirror-backup/2026-11-04', machine: FAR_ME });
    fireEvent.click(screen.getByTestId('setup-copy'));
    expect((await screen.findByTestId('setup-copy-failed')).textContent).toBe('studio is not reachable');
    // a refusal the daemon gave a fix says it under its sentence
    call.mockImplementation((m: string) => (m === 'machines.copySetupFrom'
      ? Promise.reject(Object.assign(new Error('Another copy is landing on studio'), { code: 'busy', data: { fix: 'Try again when it is done' } }))
      : Promise.resolve(m === 'home.setup' ? { rows: [] } : {})));
    await waitFor(() => expect((screen.getByTestId('setup-copy') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('setup-copy'));
    // a copy refused as another lands is no failure: a quiet line, and Copy off saying why
    expect((await screen.findByTestId('setup-copy-landing')).textContent).toBe('Another copy is landing on studio…');
    expect(screen.queryByTestId('setup-copy-failed')).toBeNull();
    const copy = screen.getByTestId('setup-copy') as HTMLButtonElement;
    expect([copy.disabled, copy.dataset.tip]).toEqual([true, 'Another copy is landing on studio']);
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('in fallback the pane opens no file and takes no copy, and keeps this Mac\'s rows and backup', async () => {
  try {
    farWindow({ ...SETUP, 'home.setup': () => ({ rows: [tickRow], backup: '/Users/ada/.svall/mirror-backup/2026-11-04' }) }, { follows: false });
    render(<SettingsCard />);
    show('setup');
    expect(screen.getByTestId('setup-away').textContent).toBe('studio is not reachable; its files open once it is.');
    await screen.findByTestId('setup-tick-claude:mcp:linear');
    await screen.findByTestId('setup-backup');
    expect(screen.queryByTestId('setup-files')).toBeNull();
    expect((screen.getByTestId('setup-copy') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('setup-copy').dataset.tip).toBe('studio is not reachable');
    expect(call).not.toHaveBeenCalledWith('resources.get', expect.anything());
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('a window on a worker the home dials has no route of its own, so it reads no file as the home\'s', async () => {
  try {
    farWindow(SETUP);
    act(() => store.getState().setHome({ name: 'studio', state: 'connected' }));
    render(<SettingsCard />);
    show('setup');
    expect(screen.getByTestId('setup-away').textContent).toBe('This window has no route to studio. Open Svall where it reaches studio to edit the setup.');
    expect((screen.getByTestId('setup-copy') as HTMLButtonElement).disabled).toBe(true);
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('what went wrong in the pane can be selected, and its button and a Copy that went well cannot', async () => {
  const style = document.head.appendChild(document.createElement('style'));
  style.textContent = fs.readFileSync(path.join(__dirname, '../../src/base.css'), 'utf8');
  const selectable = (el: Element) => getComputedStyle(el).getPropertyValue('user-select') === 'text';
  try {
    let copies = 0;
    farWindow({
      ...SETUP,
      'home.setup': () => ({ rows: [tickRow], pushFailed: 'config.toml cannot be parsed' }),
      'home.setupConsent': () => { throw new Error('the consent file cannot be written'); },
      'machines.copySetupFrom': () => {
        if (copies++) throw new Error('studio is not reachable');
        return { sent: 1 };
      },
    });
    render(<SettingsCard />);
    show('setup');
    expect(selectable(await screen.findByTestId('setup-push-failed'))).toBe(true);

    const copy = screen.getByTestId('setup-copy') as HTMLButtonElement;
    fireEvent.click(copy);
    expect(selectable(await screen.findByTestId('setup-copied'))).toBe(false);
    await waitFor(() => expect(copy.disabled).toBe(false));
    fireEvent.click(copy);
    expect(selectable(await screen.findByTestId('setup-copy-failed'))).toBe(true);
    await waitFor(() => expect(copy.disabled).toBe(false));

    fireEvent.click(screen.getByTestId('setup-tick-claude:mcp:linear'));
    const failed = await screen.findByTestId('setup-failed');
    expect(selectable(within(failed).getByText('the consent file cannot be written').closest('[data-error="true"]')!)).toBe(true);
    expect(screen.getByTestId('setup-retry').closest('[data-error="true"]')).toBeNull();
  } finally {
    style.remove();
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('a Mac home shows no Agent setup pane and asks nothing of it', () => {
  render(<SettingsCard />);
  expect(screen.queryByTestId('settings-tab-setup')).toBeNull();
  expect(call).not.toHaveBeenCalledWith('home.setup', expect.anything());
});

describe('Fleet config', () => {
  const MAC = '11111111-1111-4111-8111-111111111111' as MachineId;
  const STUDIO = '22222222-2222-4222-8222-222222222222' as MachineId;
  const button = () => screen.getByTestId('settings-fleet');
  const open = () => { render(<SettingsCard />); show('machine'); };

  test('on a Mac home opens in the text editor, by way of the shell', () => {
    call.mockClear();
    open();
    fireEvent.click(button());
    expect(sent).toContainEqual({ type: 'openConfig', which: 'fleet' });
    expect(call.mock.calls.filter(([m]) => m === 'fleet.config')).toEqual([]);
  });

  test('on a far home opens the home\'s fleet.json in the shelf\'s editor, and the Mac\'s stays shut', async () => {
    const rootId = 'r:/home/linus/.svall';
    call.mockImplementation(((m: string) => Promise.resolve(m === 'fleet.config' ? { rootId, path: 'fleet.json' } : m === 'fs.read' ? { text: '{}', mtimeMs: 1, root: '/home/linus/.svall' } : m === 'fs.write' ? { mtimeMs: 2 } : { serving: false, logins: [], phones: [] })) as never);
    act(() => { store.getState().setVia({ machine: MAC, home: STUDIO, name: 'studio', online: true }); store.getState().toggleSettings(true); });
    open();
    await act(async () => { fireEvent.click(button()); });
    expect(call).toHaveBeenCalledWith('fs.read', { id: rootId, path: 'fleet.json' });
    expect(store.getState().resourcesShown).toEqual({ rootId, path: 'fleet.json' });
    expect(store.getState().resourcesOpen).toBe(true);
    expect(store.getState().settingsOpen).toBe(false);
    expect(sent.filter((m) => m.type === 'openConfig')).toEqual([]);
    await act(async () => { await saveFile(deps(), rootId, 'fleet.json'); });
    expect(call).toHaveBeenCalledWith('fs.write', expect.objectContaining({ id: rootId, path: 'fleet.json' }));
    expect(store.getState().toast?.text).toBe('Saved on studio. Most of it takes effect when Svall\'s background service there next starts');
  });

  test('saying so on a save is for that file, on a far home', async () => {
    const rootId = 'r:/home/linus/.svall';
    call.mockImplementation(((m: string) => Promise.resolve(m === 'fleet.config' ? { rootId, path: 'fleet.json' } : m === 'fs.read' ? { text: '{}', mtimeMs: 1, root: '/home/linus/.svall' } : m === 'fs.write' ? { mtimeMs: 2 } : { serving: false, logins: [], phones: [] })) as never);
    act(() => store.getState().setVia({ machine: MAC, home: STUDIO, name: 'studio', online: true }));
    open();
    await act(async () => { fireEvent.click(button()); });
    await act(async () => { await openFile(deps(), rootId, 'other.json'); await saveFile(deps(), rootId, 'other.json'); });
    expect(store.getState().toast).toBeUndefined();
    act(() => store.getState().setVia(undefined));
    await act(async () => { await saveFile(deps(), rootId, 'fleet.json'); });
    expect(store.getState().toast).toBeUndefined();
  });

  test('a window its daemon serves opens nothing, names the home, and its Phone pane says there is no route', () => {
    act(() => store.getState().setVia({ machine: MAC, home: STUDIO, name: 'studio', online: true, served: true }));
    open();
    expect(button().hasAttribute('disabled')).toBe(true);
    expect(button().getAttribute('data-tip')).toBe('This window has no route to studio, where fleet.json is.');
    fireEvent.click(screen.getByTestId('settings-tab-phone'));
    expect(screen.getByTestId('set-mobile-away').textContent).toBe('This window has no route to studio. Open Svall where it reaches studio to change its phone link.');
  });

  test('a refusal is said where the button was', async () => {
    call.mockImplementation(((m: string) => (m === 'fleet.config' ? Promise.reject(new Error('the fleet\'s config is on its home')) : Promise.resolve({ serving: false, logins: [], phones: [] }))) as never);
    act(() => store.getState().setVia({ machine: MAC, home: STUDIO, name: 'studio', online: true }));
    open();
    await act(async () => { fireEvent.click(button()); });
    expect(store.getState().toast?.text).toBe('the fleet\'s config is on its home');
    expect(store.getState().resourcesShown).toBeUndefined();
  });

  test('while the home is out of reach it opens nothing, and this Mac\'s own file above all', () => {
    act(() => store.getState().setVia({ machine: MAC, home: STUDIO, name: 'studio' }));
    open();
    expect(button().hasAttribute('disabled')).toBe(true);
    expect(button().getAttribute('data-tip')).toBe('studio is not reachable; its fleet.json is there.');
    fireEvent.click(button());
    expect(sent.filter((m) => m.type === 'openConfig')).toEqual([]);
  });
});

test('the sheet takes the keys as it opens, on the tab of the pane it shows', () => {
  act(() => store.getState().setSettingsPane('fleet'));
  render(<SettingsCard />);
  expect(document.activeElement).toBe(screen.getByTestId('settings-tab-fleet'));
});

test('after an unbind or a reset the keys stay on the row\'s chord, so the next key reaches it', () => {
  render(<SettingsCard />);
  show('keyboard');
  const chord = screen.getByTestId('key-toggleSideCard');
  fireEvent.click(screen.getByTestId('key-clear-toggleSideCard'));
  expect(document.activeElement).toBe(chord);
  fireEvent.click(screen.getByTestId('key-reset-toggleSideCard'));
  expect(document.activeElement).toBe(chord);
});

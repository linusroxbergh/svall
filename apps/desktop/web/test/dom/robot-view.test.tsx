// @vitest-environment jsdom
import './setup.js';
import fs from 'node:fs';
import path from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { MachineId } from '@svall/protocol';
import { setAppStore } from '../../src/hooks.js';
import { readDraft, writeDraft } from '../../src/mobile/draft.js';
import { figureUrl } from '../../src/portraits.js';
import { createAppStore, type AppStore } from '../../src/store/index.js';
import { chr, fleet } from '../fixtures.js';

const call = vi.fn(() => Promise.resolve({}));
const fire = vi.fn();
const view = vi.fn();
vi.mock('../../src/mobile/boot.js', () => ({
  phone: { api: () => ({ call, fire }), get store() { return store; }, onTermEvent: () => () => {}, view: (id?: string) => view(id) },
}));
// xterm measures a real screen; the pane under test is the ask, not the terminal
const open = vi.fn(() => Promise.resolve());
const input = vi.fn();
const resize = vi.fn();
vi.mock('../../src/mobile/term.js', () => ({
  linkTerminal: () => ({ input: (d: string) => input(d), resize: () => resize(), open: () => open(), close: () => {} }),
}));
// the last terminal the view made, on the alternate screen of an app tracking the mouse, what was painted on it, and
// the rows of its buffer a long press reads
let xterm: { element: HTMLElement; textarea: HTMLTextAreaElement; options: Record<string, unknown>; typed(d: string): void; painted: string[] };
let rows: { text: string; isWrapped: boolean }[] = [];
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    buffer = { active: { type: 'alternate', viewportY: 0, get length() { return rows.length; }, getLine: (i: number) => rows[i] && { ...rows[i], translateToString: () => rows[i].text } } };
    modes = { mouseTrackingMode: 'any' };
    element = document.createElement('div');
    textarea!: HTMLTextAreaElement;
    typed: (d: string) => void = () => {};
    painted: string[] = [];
    constructor(options: Record<string, unknown>) { this.options = { ...options }; xterm = this; }
    reset(): void { this.painted = []; }
    write(d: string): void { this.painted.push(d); }
    loadAddon(): void {}
    open(host: HTMLElement): void {
      host.append(this.element);
      this.element.innerHTML = '<div class="xterm-screen"><div class="xterm-rows"></div></div>';
      this.textarea = this.element.appendChild(document.createElement('textarea'));
    }
    onData(h: (d: string) => void): void { this.typed = h; }
    scrollLines(): void {}
    scrollToBottom(): void {}
    dispose(): void {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit(): void {} } }));
// what the terminal does with a URL tapped on it
let openLink: (e: MouseEvent, uri: string) => void;
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class { constructor(h: typeof openLink) { openLink = h; } } }));

const { RobotView } = await import('../../src/mobile/RobotView.js');
const { App } = await import('../../src/mobile/App.js');

const blockedFleet = (prompt = 'Run rm -rf?', promptId = 'q1') => {
  const f = fleet();
  f.robots.c2 = chr('c2', 'i_a', { x: 1, y: 1 }, { agent: { kind: 'claude', sessionId: 's', status: 'blocked', prompt, promptId, lastActivityAt: 0 } });
  return f;
};

let store: AppStore;

beforeEach(() => {
  call.mockClear();
  fire.mockClear();
  open.mockClear();
  input.mockClear();
  resize.mockClear();
  sessionStorage.clear();
  rows = [];
  store = createAppStore();
  setAppStore(store);
});

test('a blocked robot shows what it is waiting on', () => {
  store.getState().setFleet(blockedFleet());
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  expect(screen.getByRole('status').textContent).toContain('Run rm -rf?');
});

test('a blocked robot shows under its prompt what it asks to use, unless the prompt already says it', () => {
  const f = blockedFleet('Claude needs your permission to use Bash');
  f.robots.c2.agent!.askedFor = 'npm test';
  store.getState().setFleet(f);
  const { container } = render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  expect(container.querySelector('.ask code')?.textContent).toBe('npm test');
  const same = blockedFleet('rm -rf build');
  same.robots.c2.agent!.askedFor = 'rm -rf build';
  act(() => { store.getState().setFleet(same); });
  expect(container.querySelector('.ask code')).toBeNull();
});

test('approve answers the daemon for that robot', () => {
  store.getState().setFleet(blockedFleet());
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'approve' }));
  expect(call).toHaveBeenCalledWith('robot.answer', { id: 'c2', answer: 'approve', promptId: 'q1' });
});

test('deny answers the daemon for that robot', () => {
  store.getState().setFleet(blockedFleet());
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'deny' }));
  expect(call).toHaveBeenCalledWith('robot.answer', { id: 'c2', answer: 'deny', promptId: 'q1' });
});

test('a question dialog offers select and cancel, since Enter picks the highlighted option', () => {
  const f = blockedFleet('Claude needs your permission');
  f.robots.c2.agent!.askedTool = 'AskUserQuestion';
  store.getState().setFleet(f);
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'select' }));
  expect(call).toHaveBeenCalledWith('robot.answer', { id: 'c2', answer: 'approve', promptId: 'q1' });
  expect(screen.getByRole('button', { name: 'cancel' })).toBeTruthy();
});

test('an answer in flight refuses a second tap', () => {
  store.getState().setFleet(blockedFleet());
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'approve' }));
  fireEvent.click(screen.getByRole('button', { name: 'deny' }));
  expect(call).toHaveBeenCalledTimes(1);
});

test('a new question takes its own answer, even while one for the last is in flight', () => {
  call.mockImplementationOnce(() => new Promise(() => {}));
  store.getState().setFleet(blockedFleet());
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'approve' }));
  act(() => { store.getState().setFleet(blockedFleet('Run it again?', 'q2')); });
  fireEvent.click(screen.getByRole('button', { name: 'approve' }));
  expect(call).toHaveBeenLastCalledWith('robot.answer', { id: 'c2', answer: 'approve', promptId: 'q2' });
});

test('a robot that is not blocked is asked nothing', () => {
  store.getState().setFleet(fleet());
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  expect(screen.queryByRole('status')).toBeNull();
});

test('the header names the robot and its island', () => {
  store.getState().setFleet(fleet());
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  expect(screen.getByText('alpha')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'fleet' })).toBeTruthy();
});

test('a robot that left the fleet reads as gone', () => {
  store.getState().setFleet(fleet());
  render(<RobotView id="c9" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  expect(screen.getAllByText('gone').length).toBeGreaterThan(0);
});

test('a prompt is sent to the robot and the field cleared', () => {
  store.getState().setFleet(fleet());
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  const field = screen.getByPlaceholderText('prompt…');
  fireEvent.change(field, { target: { value: 'go on' } });
  fireEvent.click(screen.getByRole('button', { name: 'send' }));
  expect(call).toHaveBeenCalledWith('robot.run', { id: 'c2', text: 'go on', enter: true });
  expect((field as HTMLTextAreaElement).value).toBe('');
});

test('a prompt the fleet does not take comes back to the field, with the reason', async () => {
  store.getState().setFleet(fleet());
  call.mockImplementationOnce(() => Promise.reject(new Error('svalld offline')));
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  const field = screen.getByPlaceholderText('prompt…') as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: 'please fix the failing test' } });
  fireEvent.click(screen.getByRole('button', { name: 'send' }));
  await act(async () => {});
  expect(field.value).toBe('please fix the failing test');
  expect(screen.getByText('svalld offline')).toBeTruthy();
});

test('opening a dormant robot wakes it before its terminal attaches', async () => {
  const f = fleet();
  f.robots.c2 = chr('c2', 'i_a', { x: 1, y: 1 }, { tmux: undefined });
  store.getState().setFleet(f);
  store.getState().setStatus('online');
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  await act(async () => {});
  expect(call).toHaveBeenCalledWith('robot.revive', { id: 'c2' });
  expect(open).toHaveBeenCalled();
});

test('a wake the fleet refuses says why beside the revive button', async () => {
  const f = fleet();
  f.robots.c2 = chr('c2', 'i_a', { x: 1, y: 1 }, { tmux: undefined });
  store.getState().setFleet(f);
  store.getState().setStatus('online');
  call.mockImplementationOnce(() => Promise.reject(new Error('its directory is gone')));
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  await act(async () => {});
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByText('its directory is gone')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'revive' })).toBeTruthy();
});

test('a terminal that closes while open offers the revive button', async () => {
  store.getState().setFleet(fleet());
  store.getState().setStatus('online');
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  await act(async () => {});
  const f = fleet();
  delete f.robots.c2.tmux;
  act(() => store.getState().setFleet(f));
  expect(screen.getByRole('button', { name: 'revive' })).toBeTruthy();
});

test('the header says the phone has lost svalld rather than what the robot is doing', () => {
  store.getState().setFleet(fleet());
  store.getState().setStatus('offline');
  const { container } = render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  expect(container.querySelector('.conn')?.textContent).toBe('offline');
});

// the page reloads itself once svalld speaks a newer protocol
test('a prompt not yet sent is still in the field after the page reloads', () => {
  store.getState().setFleet(fleet());
  const { unmount } = render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  fireEvent.change(screen.getByPlaceholderText('prompt…'), { target: { value: 'half a prompt' } });
  unmount();
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  expect((screen.getByPlaceholderText('prompt…') as HTMLTextAreaElement).value).toBe('half a prompt');
});

test('a prompt sent is not brought back by a reload', () => {
  store.getState().setFleet(fleet());
  const { unmount } = render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  fireEvent.change(screen.getByPlaceholderText('prompt…'), { target: { value: 'go on' } });
  fireEvent.click(screen.getByRole('button', { name: 'send' }));
  unmount();
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  expect((screen.getByPlaceholderText('prompt…') as HTMLTextAreaElement).value).toBe('');
});

test('the reason a prompt was not sent goes once svalld is back', async () => {
  store.getState().setFleet(fleet());
  store.getState().setStatus('offline');
  call.mockImplementationOnce(() => Promise.reject(new Error('svalld offline')));
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  fireEvent.change(screen.getByPlaceholderText('prompt…'), { target: { value: 'go on' } });
  fireEvent.click(screen.getByRole('button', { name: 'send' }));
  await act(async () => {});
  expect(screen.getByText('svalld offline')).toBeTruthy();
  act(() => store.getState().setStatus('online'));
  expect(screen.queryByText('svalld offline')).toBeNull();
});

test('the context button opens the robot\'s card', () => {
  store.getState().setFleet(fleet());
  render(<RobotView id="c0" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'context' }));
  expect(screen.getByRole('dialog', { name: 'c0' })).toBeTruthy();
});

test('a note being typed is saved when the back gesture takes the view away', () => {
  history.replaceState(null, '', '/robot/c0');
  store.getState().setFleet(fleet());
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: 'context' }));
  const note = screen.getByLabelText('Note');
  note.focus();
  fireEvent.change(note, { target: { value: 'new note' } });
  history.replaceState(null, '', '/');
  act(() => { dispatchEvent(new PopStateEvent('popstate')); });
  expect(screen.queryByLabelText('Note')).toBeNull();
  expect(call).toHaveBeenCalledWith('robot.update', { id: 'c0', note: 'new note' });
});

test('the header words a blocked robot as the list does', () => {
  store.getState().setFleet(blockedFleet());
  store.getState().setStatus('online');
  const { container } = render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  expect(container.querySelector('.conn')?.textContent).toBe('needs you');
});

test('the header says unknown for a robot on a worker out of reach', () => {
  const f = blockedFleet();
  const vault = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
  f.machines = { [vault]: { name: 'linus-vault', reachable: false, since: 0 } };
  f.robots.c2.machine = vault;
  store.getState().setFleet(f);
  store.getState().setStatus('online');
  const { container } = render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  expect(container.querySelector('.conn')?.textContent).toBe('unknown');
  expect(container.querySelector('.conn')?.getAttribute('data-status')).toBe('unknown');
});

const vault = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
const onVault = (reachable: boolean, mismatch?: true) => {
  const f = fleet();
  f.machines = { [vault]: { name: 'linus-vault', reachable, since: 0, ...(mismatch && { mismatch }) } };
  f.robots.c2.machine = vault;
  return f;
};

test('the phone shows "<machine> is not reachable" over a placed robot\'s terminal while the home has lost it', () => {
  store.getState().setFleet(onVault(false));
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  expect(screen.getByRole('status').textContent).toBe('linus-vault is not reachable');
  act(() => store.getState().setFleet(onVault(true)));
  expect(screen.queryByTestId('phone-unreachable')).toBeNull();
});

test('a phone opening a placed robot while its worker is away shows the last screen the home saw under the sentence, and opens the terminal once it is back', async () => {
  store.getState().setFleet(onVault(false));
  store.getState().setStatus('online');
  call.mockResolvedValueOnce({ text: '$ make test\r\nok', at: 1 });
  const { container } = render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  await act(async () => {});
  expect(call).toHaveBeenCalledWith('term.lastScreen', { id: 'c2' });
  expect(xterm.painted).toEqual(['$ make test\r\nok']);
  expect(open).not.toHaveBeenCalled();
  expect(container.querySelector('.failed')).toBeNull();
  expect(screen.getByTestId('phone-unreachable').textContent).toBe('linus-vault is not reachable');
  await act(async () => { store.getState().setFleet(onVault(true)); });
  expect(open).toHaveBeenCalledTimes(1);
});

test('a robot that lands on another machine while open streams again once its window is up there', async () => {
  store.getState().setFleet(fleet());
  store.getState().setStatus('online');
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  await act(async () => {});
  expect(open).toHaveBeenCalledTimes(1);
  // the move rests it here and lands it on linus-vault, dormant until it starts there
  const landed = onVault(true);
  delete landed.robots.c2.tmux;
  act(() => store.getState().setFleet(landed));
  expect(open).toHaveBeenCalledTimes(1);
  const started = onVault(true);
  started.robots.c2.tmux = { windowId: '@7', paneId: '%7' };
  await act(async () => { store.getState().setFleet(started); });
  expect(open).toHaveBeenCalledTimes(2);
  expect(call).not.toHaveBeenCalledWith('robot.revive', { id: 'c2' });
  expect(screen.queryByText('The terminal closed.')).toBeNull();
});

test('the key row and the terminal\'s size go nowhere while its worker is away, and go again once it is back', () => {
  store.getState().setFleet(onVault(false));
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  const esc = screen.getByRole('button', { name: 'esc' }) as HTMLButtonElement;
  const more = screen.getByRole('button', { name: 'More keys' }) as HTMLButtonElement;
  expect(esc.disabled).toBe(true);
  expect(more.disabled).toBe(true);
  act(() => store.getState().setFleet(onVault(true)));
  expect(esc.disabled).toBe(false);
  fireEvent.click(esc);
  expect(input).toHaveBeenCalledWith('\x1b');
  fireEvent.click(more);
  fireEvent.click(screen.getByRole('button', { name: 'Larger text' }));
  expect(resize).toHaveBeenCalledTimes(1);
  // a shell's sheet has the terminal keys alone; one sends, keeping the keyboard up, and the sheet goes
  expect(screen.queryByText('Claude Code')).toBeNull();
  expect(fireEvent.mouseDown(screen.getByRole('button', { name: /clear the screen/ }))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: /clear the screen/ }));
  expect(input).toHaveBeenCalledWith('\x0c');
  expect(screen.queryByRole('dialog', { name: 'Keys' })).toBeNull();
});

test('a tap on the terminal raises no keyboard; the keyboard button types into it until it lets go', () => {
  store.getState().setFleet(fleet());
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  expect(xterm.textarea.getAttribute('inputmode')).toBe('none');
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), { target: { value: 'half a prompt' } });
  expect(screen.queryByRole('button', { name: 'Type into the terminal' })).toBeNull();
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), { target: { value: '' } });
  expect(screen.queryByRole('button', { name: 'send' })).toBeNull();

  // a tap on the terminal focused its textarea; the keyboard button focuses it again inside its own tap
  xterm.textarea.focus();
  const focused = vi.fn();
  xterm.textarea.addEventListener('focus', focused);
  fireEvent.click(screen.getByRole('button', { name: 'Type into the terminal' }));
  expect(focused).toHaveBeenCalledTimes(1);
  expect(xterm.textarea.getAttribute('inputmode')).toBe('text');
  expect(document.activeElement).toBe(xterm.textarea);
  expect(screen.getByText('typing into the terminal')).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: 'Prompt' })).toBeNull();
  // a key pressed keeps the focus, so the keyboard stays up
  expect(fireEvent.mouseDown(screen.getByRole('button', { name: 'esc' }))).toBe(false);
  expect(fireEvent.mouseDown(screen.getByRole('button', { name: 'More keys' }))).toBe(false);

  const done = screen.getByRole('button', { name: 'Done typing into the terminal' });
  expect(fireEvent.mouseDown(done)).toBe(false);
  fireEvent.click(done);
  expect(xterm.textarea.getAttribute('inputmode')).toBe('none');
  expect(screen.getByRole('textbox', { name: 'Prompt' })).toBeTruthy();
});

test('typing into the terminal ends when its worker goes out of reach', () => {
  store.getState().setFleet(onVault(true));
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Type into the terminal' }));
  act(() => store.getState().setFleet(onVault(false)));
  expect(xterm.textarea.getAttribute('inputmode')).toBe('none');
  expect(screen.getByRole('textbox', { name: 'Prompt' })).toBeTruthy();
});

test('a prompt the fleet refuses while typing into the terminal is fitted to its field when the field is back', async () => {
  store.getState().setFleet(fleet());
  let refuse!: (e: Error) => void;
  call.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), { target: { value: 'a\nb\nc' } });
  fireEvent.click(screen.getByRole('button', { name: 'send' }));
  fireEvent.click(screen.getByRole('button', { name: 'Type into the terminal' }));
  await act(async () => refuse(new Error('svalld offline')));
  fireEvent.click(screen.getByRole('button', { name: 'Done typing into the terminal' }));
  const field = screen.getByRole('textbox', { name: 'Prompt' }) as HTMLTextAreaElement;
  expect(field.value).toBe('a\nb\nc');
  expect(field.style.height).not.toBe('');
});

test('the phone names the upgrade over a placed robot\'s terminal while its worker runs another build', () => {
  store.getState().setFleet(onVault(false, true));
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  expect(screen.getByTestId('phone-unreachable').textContent).toBe('linus-vault runs a different build; upgrade it under Machines');
});

test('the open robot is the one the page names as on screen, and none once it is back on the list', () => {
  history.replaceState(null, '', '/robot/c0');
  store.getState().setFleet(fleet());
  render(<App />);
  expect(view).toHaveBeenLastCalledWith('c0');
  history.replaceState(null, '', '/');
  act(() => { dispatchEvent(new PopStateEvent('popstate')); });
  expect(view).toHaveBeenLastCalledWith(undefined);
});

test('a robot closed while it is open takes its view back to the list', () => {
  history.replaceState(null, '', '/robot/c0');
  store.getState().setFleet(fleet());
  render(<App />);
  const f = fleet();
  delete f.robots.c0;
  act(() => store.getState().setFleet(f));
  expect(location.pathname).toBe('/');
  expect(screen.getByRole('button', { name: 'beta' })).toBeTruthy();
});

test('a robot closed from its own menu goes back once, to the page it was opened from', async () => {
  history.replaceState(null, '', '/waiting');
  history.pushState({ pushed: true, from: 'waiting' }, '', '/robot/c0');
  store.getState().setFleet(fleet());
  const back = vi.spyOn(history, 'back').mockImplementation(() => {});
  let replied!: () => void;
  call.mockImplementationOnce(() => new Promise((r) => { replied = () => r({}); }));
  try {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'context' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete robot' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete c0' }));
    // the robot leaves the fleet before the close replies
    const f = fleet();
    delete f.robots.c0;
    act(() => store.getState().setFleet(f));
    expect(screen.getByRole('heading', { name: 'Waiting' })).toBeTruthy();
    await act(async () => { replied(); await Promise.resolve(); });
    expect(back).toHaveBeenCalledOnce();
  } finally {
    back.mockRestore();
    history.replaceState(null, '', '/');
  }
});

// the list's portraits are in the page before the path goes back to the root, and keep the URL they resolved to then
test('a portrait resolves from the root on a page opened at a robot', () => {
  const page = fs.readFileSync(path.join(__dirname, '../../mobile.html'), 'utf8');
  const head = document.head.innerHTML;
  document.head.innerHTML = /<head>([\s\S]*)<\/head>/.exec(page)![1];
  try {
    history.replaceState(null, '', '/robot/c0');
    expect(new URL(figureUrl(1), document.baseURI).pathname).toBe('/robots/robot-01.svg');
  } finally {
    document.head.innerHTML = head;
  }
});

test('a drag over an app on the alternate screen wheels it, and a tap reaches it as nothing', async () => {
  store.getState().setFleet(fleet());
  const { container } = render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  const wheels: number[] = [];
  xterm.element.addEventListener('wheel', (e) => { wheels.push(e.deltaY); });
  const touch = (type: string, clientY: number) => {
    const e = new Event(type, { cancelable: true });
    Object.defineProperty(e, 'touches', { value: [{ clientY }] });
    container.querySelector('.screen')!.dispatchEvent(e);
  };
  // two 16px lines up the screen
  touch('touchstart', 100);
  touch('touchmove', 68);
  expect(wheels).toEqual([1, 1]);

  xterm.typed('\x1b[<0;3;3M');
  xterm.typed('\x1b[<0;3;3m');
  xterm.typed('\x1b[<65;3;3M');
  xterm.typed('\x1b[<65;3;3M');
  await Promise.resolve();
  expect(input.mock.calls).toEqual([['\x1b[<65;3;3M\x1b[<65;3;3M']]);
});

test('a terminal that comes back under a new window shows it, not the closed message', async () => {
  store.getState().setFleet(fleet());
  store.getState().setStatus('online');
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  await act(async () => {});
  const f = fleet();
  f.robots.c2.tmux = { windowId: '@2', paneId: '%2' };
  act(() => store.getState().setFleet(f));
  expect(screen.queryByText('The terminal closed.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'revive' })).toBeNull();
});

const HOME = '0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f' as MachineId;
// linus-vault's copy of the fleet while the Mac does not answer: c2 runs at home, and asks
const throughVault = () => {
  const f = blockedFleet();
  f.machines = { [HOME]: { name: 'mac', reachable: false, since: 0 }, [vault]: { name: 'linus-vault', reachable: false, since: 0 } };
  store.getState().setFleet(f);
  store.getState().setStatus('online');
  store.getState().setVia({ machine: vault, home: HOME });
};

test('through a worker, a robot of the home says the home is asleep, asks nothing, and opens no terminal', async () => {
  throughVault();
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  await act(async () => {});
  expect(screen.getByTestId('phone-unreachable').textContent).toBe('mac is asleep');
  expect(screen.queryByRole('button', { name: 'approve' })).toBeNull();
  expect(open).not.toHaveBeenCalled();
});

test('through a worker, a robot of the home is sent no prompt and marked seen nowhere', async () => {
  throughVault();
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  await act(async () => {});
  fireEvent.change(screen.getByPlaceholderText('prompt…'), { target: { value: 'hello' } });
  expect((screen.getByRole('button', { name: 'send' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.submit(screen.getByPlaceholderText('prompt…').closest('form')!);
  expect(call).not.toHaveBeenCalledWith('robot.run', expect.anything());
  expect(fire).not.toHaveBeenCalledWith('robot.seen', expect.anything());
  expect((screen.getByPlaceholderText('prompt…') as HTMLTextAreaElement).value).toBe('hello');
});

test('a turn that ends while its robot is open is read, and one that ended with the page out of view is read on the return', () => {
  store.getState().setFleet(fleet());
  store.getState().setStatus('online');
  render(<RobotView id="c0" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  fire.mockClear();
  act(() => { store.getState().applyPatch([{ op: 'replace', path: '/robots/c0/unread', value: true }]); });
  expect(fire.mock.calls).toEqual([['robot.seen', { id: 'c0' }]]);
  act(() => { store.getState().applyPatch([{ op: 'replace', path: '/robots/c0/unread', value: false }]); });
  fire.mockClear();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  act(() => { store.getState().applyPatch([{ op: 'replace', path: '/robots/c0/unread', value: true }]); });
  expect(fire).not.toHaveBeenCalled();
  hidden.mockRestore();
  document.dispatchEvent(new Event('visibilitychange'));
  expect(fire.mock.calls).toEqual([['robot.seen', { id: 'c0' }]]);
});

test('a turn that ends under the robot\'s card is read once the card is closed', async () => {
  store.getState().setFleet(fleet());
  store.getState().setStatus('online');
  render(<RobotView id="c0" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'context' }));
  fire.mockClear();
  act(() => { store.getState().applyPatch([{ op: 'replace', path: '/robots/c0/unread', value: true }]); });
  expect(fire).not.toHaveBeenCalledWith('robot.seen', expect.anything());
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'close' })); });
  expect(fire.mock.calls).toEqual([['robot.seen', { id: 'c0' }]]);
});

test('a robot running on the worker answers and streams there, whatever the stale fleet says of its link', async () => {
  throughVault();
  const f = store.getState().fleet;
  store.getState().setFleet({ ...f, robots: { ...f.robots, c2: { ...f.robots.c2, machine: vault } } });
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  await act(async () => {});
  expect(screen.queryByTestId('phone-unreachable')).toBeNull();
  expect(screen.getByRole('button', { name: 'approve' })).toBeTruthy();
  expect(open).toHaveBeenCalledTimes(1);
});

test('a terminal open through a worker opens again once the Mac has the fleet back', async () => {
  throughVault();
  const f = store.getState().fleet;
  store.getState().setFleet({ ...f, robots: { ...f.robots, c2: { ...f.robots.c2, machine: vault } } });
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  await act(async () => {});
  await act(async () => { store.getState().setVia(undefined); store.getState().setFleet(onVault(true)); });
  expect(open).toHaveBeenCalledTimes(2);
});

test('a URL tapped on the terminal opens in a new tab with no hold on the page', () => {
  store.getState().setFleet(fleet());
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
  const opened = vi.spyOn(window, 'open').mockReturnValue(null);
  openLink(new MouseEvent('mouseup'), 'https://svall.dev/a');
  expect(opened).toHaveBeenCalledWith('https://svall.dev/a', '_blank', 'noopener,noreferrer');
  opened.mockRestore();
});

test('a link to a robot tapped on the terminal opens that robot, and one to anything else of the fleet opens nothing', () => {
  store.getState().setFleet(fleet());
  const onNext = vi.fn();
  render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={onNext} />);
  const opened = vi.spyOn(window, 'open').mockReturnValue(null);
  openLink(new MouseEvent('mouseup'), 'https://svall.dev/robot/c0');
  expect(onNext).toHaveBeenCalledWith('c0');
  openLink(new MouseEvent('mouseup'), 'https://svall.dev/robot/c_gone');
  openLink(new MouseEvent('mouseup'), 'https://svall.dev/island/i_a');
  expect(onNext).toHaveBeenCalledTimes(1);
  expect(opened).not.toHaveBeenCalled();
  opened.mockRestore();
});

test('a link to a robot in the long-press text opens that robot, not a page', () => {
  rows = [{ text: 'ask https://svall.dev/robot/c0', isWrapped: false }];
  store.getState().setFleet(fleet());
  const onNext = vi.fn();
  vi.useFakeTimers();
  try {
    const { container } = render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={onNext} />);
    const press = new Event('touchstart');
    Object.defineProperty(press, 'touches', { value: [{ clientX: 5, clientY: 5 }] });
    container.querySelector('.screen')!.dispatchEvent(press);
    act(() => { vi.advanceTimersByTime(400); });
  } finally {
    vi.useRealTimers();
  }
  const link = screen.getByTestId('phone-select').querySelector('a')!;
  fireEvent.touchStart(link);
  expect(fireEvent.click(link)).toBe(false);
  expect(onNext).toHaveBeenCalledWith('c0');
});

test('the long-press text links its URLs, a wrapped one on each of its rows, but not under the finger that pressed', () => {
  rows = [{ text: 'PR https://github.com/o/r', isWrapped: false }, { text: '/pull/7 is up', isWrapped: true }];
  store.getState().setFleet(fleet());
  vi.useFakeTimers();
  try {
    const { container } = render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
    const press = new Event('touchstart');
    Object.defineProperty(press, 'touches', { value: [{ clientX: 5, clientY: 5 }] });
    container.querySelector('.screen')!.dispatchEvent(press);
    act(() => { vi.advanceTimersByTime(400); });
  } finally {
    vi.useRealTimers();
  }
  const text = screen.getByTestId('phone-select');
  const links = [...text.querySelectorAll('a')];
  expect(text.textContent).toBe('PR https://github.com/o/r\n/pull/7 is up');
  expect(links.map((a) => [a.textContent, a.getAttribute('href'), a.target, a.rel])).toEqual([
    ['https://github.com/o/r', 'https://github.com/o/r/pull/7', '_blank', 'noreferrer'],
    ['/pull/7', 'https://github.com/o/r/pull/7', '_blank', 'noreferrer'],
  ]);
  const prevented: boolean[] = [];
  const record = (e: Event) => { prevented.push(e.defaultPrevented); e.preventDefault(); };
  document.addEventListener('click', record);
  try {
    // the lift of the long press lands on the text it laid over
    fireEvent.click(links[0]);
    fireEvent.touchStart(text);
    fireEvent.click(links[1]);
  } finally {
    document.removeEventListener('click', record);
  }
  expect(prevented).toEqual([true, false]);
});

test("the terminal's 16 colours are tokens.css's", () => {
  const css = fs.readFileSync(path.join(__dirname, '../../src/tokens.css'), 'utf8');
  const tokens = Object.fromEntries([...css.matchAll(/(--ansi-[a-z-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
  const root = document.documentElement.style;
  for (const [k, v] of Object.entries(tokens)) root.setProperty(k, v);
  try {
    store.getState().setFleet(fleet());
    render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
    const t = (name: string) => tokens[`--ansi-${name}`];
    expect(Object.keys(tokens)).toHaveLength(16);
    expect(xterm.options.theme).toMatchObject({
      black: t('black'), red: t('red'), green: t('green'), yellow: t('yellow'),
      blue: t('blue'), magenta: t('magenta'), cyan: t('cyan'), white: t('white'),
      brightBlack: t('bright-black'), brightRed: t('bright-red'), brightGreen: t('bright-green'), brightYellow: t('bright-yellow'),
      brightBlue: t('bright-blue'), brightMagenta: t('bright-magenta'), brightCyan: t('bright-cyan'), brightWhite: t('bright-white'),
    });
  } finally {
    for (const k of Object.keys(tokens)) root.removeProperty(k);
  }
});

test('next opens the robot after this one that waits on the user in its place, and is not offered where none does', () => {
  history.replaceState({ pushed: true }, '', '/robot/c0');
  store.getState().setFleet(blockedFleet());
  render(<App />);
  const depth = history.length;
  fireEvent.click(screen.getByRole('button', { name: 'Next waiting: c2' }));
  expect(location.pathname).toBe('/robot/c2');
  expect(history.length).toBe(depth);
  expect(history.state).toEqual({ pushed: true });
  expect(screen.getByRole('status').textContent).toContain('Run rm -rf?');
  expect(screen.queryByRole('button', { name: /^Next waiting/ })).toBeNull();
});

test('a prompt that fails once its view is gone waits in the draft, unless a newer one does', async () => {
  store.getState().setFleet(fleet());
  let refuse!: (e: Error) => void;
  const sendAndLeave = () => {
    const { unmount } = render(<RobotView id="c2" backTo="fleet" onBack={() => {}} onNext={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText('prompt…'), { target: { value: 'run the tests' } });
    call.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
    fireEvent.click(screen.getByRole('button', { name: 'send' }));
    unmount();
    expect(readDraft('c2')).toBe('');
  };
  sendAndLeave();
  await act(async () => { refuse(new Error('gone')); });
  expect(readDraft('c2')).toBe('run the tests');

  sendAndLeave();
  writeDraft('c2', 'newer');
  await act(async () => { refuse(new Error('gone')); });
  expect(readDraft('c2')).toBe('newer');
});

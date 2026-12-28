// @vitest-environment jsdom
import './setup.js';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ROBOT_NOTE_MAX, type ContextItem, type MachineId } from '@svall/protocol';
import { beforeEach, expect, test, vi } from 'vitest';
import { setAppStore } from '../../src/hooks.js';
import { createAppStore, type AppStore } from '../../src/store/index.js';
import { chr, fleet } from '../fixtures.js';

const calls: [string, Record<string, unknown>][] = [];
// another robot's message, as the agent's transcript holds it
const header = "[from robot chat tone; reply with svall robot send 'chat tone']";
const oldHeader = '[from robot lead (c_abc123); reply with svall robot send c_abc123]';
let refuse: string | undefined;
let prompts: string[];
const call = (method: string, params: Record<string, unknown>) => {
  calls.push([method, params]);
  if (method === 'resources.get') return Promise.resolve({ sources: [] });
  if (method === 'robot.prompts') return Promise.resolve({ prompts });
  return refuse ? Promise.reject(new Error(refuse)) : Promise.resolve({});
};
let store: AppStore;
vi.mock('../../src/mobile/boot.js', () => ({ phone: { api: () => ({ call }), get store() { return store; } } }));
const { RobotMenu } = await import('../../src/mobile/RobotMenu.js');

const pr: ContextItem = { kind: 'pr', ref: 'https://github.com/o/r/pull/7', label: 'the PR', source: 'auto', pinned: true };
const plan: ContextItem = { kind: 'file', ref: '~/work/plan.md', label: '', source: 'manual' };
const updates = () => calls.filter(([m]) => m === 'robot.update').map(([, p]) => p);

function open(extra: Parameters<typeof chr>[3] = {}, onClosed = () => {}) {
  const f = fleet();
  f.robots.c0 = chr('c0', 'i_b', { x: 1, y: 1 }, { context: [pr, plan], note: 'old note', ...extra });
  store.getState().setFleet(f);
  const onClose = vi.fn();
  render(<RobotMenu id="c0" onClose={onClose} onClosed={onClosed} />);
  return onClose;
}

beforeEach(() => {
  calls.length = 0;
  refuse = undefined;
  prompts = [`${header}\nreview it`, 'second ask', `<pasted_content id="e0b1">\n${oldHeader}\na long one`, '[svall] kid (c_kid000) is done; full answer: svall robot read c_kid000 --last', 'first ask'];
  store = createAppStore();
  setAppStore(store);
});

test('a link opens in the browser, and a path on the Mac is only named', () => {
  open({ context: [pr, plan, { kind: 'other', ref: 'herdr.dev/docs', label: 'herdr', source: 'manual' }] });
  expect(screen.getByText('the PR').closest('a')!.getAttribute('href')).toBe(pr.ref);
  expect(screen.getByText('herdr').closest('a')!.getAttribute('href')).toBe('https://herdr.dev/docs');
  expect(screen.getByText('plan.md').closest('a')).toBeNull();
});

test('removes and adds context as the whole list', () => {
  open();
  fireEvent.click(screen.getByRole('button', { name: 'Remove the PR' }));
  expect(updates().at(-1)).toEqual({ id: 'c0', context: [plan], removed: [pr.ref] });
  fireEvent.click(screen.getByRole('button', { name: 'Remove plan.md' }));
  expect(updates().at(-1)).toEqual({ id: 'c0', context: [pr], removed: [plan.ref] });
  expect(['autocapitalize', 'autocorrect', 'spellcheck', 'autocomplete'].map((a) => screen.getByLabelText('Add a url or path').getAttribute(a))).toEqual(['off', 'off', 'false', 'off']);
  fireEvent.change(screen.getByLabelText('Add a url or path'), { target: { value: ' https://herdr.dev/docs ' } });
  fireEvent.submit(screen.getByLabelText('Add a url or path').closest('form')!);
  expect(updates().at(-1)).toEqual({ id: 'c0', context: [pr, plan, { kind: 'other', ref: 'https://herdr.dev/docs', label: '', source: 'manual' }] });
});

const typeNote = (value: string) => {
  const note = screen.getByLabelText('Note') as HTMLTextAreaElement;
  note.focus();
  fireEvent.change(note, { target: { value } });
  return note;
};
const dismiss = () => act(async () => { fireEvent.pointerDown(document.querySelector('.sheet-back')!); });

test('the note takes no more than the fleet does', () => {
  open();
  expect((screen.getByLabelText('Note') as HTMLTextAreaElement).maxLength).toBe(ROBOT_NOTE_MAX);
});

test('a note being typed is saved when the sheet is dismissed', async () => {
  const onClose = open();
  typeNote('new note');
  await dismiss();
  expect(updates()).toEqual([{ id: 'c0', note: 'new note' }]);
  expect(onClose).toHaveBeenCalled();
});

test('a note the fleet refuses keeps the sheet up beside its error, and a second dismiss lets it go', async () => {
  refuse = 'svalld offline';
  const onClose = open();
  const note = typeNote('new note');
  await dismiss();
  expect(onClose).not.toHaveBeenCalled();
  expect(note.value).toBe('new note');
  expect(screen.getByText('svalld offline').closest('.m-sec')!.querySelector('h4')!.textContent).toBe('Note');
  await dismiss();
  expect(onClose).toHaveBeenCalled();
});

test('the sheet shows where the robot works, not where it could move', () => {
  open({ agentProfile: 'reviewer', instructions: 'Keep replies short.' });
  expect(screen.queryByRole('group', { name: 'Move to' })).toBeNull();
  expect(screen.getByText('profile').nextSibling!.textContent).toBe('reviewer');
  expect(screen.getByText('Keep replies short.')).toBeTruthy();
});

test('a refused edit says why beside it, and a refused ref goes back in the field', async () => {
  refuse = 'fleet is read-only';
  open();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove the PR' })); });
  expect(screen.getByText('fleet is read-only').closest('.m-sec')!.querySelector('h4')!.textContent).toBe('Context');
  const field = screen.getByLabelText('Add a url or path') as HTMLInputElement;
  fireEvent.change(field, { target: { value: 'herdr.dev' } });
  await act(async () => { fireEvent.submit(field.closest('form')!); });
  expect(field.value).toBe('herdr.dev');
});

test("reads the prompts the user sent, newest first, without other robots' messages or svalld's lines, and steps back through them", async () => {
  await act(async () => { open({ agent: { kind: 'claude', status: 'idle', sessionId: 's1', lastActivityAt: 0 } as never }); });
  expect(screen.getByText('second ask')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Earlier command' }));
  expect(screen.getByText('first ask')).toBeTruthy();
  expect(screen.getByText('2/2')).toBeTruthy();
});

test("keeps the command being read as a newer one comes in among other robots' messages", async () => {
  prompts = ['third ask', 'second ask', 'first ask'];
  const agent = { kind: 'claude', status: 'idle', sessionId: 's1', lastActivityAt: 0 };
  await act(async () => { open({ agent: agent as never }); });
  fireEvent.click(screen.getByRole('button', { name: 'Earlier command' }));
  expect(screen.getByText('2/3')).toBeTruthy();
  prompts = ['fourth ask', `${header}\nreview it`, 'third ask', 'second ask', 'first ask'];
  await act(async () => {
    const f = fleet();
    f.robots.c0 = chr('c0', 'i_b', { x: 1, y: 1 }, { context: [pr, plan], agent: { ...agent, lastPrompt: { id: 'p4', text: 'fourth ask', at: 1 } } as never });
    store.getState().setFleet(f);
  });
  expect(screen.getByText('second ask')).toBeTruthy();
  expect(screen.getByText('3/4')).toBeTruthy();
});

test('closing the robot asks once, says what goes with it, then closes it', async () => {
  const onClosed = vi.fn();
  open({}, onClosed);
  fireEvent.click(screen.getByRole('button', { name: 'Close robot' }));
  expect(screen.getByText('Closing kills its terminal and deletes its docs.')).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close c0' })); });
  expect(calls.filter(([m]) => m === 'robot.close')).toEqual([['robot.close', { id: 'c0' }]]);
  expect(onClosed).toHaveBeenCalled();
});

test('through a worker, a robot running elsewhere offers neither its docs nor a close', async () => {
  const vault = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
  store.getState().setVia({ machine: vault, home: '0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f' as MachineId });
  await act(async () => { open(); });
  expect(screen.queryByRole('button', { name: 'Close robot' })).toBeNull();
  expect(calls.some(([m]) => m === 'resources.get')).toBe(false);
});

test('through a worker, a robot running elsewhere shows its links and note to read, and takes no edit', async () => {
  store.getState().setVia({ machine: '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId, home: '0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f' as MachineId });
  await act(async () => { open(); });
  expect(screen.getByText('the PR')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Remove the PR' })).toBeNull();
  expect(screen.queryByLabelText('Add a url or path')).toBeNull();
  expect(screen.getByText('old note')).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull();
});

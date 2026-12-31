// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest';
import { call, freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { columnMenu } = await import('../../src/menus.js');

beforeEach(() => freshStore());

const press = { clientX: 0, clientY: 0, preventDefault() {} };
const steps = (id: string) => {
  columnMenu(press, id, { add() {}, rename() {}, collapse() {} });
  return store.getState().menu!.items.filter((i) => i.title.startsWith('Move'));
};

test('a column steps left or right past its neighbour, the first only right and the last only left', () => {
  const ids = store.getState().fleet.columns.map((k) => k.id);
  expect(steps(ids[0]!).map((i) => i.title)).toEqual(['Move right']);
  expect(steps(ids.at(-1)!).map((i) => i.title)).toEqual(['Move left']);
  const [left, right] = steps(ids[1]!);
  left!.run!();
  expect(call).toHaveBeenCalledWith('column.reorder', { id: ids[1], targetId: ids[0], after: false });
  right!.run!();
  expect(call).toHaveBeenCalledWith('column.reorder', { id: ids[1], targetId: ids[2], after: true });
});

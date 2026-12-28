import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { dispatch } from '../../src/api/methods.js';
import { makeHome } from '../helpers.js';
import { W, placed, stopWorlds, until, world } from './world.js';

afterEach(stopWorlds);

it('captures the placed session on its machine, stores it on the home and restores the worker mirror asleep', async () => {
  const file = path.join(makeHome(), 'opencode.jsonl');
  fs.writeFileSync(file, JSON.stringify({ kind: 'user', text: 'Plan a trip' }) + '\n');
  const id = 'c_trip';
  const c = placed({ id, agent: { kind: 'opencode', sessionId: 'session', status: 'idle', lastActivityAt: 1, transcriptPath: file },
    revive: { command: 'opencode -s session' } });
  const w = world({ home: { robots: { [id]: c } }, worker: { robots: { [id]: c } } });
  await w.link();
  await until(() => expect(w.worker.connection.connected()).toBe(true));
  const call = (method: string, params: unknown) => dispatch({ id: 1, method, params }, w.worker.ctx);
  expect(await call('robot.archive', { id })).toMatchObject({ result: {} });
  await until(() => expect(w.worker.store.state.robots[id]).toBeUndefined());
  const ref = w.home.store.state.archived![id];
  expect(ref.machine).toBe(W);
  expect(await call('robot.archiveRead', ref)).toMatchObject({ result: { messages: [{ text: 'Plan a trip' }] } });
  fs.renameSync(file, file + '.away');
  expect(await call('robot.restore', ref)).toMatchObject({ error: { code: 'invalid' } });
  fs.renameSync(file + '.away', file);
  expect(await call('robot.restore', ref)).toMatchObject({ result: { id, machine: W, placement: { generation: 2 } } });
  await until(() => expect(w.worker.store.state.robots[id]?.revive).toEqual(c.revive));
  expect(w.worker.store.state.archived?.[id]).toBeUndefined();

  expect(await call('robot.archive', { id })).toMatchObject({ result: {} });
  await until(() => expect(w.worker.store.state.robots[id]).toBeUndefined());
  const forget = vi.spyOn(w.worker.fleet, 'forgetArchived');
  const { key } = w.home.store.state.archived![id];
  expect(await call('robot.archiveDelete', { id, key })).toMatchObject({ result: {} });
  expect(w.home.store.state.archived![id]).toBeUndefined();
  expect(forget).toHaveBeenCalledWith(id);
});

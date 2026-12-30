import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, INSTRUCTIONS_MAX, LEADER_CAP_MAX, leaderLines, leadershipOf, methods } from '@svall/protocol';
import { Config } from '../src/config.js';
import { Fleet } from '../src/fleet.js';
import { silentLogger } from '../src/log.js';
import { resolvePaths } from '../src/paths.js';
import { Store } from '../src/store.js';
import type { Tmux } from '../src/tmux/tmux.js';
import { cleanHomes, makeHome } from './helpers.js';

function setup() {
  const paths = resolvePaths(makeHome());
  const store = Store.load(paths.state, () => {});
  const tmux = { newWindow: vi.fn(async () => ({ windowId: '@1', paneId: '%1' })), killWindow: vi.fn(async () => {}) };
  const fleet = new Fleet({ store, tmux: tmux as unknown as Tmux, paths, config: Config.parse({}), log: silentLogger, refreshLinks: async () => {} });
  const p = { islandId: fleet.createIsland({ name: 'Build' }).id, cwd: paths.home };
  return { fleet, store, paths, p, tmux };
}

afterEach(cleanHomes);

describe('leadership', () => {
  it('allows explicit promotion and creation by default and preserves role and settings on disk', async () => {
    const { fleet, p, paths, store } = setup();
    const ordinary = await fleet.createRobot(p);
    expect(ordinary.leader).toBeUndefined();
    fleet.updateRobot(ordinary.id, { leader: true });
    const personal = 'Use my own review instructions.';
    fleet.setLeadership({ builtin: false, personal });
    const c = await fleet.createRobot({ ...p, leader: true });
    expect(fleet.brief(c.id)).toContain(personal);
    expect(fleet.brief(c.id)).not.toMatch(/Worker autonomy|two robots|50%/);
    fleet.setLeadership({ builtin: true });
    expect(fleet.brief(c.id)).toContain(leaderLines(leadershipOf(store.state)).join('\n'));
    const saved = Store.load(paths.state, () => {}).state;
    expect(saved.robots[c.id].leader).toBe(true);
    expect(saved.robots[ordinary.id].leader).toBe(true);
    expect(leadershipOf(saved)).toEqual({ builtin: true, personal, cap: 8 });
    fleet.updateRobot(c.id, { leader: false });
    expect(fleet.brief(c.id)).toContain('two robots');
    expect(fleet.brief(c.id)).not.toContain(personal);
  });

  it('leaves legacy files untouched and out of both robot and leader briefs', async () => {
    const { fleet, paths, p } = setup();
    const folder = path.join(paths.home, 'agent-profiles');
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, 'island-leader.md');
    fs.writeFileSync(file, 'My edited profile');
    const c = await fleet.createRobot(p);
    expect(c.leader).toBeUndefined();
    expect(fleet.brief(c.id)).not.toContain('My edited profile');
    fleet.setLeadership({ personal: 'My leader instructions' });
    fleet.updateRobot(c.id, { leader: true });
    expect(fleet.brief(c.id)).toContain('My leader instructions');
    expect(fleet.brief(c.id)).not.toContain('My edited profile');
    expect(fs.readFileSync(file, 'utf8')).toBe('My edited profile');
  });

  it('updates an existing worker when its parent becomes a leader without changing the delegation count', async () => {
    const { fleet, p } = setup();
    const parent = await fleet.createRobot(p);
    const worker = await fleet.createRobot({ ...p, startedBy: parent.id });
    expect(fleet.brief(worker.id)).not.toContain('Skip progress updates');
    fleet.updateRobot(parent.id, { leader: true });
    expect(fleet.brief(worker.id)).toContain('Skip progress updates');
    expect(fleet.robot(worker.id).delegated).toBeUndefined();
    fleet.updateRobot(parent.id, { leader: false });
    expect(fleet.brief(worker.id)).not.toContain('Skip progress updates');
  });

  it('lets any robot start a leader, which counts toward the limit', async () => {
    const { fleet, p } = setup();
    fleet.setLeadership({ cap: 2 });
    const lead = await fleet.createRobot({ ...p, leader: true });
    const sub = await fleet.createRobot({ ...p, startedBy: lead.id, leader: true });
    expect(sub).toMatchObject({ leader: true, startedBy: lead.id, delegated: true });
    const plain = await fleet.createRobot(p);
    const started = await fleet.createRobot({ ...p, startedBy: plain.id, leader: true });
    expect(started).toMatchObject({ leader: true, startedBy: plain.id, delegated: true });
    await expect(fleet.createRobot({ ...p, startedBy: plain.id, leader: true })).rejects.toThrow(/limit of 2/);
    expect((await fleet.createRobot({ ...p, startedBy: plain.id })).delegated).toBeUndefined();
  });

  it('counts descendants across leaders, separately per island, and never caps a manual or ordinary start', async () => {
    const { fleet, p, store } = setup();
    fleet.setLeadership({ cap: 2 });
    const lead = await fleet.createRobot({ ...p, leader: true });
    const worker = await fleet.createRobot({ ...p, startedBy: lead.id });
    const grandchild = await fleet.createRobot({ ...p, startedBy: worker.id });
    const second = await fleet.createRobot({ ...p, leader: true });
    await expect(fleet.createRobot({ ...p, startedBy: second.id })).rejects.toThrow(/limit of 2/);
    await expect(fleet.createRobot({ ...p, startedBy: lead.id, islandId: fleet.createIsland({ name: 'Other' }).id })).resolves.toMatchObject({ delegated: true });
    const manual = await fleet.createRobot(p);
    expect((await fleet.createRobot({ ...p, startedBy: manual.id })).delegated).toBeUndefined();
    // Archiving removes the worker from the active robots.
    store.update((d) => { delete d.robots[worker.id]; });
    expect(fleet.robot(grandchild.id).delegated).toBe(true);
    await expect(fleet.createRobot({ ...p, startedBy: second.id })).resolves.toMatchObject({ delegated: true });
  });

  it('checks net delegation on cross-island moves, edits, sidebar drops and swaps', async () => {
    const { fleet, p } = setup();
    fleet.setLeadership({ cap: 1 });
    const lead = await fleet.createRobot({ ...p, leader: true });
    const other = fleet.createIsland({ name: 'Other' }).id;
    const a = await fleet.createRobot({ ...p, startedBy: lead.id });
    const b = await fleet.createRobot({ ...p, startedBy: lead.id, islandId: other });
    expect(() => fleet.moveRobot(a.id, other)).toThrow(/limit of 1/);
    expect(() => fleet.updateRobot(a.id, { islandId: other })).toThrow(/limit of 1/);
    expect(() => fleet.reorderRobot(a.id, b.id, true)).toThrow(/limit of 1/);
    expect(() => fleet.moveRobot(lead.id, other, b.cell)).toThrow(/limit of 1/);
    expect(fleet.moveRobot(a.id, other, b.cell).islandId).toBe(other);
    expect(fleet.robot(b.id).islandId).toBe(p.islandId);
  });

  it('keeps the slot through a timeout, a late worker success and the journal gap', async () => {
    const { fleet, p, store } = setup();
    fleet.setLeadership({ cap: 1 });
    const lead = await fleet.createRobot({ ...p, leader: true });
    const child = { ...p, startedBy: lead.id };
    let id!: string;
    let answer!: (result: 'created') => void;
    const late = new Promise<'created'>(resolve => { answer = resolve; });
    await expect(fleet.startRemote(child, async dispatch => {
      id = dispatch!();
      throw new ApiError('timeout', 'lost reply');
    }, async key => {
      expect(key).toBe(id);
      return late;
    })).rejects.toThrow('lost reply');
    await expect(fleet.createRobot(child)).rejects.toThrow(/limit of 1/);
    answer('created');
    await new Promise(resolve => setImmediate(resolve));
    await expect(fleet.createRobot(child)).rejects.toThrow(/limit of 1/);
    store.update(d => { d.robots[id] = { ...lead, id, delegated: true }; });
    await expect(fleet.createRobot(child)).rejects.toThrow(/limit of 1/);
    store.update(d => { delete d.robots[id]; });
    await expect(fleet.createRobot(child)).resolves.toMatchObject({ delegated: true });
  });

  it('releases a settings timeout, a worker refusal and a lost reply reconciled as absent', async () => {
    const { fleet, p } = setup();
    fleet.setLeadership({ cap: 1 });
    const lead = await fleet.createRobot({ ...p, leader: true });
    const child = { ...p, startedBy: lead.id };
    const status = vi.fn(async () => 'absent' as const);
    await expect(fleet.startRemote(child, async () => { throw new ApiError('timeout', 'snapshot'); }, status)).rejects.toThrow('snapshot');
    await expect(fleet.startRemote(child, async dispatch => {
      dispatch!();
      throw new ApiError('invalid', 'refused');
    }, status)).rejects.toThrow('refused');
    expect(status).not.toHaveBeenCalled();
    await expect(fleet.startRemote(child, async dispatch => {
      dispatch!();
      throw new ApiError('not_reachable', 'lost link');
    }, status)).rejects.toThrow('lost link');
    await new Promise(resolve => setImmediate(resolve));
    expect(status).toHaveBeenCalledOnce();
    await expect(fleet.createRobot(child)).resolves.toMatchObject({ delegated: true });
  });

  it('holds a successful remote start after the journal wait expires until it lands', async () => {
    const { fleet, p, store } = setup();
    fleet.setLeadership({ cap: 1 });
    const lead = await fleet.createRobot({ ...p, leader: true });
    const child = { ...p, startedBy: lead.id };
    const made = await fleet.startRemote(child, async () => ({ id: 'c_delayed' }), async () => 'created');
    await expect(fleet.createRobot(child)).rejects.toThrow(/limit of 1/);
    store.update(d => {
      d.robots[made.id] = { ...lead, id: made.id, name: 'Delayed', delegated: true };
    });
    await expect(fleet.createRobot(child)).rejects.toThrow(/limit of 1/);
    store.update(d => { delete d.robots[made.id]; });
    await expect(fleet.createRobot(child)).resolves.toMatchObject({ delegated: true });
  });

  it('counts a remote start while the journal catches up, releases on failure and rechecks concurrent local starts', async () => {
    const { fleet, p, tmux } = setup();
    fleet.setLeadership({ cap: 1 });
    const lead = await fleet.createRobot({ ...p, leader: true });
    const child = { ...p, startedBy: lead.id };
    let reject!: (reason: Error) => void;
    const far = fleet.startRemote(child, () => new Promise<never>((_, fail) => { reject = fail; }), async () => 'absent');
    await expect(fleet.createRobot(child)).rejects.toThrow(/limit of 1/);
    reject(new Error('unreachable'));
    await expect(far).rejects.toThrow('unreachable');
    const results = await Promise.allSettled([fleet.createRobot(child), fleet.createRobot(child)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(tmux.killWindow).toHaveBeenCalledTimes(1);
  });

  it('refuses invalid settings instead of truncating the instructions or rounding the cap', () => {
    const schema = methods['robot.leadership.set'].params;
    for (const cap of [0, 1.5, LEADER_CAP_MAX + 1]) expect(schema.safeParse({ cap }).success).toBe(false);
    expect(schema.safeParse({ personal: 'x'.repeat(INSTRUCTIONS_MAX + 1) }).success).toBe(false);
    expect(schema.safeParse({ agreed: false }).success).toBe(false);
  });
});

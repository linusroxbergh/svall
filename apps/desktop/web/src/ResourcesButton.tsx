import type { MachineId } from '@svall/protocol';
import { app } from './boot.js';
import { useApp } from './hooks.js';
import { sourceOfRoot } from './resources/model.js';

export function ResourcesButton({ root, machine, testid }: { root: string | undefined; machine?: MachineId; testid: string }) {
  const sources = useApp((s) => s.resources);
  const source = sourceOfRoot(sources, root, machine);
  return (
    <button className="btn sm res-open" data-testid={testid} data-tip="Instructions, skills, MCP servers and settings its agents get"
      onClick={() => app.store.getState().toggleResources(true, { where: (source ?? sources[0])?.rootId, what: 'all' })}>Resources</button>
  );
}

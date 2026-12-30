import type { Robot, ContextItem, Params } from '@svall/protocol';
import { newRobotOn, saveIsland, saveIslandContext } from './actions.js';
import { deps } from './boot.js';
import { AddLink, ContextPills } from './ContextList.js';
import { AS_TYPED, FollowLine, FollowTextarea } from './Field.js';
import { useApp, usePanelWidth } from './hooks.js';
import { Plus } from './icons.js';
import { islandActions } from './menus.js';
import { MoreButton } from './MoreButton.js';
import { DocsList } from './resources/DocsList.js';
import { ResourcesButton } from './ResourcesButton.js';
import { Section } from './Section.js';
import { shortPath } from './paths.js';
import { islandCwd, robotsOf } from './selectors.js';

// the repository most of the island's robots stand in
const commonRoot = (robots: Robot[]): string | undefined => {
  const n = new Map<string, number>();
  for (const c of robots) { const r = c.repo?.mainRoot ?? c.cwd; n.set(r, (n.get(r) ?? 0) + 1); }
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
};

export function IslandCard({ id }: { id: string }) {
  const i = useApp((s) => s.fleet.islands[id]);
  const fleet = useApp((s) => s.fleet);
  const via = useApp((s) => s.via);
  const hover = useApp((s) => s.dropHover?.kind === 'island' && s.dropHover.id === id);
  const width = usePanelWidth('card');
  if (!i) return null;
  const robots = robotsOf(fleet, id);
  const save = (patch: Omit<Params<'island.update'>, 'id'>) => saveIsland(deps(), id, patch);
  const saveContext = (context: ContextItem[], removed?: string) => saveIslandContext(deps(), id, context, removed);
  return (
    <aside className="side" style={width} data-testid="side-island-card" data-drop={`island:${id}`} data-drop-hover={hover}>
      <div className="kicker">Island</div>
      <div className="side-island-head">
        <FollowLine className="h2" aria-label="Island name" key={`name-${id}`} value={i.name} data-testid="side-island-name"
          onSave={(v) => { const name = v.trim(); if (!name || name === i.name) return false; return save({ name }); }} />
      </div>
      <div className="side-secs">
        <Section name="island.description" title="Description">
          <FollowTextarea className="fld desc" rows={2} placeholder="What this island is for" key={`description-${id}`} value={i.description} data-testid="side-island-description"
            onSave={(v) => (v !== i.description ? save({ description: v }) : undefined)} />
        </Section>
        {i.kind !== 'home' && (
          <Section name="island.folder" title="Folder">
            <FollowLine className="fld mono" aria-label="Island folder" key={`folder-${id}`} value={i.folder ?? ''} placeholder={shortPath(islandCwd(fleet, id, via))}
              data-testid="side-island-folder" {...AS_TYPED} onSave={(v) => { const folder = v.trim(); return folder !== (i.folder ?? '') ? save({ folder }) : undefined; }} />
          </Section>
        )}
        <Section name="island.instructions" title="Instructions">
          <FollowTextarea className="fld desc" rows={3} placeholder="How agents on this island should work" key={`instructions-${id}`} value={i.instructions} data-testid="side-island-instructions"
            onSave={(v) => (v !== i.instructions ? save({ instructions: v }) : undefined)} />
        </Section>
        <Section name="island.context" title="Context">
          <ContextPills items={i.context} ids={{ list: 'side-island-context', remove: 'island-context-remove' }}
            robotId={robots[0]?.id} onChange={saveContext} />
          <AddLink id={id} ids={{ ref: 'island-context-ref', add: 'island-context-add' }} onAdd={(item) => saveContext([...i.context, item])} />
        </Section>
        <DocsList tier="island" id={id} />
      </div>
      <div className="acts">
        <button className="btn sm pri" data-testid="side-island-new" onClick={() => newRobotOn(deps(), id)}><Plus size="xs" />New robot</button>
        <ResourcesButton root={commonRoot(robots)} testid="side-island-resources" />
        <MoreButton label={`More actions for ${i.name}`} testid="side-island-more" items={() => islandActions(id, { card: true })} />
      </div>
    </aside>
  );
}

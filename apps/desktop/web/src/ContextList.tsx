import { useEffect, useState } from 'react';
import { contextKind, type ContextItem } from '@svall/protocol';
import { AS_TYPED } from './Field.js';
import { Close } from './icons.js';
import { followLink } from './LinkAsk.js';
import { LinkIcon } from './map/LinkIcon.js';
import { linkText } from './map/tokenText.js';

// a link's prompt in a side card opens beside the card, level with the link, clear of the list and its Add field
const at = (link: Element) => {
  const side = link.closest('.side')?.getBoundingClientRect();
  return side && { x: side.left, y: link.getBoundingClientRect().top, beside: true };
};

export function ContextPills({ items, ids, robotId, onChange }: { items: ContextItem[]; ids: { list: string; remove: string }; robotId?: string; onChange?(next: ContextItem[], removed?: string): void }) {
  return (
    <div className="pills" data-testid={ids.list}>
      {items.map((it, i) => (
        <span key={`${it.ref}-${i}`} className="pill xs lp" data-pinned={Boolean(it.pinned)}>
          <i className="lg"><LinkIcon item={it} /></i>
          <a className="clip-head" href={/^(https?|mailto):/i.test(it.ref) ? it.ref : undefined} data-tip={it.ref}
            onClick={(e) => { e.preventDefault(); followLink(it, robotId, at(e.currentTarget) ?? { x: e.clientX, y: e.clientY }); }}>{linkText(it)}</a>
          {onChange && <button className="ib xs" data-testid={ids.remove} aria-label={`Remove ${linkText(it)}`} data-tip="Remove" onClick={() => onChange(items.filter((_, j) => j !== i), it.ref)}><Close size="xs" /></button>}
        </span>
      ))}
    </div>
  );
}

export function AddLink({ id, ids, onAdd }: { id: string; ids: { ref: string; add: string }; onAdd(item: ContextItem): void }) {
  const [ref, setRef] = useState('');
  // the card stays mounted as the selection moves, so a half typed link would be offered to the next robot or island
  useEffect(() => setRef(''), [id]);
  const add = () => {
    if (!ref.trim()) return;
    onAdd({ kind: contextKind(ref), ref: ref.trim(), label: '', source: 'manual' });
    setRef('');
  };
  return (
    <div className="addlink">
      <input className="fld" placeholder="Add a URL or path" value={ref} data-testid={ids.ref} {...AS_TYPED} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} onChange={(e) => setRef(e.target.value)} />
      <button className="btn sm" data-testid={ids.add} onClick={add}>Add</button>
    </div>
  );
}

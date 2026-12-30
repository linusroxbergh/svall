import { More } from './icons.js';
import { menuAt } from './menus.js';
import type { MenuEntry } from './store/ui.js';

/** A card's ⋯: the rest of what can be done to its object, read when pressed. */
export function MoreButton({ label, testid, items }: { label: string; testid: string; items: () => MenuEntry[] }) {
  return (
    <button type="button" className="ib filled side-more" data-testid={testid} aria-label={label} aria-haspopup="menu" data-tip="More actions"
      onClick={(e) => menuAt(e.currentTarget, items())}><More size="md" /></button>
  );
}

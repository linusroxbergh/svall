import { describe, expect, it } from 'vitest';
import { codexModelList } from '../src/codex/install.js';

describe('Codex model catalog', () => {
  it('keeps visible models in Codex priority order and removes duplicates', () => {
    expect(codexModelList({ models: [
      { slug: 'new', visibility: 'list', priority: 2 },
      { slug: 'hidden', visibility: 'hide', priority: 0 },
      { slug: 'first', visibility: 'list', priority: 1 },
      { slug: 'new', visibility: 'list', priority: 3 },
      { slug: 42, visibility: 'list' }, null,
    ] })).toEqual(['first', 'new']);
    expect(codexModelList(null)).toEqual([]);
  });
});

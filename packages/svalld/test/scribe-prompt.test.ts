import { describe, expect, it } from 'vitest';
import { defaultColumns, type Asks, type Robot, type ContextItem } from '@svall/protocol';
import { ASKS_PER_PASS, ASK_LABEL_MAX, LIFTED_MAX, RobotAnswer, IslandAnswer, SYSTEM_ROBOT, acceptAsks, acceptLine, acceptLinks, acceptName, normaliseAsk, robotPrompt, islandPrompt, parseAnswer, prEvidence } from '../src/scribe/prompt.js';

const robot = (extra: Partial<Robot> = {}): Robot => ({
  id: 'c', islandId: 'i', cell: { x: 0, y: 0 }, name: 'golden heron', portrait: 'fox', note: '', instructions: '', cwd: '/repo', context: [],
  shell: { lastOutputAt: 0 }, unread: false, ...extra,
});

describe('acceptName', () => {
  const none = new Set<string>();
  it('replaces a generated name', () => {
    expect(acceptName('golden heron', { value: 'deploy web', reason: 'generated' }, none)).toBe('deploy web');
  });
  it('refuses to treat a given name as generated', () => {
    expect(acceptName('robin review', { value: 'deploy web', reason: 'generated' }, none)).toBeUndefined();
  });
  it('puts an identifier in front of a given name', () => {
    expect(acceptName('robin review', { value: '#542 robin review', reason: 'identifier' }, none)).toBe('#542 robin review');
  });
  it('refuses an identifier change that loses the given name', () => {
    expect(acceptName('robin review', { value: '#542 review', reason: 'identifier' }, none)).toBeUndefined();
  });
  it('refuses to keep a generated name behind an identifier', () => {
    expect(acceptName('golden heron', { value: '#542 golden heron', reason: 'identifier' }, none)).toBeUndefined();
  });
  it('drops words from the end of a name too long to fit', () => {
    expect(acceptName('golden heron', { value: 'find settings session bug', reason: 'generated' }, none)).toBe('find settings session');
    expect(acceptName('golden heron', { value: 'internationalisation-work', reason: 'generated' }, none)).toBeUndefined();
    expect(acceptName('quite long given name', { value: '#542 quite long given name', reason: 'identifier' }, none)).toBeUndefined();
  });
  it('refuses a name another robot has, and no change at all', () => {
    expect(acceptName('golden heron', { value: 'deploy web', reason: 'generated' }, new Set(['deploy web']))).toBeUndefined();
    expect(acceptName('golden heron', { value: 'ENG-1907 auth', reason: 'generated' }, new Set(['eng-1907 auth']))).toBeUndefined();
    expect(acceptName('deploy web', { value: 'deploy web', reason: 'identifier' }, none)).toBeUndefined();
    expect(acceptName('deploy web', null, none)).toBeUndefined();
  });
});

describe('acceptLine', () => {
  it('keeps one line and drops an empty answer', () => {
    expect(acceptLine('  rewriting\n the helpers ', 80)).toBe('rewriting the helpers');
    expect(acceptLine('  ', 80)).toBeUndefined();
    expect(acceptLine(undefined, 80)).toBeUndefined();
  });
  it('drops words from the end of a line too long to fit', () => {
    expect(acceptLine('rewriting the auth test helpers', 20)).toBe('rewriting the auth');
    expect(acceptLine('x'.repeat(30), 20)).toBe('x'.repeat(20));
  });
});

describe('acceptLinks', () => {
  const manual: ContextItem = { kind: 'other', ref: 'https://mine', label: 'mine', source: 'manual' };
  const held: ContextItem = { kind: 'other', ref: 'https://held', label: 'held', source: 'scribe', pinned: true };
  const transcript = 'see https://docs.example/a and https://mine and https://docs.example/b';

  it('takes no link that names a robot or island', () => {
    const said = 'ask https://svall.dev/robot/c_abc123 on https://svall.dev/island/i_abc123';
    expect(acceptLinks([{ url: 'https://svall.dev/robot/c_abc123', label: 'bob' }, { url: 'https://svall.dev/island/i_abc123', label: 'review' }], said, [])).toEqual([]);
  });

  it('takes URLs the transcript names, keeps held ones with their pin, and drops the rest', () => {
    const out = acceptLinks([
      { url: 'https://docs.example/a', label: 'design doc' },
      { url: 'https://invented.example', label: 'made up' },
      { url: 'https://mine', label: 'dup of manual' },
      { url: 'https://held', label: 'held' },
      { url: 'https://docs.example/a/', label: 'same link again' },
      { url: 'not a url', label: 'x' },
    ], transcript, [manual, held]);
    expect(out).toEqual([
      { kind: 'other', ref: 'https://docs.example/a', label: 'design doc', source: 'scribe' },
      { kind: 'other', ref: 'https://held', label: 'held', source: 'scribe', pinned: true },
    ]);
  });

  // a link refresh reads every held ref again
  it('takes no link past the length a request may store', () => {
    const long = `https://docs.example/${'x'.repeat(5000)}`;
    expect(acceptLinks([{ url: long, label: 'long' }], `see ${long}`, [])).toEqual([]);
  });

  it('links a comment or file view in a PR or issue to the PR or issue itself', () => {
    const t = 'see https://github.com/o/r/pull/5#discussion_r9 and https://github.com/o/r/issues/7/files';
    expect(acceptLinks([
      { url: 'https://github.com/o/r/pull/5#discussion_r9', label: '#5' },
      { url: 'https://github.com/o/r/issues/7/files', label: '#7' },
    ], t, []).map((l) => [l.kind, l.ref])).toEqual([['pr', 'https://github.com/o/r/pull/5'], ['issue', 'https://github.com/o/r/issues/7']]);
  });

  it('keeps a label short, and falls back to the url for an empty one', () => {
    const [long, empty] = acceptLinks([
      { url: 'https://docs.example/a', label: `the ${'very '.repeat(1000)}long label` },
      { url: 'https://docs.example/b', label: ' ' },
    ], transcript, []);
    expect(long.label.length).toBeLessThanOrEqual(40);
    expect(long.label).toMatch(/^the very very/);
    expect(empty.label).toBe('https://docs.example/b');
  });

  it('keeps a pinned link the answer leaves out, and lets an unpinned one go', () => {
    const loose: ContextItem = { kind: 'other', ref: 'https://loose', label: 'loose', source: 'scribe' };
    expect(acceptLinks([], transcript, [manual, held, loose])).toEqual([held]);
  });

  it("takes the branch's PR, which no transcript need name, with its pin, but not the repository fallback", () => {
    const pr: ContextItem = { kind: 'pr', ref: 'https://github.com/o/r/pull/5', label: '#5', source: 'auto', prState: 'open', pinned: true };
    const repo: ContextItem = { kind: 'github', ref: 'https://github.com/o/r', label: 'o/r', source: 'auto' };
    expect(acceptLinks([{ url: pr.ref, label: '#5' }, { url: repo.ref, label: 'o/r' }], `see ${repo.ref}`, [pr, repo]))
      .toEqual([{ kind: 'pr', ref: pr.ref, label: '#5', source: 'scribe', pinned: true }]);
  });

  it('takes no link a person took off, though the transcript names it', () => {
    expect(acceptLinks([{ url: 'https://docs.example/a', label: 'design doc' }], transcript, [], ['docs.example/a/'])).toEqual([]);
  });

  it("keeps a held PR the branch's lookup still reads, whatever the answer says", () => {
    const own: ContextItem = { kind: 'pr', ref: 'https://github.com/o/r/pull/5', label: '#5', source: 'scribe', prState: 'open' };
    const old: ContextItem = { kind: 'pr', ref: 'https://github.com/o/r/pull/4', label: '#4', source: 'scribe' };
    expect(acceptLinks([], transcript, [own, old])).toEqual([own]);
  });
});

describe('parseAnswer', () => {
  it('reads an object out of a fenced answer', () => {
    const a = parseAnswer(RobotAnswer, '```json\n{"note": "x", "name": {"value": "deploy web", "reason": "generated"}}\n```');
    expect(a).toEqual({ note: 'x', name: { value: 'deploy web', reason: 'generated' } });
    expect(parseAnswer(IslandAnswer, '{"description": "d"}')).toEqual({ description: 'd' });
    expect(parseAnswer(RobotAnswer, '{"note": "x", "links": null}')).toEqual({ note: 'x', links: null });
  });
  it('drops asks or settled of the wrong shape and keeps the rest of the answer', () => {
    expect(parseAnswer(RobotAnswer, '{"note": "x", "settled": ["2"], "asks": [{"label": "a"}]}')).toEqual({ note: 'x' });
  });
  it('shows no ask number in the shape the scribe answers in, which a copy of it would settle', () => {
    expect(SYSTEM_ROBOT).toMatch(/"settled": \[0\]/);
  });
  it('reads the first object of an answer that goes on after it', () => {
    expect(parseAnswer(RobotAnswer, '{"note": "a } in {it}"}\n\n{"links": []}')).toEqual({ note: 'a } in {it}' });
    expect(parseAnswer(RobotAnswer, '{"note": "say \\"}\\""}\n\nThat is all.}')).toEqual({ note: 'say "}"' });
  });
  it('throws on prose, bad JSON and a wrong shape', () => {
    expect(() => parseAnswer(RobotAnswer, 'I could not tell.')).toThrow(/^the scribe's answer has no JSON object$/);
    // the parser's own message would quote the answer, which is text from a transcript
    expect(() => parseAnswer(RobotAnswer, '{"note": the transcript said hunter2}')).toThrow(/^the scribe's answer is not valid JSON$/);
    expect(() => parseAnswer(RobotAnswer, '{"name": {"value": "x", "reason": "because"}}')).toThrow(/^the scribe's answer has the wrong shape: name\.reason Invalid option[^\n]*$/);
  });
});

describe('robotPrompt', () => {
  it('marks a generated name and a hand-written note, and lists links by source', () => {
    const p = robotPrompt(robot({ note: 'mine', noteSource: 'manual', context: [{ kind: 'pr', ref: 'https://gh/pull/5', label: '#5', source: 'auto' }] }), 'USER: hi', ['deploy web']);
    expect(p).toContain('Name: golden heron (generated placeholder)');
    expect(p).toContain('Note (hand-written): mine');
    expect(p).toContain('- auto #5 https://gh/pull/5');
    expect(p).toContain('must not repeat: deploy web');
    expect(p).toContain('<transcript>\nUSER: hi\n</transcript>');
    expect(robotPrompt(robot({ name: 'robin review', note: 'x' }), '', [])).toContain('Name: robin review\n');
  });

  it("lists the board and the robot's column after its links while the scribe places robots, and marks one placed by hand", () => {
    expect(robotPrompt(robot({ column: 'review' }), '', [], [], defaultColumns()))
      .toContain('Links: (none)\nColumns, left to right: To do · In progress · In review · Done\nColumn: In review\n');
    expect(robotPrompt(robot({ column: 'gone', columnSource: 'manual' }), '', [], [], defaultColumns())).toContain('\nColumn (placed by hand): To do\n');
    expect(robotPrompt(robot({ column: 'review' }), '', [])).not.toContain('Column');
  });
});

describe('prEvidence', () => {
  const repo = { kind: 'github' as const, ref: 'https://github.com/o/r', label: 'o/r', source: 'auto' as const };
  it('resolves an explicit PR number using the linked repository', () => {
    const evidence = prEvidence(robot({ context: [repo] }), 'USER: review PR #42', '');
    expect(evidence).toEqual(['https://github.com/o/r/pull/42']);
    expect(robotPrompt(robot({ context: [repo] }), 'USER: review PR #42', [], evidence)).toContain('- https://github.com/o/r/pull/42');
    expect(acceptLinks([{ url: evidence[0], label: '#42' }], `USER: review PR #42\n${evidence.join('\n')}`, [])).toMatchObject([{ kind: 'pr', ref: evidence[0] }]);
  });
  it('recovers a PR URL from an older tool result, without inventing one from an issue number', () => {
    const evidence = prEvidence(robot({ context: [repo] }), 'USER: continue review', 'tool https://github.com/o/r/pull/42#discussion_r1 then https://github.com/o/r/issues/9');
    expect(evidence).toEqual(['https://github.com/o/r/pull/42']);
    expect(prEvidence(robot({ context: [repo] }), 'USER: fix issue #9', '')).toEqual([]);
  });
  it('resolves a numbered PR mentioned before the condensed turns', () => {
    expect(prEvidence(robot({ context: [repo] }), 'AGENT: continuing review', 'USER: Please review pull request #42')).toEqual(['https://github.com/o/r/pull/42']);
  });
  // a /[.,;:!?]+$/ over a long run of dots backtracks from every one of them
  it('reads a tail with a URL of tens of thousands of dots in one pass', () => {
    const started = performance.now();
    expect(prEvidence(robot(), '', `https://github.com/o/r/pull/7 https://x.test/${'.'.repeat(40_000)}a`)).toEqual(['https://github.com/o/r/pull/7']);
    expect(performance.now() - started).toBeLessThan(500);
  });
  it('keeps a second PR that the first is named far more often than', () => {
    const urls = ['https://github.com/o/r/pull/41', ...Array<string>(9).fill('https://github.com/o/r/pull/42')].join(' ');
    expect(prEvidence(robot(), '', urls)).toEqual(['https://github.com/o/r/pull/41', 'https://github.com/o/r/pull/42']);
    const refs = ['PR #43', ...Array<string>(9).fill('PR #44')].join('\n');
    expect(prEvidence(robot({ context: [repo] }), refs, '')).toEqual(['https://github.com/o/r/pull/43', 'https://github.com/o/r/pull/44']);
  });
});

describe('islandPrompt', () => {
  it('marks a hand-written description and lists the island\'s links and each member\'s', () => {
    const island = { id: 'i', name: 'auth', description: 'mine', descriptionSource: 'manual' as const, instructions: '', position: { x: 0, y: 0 }, size: { w: 8, h: 6 }, seed: 1,
      context: [{ kind: 'other' as const, ref: 'https://docs.example/plan', label: 'plan', source: 'manual' as const }] };
    const p = islandPrompt(island, [robot({ name: 'auth tests', note: 'rewrite', context: [{ kind: 'pr', ref: 'https://gh/pull/5', label: '#5', source: 'auto' }] })], []);
    expect(p).toContain('Description (hand-written): mine\nLinks:\n- manual plan https://docs.example/plan\nFolder: (none)\n');
    expect(p).toContain('- auth tests | /repo | rewrite\n  - auto #5 https://gh/pull/5');
  });

  it('names the island\'s folder, marked when a person set it, and the folders its members start from', () => {
    const island = { id: 'i', name: 'auth', description: '', instructions: '', position: { x: 0, y: 0 }, size: { w: 8, h: 6 }, seed: 1, context: [] };
    expect(islandPrompt({ ...island, folder: '~/x', folderSource: 'manual' }, [robot({})], ['~/a', '~/b'])).toContain('Folder (set by hand): ~/x\nFolders its members start from: ~/a, ~/b\n');
    expect(islandPrompt(island, [robot({})], [])).toContain('Folder: (none)\nFolders its members start from: (none)\n');
  });
});

describe('acceptAsks', () => {
  const transcript = [
    'USER: plan the install',
    'CLAUDE: Two things need you. **User-level install:** should `svall setup` write to `~/.claude`, or only the repo? I would go user-level.',
    'CLAUDE: Agent tool lists — keep both lists, or merge them into one? Merging is simpler.',
  ].join('\n');
  const install = 'User-level install: should svall setup write to ~/.claude, or only the repo? I would go user-level.';
  const lists = 'Agent tool lists — keep both lists, or merge them into one? Merging is simpler.';
  const ask = (text: string, label = 'x') => ({ label, text });

  it('accepts a passage copied without its markdown', () => {
    const got = acceptAsks({ asks: [ask(install, 'User-level install')] }, transcript, undefined, 5);
    expect(got).toEqual({ next: 2, open: [{ n: 1, label: 'User-level install', text: install, at: 5 }], lifted: [expect.any(String)] });
    expect(normaliseAsk('**a**  _b_\n `c`')).toBe('a b c');
  });

  it('accepts a copy without its list markers, link syntax or escapes', () => {
    const said = 'CLAUDE: Where should it install?\n- **user-level**, in `~/.claude`\n- project-level, as [PR #12](https://x.test/12) does\n> 1. keep\\_it';
    const copy = 'Where should it install?\nuser-level, in ~/.claude\nproject-level, as PR #12 does\nkeep_it';
    expect(acceptAsks({ asks: [ask(copy)] }, said, undefined, 5)?.open).toHaveLength(1);
  });

  it('rejects plans and recommendations even when the scribe copies them exactly', () => {
    const plan = 'I’ll check the branch against current main, run the repository’s pre-push checks, then open a draft PR and start a Claude Opus robot for the review.';
    const advice = "I'd **keep the existing API keys without restoring the consumer allowlist**. This follows the recommendation and preserves the integration model we agreed on.";
    const questions = [
      'Should I open the PR? I would wait.', "I'd keep both keys. Please confirm before I merge.",
      'Send me the project ID.', 'Choose a region. I recommend EU.',
    ];
    const said = [plan, advice, ...questions].join('\n');
    const got = acceptAsks({ asks: [ask(plan, 'Draft PR and review'), ask(advice, 'Address PR comments'), ...questions.map((q) => ask(q))] }, said, undefined, 5);
    expect(got?.open.map((q) => [q.n, q.text])).toEqual(questions.map((q, i) => [i + 1, q]));
    expect(got?.lifted).toHaveLength(questions.length);
  });

  it('keeps explicit requests even when the agent also says what it will do', () => {
    const requests = [
      'Sign in to GitHub and I’ll retry.',
      'Run `gh auth login` and I’ll continue.',
      'I’d like you to authorize the deployment.',
      'Confirm the release date. I’ll handle the announcement.',
    ];
    const plans = ['1. Draft PR and review: I’ll open a draft PR.', "5. **Address PR comments:** I'd keep the keys."];
    const said = [...plans, ...requests];
    const got = acceptAsks({ asks: said.map((text) => ask(text)) }, said.join('\n'), undefined, 5);
    expect(got?.open.map((q) => q.text)).toEqual(requests);
  });

  it('drops a paraphrase, an empty passage and one too long', () => {
    expect(acceptAsks({ asks: [ask('Should the install be user-level?'), ask('  ** ')] }, transcript, undefined, 5)).toBeUndefined();
    const long = `CLAUDE: ${'y'.repeat(2001)}`;
    expect(acceptAsks({ asks: [ask('y'.repeat(2001))] }, long, undefined, 5)).toBeUndefined();
  });

  it('does not lift a settled passage again', () => {
    const first = acceptAsks({ asks: [ask(install)] }, transcript, undefined, 5)!;
    const settled = acceptAsks({ settled: [1] }, transcript, first, 6)!;
    expect(settled.open).toEqual([]);
    expect(acceptAsks({ asks: [ask(`**${install}**`)] }, transcript, settled, 7)).toBeUndefined();
  });

  it('numbers are never reused after a settle', () => {
    const one = acceptAsks({ asks: [ask(install)] }, transcript, undefined, 5)!;
    const two = acceptAsks({ asks: [ask(lists)], settled: [1] }, transcript, one, 6)!;
    expect(two.open.map((a) => a.n)).toEqual([2]);
    expect(two.next).toBe(3);
  });

  it('settled moves an open ask, with when it was raised, and ignores unknown numbers', () => {
    const cur: Asks = { next: 3, open: [{ n: 1, label: 'a', text: 'A?', at: 1 }, { n: 2, label: 'b', text: 'B?', at: 1 }], lifted: [] };
    expect(acceptAsks({ settled: [2, 9] }, transcript, cur, 5)).toEqual({ ...cur, open: [cur.open[0]], settled: [{ n: 2, label: 'b', at: 1 }] });
    expect(acceptAsks({ settled: [9] }, transcript, cur, 5)).toBeUndefined();
  });

  it('caps new asks per pass, keeps a label to one short line and the newest hashes', () => {
    const many = Array.from({ length: ASKS_PER_PASS + 2 }, (_, i) => `Question ${i}: which way?`);
    const got = acceptAsks({ asks: many.map((t) => ask(t, 'a label\nthat runs on well past the forty characters it may have')) }, many.join('\n'), undefined, 5)!;
    expect(got.open).toHaveLength(ASKS_PER_PASS);
    expect(got.open[0].label.length).toBeLessThanOrEqual(ASK_LABEL_MAX);
    expect(got.open[0].label).not.toContain('\n');
    const full: Asks = { next: 1, open: [], lifted: Array.from({ length: LIFTED_MAX }, (_, i) => String(i)) };
    const lifted = acceptAsks({ asks: [ask(install)] }, transcript, full, 5)!.lifted!;
    expect(lifted).toHaveLength(LIFTED_MAX);
    expect(lifted).not.toContain('0');
    expect(lifted.at(-2)).toBe(String(LIFTED_MAX - 1));
  });
});

describe('robotPrompt asks', () => {
  it('lists the open asks by number, or says there are none', () => {
    expect(robotPrompt(robot(), 'x', [])).toContain('Open asks: (none)');
    const c = robot({ asks: { next: 3, open: [{ n: 2, label: 'Agent tool lists', text: 'Keep both?', at: 1 }] } });
    expect(robotPrompt(c, 'x', [])).toContain('Open asks:\n2 Agent tool lists: Keep both?');
  });
});

import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FleetEntry, robotOfKey, secondKey } from '@svall/protocol';
import { actionIds } from '../src/keys.js';

// the shell decodes and encodes each message by hand, so a name changed on one side alone only shows up here
const ts = fs.readFileSync(new URL('../src/bridge.ts', import.meta.url), 'utf8');
const swift = fs.readFileSync(new URL('../../mac/Sources/Svall/Bridge.swift', import.meta.url), 'utf8');
const router = fs.readFileSync(new URL('../../mac/Sources/Svall/ShellRouter.swift', import.meta.url), 'utf8');

type Messages = Record<string, string[]>;
const sorted = (m: Messages): Messages => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, [...v].sort()]));

// each message's fields, an optional one marked with ?
function tsUnion(name: string): Messages {
  const block = ts.split(`export type ${name} =`)[1]!.split(/;\n\n/)[0]!;
  const out: Messages = {};
  for (const [, type, rest, joined] of block.matchAll(/\{ type: '([^']+)'([^}]*)\}(?:\s*&\s*(\w+))?/g)) {
    const extra = joined ? ts.match(new RegExp(`export type ${joined} = \\{([^}]*)\\}`))![1] : '';
    out[type!] = [...`${rest}${extra}`.matchAll(/(\w+)(\?)?:/g)].map(([, f, q]) => f + (q ?? ''));
  }
  expect(Object.keys(out)).toHaveLength(block.match(/type: '/g)!.length);
  return sorted(out);
}

function swiftToShell(): Messages {
  // one chunk per case, from its label to the next, however it is wrapped
  const decoder = swift.split('forKey: .type) {')[1]!.split('case let other')[0]!;
  const chunks = decoder.split(/\bcase "/).slice(1);
  const out: Messages = {};
  for (const chunk of chunks) {
    out[chunk.slice(0, chunk.indexOf('"'))] = [...chunk.matchAll(/(decode|decodeIfPresent)\([^)]*forKey: \.(\w+)\)/g)].map(([, how, f]) => f + (how === 'decodeIfPresent' ? '?' : ''));
  }
  expect(Object.keys(out)).toHaveLength(chunks.length);
  return sorted(out);
}

function swiftFromShell(): Messages {
  const json = swift.split('var json: [String: Any] {')[1]!.split('\n    }\n')[0]!;
  const chunks = json.split(/\bcase \./).slice(1);
  const out: Messages = {};
  for (const chunk of chunks) {
    const type = chunk.match(/"type": "([^"]+)"/)?.[1];
    // the fields of the dictionary that carries the type, and any the message may leave out, set on it after it is made
    const literal = chunk.match(/\[("type": [^\]]*)\]/)?.[1] ?? '';
    const fields = [...literal.matchAll(/"(\w+)": /g), ...chunk.matchAll(/\bjson\["(\w+)"\] = /g)].map(([, f]) => f!);
    if (type) out[type] = fields.filter((f) => f !== 'type');
  }
  // a case whose type the pattern missed would otherwise drop out of the comparison unseen
  expect(Object.keys(out)).toHaveLength(chunks.length);
  return sorted(out);
}

describe('bridge between the page and the shell', () => {
  it('the shell decodes every message the page sends, with the same fields and the same optional ones', () => {
    expect(swiftToShell()).toEqual(tsUnion('ToShell'));
  });

  it('the page types every message the shell sends, with the same fields', () => {
    const page = Object.fromEntries(Object.entries(tsUnion('FromShell')).map(([k, v]) => [k, v.map((f) => f.replace('?', '')).sort()]));
    expect(swiftFromShell()).toEqual(page);
  });

  it('the shell keeps a coding key for each field the page sends, and no other', () => {
    const keys = swift.match(/enum Keys: String, CodingKey \{ case ([^}]*) \}/)![1]!.split(', ');
    const fields = Object.values(tsUnion('ToShell')).flat().map((f) => f.replace('?', ''));
    expect([...keys].sort()).toEqual([...new Set(['type', ...fields])].sort());
  });

  it('the router hands each local action to the guard on its own id reader, and tells the page this machine again where the id can have changed', () => {
    expect(router).toMatch(/case \.openFolder, \.reveal, \.openFile, \.openInBrowser, \.folderPick:\s+localActions\.run\(msg\)/);
    expect(router).not.toMatch(/ExternalURL\.(openFolder|reveal|openFile|openInBrowser)\(/);
    expect(router).toMatch(/LocalActions\(\s*refuse: \{ \[weak self\] in self\?\.bridge\.send\(\$0\); self\?\.sendShellInfo\(\) \},\s*pickFolder: \{[^}]*\}\)/);
    expect(router).toMatch(/"--plan", "--login-shell"\]\) \{ \[weak self\] ok, text in self\?\.sendShellInfo\(\);/);
    expect(router).toMatch(/stopPortWatch\(\)\s+sendShellInfo\(\)\s+return bridge\.send\(\.connection\(connection\)\)/);
  });

  it('a machine run asked for while one runs is answered as a failed run, never dropped', () => {
    expect(router).toMatch(/guard hostRun == nil else \{\s*bridge\.send\(\.hostStep\(op: op\.rawValue, step: HostProcess\.Step\(step: "svall", status: "fail", detail: "[^"]+", action: nil\)\)\)\s*bridge\.send\(\.hostDone\(op: op\.rawValue, code: 1\)\)\s*return\s*\}/);
  });

  it('the shell info carries the home, its log, 1Password, the Ghostty chords, the Mac\'s bindings and this machine\'s id', () => {
    expect(tsUnion('FromShell')['shell.info']!.map((f) => f.replace('?', '')).sort()).toEqual(['bindings', 'ghosttyKeys', 'home', 'log', 'machine', 'op']);
  });
});

describe('the menu bar between the page and the shell', () => {
  const menu = fs.readFileSync(new URL('../../mac/Sources/Svall/AppMenu.swift', import.meta.url), 'utf8');
  const delegate = fs.readFileSync(new URL('../../mac/Sources/Svall/AppDelegate.swift', import.meta.url), 'utf8');
  const struct = (name: string) => menu.match(new RegExp(`struct ${name}: Decodable \\{([^}]*)\\}`))![1]!
    .match(/let [^:]+/g)!.flatMap((l) => l.slice('let '.length).split(/,\s*/)).sort();

  it('the shell decodes the menu\'s state and fleets with the fields the page sends', () => {
    const state = ts.match(/export type MenuState = \{([^}]*)\}/)![1]!;
    expect(struct('MenuState')).toEqual([...state.matchAll(/(\w+):/g)].map(([, f]) => f!).sort());
    expect(struct('MenuFleet')).toEqual(Object.keys(FleetEntry.shape).sort());
  });

  it('each menu command is an action in keys.ts, Keyboard Shortcuts or Send Feedback', () => {
    const ids = [...menu.matchAll(/\("[^"]+", "(\w+)"\)/g), ...delegate.matchAll(/commands\.command\("[^"]+", "(\w+)"\)/g)].map(([, id]) => id!);
    expect(ids).toEqual(expect.arrayContaining(['newRobot', 'toggleView', 'paneChanges', 'toggleSettings', 'feedback']));
    expect(ids.filter((id) => id !== 'shortcuts' && id !== 'feedback' && !(actionIds() as string[]).includes(id))).toEqual([]);
  });

  it('Send Feedback… is on before the page is ready, so it answers while svalld is down', () => {
    expect(menu).toMatch(/func validateMenuItem[^}]*representedObject as\? String == "feedback" \{ return true \}\s*return ready/);
  });
});

// the banner's click and the phone's notification tag spell the second terminal's key out themselves
describe('a second terminal\'s key outside the protocol', () => {
  it('the shell reads the robot back off it as the protocol does', () => {
    const notifier = fs.readFileSync(new URL('../../mac/Sources/Svall/Notifier.swift', import.meta.url), 'utf8');
    const [, suffix, cut] = notifier.match(/func robotId\(_ key: String\) -> String \{ key\.hasSuffix\("([^"]+)"\) \? String\(key\.dropLast\((\d+)\)\) : key \}/)!;
    expect(`c_1${suffix}`).toBe(secondKey('c_1'));
    expect(`c_1${suffix}`.slice(0, -Number(cut))).toBe(robotOfKey(secondKey('c_1')));
  });

  it('the service worker tags a second terminal\'s notification with it', () => {
    const sw = fs.readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
    const tagOf = new Function('p', `return ${sw.match(/const tagOf = \(p\) => (.+);\n/)![1]}`) as (p: { id: string; term?: 2 }) => string;
    expect(tagOf({ id: 'c_1', term: 2 })).toBe(secondKey('c_1'));
    expect(tagOf({ id: 'c_1' })).toBe('c_1');
  });
});

it('the shell hands a far home on to the quit question', () => {
  const router = fs.readFileSync(new URL('../../mac/Sources/Svall/ShellRouter.swift', import.meta.url), 'utf8');
  expect(router).toMatch(/quitFlow\.answered\([^)]*home: home, frozenFor: frozenFor, movingHere: movingHere, callsOff: callsOff\)/);
});

it('the shell admits the machine id the banner upgrades by, or it answers that these are no arguments and nothing runs', () => {
  const host = fs.readFileSync(new URL('../../mac/Sources/Svall/ControllerProcess.swift', import.meta.url), 'utf8');
  const patterns = [...host.matchAll(/let machine(?:Name|Id)Pattern = "(.*)"/g)].map((m) => new RegExp(m[1]!.replaceAll('\\\\', '\\')));
  expect(patterns).toHaveLength(2);
  expect(patterns.some((r) => r.test('bbbbbbbb-0000-4000-8000-000000000000'))).toBe(true);
  expect(patterns.some((r) => r.test('--release'))).toBe(false);
  expect(host).toContain('args.name.allowed(by: machineIdPattern)');
});

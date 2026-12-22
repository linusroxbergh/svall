import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ApiError, type MachineId } from '@svall/protocol';
import { writeDurable } from '../durable.js';
import type { McpServer, Secret } from './mirror-config.js';

/** What the mirror asks consent for: a server by its item key, or a whole file by one of these. */
export const CONFIG_ITEMS = { settings: 'claude:settings', codex: 'codex:config', opencode: 'opencode:config' } as const;

export function itemKey(s: McpServer): string {
  if (s.scope === 'user') return `${s.agent}:mcp:${s.name}`;
  return 'project' in s.scope ? `${s.agent}:mcp:${s.name}@${s.scope.project}` : `claude:plugin:${s.scope.plugin}:mcp:${s.name}`;
}

/** A plugin's settings.json, whose fields the mirror does not know. */
export const pluginKey = (name: string): string => `claude:plugin:${name}`;

/** The unit of consent: one field of one item. */
export const fieldKey = (item: string, field: string): string => `${item}#${field}`;

const Consent = z.record(z.string(), z.array(z.string()));

// undefined for a file that is there but cannot be read
function readKnown(file: string): Record<string, string[]> | undefined {
  try {
    const p = Consent.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
    return p.success ? p.data : undefined;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? {} : undefined;
  }
}

const readAll = (file: string): Record<string, string[]> => readKnown(file) ?? {};

/** The field keys ticked for `machine`; none for a file that is missing or cannot be read. */
export const readConsent = (file: string, machine: MachineId): Set<string> => new Set(readAll(file)[machine] ?? []);

/** The field keys ticked for `machine`, none for a missing file, and undefined for one that is there but cannot be read. */
export const readKnownConsent = (file: string, machine: MachineId): Set<string> | undefined => {
  const all = readKnown(file);
  return all && new Set(all[machine] ?? []);
};

// what a tick is written over: a file that cannot be read may hold unticks a write would lose
function readToWrite(file: string): Record<string, string[]> {
  const all = readKnown(file);
  if (!all) throw new ApiError('invalid', `${file} cannot be read, so nothing was changed; repair it, or remove it to start with no ticks or unticks`);
  return all;
}

function writeAll(file: string, all: Record<string, string[]>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeDurable(file, all, { mode: 0o600 });
}

/** Ticks each of `fields` of `item` for `machine`, or, `on` false, unticks every field of it, or with `exact` those `fields`. */
export function setConsent(file: string, machine: MachineId, item: string, fields: string[], on: boolean, exact = false): void {
  const all = readToWrite(file);
  const keys = (all[machine] ?? []).filter((k) => on || !k.startsWith(`${item}#`) || (exact && !fields.includes(k.slice(item.length + 1))));
  if (on) for (const f of fields) if (!keys.includes(fieldKey(item, f))) keys.push(fieldKey(item, f));
  all[machine] = keys;
  writeAll(file, all);
}

/** The ticks of `item` for `machine` become `fields`, whatever it held. */
export function replaceConsent(file: string, machine: MachineId, item: string, fields: string[]): void {
  const all = readToWrite(file);
  all[machine] = [...(all[machine] ?? []).filter((k) => !k.startsWith(`${item}#`)), ...fields.map((f) => fieldKey(item, f))];
  writeAll(file, all);
}

/**
 * The ticks a fleet's archive carried at `file`, as the machine taking the fleet holds them: a machine's ticks say what it sends, so none
 * stands under its own id, and for the machine the fleet came from those it held, at `held`, as that machine's worker.
 * A `file` that cannot be read stays as it is, ticking nothing.
 */
export function carriedConsent(file: string, held: string, me: MachineId, from: MachineId): void {
  const all = readKnown(file);
  if (!all) return;
  const mine = readAll(held)[from];
  delete all[me];
  delete all[from];
  if (mine) all[from] = mine;
  if (fs.existsSync(file) || mine) writeAll(file, all);
}

/** Drops `machine`'s ticks; false for a file that cannot be read, which stays as it is, ticking nothing. */
export function clearConsent(file: string, machine: MachineId): boolean {
  const all = readKnown(file);
  if (!all) return false;
  delete all[machine];
  writeAll(file, all);
  return true;
}

/** The ones of `fields` ticked for `item`; the item is on when they are all of them. */
export const tickedFields = (consent: ReadonlySet<string>, item: string, fields: string[]): string[] => fields.filter((f) => consent.has(fieldKey(item, f)));

/** A value shown masked: its ends when it is long enough to keep them hidden. */
export const mask = (v: string): string => (v.length >= 16 ? `${v.slice(0, 3)}…${v.slice(-2)}` : '••••');

export const preview = (secrets: Secret[]): string[] => secrets.map((f) => `${f.field} ${mask(f.value)}`);

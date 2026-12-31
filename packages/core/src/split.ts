import { parseEnv, splitLines, toRecord } from './parse.js';
import { compareEnvNames, EnvxError } from './vault.js';

/**
 * Splits one `.env` that keeps other environments as commented-out lines into clean environments:
 *
 *   # local                          local:    DB=localhost    KEY=1
 *   DB=localhost              →      staging:  DB=stg.host     KEY=1
 *   # staging
 *   # DB=stg.host
 *   KEY=1
 *
 * It only proposes. Lines it cannot place are reported as `unsure`, never guessed.
 */

export interface SplitItem {
  /** 1-based line number in the source text; `assign` refers to items by it. */
  line: number;
  key: string;
  value: string;
  /** False for a commented-out line. */
  active: boolean;
  /** Environment it goes to, or null when envx can't tell (or it is dropped). */
  env: string | null;
  /** Why envx did not trust the line's label: its value points somewhere else. */
  conflict?: string;
  /** Where a line without any clue of its own, such as an API key, probably belongs. Applied only if assigned. */
  suggested?: string;
  /** What the suggestion is based on. */
  because?: string;
}

export interface SplitEnv {
  name: string;
  text: string;
  keys: number;
  /** Keys other environments set, but for which the file has no value for this one. */
  missing: string[];
}

export interface SplitPlan {
  /** The environment being split. */
  source: string;
  /** The environment that keeps today's values. */
  current: string;
  envs: SplitEnv[];
  /** Lines that set a key differently per environment, with where each goes. */
  assigned: SplitItem[];
  /** Lines envx could not place; left out unless assigned (one that is in effect stays in `current`). */
  unsure: SplitItem[];
  /** Commented-out variables nothing else refers to; left out unless assigned. */
  leftovers: SplitItem[];
  /** Environments that already exist, so the commented-out values for them are not used. */
  existing: string[];
  /** True when today's values mix several environments, so they are kept apart in `current`. */
  mixed: boolean;
}

/** `{ "<line>": "<env>" }` places a line; an empty string drops it. */
export type SplitAssign = Record<string, string>;

const ALIASES: Record<string, string> = {
  local: 'local', localhost: 'local',
  dev: 'development', develop: 'development', development: 'development',
  staging: 'staging', stage: 'staging', stg: 'staging',
  prod: 'production', production: 'production', prd: 'production',
  preprod: 'preprod', preproduction: 'preprod', nonprod: 'nonprod', nonproduction: 'nonprod',
  test: 'test', testing: 'test',
  qa: 'qa', uat: 'uat', preview: 'preview', sandbox: 'sandbox', demo: 'demo', beta: 'beta',
};

/** `prod` and `production` are the same environment under two names. */
export function canonicalEnv(name: string): string {
  const lower = name.toLowerCase();
  return Object.hasOwn(ALIASES, lower) ? ALIASES[lower] : lower;
}

function only(envs: Set<string>): string | null {
  // "Local development" means one environment, not two.
  if (envs.size === 2 && envs.has('local') && envs.has('development')) return 'local';
  return envs.size === 1 ? [...envs][0] : null;
}

/** Words of a text, with "pre-prod" and "non-prod" as one word: they are anything but production. */
const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/(?<![a-z0-9])(non|pre)[-_. ](?=prod)/g, '$1')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** The environment a comment names, if it is short enough to be a label rather than prose. */
function envInComment(comment: string): string | null {
  const words = wordsOf(comment);
  if (words.length === 1 && words[0] === 'live') return 'production';
  if (words.length > 6) return null;
  return only(new Set(words.filter((w) => Object.hasOwn(ALIASES, w)).map((w) => ALIASES[w])));
}

function envInValue(value: string): string | null {
  const v = value.toLowerCase();
  if (/(^|[^a-z0-9])(localhost|127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal)([^a-z0-9]|$)/.test(v)) return 'local';
  if (/^[a-z]{2}_live_/.test(v)) return 'production';
  // `.dev` is also a top-level domain. "test" and "sandbox" mark a provider's own test mode
  // (sk_test_…, api.sandbox.paypal.com), which several environments share.
  const words = wordsOf(v.replace(/\.dev(?=[/:?#]|$)/g, '')).map((w) => {
    const name = w.replace(/\d+$/, ''); // dev2, stg01
    return Object.hasOwn(ALIASES, name) ? ALIASES[name] : (/^staging|(staging|production)$/.exec(name)?.[0] ?? ''); // stagingapi
  });
  return only(new Set(words.filter((w) => w && w !== 'test' && w !== 'sandbox')));
}

interface Found extends SplitItem {
  /** Lines to emit when this item is used, uncommented. */
  raw: string[];
  hint: string | null;
  /** The file itself names the environment, rather than envx inferring it from the value. */
  labeled: boolean;
  /** Lines written directly under each other, which usually belong together. */
  block: number;
}

/** What to tell the user when a line's label and value name different environments, if they do. */
function conflictOf(label: string | null, value: string): string | undefined {
  const found = envInValue(value);
  // NODE_ENV=production is a mode, normal in any environment, not a sign of where the line belongs.
  if (!label || !found || Object.hasOwn(ALIASES, value.toLowerCase()) || only(new Set([label, found]))) return undefined;
  return `labelled ${label}, but the value looks like ${found}`;
}

const uncomment = (line: string) => line.replace(/^\s*#+\s?/, '');

function scan(text: string): { items: Found[]; headings: Set<number>; lines: string[] } {
  const lines = splitLines(text);
  const activeAt = new Map(parseEnv(text).map((e) => [e.start, e]));
  const activeKeys = new Set([...activeAt.values()].map((e) => e.key));
  const items: Found[] = [];
  const headings = new Set<number>();

  let heading: string | null = null;
  let headingActive: boolean | null = null; // whether the first line under it is commented out
  let owned = new Set<string>(); // keys the current heading already labelled
  let block = 0;
  let inBlock = new Set<string>();
  let blockActive: boolean | null = null;
  const newBlock = () => {
    block++;
    inBlock = new Set();
    blockActive = null;
  };
  const add = (key: string, value: string, active: boolean, start: number, raw: string[]) => {
    // "# staging" over commented-out lines says nothing about the active line that follows them.
    headingActive ??= active;
    if (headingActive !== active) heading = null;
    const inline = /\s#\s*([^'"`]*)$/.exec(raw[raw.length - 1]);
    const label = (inline && envInComment(inline[1])) ?? (owned.has(key) ? null : heading);
    owned.add(key);
    // The same key again, or a switch between commented and active, starts the next environment.
    if (inBlock.has(key) || (blockActive ?? active) !== active) newBlock();
    inBlock.add(key);
    blockActive = active;
    const conflict = conflictOf(label, value);
    items.push({ line: start + 1, key, value, active, env: null, raw, conflict, hint: conflict ? null : (label ?? envInValue(value)), labeled: label !== null, block });
  };

  for (let i = 0; i < lines.length; i++) {
    const entry = activeAt.get(i);
    if (entry) {
      add(entry.key, entry.value, true, i, lines.slice(i, entry.end + 1));
      i = entry.end;
      continue;
    }
    if (!/^\s*#/.test(lines[i])) {
      newBlock();
      continue;
    }

    let end = i;
    while (end + 1 < lines.length && /^\s*#/.test(lines[end + 1])) end++;
    const comment = lines.slice(i, end + 1).map(uncomment);
    const commented = new Map(
      parseEnv(comment.join('\n'))
        // Prose such as "# foo=bar means…" also parses as an assignment.
        .filter((e) => activeKeys.has(e.key) || (/^[A-Z][A-Z0-9_]*$/.test(e.key) && !(/\s/.test(e.value) && !/=\s*['"`]/.test(comment[e.start]))))
        .map((e) => [e.start, e]),
    );
    for (let j = 0; j < comment.length; j++) {
      const c = commented.get(j);
      if (c) {
        add(c.key, c.value, false, i + j, comment.slice(j, c.end + 1));
        j = c.end;
        continue;
      }
      newBlock();
      if (!/[a-z0-9]/i.test(comment[j])) continue; // a rule such as "# -----"
      const named = envInComment(comment[j]);
      if (named) headings.add(i + j);
      // Any other comment that opens a paragraph starts a new section.
      if (named || i + j === 0 || lines[i + j - 1].trim() === '') {
        heading = named;
        headingActive = null;
        owned = new Set();
      }
    }
    i = end;
  }
  // Rules drawn around a heading go with it.
  const isRule = (n: number) => /^\s*#/.test(lines[n] ?? '') && !/[a-z0-9]/i.test(lines[n]);
  for (const h of [...headings]) for (const n of [h - 1, h + 1]) if (isRule(n)) headings.add(n);
  return { items, headings, lines };
}

/**
 * Propose how to split `text`. Returns null when it holds no commented-out variables.
 * `existing` are the project's other environments; those are never overwritten.
 */
export function planSplit(text: string, source: string, existing: string[] = [], assign: SplitAssign = {}): SplitPlan | null {
  const { items, headings, lines } = scan(text);
  if (items.every((i) => i.active)) return null;

  const unknown = Object.keys(assign).filter((l) => !items.some((i) => String(i.line) === l));
  if (unknown.length) throw new EnvxError('INVALID', `No variable starts on line ${unknown.join(', ')}.`);
  const placed = (i: Found) => Object.hasOwn(assign, i.line);

  const byKey = new Map<string, Found[]>();
  for (const i of items) byKey.set(i.key, [...(byKey.get(i.key) ?? []), i]);
  // dotenv uses the last active assignment of a key; earlier ones are just alternatives.
  const currentOf = (key: string) => byKey.get(key)!.filter((i) => i.active).at(-1);

  // "local" and "development" are usually one environment; keep both only if some key tells them apart.
  const both = [...byKey.values()].some((list) => list.some((i) => i.hint === 'local') && list.some((i) => i.hint === 'development'));
  if (!both) {
    const name = items.find((i) => i.labeled && (i.hint === 'local' || i.hint === 'development'))?.hint ?? 'local';
    for (const i of items) if (i.hint === 'local' || i.hint === 'development') i.hint = name;
  }
  for (const i of items) {
    if (!placed(i)) continue;
    i.hint = assign[i.line] || null;
    i.conflict = undefined;
  }

  // One value per key and environment. Today's value goes first, then the user's choices.
  const unsure: Found[] = [];
  let leftovers: Found[] = [];
  const choices = new Map<string, Map<string, Found>>();
  for (const [key, list] of byKey) {
    const current = currentOf(key);
    if (list.length === 1 && current) continue; // one value: shared by every environment
    const byEnv = new Map<string, Found>();
    const order = [...list].sort((a, b) => Number(b === current) - Number(a === current) || Number(placed(b)) - Number(placed(a)));
    for (const i of order) {
      if (i.conflict) unsure.push(i);
      else if (i.hint && !byEnv.has(i.hint)) byEnv.set(i.hint, i);
      else if (i.hint && byEnv.get(i.hint)!.value === i.value) continue;
      else if (i.hint && placed(i)) {
        throw new EnvxError('INVALID', `Line ${i.line} (${key}) can't go to "${i.hint}": line ${byEnv.get(i.hint)!.line} already sets it there.`);
      }
      else if (i === current || (placed(i) && !i.hint) || list.some((o) => o !== i && o.value === i.value && !i.hint)) continue;
      else (list.length > 1 ? unsure : leftovers).push(i);
    }
    choices.set(key, byEnv);
  }

  const activeHints = new Set([...choices.keys()].map((k) => currentOf(k)?.hint).filter((h): h is string => Boolean(h)));
  const mixed = activeHints.size > 1;
  const taken = new Map(existing.map((e) => [canonicalEnv(e), e]));
  const lone = activeHints.size === 1 ? [...activeHints][0] : null;
  const current = lone && source === 'default' && !taken.has(canonicalEnv(lone)) ? lone : source;
  /** Hints that mean the environment holding today's values. */
  const isCurrent = (env: string) => env === current || env === lone || (!mixed && canonicalEnv(env) === canonicalEnv(current));

  // Today's values stay exactly as they are, so a commented-out line can't join them.
  for (const [key, byEnv] of choices) {
    for (const [env, i] of byEnv) {
      if (i === currentOf(key) || !isCurrent(env)) continue;
      if (placed(i)) throw new EnvxError('INVALID', `Line ${i.line} (${key}) can't go to "${env}": that environment keeps today's values. Set it after splitting.`);
      if (mixed) continue;
      byEnv.delete(env);
      (currentOf(key) ? unsure : leftovers).push(i);
    }
  }

  const names = [...new Set([...choices.values()].flatMap((m) => [...m.keys()]))].filter((n) => !isCurrent(n)).sort(compareEnvNames);
  const fresh = names.filter((n) => !taken.has(canonicalEnv(n)));

  // An API key names no environment, but what is around it often does. That is a guess, so it is only offered.
  const suggest = (i: Found): void => {
    const list = byKey.get(i.key)!;
    const near = new Set(items.filter((o) => o.block === i.block && o.hint).map((o) => o.hint!));
    const activeAt = (l: Found[]) => l.findIndex((o) => o.active);
    // Keys with as many lines as this one, whose environments are all known: the same place, the same environment.
    const alike = [...byKey.values()].filter(
      (l) => l.length > 1 && l.length === list.length && activeAt(l) === activeAt(list) && new Set(l.map((o) => o.hint)).size === l.length && l.every((o) => o.hint),
    );
    const order = new Set(alike.map((l) => l[list.indexOf(i)].hint!));
    const found = new Set([...(near.size === 1 ? near : []), ...(order.size === 1 ? order : [])]);
    const [env] = found;
    if (found.size !== 1 || isCurrent(env) || taken.has(canonicalEnv(env)) || choices.get(i.key)?.has(env)) return;
    i.suggested = env;
    i.because = near.size === 1 ? `next to ${env} lines` : `same order as ${alike[0][0].key}`;
  };
  const open = [...unsure, ...leftovers].filter((i) => !i.conflict);
  open.forEach(suggest);
  for (const i of open) {
    // Two values of one key for one environment: no way to tell which.
    const same = open.filter((o) => o.key === i.key && i.suggested && o.suggested === i.suggested);
    if (same.length > 1) for (const o of same) delete o.suggested;
  }
  unsure.push(...leftovers.filter((i) => i.suggested));
  leftovers = leftovers.filter((i) => !i.suggested);

  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const build = (env: string): SplitEnv => {
    const missing: string[] = [];
    const emit = new Map<number, string[]>(); // 0-based line → text placed there
    for (const key of byKey.keys()) {
      const now = currentOf(key);
      const byEnv = choices.get(key);
      // With alternatives in the file, today's value is one of them, not a value for every environment.
      const use = env === current || !byEnv ? now : byEnv.get(env);
      if (use) emit.set((now ?? use).line - 1, use.raw);
      else if (now) missing.push(key);
    }
    const skip = new Set(items.flatMap((i) => i.raw.map((_, n) => i.line - 1 + n)));
    const out: string[] = [];
    for (let n = 0; n < lines.length; n++) {
      const placedHere = emit.get(n);
      if (placedHere) out.push(...placedHere);
      else if (skip.has(n) || headings.has(n)) continue;
      else if (lines[n].trim() !== '') out.push(lines[n]);
      else if (out.length && out[out.length - 1] !== '') out.push('');
    }
    while (out[out.length - 1] === '') out.pop();
    const body = out.length ? out.join(eol) + eol : '';
    return { name: env, text: body, keys: Object.keys(toRecord(body)).length, missing };
  };

  const item = ({ line, key, value, active, conflict, suggested, because }: Found, env: string | null): SplitItem => ({
    line, key, value, active, env,
    ...(conflict ? { conflict } : {}),
    ...(suggested ? { suggested, because } : {}),
  });
  const byLine = (a: SplitItem, b: SplitItem) => a.line - b.line;
  return {
    source,
    current,
    envs: [current, ...fresh].map(build),
    assigned: [...choices.values()]
      .flatMap((m) => [...m].map(([env, i]) => item(i, isCurrent(env) ? current : env)))
      .sort(byLine),
    unsure: unsure.map((i) => item(i, null)).sort(byLine),
    leftovers: leftovers.map((i) => item(i, null)).sort(byLine),
    existing: names.filter((n) => taken.has(canonicalEnv(n))).map((n) => taken.get(canonicalEnv(n))!),
    mixed,
  };
}

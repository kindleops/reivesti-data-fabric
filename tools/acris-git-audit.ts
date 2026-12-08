/**
 * Repository leak audit for the ACRIS restricted plane (DF-0R).
 *
 *   node tools/acris-git-audit.ts <varRoot> <repoRoot> [every=97] [baseRef=origin/main]
 *
 * Samples every Nth restricted party row's name and address values of 12+
 * characters and searches every file tracked at HEAD for them,
 * case-insensitively and whitespace-normalized. Reports counts only. A match is
 * classified as: already in the file at `baseRef`; a PUBLIC ENTITY — the
 * sampled value is exactly one of the public agency or place names below
 * (a city agency recorded as a party, a borough written as an address line);
 * or unclassified. Unclassified introduced matches must be zero. No sampled
 * value is printed: matches are reported by file path and field kind alone.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInstrumentStore } from '../src/runtime/instrument-store.ts';
import { NYC_ACRIS_SOURCE_ID } from '../src/registry/sources.ts';

const [varRoot, repoRoot, everyArg, baseArg] = process.argv.slice(2);
if (!varRoot || !repoRoot) { process.stderr.write('usage: node tools/acris-git-audit.ts <varRoot> <repoRoot> [every] [baseRef]\n'); process.exit(2); }
const every = Number(everyArg ?? 97);
const baseRef = baseArg ?? 'origin/main';
const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();
/**
 * Public agencies and places that are also recorded as ACRIS party values.
 * Exact (normalized) equality only: a value that merely contains one is not
 * classified. Reviewed; never a person.
 */
const PUBLIC_ENTITIES: ReadonlySet<string> = new Set([
  'department of finance', 'nyc department of finance', 'new york city department of finance',
  'new york city', 'new york state', 'staten island',
]);

// 1. Sample.
const store = createInstrumentStore(varRoot, NYC_ACRIS_SOURCE_ID);
const sampled = new Map<string, Set<string>>(); // value → field kinds
let partyRows = 0;
for (const scope of await store.scopes()) {
  for await (const line of store.readRestricted(scope, 'parties')) {
    partyRows += 1;
    if (partyRows % every !== 0) continue;
    const p = JSON.parse(line) as Record<string, unknown>;
    for (const field of ['name', 'address1', 'address2']) {
      const v = p[field];
      if (typeof v !== 'string') continue;
      const n = norm(v);
      if (n.length < 12) continue;
      let kinds = sampled.get(n);
      if (kinds === undefined) { kinds = new Set(); sampled.set(n, kinds); }
      kinds.add(field);
    }
  }
}

// 2. Index by first word so each file is scanned once.
const byFirstWord = new Map<string, string[]>();
for (const s of sampled.keys()) {
  const w = s.split(' ')[0] as string;
  let list = byFirstWord.get(w);
  if (list === undefined) { list = []; byFirstWord.set(w, list); }
  list.push(s);
}
const git = (...args: string[]): string => execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] });
const files = git('ls-files', '-z').split('\0').filter((f) => f !== '');
const matchesIn = (text: string): Set<string> => {
  const t = norm(text);
  const found = new Set<string>();
  const re = /[^ ]+/g;
  for (let m = re.exec(t); m !== null; m = re.exec(t)) {
    const list = byFirstWord.get(m[0]);
    if (list === undefined) continue;
    for (const s of list) if (t.startsWith(s, m.index)) found.add(s);
  }
  return found;
};

let filesWithMatches = 0;
const distinct = new Set<string>();
const introduced: { file: string; kinds: string[]; publicEntity: boolean }[] = [];
let alreadyInBase = 0;
for (const f of files) {
  let text: string;
  try { text = readFileSync(join(repoRoot, f), 'utf8'); } catch { continue; }
  const found = matchesIn(text);
  if (found.size === 0) continue;
  filesWithMatches += 1;
  let baseText = '';
  try { baseText = git('show', `${baseRef}:${f}`); } catch { baseText = ''; }
  const baseFound = baseText === '' ? new Set<string>() : matchesIn(baseText);
  for (const s of found) {
    distinct.add(s);
    if (baseFound.has(s)) alreadyInBase += 1;
    else introduced.push({ file: f, kinds: [...(sampled.get(s) ?? [])].sort(), publicEntity: PUBLIC_ENTITIES.has(s) });
  }
}

process.stdout.write(`${JSON.stringify({
  sample: `every ${every}th restricted ACRIS party row: name, address1, address2 values of 12+ characters, matched case-insensitively (whitespace-normalized) against every file tracked at HEAD`,
  partyRowsScanned: partyRows,
  sampledStrings: sampled.size,
  trackedFiles: files.length,
  filesContainingSampledStrings: filesWithMatches,
  distinctMatchedStrings: distinct.size,
  matchesAlreadyInBase: alreadyInBase,
  matchesIntroducedByBranch: introduced.length,
  introducedPublicEntityMatches: introduced.filter((x) => x.publicEntity).length,
  introducedUnclassifiedMatches: introduced.filter((x) => !x.publicEntity).length,
  publicEntities: [...PUBLIC_ENTITIES].sort(),
  introducedBy: introduced,
}, null, 1)}\n`);

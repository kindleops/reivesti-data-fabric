/**
 * Repository leak audit for the ACRIS restricted plane (DF-0R).
 *
 *   node tools/acris-git-audit.ts <varRoot> <repoRoot> [every=97] [baseRef=origin/main]
 *
 * Samples every Nth restricted party row's name and address values of 12+
 * characters and searches every file committed at HEAD for them: the blobs of
 * the pinned commit, read from git, never the working tree. Matching is on
 * normalized text — lowercased, every run of characters other than letters and
 * digits made one space — so a value is found inside quotes, JSON, CSV or
 * markup as well as in prose, on whole-word boundaries. Reports counts only. A match is
 * classified as: already in the file at `baseRef`; a PUBLIC ENTITY — the
 * sampled value is exactly one of the public agency or place names below
 * (a city agency recorded as a party, a borough written as an address line);
 * PUBLISHER VOCABULARY — the value occurs verbatim in the publisher's public
 * control-code list committed at the same commit (a party recorded under a
 * role or document label); or unclassified. Unclassified introduced matches must be zero. No sampled
 * value is printed: matches are reported by file path and field kind alone.
 */
import { execFileSync } from 'node:child_process';
import { createInstrumentStore } from '../src/runtime/instrument-store.ts';
import { NYC_ACRIS_SOURCE_ID } from '../src/registry/sources.ts';

const [varRoot, repoRoot, everyArg, baseArg] = process.argv.slice(2);
if (!varRoot || !repoRoot) { process.stderr.write('usage: node tools/acris-git-audit.ts <varRoot> <repoRoot> [every] [baseRef]\n'); process.exit(2); }
const every = Number(everyArg ?? 97);
if (!Number.isSafeInteger(every) || every < 1) { process.stderr.write(`every must be a positive integer (got ${JSON.stringify(everyArg)})\n`); process.exit(2); }
const baseRef = baseArg ?? 'origin/main';
/**
 * Lowercase; a quote, comma, bracket, brace, pipe, colon, equals sign or line
 * break becomes a hard boundary token (B); every other run of non-alphanumerics
 * one space. A value is therefore found inside JSON, CSV or markup (its quotes
 * bound it) and in prose, but never stitched together across two separate
 * strings, as adjacent list entries would be once their separators vanished.
 * The same normalization applies to sampled values, so a value holding a comma
 * still matches the same text.
 */
const B = '\u0001';
/** Drops leading and trailing boundary tokens with a linear scan (an anchored regex backtracks quadratically over a long run of them). */
function trimBoundaryTokens(words: string[]): string[] {
  let a = 0;
  let b = words.length;
  while (a < b && words[a] === B) a++;
  while (b > a && words[b - 1] === B) b--;
  return words.slice(a, b);
}
const norm = (s: string): string => trimBoundaryTokens(s.toLowerCase()
  .replace(/["'`,;|()[\]{}<>:=\r\n\t]+/g, ` ${B} `)
  .replace(/[^a-z0-9\u0001]+/g, ' ')
  .replace(/ +/g, ' ')
  .trim()
  .split(' ')).join(' ');
/** Letters, digits and single spaces only: the length a value is judged by, and the form public entities are compared in. */
const plain = (n: string): string => n.split(' ').filter((w) => w !== B).join(' ');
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
      if (plain(n).length < 12) continue;
      let kinds = sampled.get(n);
      if (kinds === undefined) { kinds = new Set(); sampled.set(n, kinds); }
      kinds.add(field);
    }
  }
}

// An audit that read nothing is not a clean audit.
if (partyRows === 0 || sampled.size === 0) {
  process.stderr.write(`incomplete audit: ${partyRows} restricted party rows read and ${sampled.size} values sampled under ${varRoot}\n`);
  process.exit(1);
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
const commit = git('rev-parse', 'HEAD').trim();
const baseCommit = (() => { try { return git('rev-parse', baseRef).trim(); } catch { return null; } })();
// The committed blobs of HEAD, not the working tree: an uncommitted edit can
// neither hide a committed value nor add one.
const blobs = git('ls-tree', '-r', '-z', commit).split('\0').filter((e) => e !== '').map((e) => {
  const tab = e.indexOf('\t');
  const [, type, sha] = e.slice(0, tab).split(' ');
  return { type: type as string, sha: sha as string, path: e.slice(tab + 1) };
}).filter((b) => b.type === 'blob');
const matchesIn = (text: string): Set<string> => {
  const t = norm(text);
  const found = new Set<string>();
  const re = /[^ ]+/g;
  for (let m = re.exec(t); m !== null; m = re.exec(t)) {
    const list = byFirstWord.get(m[0]);
    if (list === undefined) continue;
    for (const s of list) {
      const end = m.index + s.length;
      if (t.startsWith(s, m.index) && (end === t.length || t.charCodeAt(end) === 32)) found.add(s);
    }
  }
  return found;
};

// Publisher vocabulary: the publisher's own public code list (document types,
// party labels) as committed. A sampled value found verbatim there is a term
// of the publisher's (a party recorded under a role label), not a person.
const vocabulary = (() => {
  try { return ` ${norm(git('show', `${commit}:reference/nyc-acris/control-codes.json`))} `; } catch { return ''; }
})();
const isVocabulary = (s: string): boolean => vocabulary.includes(` ${s} `);

let filesWithMatches = 0;
const distinct = new Set<string>();
const introduced: { file: string; kinds: string[]; publicEntity: boolean; publisherVocabulary: boolean }[] = [];
let alreadyInBase = 0;
for (const { sha, path: f } of blobs) {
  const text = git('cat-file', 'blob', sha);
  const found = matchesIn(text);
  if (found.size === 0) continue;
  filesWithMatches += 1;
  let baseText = '';
  try { baseText = git('show', `${baseRef}:${f}`); } catch { baseText = ''; }
  const baseFound = baseText === '' ? new Set<string>() : matchesIn(baseText);
  for (const s of found) {
    distinct.add(s);
    if (baseFound.has(s)) alreadyInBase += 1;
    else introduced.push({ file: f, kinds: [...(sampled.get(s) ?? [])].sort(), publicEntity: PUBLIC_ENTITIES.has(plain(s)), publisherVocabulary: isVocabulary(s) });
  }
}

process.stdout.write(`${JSON.stringify({
  sample: `every ${every}th restricted ACRIS party row: name, address1, address2 values of 12+ letters/digits/spaces after normalization (lowercase; quotes, commas, brackets, pipes, colons and line breaks are hard boundaries; other non-alphanumeric runs one space), matched on whole words against every blob committed at HEAD`,
  commit,
  baseRef,
  baseCommit,
  partyRowsScanned: partyRows,
  sampledStrings: sampled.size,
  trackedFiles: blobs.length,
  filesContainingSampledStrings: filesWithMatches,
  distinctMatchedStrings: distinct.size,
  matchesAlreadyInBase: alreadyInBase,
  matchesIntroducedByBranch: introduced.length,
  introducedPublicEntityMatches: introduced.filter((x) => x.publicEntity).length,
  introducedPublisherVocabularyMatches: introduced.filter((x) => !x.publicEntity && x.publisherVocabulary).length,
  introducedUnclassifiedMatches: introduced.filter((x) => !x.publicEntity && !x.publisherVocabulary).length,
  publicEntities: [...PUBLIC_ENTITIES].sort(),
  introducedBy: introduced,
}, null, 1)}\n`);

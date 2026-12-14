// Feature maturity inventory (#5991): one row per page flag file, built from static source facts,
// the authoritative lifecycle check, discovered tests, and an optional evidence file. Advisory only:
// nothing here fails `pnpm check`; the hard rules stay in `../flag-lifecycle.ts`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { checkFlagLifecycle, LEGACY_UNSTAGED_FLAGS } from '../flag-lifecycle.ts';
import {
  fileBase,
  type GroupPolicy,
  type ParsedFlagFile,
  readFlagFiles,
  readGroupPolicy,
  readRenderOnlyDefaults,
  readRenderPassFlags,
} from './parse.ts';

/**
 * How much is known about one fact. `measured` is backed by a source (a test, a benchmark, a
 * PR); `declared` is what the flag file says; `unknown` means nobody has recorded it yet; `n/a`
 * is an explicit statement that it does not apply, with a reason; `overdue` is a review date in
 * the past relative to the report's reference date.
 */
type FactState = 'measured' | 'declared' | 'unknown' | 'n/a' | 'overdue';

export interface Fact {
  readonly state: FactState;
  readonly value?: string;
  readonly source?: string;
}

/** Evidence the code cannot show, supplied by hand in `evidence.json`. */
interface EvidenceEntry {
  readonly value?: string;
  readonly source?: string;
  /** Reason the fact does not apply (makes the fact `n/a`). */
  readonly na?: string;
}

interface FlagEvidence {
  readonly devices?: EvidenceEntry;
  readonly budgets?: EvidenceEntry;
  readonly persistence?: EvidenceEntry;
  readonly graduation?: EvidenceEntry;
  /** An intentional, reviewed exception to an advisory rule, with the reason. */
  readonly exception?: string;
}

export interface EvidenceFile {
  readonly flags: Readonly<Record<string, FlagEvidence>>;
}

export type TierState = 'on' | 'off' | 'lazy';

interface TierDefaults {
  /** High start (the default page). */
  readonly high: TierState;
  /** A low-quality start (`lowStart`). */
  readonly lowStart: TierState;
  /** `?flags=no-render-hifi`. */
  readonly noHifi: TierState;
  /** How the default is declared: `defaults` group, `defaultEnabled`, or opt-in. */
  readonly via: string;
}

export interface MaturityRow {
  readonly name: string;
  readonly file: string;
  readonly task?: string;
  readonly turnsOn?: string;
  readonly stage: Fact;
  readonly legacyUnstaged: boolean;
  readonly ownerIssue: Fact;
  readonly reviewBy: Fact;
  readonly defaults: TierDefaults;
  readonly defaultOn: boolean;
  readonly dependencies: Fact;
  readonly implies: readonly string[];
  readonly devices: Fact;
  readonly budgets: Fact;
  readonly persistence: Fact;
  readonly integrationTests: Fact;
  readonly graduation: Fact;
  readonly exception?: string;
  readonly lifecycleErrors: readonly string[];
}

interface InventoryTotals {
  /** `apps/web/src/flags/*.ts` files the runtime glob loads (tests excluded). */
  readonly flagFiles: number;
  readonly rows: number;
  readonly staged: number;
  readonly legacyUnstaged: number;
  readonly legacyListSize: number;
  readonly defaultOn: number;
  /** Render pass flags with no page file: not rows, listed so the totals reconcile. */
  readonly renderPassOnly: number;
  /** Of those, default-on through `RENDER_ONLY_DEFAULTS` / `SCENERY_DEFAULT_FLAGS`. */
  readonly renderOnlyDefaults: number;
  /** `pass.ts` files exporting `flag` whose name could not be read statically. */
  readonly unresolvedRenderPasses: number;
}

export interface Inventory {
  readonly referenceDate: string;
  readonly rows: readonly MaturityRow[];
  readonly totals: InventoryTotals;
  /** Names registered anywhere (page files, render passes, render-only defaults). */
  readonly knownNames: ReadonlySet<string>;
  /** Evidence keys naming no registered flag. */
  readonly orphanEvidence: readonly string[];
  readonly lifecycleErrors: readonly string[];
}

interface InventoryOptions {
  /** `YYYY-MM-DD`; review dates before it are overdue. */
  readonly referenceDate: string;
  readonly evidence?: EvidenceFile;
  /** Override the legacy list (tests). Defaults to the authoritative `LEGACY_UNSTAGED_FLAGS`. */
  readonly legacyFiles?: ReadonlySet<string>;
}

/** Test files that mention more distinct flags than this are registry-style, not integration tests. */
const REGISTRY_TEST_THRESHOLD = 25;
const TEST_DIRS = ['apps/web/src', 'apps/web/dev'];

function listTests(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'fixtures') continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.test\.ts$/.test(e.name)) out.push(p);
    }
  };
  for (const d of TEST_DIRS) walk(join(root, d));
  return out.sort();
}

/** Flag-shaped tokens a test mentions: quoted names and every entry of a `?flags=` list. */
function mentionedTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/['"`]([a-z0-9][a-z0-9-]*)['"`]/g)) if (m[1]) out.add(m[1]);
  for (const m of text.matchAll(/flags=([a-z0-9,-]+)/g)) {
    for (const part of (m[1] ?? '').split(',')) if (part) out.add(part);
  }
  return out;
}

/** Maps flag name to repo-relative test files that exercise it, skipping registry-style tests. */
function discoverTests(root: string, names: readonly string[]): Map<string, string[]> {
  const nameSet = new Set(names);
  const byName = new Map<string, string[]>();
  for (const file of listTests(root)) {
    const tokens = mentionedTokens(readFileSync(file, 'utf8'));
    const hit = [...tokens].filter((t) => nameSet.has(t)).sort();
    if (hit.length === 0 || hit.length > REGISTRY_TEST_THRESHOLD) continue;
    const rel = relative(root, file).split(sep).join('/');
    for (const n of hit) byName.set(n, [...(byName.get(n) ?? []), rel]);
  }
  return byName;
}

function tierDefaults(
  flag: ParsedFlagFile,
  policy: ReadonlyMap<string, GroupPolicy>,
): TierDefaults {
  if (flag.defaults) {
    const p = policy.get(flag.defaults.group);
    if (!p)
      return {
        high: 'on',
        lowStart: 'on',
        noHifi: 'on',
        via: `defaults.group '${flag.defaults.group}' (no policy)`,
      };
    const on: TierState = p.inSkeletonDefaults ? 'on' : 'lazy';
    return {
      high: on,
      lowStart: p.dropOnLowStart ? 'off' : on,
      noHifi: p.dropWhenHifiDisabled ? 'off' : on,
      via: `defaults.group '${flag.defaults.group}'${p.umbrella ? ' (umbrella opt-out)' : ''}`,
    };
  }
  if (flag.defaultEnabled)
    return { high: 'on', lowStart: 'on', noHifi: 'on', via: 'defaultEnabled' };
  return { high: 'off', lowStart: 'off', noHifi: 'off', via: 'opt-in' };
}

function evidenceFact(entry: EvidenceEntry | undefined): Fact {
  if (!entry) return { state: 'unknown' };
  if (entry.na) return { state: 'n/a', value: entry.na, source: entry.source };
  if (entry.value) return { state: 'measured', value: entry.value, source: entry.source };
  return { state: 'unknown' };
}

const STAGES = new Set(['experimental', 'opt-in', 'core', 'deprecated']);

/** Builds the inventory for the repository at `root`. Pure for a fixed tree, date and evidence. */
export function buildInventory(root: string, opts: InventoryOptions): Inventory {
  const legacy = opts.legacyFiles ?? LEGACY_UNSTAGED_FLAGS;
  const flags = readFlagFiles(root);
  const policy = readGroupPolicy(root);
  const passFlags = readRenderPassFlags(root);
  const renderOnly = readRenderOnlyDefaults(root);
  const lifecycleErrors = checkFlagLifecycle(root, { legacyFiles: legacy });
  const evidence = opts.evidence?.flags ?? {};

  const pageNames = flags.map((f) => f.name ?? fileBase(f.file).replace(/\.ts$/, ''));
  const knownNames = new Set<string>([...pageNames, ...passFlags.keys(), ...renderOnly]);
  const tests = discoverTests(root, pageNames);

  const rows: MaturityRow[] = flags.map((flag, i) => {
    const name = pageNames[i] as string;
    const base = fileBase(flag.file);
    const ev = evidence[name] ?? {};
    const stageValid = flag.stage !== undefined && STAGES.has(flag.stage);
    const needsOwner = flag.stage === 'experimental' || flag.stage === 'deprecated';
    const defaults = tierDefaults(flag, policy);
    const found = tests.get(name) ?? [];
    const own = lifecycleErrors.filter(
      (e) => e.includes(`${flag.file} `) || e.includes(`${flag.file}:`),
    );

    let reviewBy: Fact;
    if (flag.reviewBy) {
      reviewBy = {
        state: flag.reviewBy < opts.referenceDate ? 'overdue' : 'declared',
        value: flag.reviewBy,
        source: flag.file,
      };
    } else {
      reviewBy = needsOwner
        ? { state: 'unknown' }
        : { state: 'n/a', value: 'not required for this stage' };
    }

    return {
      name,
      file: flag.file,
      task: flag.task,
      turnsOn: flag.turnsOn,
      stage: stageValid
        ? { state: 'declared', value: flag.stage, source: flag.file }
        : flag.stage !== undefined
          ? { state: 'unknown', value: `invalid: ${flag.stage}` }
          : { state: 'unknown', value: legacy.has(base) ? 'legacy, unstaged' : 'missing' },
      legacyUnstaged: flag.stage === undefined && legacy.has(base),
      ownerIssue: flag.ownerIssue
        ? { state: 'declared', value: `#${flag.ownerIssue}`, source: flag.file }
        : flag.ownerIssueRaw
          ? { state: 'unknown', value: `invalid: ${flag.ownerIssueRaw}` }
          : needsOwner
            ? { state: 'unknown' }
            : { state: 'n/a', value: 'not required for this stage' },
      reviewBy,
      defaults,
      defaultOn: defaults.high !== 'off',
      dependencies:
        flag.implies.length > 0
          ? {
              state: 'declared',
              value: flag.implies.join(', '),
              source: `${flag.file} (hub.implies)`,
            }
          : { state: 'declared', value: 'none declared', source: flag.file },
      implies: flag.implies,
      devices: evidenceFact(ev.devices),
      budgets: evidenceFact(ev.budgets),
      persistence: evidenceFact(ev.persistence),
      integrationTests:
        found.length > 0
          ? {
              state: 'measured',
              value: `${found.length} test file(s)`,
              source: found.slice(0, 3).join(', '),
            }
          : { state: 'unknown' },
      graduation: evidenceFact(ev.graduation),
      exception: ev.exception,
      lifecycleErrors: own,
    };
  });

  const pageSet = new Set(pageNames);
  const passOnly = [...passFlags.keys()].filter((n) => !pageSet.has(n));
  const passFiles = existsSync(join(root, 'packages/render/src'))
    ? readdirSync(join(root, 'packages/render/src'), { withFileTypes: true }).filter((e) => {
        const p = join(root, 'packages/render/src', e.name, 'pass.ts');
        return (
          e.isDirectory() &&
          existsSync(p) &&
          /export\s+const\s+flag\s*=/.test(readFileSync(p, 'utf8'))
        );
      }).length
    : 0;

  return {
    referenceDate: opts.referenceDate,
    rows,
    totals: {
      flagFiles: flags.length,
      rows: rows.length,
      staged: rows.filter((r) => r.stage.state === 'declared').length,
      legacyUnstaged: rows.filter((r) => r.legacyUnstaged).length,
      legacyListSize: legacy.size,
      defaultOn: rows.filter((r) => r.defaultOn).length,
      renderPassOnly: passOnly.length,
      renderOnlyDefaults: renderOnly.filter((n) => !pageSet.has(n)).length,
      unresolvedRenderPasses: Math.max(0, passFiles - passFlags.size),
    },
    knownNames,
    orphanEvidence: Object.keys(evidence)
      .filter((k) => !knownNames.has(k))
      .sort(),
    lifecycleErrors,
  };
}

/** Reads and validates an evidence file; returns an empty set when the file is absent. */
export function readEvidence(path: string): EvidenceFile {
  if (!existsSync(path)) return { flags: {} };
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  const flags =
    (raw && typeof raw === 'object' ? (raw as { flags?: unknown }).flags : undefined) ?? {};
  if (typeof flags !== 'object' || flags === null || Array.isArray(flags)) {
    throw new Error(`${path}: "flags" must be an object keyed by flag name`);
  }
  return { flags: flags as Record<string, FlagEvidence> };
}

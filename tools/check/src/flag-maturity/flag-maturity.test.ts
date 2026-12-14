// Feature maturity report (#5991): fixture repos for every advisory rule, plus the live tree.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LEGACY_UNSTAGED_FLAGS } from '../flag-lifecycle.ts';
import { type AttentionItem, needsAttention } from './attention.ts';
import { buildInventory, type EvidenceFile, readEvidence } from './inventory.ts';
import { parseFlagSource } from './parse.ts';
import { buildReport, renderJson, renderMarkdown } from './report.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
const DATE = '2026-12-14';

const POLICY = `
export const DEFAULT_GROUP_POLICY = {
  core: { dropOnLowStart: false, dropWhenHifiDisabled: false, inSkeletonDefaults: true },
  'living-ring': { umbrella: 'x', dropOnLowStart: true, dropWhenHifiDisabled: true, inSkeletonDefaults: true },
  'bare-root-lazy': { dropOnLowStart: false, dropWhenHifiDisabled: false, inSkeletonDefaults: false },
};
export const RENDER_ONLY_DEFAULTS = [{ name: 'render-sky', group: 'core', order: 0 }];
`;

function flagFile(fields: string): string {
  return `import type { FeatureFlag } from '../skeleton/flags.ts';\nconst flag: FeatureFlag = {\n${fields}\n};\nexport default flag;\n`;
}

const roots: string[] = [];
function makeRepo(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'flag-maturity-'));
  roots.push(root);
  const all = { 'apps/web/src/skeleton/default-flags.ts': POLICY, ...files };
  for (const [rel, content] of Object.entries(all)) {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, 'utf8');
  }
  return root;
}

afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function attentionFor(root: string, evidence?: EvidenceFile, legacy = new Set<string>()) {
  const inv = buildInventory(root, { referenceDate: DATE, evidence, legacyFiles: legacy });
  return { inv, items: needsAttention(inv) };
}

function reasons(items: readonly AttentionItem[], flag: string): string[] {
  return items.filter((i) => i.flag === flag).map((i) => i.reason);
}

describe('flag-maturity report (#5991)', () => {
  it('reports a fully evidenced core feature with no attention items', () => {
    const root = makeRepo({
      'apps/web/src/flags/good.ts': flagFile(
        `name: 'good', task: 't', turnsOn: 'x', stage: 'core', defaults: { group: 'core', order: 1 }`,
      ),
      'apps/web/src/good/good.test.ts': `it('boots', () => { start('?flags=good'); });`,
    });
    const evidence: EvidenceFile = {
      flags: {
        good: {
          devices: { value: 'all tiers', source: 'bench' },
          budgets: { value: '< 0.1 ms', source: 'PR #1' },
          persistence: { na: 'stores nothing' },
          graduation: { value: 'core', source: 'review' },
        },
      },
    };
    const { inv, items } = attentionFor(root, evidence);
    const row = inv.rows.find((r) => r.name === 'good');
    expect(row?.stage).toMatchObject({ state: 'declared', value: 'core' });
    expect(row?.defaults).toMatchObject({ high: 'on', lowStart: 'on', noHifi: 'on' });
    expect(row?.budgets.state).toBe('measured');
    expect(row?.persistence.state).toBe('n/a');
    expect(row?.integrationTests).toMatchObject({
      state: 'measured',
      source: 'apps/web/src/good/good.test.ts',
    });
    expect(items).toEqual([]);
  });

  it('derives defaults by tier from DEFAULT_GROUP_POLICY, defaultEnabled, and opt-in', () => {
    const root = makeRepo({
      'apps/web/src/flags/lr.ts': flagFile(
        `name: 'lr', task: 't', turnsOn: 'x', stage: 'core', defaults: { group: 'living-ring', order: 2 }`,
      ),
      'apps/web/src/flags/lazy.ts': flagFile(
        `name: 'lazy', task: 't', turnsOn: 'x', stage: 'core', defaults: { group: 'bare-root-lazy', order: 3 }`,
      ),
      'apps/web/src/flags/enabled.ts': flagFile(
        `name: 'enabled', task: 't', turnsOn: 'x', stage: 'core', defaultEnabled: true`,
      ),
      'apps/web/src/flags/optin.ts': flagFile(
        `name: 'optin', task: 't', turnsOn: 'x', stage: 'opt-in'`,
      ),
    });
    const { inv } = attentionFor(root);
    const d = (n: string) => inv.rows.find((r) => r.name === n)?.defaults;
    expect(d('lr')).toMatchObject({ high: 'on', lowStart: 'off', noHifi: 'off' });
    expect(d('lr')?.via).toContain('umbrella');
    expect(d('lazy')).toMatchObject({ high: 'lazy', lowStart: 'lazy', noHifi: 'lazy' });
    expect(d('enabled')).toMatchObject({ high: 'on', via: 'defaultEnabled' });
    expect(d('optin')).toMatchObject({ high: 'off', via: 'opt-in' });
    expect(inv.rows.find((r) => r.name === 'optin')?.defaultOn).toBe(false);
  });

  it('flags unknown and cyclic dependencies, and default-on flags that imply opt-in ones', () => {
    const hub = (implies: string) => `hub: { label: 'L', milestone: 'm', implies: [${implies}] }`;
    const root = makeRepo({
      'apps/web/src/flags/a.ts': flagFile(
        `name: 'a', task: 't', turnsOn: 'x', stage: 'opt-in', ${hub("'b'")}`,
      ),
      'apps/web/src/flags/b.ts': flagFile(
        `name: 'b', task: 't', turnsOn: 'x', stage: 'opt-in', ${hub("'a'")}`,
      ),
      'apps/web/src/flags/c.ts': flagFile(
        `name: 'c', task: 't', turnsOn: 'x', stage: 'opt-in', ${hub("'ghost', 'render-sky'")}`,
      ),
      'apps/web/src/flags/d.ts': flagFile(
        `name: 'd', task: 't', turnsOn: 'x', stage: 'core', defaultEnabled: true, ${hub("'c'")}`,
      ),
    });
    const { items } = attentionFor(root);
    const cycles = items.filter((i) => i.reason === 'dependency-cycle');
    expect(cycles).toHaveLength(1);
    expect(cycles[0]?.detail).toMatch(/a -> b -> a|b -> a -> b/);
    expect(reasons(items, 'c')).toEqual(['unknown-dependency']); // render-sky is a known render-only default
    expect(items.find((i) => i.reason === 'unknown-dependency')?.detail).toContain("'ghost'");
    expect(reasons(items, 'd')).toContain('default-implies-opt-in');
  });

  it('marks overdue reviews relative to the reference date and missing reviews on experiments', () => {
    const root = makeRepo({
      'apps/web/src/flags/old.ts': flagFile(
        `name: 'old', task: 't', turnsOn: 'x', stage: 'experimental', ownerIssue: 42, reviewBy: '2026-01-31'`,
      ),
      'apps/web/src/flags/norev.ts': flagFile(
        `name: 'norev', task: 't', turnsOn: 'x', stage: 'experimental', ownerIssue: 43`,
      ),
      'apps/web/src/flags/future.ts': flagFile(
        `name: 'future', task: 't', turnsOn: 'x', stage: 'experimental', ownerIssue: 44, reviewBy: '2027-06-30'`,
      ),
    });
    const { inv, items } = attentionFor(root);
    expect(inv.rows.find((r) => r.name === 'old')?.reviewBy).toMatchObject({
      state: 'overdue',
      value: '2026-01-31',
    });
    expect(reasons(items, 'old')).toEqual(['review-overdue']);
    expect(reasons(items, 'norev')).toEqual(['experiment-without-review']);
    expect(reasons(items, 'future')).toEqual([]);

    // Same tree, earlier reference date: nothing is overdue. The date is the only clock input.
    const earlier = buildInventory(root, { referenceDate: '2026-01-01', legacyFiles: new Set() });
    expect(earlier.rows.find((r) => r.name === 'old')?.reviewBy.state).toBe('declared');
  });

  it('surfaces bad references and missing metadata through the authoritative lifecycle check', () => {
    const root = makeRepo({
      'apps/web/src/flags/badowner.ts': flagFile(
        `name: 'badowner', task: 't', turnsOn: 'x', stage: 'experimental', ownerIssue: 'abc'`,
      ),
      'apps/web/src/flags/nostage.ts': flagFile(`name: 'nostage', task: 't', turnsOn: 'x'`),
      'apps/web/src/flags/legacy.ts': flagFile(`name: 'legacy', task: 't', turnsOn: 'x'`),
    });
    const { inv, items } = attentionFor(
      root,
      { flags: { renamed: { budgets: { value: '1 ms' } } } },
      new Set(['legacy.ts']),
    );
    expect(inv.rows.find((r) => r.name === 'badowner')?.ownerIssue).toMatchObject({
      state: 'unknown',
      value: "invalid: 'abc'",
    });
    expect(reasons(items, 'badowner')).toContain('lifecycle-error');
    expect(items.find((i) => i.flag === 'nostage')?.detail).toContain(
      'must declare lifecycle `stage`',
    );
    // The frozen legacy list exempts its own file and nothing else.
    expect(reasons(items, 'legacy')).toEqual([]);
    expect(inv.rows.find((r) => r.name === 'legacy')).toMatchObject({ legacyUnstaged: true });
    expect(inv.rows.find((r) => r.name === 'nostage')).toMatchObject({ legacyUnstaged: false });
    expect(reasons(items, 'renamed')).toEqual(['orphan-evidence']);
  });

  it('honours an intentional exception and reports deprecated flags still shipped', () => {
    const root = makeRepo({
      'apps/web/src/flags/excused.ts': flagFile(
        `name: 'excused', task: 't', turnsOn: 'x', defaultEnabled: true`,
      ),
      'apps/web/src/flags/plain.ts': flagFile(
        `name: 'plain', task: 't', turnsOn: 'x', defaultEnabled: true`,
      ),
      'apps/web/src/flags/old-way.ts': flagFile(
        `name: 'old-way', task: 't', turnsOn: 'x', stage: 'deprecated', ownerIssue: 7, reviewBy: '2027-01-01'`,
      ),
    });
    const legacy = new Set(['excused.ts', 'plain.ts']);
    const evidence: EvidenceFile = {
      flags: { excused: { exception: 'boot shell; measured with the page itself' } },
    };
    const { items } = attentionFor(root, evidence, legacy);
    expect(reasons(items, 'excused')).toEqual([]);
    expect(reasons(items, 'plain').sort()).toEqual([
      'default-on-no-budget',
      'default-on-no-persistence',
      'default-on-no-tests',
      'default-on-unstaged',
    ]);
    expect(reasons(items, 'old-way')).toEqual(['deprecated-still-shipped']);
  });

  it('ignores registry-style tests that mention every flag when looking for integration tests', () => {
    const names = Array.from({ length: 30 }, (_, i) => `f${i}`);
    const files: Record<string, string> = {
      'apps/web/src/flags-registry.test.ts': names.map((n) => `'${n}'`).join(','),
      'apps/web/src/f0/f0.test.ts': `go('?flags=other,f0')`,
    };
    for (const n of names) {
      files[`apps/web/src/flags/${n}.ts`] = flagFile(
        `name: '${n}', task: 't', turnsOn: 'x', stage: 'opt-in'`,
      );
    }
    const { inv } = attentionFor(makeRepo(files));
    expect(inv.rows.find((r) => r.name === 'f0')?.integrationTests).toMatchObject({
      state: 'measured',
      source: 'apps/web/src/f0/f0.test.ts',
    });
    expect(inv.rows.find((r) => r.name === 'f1')?.integrationTests.state).toBe('unknown');
  });

  it('parses names, nested defaults and hub.implies through constants without importing the module', () => {
    const parsed = parseFlagSource(
      'apps/web/src/flags/x.ts',
      `export const X_FLAG = 'x-flag';\nconst ORDER = 4;\nconst flag: FeatureFlag = {\n  name: X_FLAG,\n  // stage: 'deprecated',\n  stage: 'core' as const,\n  defaults: { group: 'core', order: ORDER },\n  hub: { label: 'X', milestone: 'm', implies: [X_FLAG, 'y'] },\n  turnsOn: 'a, b',\n  apply(app) { const inner = { stage: 'experimental' }; return undefined; },\n};\nexport default flag;\n`,
    );
    expect(parsed).toMatchObject({
      name: 'x-flag',
      stage: 'core',
      defaults: { group: 'core', order: 4 },
      implies: ['x-flag', 'y'],
      turnsOn: 'a, b',
      hasApply: true,
    });
  });

  it('inventories the live repository: totals reconcile, no silent legacy growth, reproducible output', () => {
    const evidence = readEvidence(join(REPO_ROOT, 'tools/check/src/flag-maturity/evidence.json'));
    const inv = buildInventory(REPO_ROOT, { referenceDate: DATE, evidence });
    const items = needsAttention(inv);

    expect(inv.totals.rows).toBe(inv.totals.flagFiles);
    expect(inv.rows.every((r) => r.name && /^[a-z0-9-]+$/.test(r.name))).toBe(true);
    expect(new Set(inv.rows.map((r) => r.name)).size).toBe(inv.rows.length);
    expect(inv.totals.legacyListSize).toBe(LEGACY_UNSTAGED_FLAGS.size);
    for (const r of inv.rows.filter((row) => row.legacyUnstaged)) {
      expect(LEGACY_UNSTAGED_FLAGS.has(r.file.split('/').pop() ?? '')).toBe(true);
    }
    expect(inv.lifecycleErrors).toEqual([]);
    expect(inv.orphanEvidence).toEqual([]);
    expect(items.filter((i) => i.severity === 'error')).toEqual([]);

    const hero = inv.rows.find((r) => r.name === 'hero-landmarks');
    expect(hero?.stage.value).toBe('core');
    expect(hero?.budgets.state).toBe('measured');
    expect(hero?.graduation.state).toBe('measured');
    expect(reasons(items, 'hero-landmarks')).toEqual([]);

    const report = buildReport(inv, items);
    const inv2 = buildInventory(REPO_ROOT, { referenceDate: DATE, evidence });
    const again = buildReport(inv2, needsAttention(inv2));
    expect(renderJson(again)).toBe(renderJson(report));
    expect(JSON.parse(renderJson(report)).rows).toHaveLength(inv.rows.length);
    const md = renderMarkdown(report, { fullInventory: false, attentionPerReason: 2 });
    expect(md).toContain(
      `| Page flag files (\`apps/web/src/flags/*.ts\`, tests excluded) | ${inv.totals.flagFiles} |`,
    );
    expect(md).toContain('## Needs attention');
  });
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkFlagLifecycle,
  type FlagLifecycleCheckOptions,
  LEGACY_UNSTAGED_FLAGS,
} from './flag-lifecycle.ts';
import { readSnapshotText, withRepoSnapshot } from './snapshot.ts';
import { listTs } from './workspace.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

function makeTempFlagsRoot(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'flag-lifecycle-'));
  const dir = join(root, 'apps/web/src/flags');
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const filePath = join(dir, name);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content, 'utf8');
  }
  return root;
}

describe('tools/check flag-lifecycle (#5455)', () => {
  it('passes cleanly on the live repository with warm RepoSnapshot under budget', () => {
    expect(LEGACY_UNSTAGED_FLAGS.size).toBe(173);
    let errors: string[] = [];
    let cpuMs = 0;
    withRepoSnapshot(REPO_ROOT, (snap) => {
      for (const file of listTs(join(REPO_ROOT, 'apps/web/src/flags'))) {
        readSnapshotText(file);
      }
      const cpu0 = process.cpuUsage();
      errors = checkFlagLifecycle(snap.root);
      const cpu = process.cpuUsage(cpu0);
      cpuMs = (cpu.user + cpu.system) / 1000;
    });
    expect(errors).toEqual([]);
    expect(cpuMs).toBeLessThan(100);
  });

  it('checks legacy metadata even after another snapshot check blanks literals', () => {
    const root = makeTempFlagsRoot({
      'legacy.ts': `export default { stage: 'experimental', defaultEnabled: true };`,
      'owner.ts': `export default { ownerIssue: 0 };`,
      'date.ts': `export default { reviewBy: 'bad' };`,
    });
    try {
      withRepoSnapshot(root, (snap) => {
        const legacyFiles = new Set(['legacy.ts', 'owner.ts', 'date.ts']);
        for (const file of legacyFiles) {
          snap.readStrippedCode(join(root, 'apps/web/src/flags', file), (src) =>
            src.replace(/'[^']*'/g, '_'),
          );
        }
        const errors = checkFlagLifecycle(root, { legacyFiles, checkStaleLegacy: true });
        expect(errors).toEqual([
          expect.stringContaining("invalid reviewBy 'bad'"),
          expect.stringContaining('requires a positive integer ownerIssue'),
          expect.stringContaining('must not be default-on'),
          expect.stringContaining('invalid ownerIssue 0'),
        ]);
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('accepts valid experimental, opt-in, core, and deprecated flags and ignores string/nested traps', () => {
    const root = makeTempFlagsRoot({
      'exp-flag.ts': `
        import type { FeatureFlag } from '../skeleton/flags.ts';
        export default {
          name: 'exp-flag',
          task: 't',
          stage: 'experimental',
          ownerIssue: 5455,
          reviewBy: '2026-12-31',
          hub: { label: 'Exp', milestone: 'm4', description: "stage: 'bogus'" },
          turnsOn: 'test',
          apply() {
            const inner = { defaultEnabled: true, stage: 'deprecated' };
            void inner;
            return undefined;
          },
        } satisfies FeatureFlag;
      `,
      'opt-flag.ts': `
        const flag = {
          name: 'opt-flag',
          task: 't',
          stage: 'opt-in' as const,
          turnsOn: 'opt',
        };
        export default flag;
      `,
      'core-flag.ts': `
        export default {
          name: 'core-flag',
          task: 't',
          stage: 'core',
          defaultEnabled: true,
          defaults: { group: 'core', order: 1 },
          turnsOn: 'core',
        };
      `,
      'old-flag.ts': `
        export default {
          name: 'old-flag',
          task: 't',
          stage: 'deprecated',
          ownerIssue: 101,
          reviewBy: '2024-02-29',
          turnsOn: 'old',
        };
      `,
      'legacy-flag.ts': `
        export default {
          name: 'legacy-flag',
          task: 't',
          defaultEnabled: true,
          turnsOn: 'legacy',
        };
      `,
    });
    try {
      const opts: FlagLifecycleCheckOptions = {
        legacyFiles: new Set(['legacy-flag.ts']),
        checkStaleLegacy: true,
      };
      const errors = checkFlagLifecycle(root, opts);
      expect(errors).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects missing stage on new flags, invalid stages, missing ownerIssue, default-on experimental/deprecated, bad reviewBy, and stale legacy entries', () => {
    const root = makeTempFlagsRoot({
      'unstaged-new.ts': `export default { name: 'unstaged-new', task: 't', turnsOn: 'x' };`,
      'bad-stage.ts': `export default { name: 'bad-stage', task: 't', stage: 'canary', turnsOn: 'x' };`,
      'exp-no-owner.ts': `export default { name: 'exp-no-owner', task: 't', stage: 'experimental', turnsOn: 'x' };`,
      'dep-default-on.ts': `export default { name: 'dep-default-on', task: 't', stage: 'deprecated', ownerIssue: 42, defaultEnabled: true, turnsOn: 'x' };`,
      'exp-defaults-group.ts': `export default { name: 'exp-defaults-group', task: 't', stage: 'experimental', ownerIssue: 42, defaults: { group: 'scenery', order: 1 }, turnsOn: 'x' };`,
      'bad-date.ts': `export default { name: 'bad-date', task: 't', stage: 'opt-in', reviewBy: '2026-99-99', turnsOn: 'x' };`,
      'legacy-bad-date.ts': `export default { name: 'legacy-bad-date', task: 't', reviewBy: '2026-02-30', turnsOn: 'x' };`,
    });
    try {
      const errors = checkFlagLifecycle(root, {
        legacyFiles: new Set(['legacy-bad-date.ts', 'deleted-legacy.ts']),
        checkStaleLegacy: true,
      });
      expect(
        errors.some((e) => e.includes('unstaged-new.ts') && e.includes('must declare lifecycle')),
      ).toBe(true);
      expect(
        errors.some((e) => e.includes('bad-stage.ts') && e.includes('invalid lifecycle stage')),
      ).toBe(true);
      expect(errors.some((e) => e.includes('exp-no-owner.ts') && e.includes('ownerIssue'))).toBe(
        true,
      );
      expect(
        errors.some((e) => e.includes('dep-default-on.ts') && e.includes('must not be default-on')),
      ).toBe(true);
      expect(
        errors.some(
          (e) => e.includes('exp-defaults-group.ts') && e.includes('must not be default-on'),
        ),
      ).toBe(true);
      expect(errors.some((e) => e.includes('bad-date.ts') && e.includes('invalid reviewBy'))).toBe(
        true,
      );
      expect(
        errors.some((e) => e.includes('legacy-bad-date.ts') && e.includes('invalid reviewBy')),
      ).toBe(true);
      expect(errors.some((e) => e.includes('deleted-legacy.ts') && e.includes('stale entry'))).toBe(
        true,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('ignores nested helper modules under flags/*/ in both filesystem and snapshot modes (#5532)', () => {
    const root = makeTempFlagsRoot({
      'immediate-flag.ts': `export default { name: 'immediate-flag', task: 't', stage: 'opt-in', turnsOn: 'x' };`,
      'example/helper.ts': `export function mountExampleHelper(): void {}`,
      'example/deep/sub.ts': `export const VALUE = 1;`,
      'ui-onboarding-and-privacy/mount.ts': `export function mountOnboarding(): void {}`,
      // Nested file sharing a legacy name must not satisfy stale-legacy checks for top-level flags/*.ts.
      'nested/legacy-only.ts': `export const NOT_A_FLAG = true;`,
    });
    try {
      const cleanOpts: FlagLifecycleCheckOptions = {
        legacyFiles: new Set(),
        checkStaleLegacy: true,
      };
      expect(checkFlagLifecycle(root, cleanOpts)).toEqual([]);
      const snapClean = withRepoSnapshot(root, (snap) => checkFlagLifecycle(snap.root, cleanOpts));
      expect(snapClean).toEqual([]);

      const staleOpts: FlagLifecycleCheckOptions = {
        legacyFiles: new Set(['legacy-only.ts']),
        checkStaleLegacy: true,
      };
      const fsErrors = checkFlagLifecycle(root, staleOpts);
      const snapErrors = withRepoSnapshot(root, (snap) => checkFlagLifecycle(snap.root, staleOpts));
      for (const errs of [fsErrors, snapErrors]) {
        expect(errs).toHaveLength(1);
        expect(errs[0]).toContain("stale entry 'legacy-only.ts'");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// The generator release, as pure functions the CLI and its tests share
// (docs/ops/generator-release.md).
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

/**
 * Remembers the exact contents (or absence) of `paths`, and returns a function that puts
 * every one back: rewrites files that existed, deletes files that did not. A release uses it
 * to undo itself after a dry run or a failed verification.
 */
export function snapshotFiles(paths: readonly string[]): () => string[] {
  const saved = paths.map((p) => ({ p, text: existsSync(p) ? readFileSync(p, 'utf8') : null }));
  return () => {
    for (const { p, text } of saved) {
      if (text === null) rmSync(p, { force: true });
      else writeFileSync(p, text);
    }
    return saved.map(({ p, text }) => `${text === null ? 'removed' : 'restored'} ${p}`);
  };
}

const GEN_LINE = /^export const GEN_VERSION = '([^']*)';$/m;
const RELEASE_VERSION = /^[1-9][0-9]*$/;

/** GEN_VERSION as written in packages/core/src/ids.ts. */
export function readGenVersion(idsSource: string): string {
  const m = GEN_LINE.exec(idsSource);
  if (!m) throw new Error('GEN_VERSION line not found in packages/core/src/ids.ts');
  return m[1] as string;
}

/** ids.ts with GEN_VERSION set to `next`: the one line that changes on launch day. */
export function withGenVersion(idsSource: string, next: string): string {
  readGenVersion(idsSource);
  return idsSource.replace(GEN_LINE, `export const GEN_VERSION = '${next}';`);
}

/**
 * Why `next` cannot be released from `current`, or null if it can. A release is a whole
 * number (`1`, `2`, ...); it follows the development version of the same number (`1-dev`
 * becomes `1`) or the previous release (`1` becomes `2`), and it has no fixture yet.
 */
export function releaseProblem(
  current: string,
  next: string,
  existingFixtures: readonly string[],
): string | null {
  if (!RELEASE_VERSION.test(next)) return `a release version is a whole number, not "${next}"`;
  if (existingFixtures.includes(next)) return `generator ${next} is already released`;
  const n = Number(next);
  if (current === `${n}-dev`) return null;
  if (RELEASE_VERSION.test(current) && Number(current) === n - 1) return null;
  return `generator ${next} cannot follow ${current}: release ${current.replace(/-dev$/, '')} or ${
    RELEASE_VERSION.test(current) ? Number(current) + 1 : current.replace(/-dev$/, '')
  } instead`;
}

/** What still has to happen by hand after `pnpm gen-release release <next>`. */
export function releaseChecklist(previous: string, next: string, dryRun: boolean): string[] {
  const lines = [
    `Generator release ${previous} -> ${next}${dryRun ? ' (DRY RUN: do not merge)' : ''}`,
    '',
    `[x] GEN_VERSION set to '${next}' in packages/core/src/ids.ts`,
    `[x] Golden links recorded and frozen: packages/address/src/golden/links-${next}.json`,
  ];
  if (previous.endsWith('-dev')) {
    lines.push(`[x] Development fixture links-${previous}.json removed`);
  } else {
    lines.push(
      `[ ] Frozen copy of generator ${previous} built and registered in tools/gen-release/src/frozen.ts`,
      `[ ] Links without gen= now open ${next}; the app adds gen=${previous} to links it can tell were made on ${previous}`,
    );
  }
  lines.push(
    '[ ] Generation-affecting flags folded in or retired (a link must not depend on a flag default)',
    '[ ] Golden samples unchanged across the bump (decision 2026-12-13-launch-keeps-todays-worlds): only ringKey may differ',
    '[ ] pnpm check --all passes; goldens that store the version label itself refreshed in this same pull request',
    '[ ] Decision record docs/decisions/<date>-generator-<version>-released.md written',
    '[ ] Pull request labelled `contract` (it changes packages/core) and reviewed before merge',
    '[ ] After deploy: open a handful of golden links on production and compare with the fixture',
  );
  return lines;
}

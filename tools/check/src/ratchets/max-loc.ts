// Non-test TypeScript source line-count ceiling and legacy god-file freeze (#5445).
// New non-test/non-generated `.ts` files under `apps/`, `packages/`, `tools/` may not exceed
// `MAX_SOURCE_LOC` (600 LOC); pre-existing files in `LEGACY_GOD_FILE_LOC_CAPS` may only shrink.
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { getActiveRepoSnapshot, readSnapshotText } from '../snapshot.ts';
import { GROUPS, listTs } from '../workspace.ts';

export const MAX_SOURCE_LOC = 600;

/** Frozen per-file line-count caps for pre-existing `> 600` LOC source files on `c05138cf8`. */
export const LEGACY_GOD_FILE_LOC_CAPS: Readonly<Record<string, number>> = JSON.parse(
  readFileSync(join(import.meta.dirname, 'god-files-allowlist.json'), 'utf8'),
) as Readonly<Record<string, number>>;

export interface MaxLocOptions {
  /** Override max LOC ceiling for new files (primarily for unit tests). */
  readonly maxSourceLoc?: number;
  /** Override frozen legacy god-file cap map (primarily for unit tests). */
  readonly allowlist?: Readonly<Record<string, number>>;
}

function countLinesFast(text: string): number {
  if (text.length === 0) return 0;
  let lines = 0;
  let pos = text.indexOf('\n');
  while (pos !== -1) {
    lines++;
    pos = text.indexOf('\n', pos + 1);
  }
  return text.charCodeAt(text.length - 1) === 10 ? lines : lines + 1;
}

function isExemptFile(rel: string, text: string): boolean {
  if (
    rel.endsWith('.test.ts') ||
    rel.endsWith('.bench.ts') ||
    rel.endsWith('.d.ts') ||
    rel.includes('/dist/') ||
    rel.endsWith('/bytes.ts')
  ) {
    return true;
  }
  return text.slice(0, 300).includes('@generated');
}

/** Checks that no new source file exceeds 600 LOC and no frozen god file grew beyond its cap. */
export function checkMaxSourceLoc(root: string, options: MaxLocOptions = {}): string[] {
  const maxLoc = options.maxSourceLoc ?? MAX_SOURCE_LOC;
  const allowlist = options.allowlist ?? LEGACY_GOD_FILE_LOC_CAPS;
  const snap = getActiveRepoSnapshot();
  // Paths listed under this snapshot root are already scoped and normalized.
  const readText = snap?.root === root ? snap.readText : readSnapshotText;
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
  const errors: string[] = [];

  for (const group of GROUPS) {
    for (const file of listTs(join(root, group))) {
      if (file.endsWith('.test.ts') || file.endsWith('.bench.ts') || file.endsWith('.d.ts')) {
        continue;
      }
      const rawRel = file.startsWith(rootPrefix)
        ? file.slice(rootPrefix.length)
        : relative(root, file);
      const rel = sep === '/' ? rawRel : rawRel.split(sep).join('/');
      const text = readText(file);
      if (isExemptFile(rel, text)) continue;

      const loc = countLinesFast(text);
      const cap = Object.hasOwn(allowlist, rel) ? allowlist[rel] : undefined;
      if (cap !== undefined) {
        if (loc > cap) {
          errors.push(
            `max-loc: legacy god file ${rel} grew to ${loc} LOC (frozen cap ${cap}, MAX_SOURCE_LOC=${maxLoc})`,
          );
        }
      } else if (loc > maxLoc) {
        errors.push(`max-loc: ${rel} has ${loc} LOC (max ${maxLoc} for new non-test source files)`);
      }
    }
  }

  return errors;
}

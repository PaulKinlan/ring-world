// Forbids raw `performance.now` calls in `*.test.ts` outside `packages/perfkit/`
// (Refs #1039, Closes #1114). Timing assertions must use `measureBudget` from `@arcward/perfkit`
// (which normalizes against runner speed); polling wait deadlines should use `Date.now()`.
import { join, relative } from 'node:path';
import { stripNonCode } from './determinism.ts';
import { readSnapshotStrippedCode, readSnapshotText } from './snapshot.ts';
import { GROUPS, listTs } from './workspace.ts';

const PERF_NOW_RE = /\bperformance\s*\.\s*now\b/g;

function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

function isPerfkitPath(relPosix: string): boolean {
  return relPosix === 'packages/perfkit' || relPosix.startsWith('packages/perfkit/');
}

/**
 * Scans every `*.test.ts` file under `dirs` (defaults to workspace `apps`, `packages`, `tools`)
 * and rejects raw `performance.now` references outside `packages/perfkit/`.
 */
export function checkTestPerfNow(root: string, dirs: readonly string[] = GROUPS): string[] {
  const errors: string[] = [];
  for (const dir of dirs) {
    for (const file of listTs(join(root, dir))) {
      if (!file.endsWith('.test.ts')) continue;
      const rel = toPosix(relative(root, file));
      if (isPerfkitPath(rel)) continue;
      const raw = readSnapshotText(file);
      if (!raw.includes('performance')) continue;
      const code = readSnapshotStrippedCode(file, stripNonCode);
      for (const m of code.matchAll(PERF_NOW_RE)) {
        const line = code.slice(0, m.index).split('\n').length;
        errors.push(
          `${rel}:${line}: raw 'performance.now' in a test file is forbidden outside packages/perfkit; use measureBudget from '@arcward/perfkit' for timing assertions or Date.now() for wait deadlines`,
        );
      }
    }
  }
  return errors;
}

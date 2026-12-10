// Forbids `.innerHTML`, `.outerHTML`, and `.insertAdjacentHTML(` DOM writes in runtime UI and web
// source files (`packages/ui/src/**`, `apps/web/src/**`, excluding `*.test.ts`), Refs #2059.
import { join, relative } from 'node:path';
import { stripNonCode } from './determinism.ts';
import { readSnapshotStrippedCode, readSnapshotText } from './snapshot.ts';
import { listTs } from './workspace.ts';

export const NO_INNERHTML_DIRS = ['packages/ui/src', 'apps/web/src'] as const;

const UNSAFE_HTML_RE = /\.\s*(?:innerHTML|outerHTML)\b\s*\+?=(?!=)|\.\s*insertAdjacentHTML\s*\(/g;

function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

/**
 * Scans non-test TypeScript files under `dirs` and rejects `.innerHTML =`, `.outerHTML =`, and
 * `.insertAdjacentHTML(` calls so UI/web DOM remains strictly XSS-safe via `createElement` / `textContent`.
 */
export function checkNoInnerHtml(
  root: string,
  dirs: readonly string[] = NO_INNERHTML_DIRS,
): string[] {
  const errors: string[] = [];
  for (const dir of dirs) {
    for (const file of listTs(join(root, dir))) {
      if (file.endsWith('.test.ts')) continue;
      const raw = readSnapshotText(file);
      if (
        !raw.includes('innerHTML') &&
        !raw.includes('outerHTML') &&
        !raw.includes('insertAdjacentHTML')
      ) {
        continue;
      }
      const rel = toPosix(relative(root, file));
      const code = readSnapshotStrippedCode(file, stripNonCode);
      for (const m of code.matchAll(UNSAFE_HTML_RE)) {
        const line = code.slice(0, m.index).split('\n').length;
        errors.push(
          `${rel}:${line}: unsafe DOM HTML write ('${m[0].trim()}') is forbidden; build DOM nodes with createElement / createElementNS and textContent`,
        );
      }
    }
  }
  return errors;
}

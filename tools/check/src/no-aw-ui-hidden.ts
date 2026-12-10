// Forbids `.aw-ui[hidden]` selectors (use `body:has(.aw-ui.aw-clean)` / `.aw-ui.aw-clean` instead)
// and bare `[aria-modal="true"]` selectors missing `:not([hidden])` across non-test runtime
// UI and web TypeScript / CSS files (`packages/ui/src/**`, `apps/web/src/**`), Refs #5106.
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { regexMayStart } from './determinism.ts';
import { readSnapshotText } from './snapshot.ts';

export const NO_AW_UI_HIDDEN_DIRS = ['packages/ui/src', 'apps/web/src'] as const;

const AW_UI_HIDDEN_RE = /\.aw-ui\s*\[hidden\]/g;
const BARE_ARIA_MODAL_RE =
  /\[\s*aria-modal\s*=\s*(?:"true"|'true')\s*\](?!\s*:not\(\s*\[hidden\]\s*\))/g;

/**
 * Legacy pre-#5106 `.aw-ui[hidden]` selectors on `origin/main` pending cleanup in `#2287`, `#2190`,
 * and `fix-chord-drive-hidden-a11y`. Counts strictly cap existing occurrences (`0` allowed elsewhere,
 * and removals remain passing automatically without merge conflicts). Remove entries once cleared.
 */
export const LEGACY_AW_UI_HIDDEN_ALLOWLIST: Readonly<Record<string, number>> = {
  'apps/web/src/arch-sightlines/math.ts': 1,
  'apps/web/src/caves-lighting/boot.ts': 1,
  'apps/web/src/chord-drive/boot.ts': 1,
  'apps/web/src/ecology/boot.ts': 1,
  'apps/web/src/fauna/guide.ts': 1,
  'apps/web/src/flag-hub/boot.ts': 1,
  'apps/web/src/lore-decoder/boot.ts': 1,
  'apps/web/src/overlooks/boot.ts': 1,
  'apps/web/src/scale-guide/boot.ts': 1,
  'apps/web/src/scale-guide/overlay.ts': 1,
  'apps/web/src/survival/boot.ts': 1,
  'apps/web/src/system-space/boot.ts': 1,
  'apps/web/src/weather/hud.ts': 1,
};

function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

function listRuntimeFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'fixtures') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...listRuntimeFiles(p));
    } else if (
      (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !e.name.endsWith('.d.ts')) ||
      e.name.endsWith('.css')
    ) {
      out.push(p);
    }
  }
  return out.sort();
}

/**
 * Strips comments while preserving string/template contents and newlines so selector checks see
 * CSS rules & DOM queries inside `.ts`/`.css` strings without false positives on doc comments.
 */
export function stripCommentsPreserveStrings(src: string, isCss: boolean): string {
  let out = '';
  let i = 0;
  const n = src.length;
  const blank = (c: string): string => (c === '\n' ? '\n' : ' ');
  const templates: number[] = [];
  let inTemplate = false;

  while (i < n) {
    const c = src[i] as string;
    const d = src[i + 1];

    if (inTemplate) {
      if (c === '\\') {
        if (i + 1 < n) {
          out += src.slice(i, i + 2);
          i += 2;
        } else {
          out += c;
          i++;
        }
      } else if (c === '`') {
        inTemplate = false;
        out += c;
        i++;
      } else if (c === '$' && d === '{') {
        inTemplate = false;
        templates.push(0);
        out += '${';
        i += 2;
      } else {
        out += c;
        i++;
      }
      continue;
    }

    if (!isCss && c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') {
        out += ' ';
        i++;
      }
      continue;
    }

    if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      for (; i < stop; i++) out += blank(src[i] as string);
      continue;
    }

    if (!isCss && c === '/' && d !== '/' && d !== '*' && regexMayStart(out)) {
      const start = i;
      i++;
      let inClass = false;
      while (i < n && src[i] !== '\n' && (inClass || src[i] !== '/')) {
        if (src[i] === '\\' && i + 1 < n && src[i + 1] !== '\n') {
          i += 2;
          continue;
        }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        i++;
      }
      if (i < n && src[i] === '/') i++;
      out += src.slice(start, i);
      continue;
    }

    if (c === "'" || c === '"') {
      const start = i;
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        i++;
      }
      if (i < n && src[i] === c) i++;
      out += src.slice(start, i);
      continue;
    }

    if (!isCss && c === '`') {
      inTemplate = true;
      out += c;
      i++;
      continue;
    }

    if (!isCss && templates.length > 0) {
      const topIndex = templates.length - 1;
      const topDepth = templates[topIndex] ?? 0;
      if (c === '{') templates[topIndex] = topDepth + 1;
      else if (c === '}') {
        if (topDepth === 0) {
          templates.pop();
          inTemplate = true;
          out += c;
          i++;
          continue;
        }
        templates[topIndex] = topDepth - 1;
      }
    }

    out += c;
    i++;
  }
  return out;
}

/**
 * Checks runtime TypeScript and CSS files under `dirs` for `.aw-ui[hidden]` and bare
 * `[aria-modal="true"]` (without `:not([hidden])`) selectors.
 */
export function checkNoAwUiHidden(
  root: string,
  dirs: readonly string[] = NO_AW_UI_HIDDEN_DIRS,
  allowlist: Readonly<Record<string, number>> = LEGACY_AW_UI_HIDDEN_ALLOWLIST,
): string[] {
  const errors: string[] = [];
  for (const dir of dirs) {
    for (const file of listRuntimeFiles(join(root, dir))) {
      const raw = readSnapshotText(file);
      if (!raw.includes('aw-ui') && !raw.includes('aria-modal')) continue;
      const rel = toPosix(relative(root, file));
      const code = stripCommentsPreserveStrings(raw, file.endsWith('.css'));

      const awUiMatches = [...code.matchAll(AW_UI_HIDDEN_RE)];
      const allowed = Object.hasOwn(allowlist, rel) ? (allowlist[rel] ?? 0) : 0;
      if (awUiMatches.length > allowed) {
        const overflow = awUiMatches.slice(allowed);
        for (const m of overflow) {
          const line = code.slice(0, m.index).split('\n').length;
          errors.push(
            `${rel}:${line}: forbidden '.aw-ui[hidden]' selector; use '.aw-ui.aw-clean' / 'body:has(.aw-ui.aw-clean)' instead (Refs #5106)`,
          );
        }
      }

      for (const m of code.matchAll(BARE_ARIA_MODAL_RE)) {
        const line = code.slice(0, m.index).split('\n').length;
        errors.push(
          `${rel}:${line}: bare '[aria-modal="true"]' selector must include ':not([hidden])' to avoid matching hidden dialogs (Refs #5106)`,
        );
      }
    }
  }
  return errors;
}

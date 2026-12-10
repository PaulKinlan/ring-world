// Fast (< 50 ms) static #5106 / #6208 UI-hygiene gate across non-test runtime TypeScript files
// under `apps/web/src/**`:
//   1. Forbids `.innerHTML =`, `.outerHTML =`, and `.insertAdjacentHTML(` calls.
//   2. Forbids `!important` inside CSS / `<style>` strings (capping legacy occurrences).
//   3. Forbids `.aw-ui[hidden]` selectors (capping legacy occurrences).
//   4. Forbids root class collisions combining `aw-ui` with a panel class (`aw-<name>`) or `data-panel=`.
import { join, relative } from 'node:path';
import { stripNonCode } from './determinism.ts';
import { stripCommentsPreserveStrings } from './no-aw-ui-hidden.ts';
import { readSnapshotStrippedCode, readSnapshotText } from './snapshot.ts';
import { listTs } from './workspace.ts';

export const UI_HYGIENE_DIRS = ['apps/web/src'] as const;

/** Pre-existing `!important` CSS occurrences on `origin/main` (strictly capped; 0 allowed elsewhere). */
export const LEGACY_CSS_IMPORTANT_ALLOWLIST: Readonly<Record<string, number>> = {
  'apps/web/src/ecology/boot.ts': 1,
  'apps/web/src/expedition/boot.ts': 1,
  'apps/web/src/first-light/boot.ts': 1,
  'apps/web/src/interaction-v2/boot.ts': 2,
};

/** Pre-existing `.aw-ui[hidden]` occurrences in `apps/web/src` (strictly capped; 0 allowed elsewhere). */
export const LEGACY_WEB_AW_UI_HIDDEN_ALLOWLIST: Readonly<Record<string, number>> = {
  'apps/web/src/flag-hub/boot.ts': 1,
};

const UNSAFE_HTML_RE = /\.\s*(?:innerHTML|outerHTML)\b\s*\+?=(?!=)|\.\s*insertAdjacentHTML\s*\(/g;
const CSS_CONTEXT_RE = /[:;{}]|<style\b/i;
const CSS_IMPORTANT_RE = /!\s*important\b/gi;
const AW_UI_HIDDEN_RE = /\.aw-ui\s*\[hidden\]/g;
const AW_UI_TOKEN_RE = /(?:^|[\s"'`])aw-ui(?:$|[\s"'`])/;
const AW_PANEL_TOKEN_RE = /(?:^|[\s"'`])aw-(?!ui\b|clean\b)[a-z0-9-]+(?:$|[\s"'`])/;

const CLASS_ASSIGN_RE =
  /\b([A-Za-z_$][\w$]*)\s*(?:\.\s*className\s*\+?=\s*|\.\s*setAttribute\s*\(\s*['"]class['"]\s*,\s*)(['"`])/g;
const CLASSLIST_ADD_RE =
  /\b([A-Za-z_$][\w$]*)\s*\.\s*classList\s*\.\s*(?:add|toggle|replace)\s*\(([^)]+)\)/g;
const DATA_PANEL_ASSIGN_RE =
  /\b([A-Za-z_$][\w$]*)\s*(?:\.\s*setAttribute\s*\(\s*['"]data-panel['"]|\.\s*dataset\s*\.\s*panel\s*=)/g;

interface StringSpan {
  readonly text: string;
  readonly startIndex: number;
}

function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

function readQuotedBody(text: string, openQuoteIndex: number, quote: string): string {
  let i = openQuoteIndex + 1;
  const n = text.length;
  while (i < n) {
    const ch = text[i] as string;
    if (ch === '\\') {
      i += i + 1 < n ? 2 : 1;
      continue;
    }
    if (ch === quote) break;
    i++;
  }
  return text.slice(openQuoteIndex + 1, i);
}

function lineAt(text: string, index: number): number {
  let lines = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) lines++;
  }
  return lines;
}

/**
 * Extracts quoted string literals and template literal text segments from comment-stripped TS code,
 * keeping original byte offsets so line numbers match the source file.
 */
function extractStringSpans(code: string): StringSpan[] {
  const spans: StringSpan[] = [];
  const n = code.length;
  let i = 0;
  const templates: number[] = [];
  let inTemplate = false;
  let tplStart = 0;

  while (i < n) {
    const c = code[i] as string;
    const d = code[i + 1];

    if (inTemplate) {
      if (c === '\\') {
        i += i + 1 < n ? 2 : 1;
      } else if (c === '`') {
        spans.push({ text: code.slice(tplStart, i), startIndex: tplStart });
        inTemplate = false;
        i++;
      } else if (c === '$' && d === '{') {
        spans.push({ text: code.slice(tplStart, i), startIndex: tplStart });
        inTemplate = false;
        templates.push(0);
        i += 2;
      } else {
        i++;
      }
      continue;
    }

    if (c === "'" || c === '"') {
      const start = i + 1;
      i++;
      while (i < n && code[i] !== c && code[i] !== '\n') {
        if (code[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        i++;
      }
      spans.push({ text: code.slice(start, i), startIndex: start });
      if (i < n && code[i] === c) i++;
      continue;
    }

    if (c === '`') {
      inTemplate = true;
      tplStart = i + 1;
      i++;
      continue;
    }

    if (templates.length > 0) {
      const top = templates.length - 1;
      const depth = templates[top] ?? 0;
      if (c === '{') templates[top] = depth + 1;
      else if (c === '}') {
        if (depth === 0) {
          templates.pop();
          inTemplate = true;
          tplStart = i + 1;
        } else {
          templates[top] = depth - 1;
        }
      }
    }

    i++;
  }
  return spans;
}

export interface UiHygieneAllowlists {
  readonly cssImportant?: Readonly<Record<string, number>>;
  readonly awUiHidden?: Readonly<Record<string, number>>;
}

/**
 * Checks runtime TypeScript files under `dirs` (`apps/web/src/**`, excluding `*.test.ts`) for
 * `#5106` / `#6208` UI-hygiene violations (`innerHTML`/`outerHTML`/`insertAdjacentHTML`, CSS
 * `!important`, `.aw-ui[hidden]`, and `aw-ui` root collisions with `aw-<name>` / `data-panel`).
 */
export function checkUiHygiene(
  root: string,
  dirs: readonly string[] = UI_HYGIENE_DIRS,
  allowlists: UiHygieneAllowlists = {},
): string[] {
  const importantAllow = allowlists.cssImportant ?? LEGACY_CSS_IMPORTANT_ALLOWLIST;
  const awUiHiddenAllow = allowlists.awUiHidden ?? LEGACY_WEB_AW_UI_HIDDEN_ALLOWLIST;
  const errors: string[] = [];

  for (const dir of dirs) {
    for (const file of listTs(join(root, dir))) {
      if (file.endsWith('.test.ts') || file.endsWith('.d.ts')) continue;
      const rel = toPosix(relative(root, file));
      const raw = readSnapshotText(file);

      // 1. Unsafe HTML DOM writes (`innerHTML`, `outerHTML`, `insertAdjacentHTML`).
      if (
        raw.includes('innerHTML') ||
        raw.includes('outerHTML') ||
        raw.includes('insertAdjacentHTML')
      ) {
        const codeOnly = readSnapshotStrippedCode(file, stripNonCode);
        for (const m of codeOnly.matchAll(UNSAFE_HTML_RE)) {
          const line = lineAt(codeOnly, m.index ?? 0);
          errors.push(
            `${rel}:${line}: unsafe DOM HTML write ('${m[0].trim()}') is forbidden (#5106); use createElement / textContent`,
          );
        }
      }

      if (!raw.includes('important') && !raw.includes('aw-ui')) continue;

      // 2 & 3. CSS `!important` and `.aw-ui[hidden]` inside string/template literals.
      const withStrings = stripCommentsPreserveStrings(raw, false);
      const spans = extractStringSpans(withStrings);

      const importantLines: number[] = [];
      const awUiHiddenLines: number[] = [];
      for (const span of spans) {
        if (CSS_CONTEXT_RE.test(span.text)) {
          for (const m of span.text.matchAll(CSS_IMPORTANT_RE)) {
            importantLines.push(lineAt(withStrings, span.startIndex + (m.index ?? 0)));
          }
        }
        for (const m of span.text.matchAll(AW_UI_HIDDEN_RE)) {
          awUiHiddenLines.push(lineAt(withStrings, span.startIndex + (m.index ?? 0)));
        }
      }

      const allowedImportant = Object.hasOwn(importantAllow, rel) ? (importantAllow[rel] ?? 0) : 0;
      for (const line of importantLines.slice(allowedImportant)) {
        errors.push(
          `${rel}:${line}: forbidden CSS '!important' in injected <style>/CSS string (#5106 / #6208)`,
        );
      }

      const allowedHidden = Object.hasOwn(awUiHiddenAllow, rel) ? (awUiHiddenAllow[rel] ?? 0) : 0;
      for (const line of awUiHiddenLines.slice(allowedHidden)) {
        errors.push(
          `${rel}:${line}: forbidden '.aw-ui[hidden]' selector (#5106); use '.aw-ui.aw-clean' / 'body:has(.aw-ui.aw-clean)' instead`,
        );
      }

      // 4. Root class collision putting `aw-ui` on an overlay/HUD root with `aw-<name>` or `data-panel=`.
      const varSetsAwUi = new Map<string, number>();
      const varSetsPanelOrData = new Map<string, number>();
      const reportedVars = new Set<string>();

      for (const m of withStrings.matchAll(CLASS_ASSIGN_RE)) {
        const varName = m[1] ?? '';
        const quote = m[2] ?? "'";
        const openQuoteIndex = (m.index ?? 0) + m[0].length - 1;
        const body = readQuotedBody(withStrings, openQuoteIndex, quote);
        const line = lineAt(withStrings, m.index ?? 0);
        const hasAwUi = AW_UI_TOKEN_RE.test(body);
        const hasPanelClass =
          AW_PANEL_TOKEN_RE.test(body) || (quote === '`' && body.includes('${'));
        if (hasAwUi && hasPanelClass) {
          reportedVars.add(varName);
          errors.push(
            `${rel}:${line}: root element '${varName}' mixes 'aw-ui' with a panel class (#6208); keep '.aw-ui' exclusively on the shared host shell`,
          );
          continue;
        }
        if (hasAwUi && !varSetsAwUi.has(varName)) varSetsAwUi.set(varName, line);
        if (AW_PANEL_TOKEN_RE.test(body) && !varSetsPanelOrData.has(varName)) {
          varSetsPanelOrData.set(varName, line);
        }
      }

      for (const m of withStrings.matchAll(CLASSLIST_ADD_RE)) {
        const varName = m[1] ?? '';
        const args = m[2] ?? '';
        const line = lineAt(withStrings, m.index ?? 0);
        const hasAwUi = AW_UI_TOKEN_RE.test(args);
        const hasPanelClass = AW_PANEL_TOKEN_RE.test(args);
        if (hasAwUi && hasPanelClass && !reportedVars.has(varName)) {
          reportedVars.add(varName);
          errors.push(
            `${rel}:${line}: root element '${varName}' mixes 'aw-ui' with a panel class in classList (#6208); keep '.aw-ui' exclusively on the shared host shell`,
          );
          continue;
        }
        if (hasAwUi && !varSetsAwUi.has(varName)) varSetsAwUi.set(varName, line);
        if (hasPanelClass && !varSetsPanelOrData.has(varName))
          varSetsPanelOrData.set(varName, line);
      }

      for (const m of withStrings.matchAll(DATA_PANEL_ASSIGN_RE)) {
        const varName = m[1] ?? '';
        const line = lineAt(withStrings, m.index ?? 0);
        if (!varSetsPanelOrData.has(varName)) varSetsPanelOrData.set(varName, line);
      }

      for (const [varName, line] of varSetsAwUi) {
        if (!reportedVars.has(varName) && varSetsPanelOrData.has(varName)) {
          errors.push(
            `${rel}:${line}: root element '${varName}' sets 'aw-ui' alongside panel class or 'data-panel' (#6208); keep '.aw-ui' exclusively on the shared host shell`,
          );
        }
      }
    }
  }

  return errors;
}

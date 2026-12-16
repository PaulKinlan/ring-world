// Fast static PR quality guards (`Closes #3110`) catching recurring audit & merge blockers
// before PR review:
//   1. Unique `PASS_ORDER.clouds + N` pass orders across `packages/render/src/<feature>`.
//   2. Standalone `beginRenderPass(` block pairing with `applySharedColorViewport(`, plus zero raw
//      `performance.now()` inside `encode()` in `packages/render/src/<feature>/pass.ts`.
//   3. `ring.generator` instead of stale `ring.gen` / `ring?.gen` in `packages/render/src/**`.
//   4. Non-PoT coarse-LOD `ctx.tilesAround0` wrapping in `packages/worldgen/src/generators/*.ts`.
//   5. `@media (forced-colors: active)` button rules using `ButtonFace`/`ButtonText`, state-override
//      selector specificity (`:hover`, `[aria-pressed]`, `[data-active]`, `[data-enabled]`, `:disabled`),
//      and `:focus-visible` `Highlight` in `apps/web/src/**` and `packages/ui/src/**`.
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { stripNonCode } from './determinism.ts';
import { stripCommentsPreserveStrings } from './no-aw-ui-hidden.ts';
import { readSnapshotStrippedCode, readSnapshotText } from './snapshot.ts';
import { listTs } from './workspace.ts';

/** Legacy `PASS_ORDER.clouds + N` collision allowlist (ratcheted down to 0 collisions under #6814). */
export const LEGACY_CLOUD_OFFSET_COLLISIONS: Readonly<Record<number, readonly string[]>> = {};

function buildRenderPassAllowlist(
  featuresText: string,
  overrides: Readonly<Record<string, number>> = {},
): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const feat of featuresText.trim().split(/\s+/)) {
    out[`packages/render/src/${feat}/pass.ts`] = overrides[feat] ?? 1;
  }
  return out;
}

/** Pre-existing `packages/render/src/<feature>/pass.ts` standalone `beginRenderPass(` blocks lacking `applySharedColorViewport(`. */
export const LEGACY_MISSING_VIEWPORT_PASSES: Readonly<Record<string, number>> =
  buildRenderPassAllowlist('atmosphere avatars prepass world-markings', {
    atmosphere: 2,
    prepass: 3,
  });

/** Pre-existing `performance.now()` calls inside `encode()` on `origin/main` (strictly capped). */
export const LEGACY_ENCODE_PERF_NOW_ALLOWLIST: Readonly<Record<string, number>> = {
  'packages/render/src/ambient/pass.ts': 5,
  'packages/render/src/atmosphere-hifi/pass.ts': 4,
  'packages/render/src/atmosphere/pass.ts': 2,
  'packages/render/src/clouds/pass.ts': 3,
  'packages/render/src/groundcover/pass.ts': 3,
  'packages/render/src/sky/pass.ts': 1,
  'packages/render/src/terrain/pass.ts': 3,
  'packages/render/src/trees/pass.ts': 3,
};

/** Pre-existing `ring.gen` / `ring?.gen` references in `packages/render/src/**` (strictly capped). */
export const LEGACY_RING_GEN_ALLOWLIST: Readonly<Record<string, number>> = {
  'packages/render/src/atmosphere-hifi/workbench.ts': 1,
  'packages/render/src/atmosphere/workbench.ts': 1,
  'packages/render/src/craft/workbench.ts': 1,
  'packages/render/src/groundcover/workbench.ts': 1,
  'packages/render/src/reflections/workbench.ts': 1,
  'packages/render/src/shadows/workbench.ts': 1,
  'packages/render/src/sky-living-artefact/workbench.ts': 1,
  'packages/render/src/sky/overview.ts': 2,
  'packages/render/src/terrain/workbench.ts': 1,
  'packages/render/src/trees/workbench.ts': 1,
  'packages/render/src/waterfalls/workbench.ts': 1,
  'packages/render/src/weather-terminator/workbench.ts': 1,
};

/** Legacy non-PoT `Math.floor(tilesAround0 / step)` allowlist (ratcheted down to 0 entries). */
export const LEGACY_WORLDGEN_NON_POT_WRAP_ALLOWLIST: Readonly<Record<string, number>> = {};

/** Pre-existing `@media (forced-colors: active)` button `Canvas`/`CanvasText` allowlist (now emptied: 0 legacy files). */
export const LEGACY_FORCED_COLORS_BUTTON_ALLOWLIST: Readonly<Record<string, number>> = {};

/** Legacy `@media (forced-colors: active)` specificity mismatch allowlist (ratcheted down to 0 entries under #6835). */
export const LEGACY_FORCED_COLORS_SPECIFICITY_ALLOWLIST: Readonly<Record<string, number>> = {};

/** Legacy interactive `@media (forced-colors: active)` missing `:focus-visible` `Highlight` allowlist (ratcheted down to 0 entries). */
export const LEGACY_FORCED_COLORS_FOCUS_ALLOWLIST: Readonly<Record<string, number>> = {};

export interface PrQualityGuardAllowlists {
  readonly cloudOffsets?: Readonly<Record<number, readonly string[]>>;
  readonly missingViewport?: ReadonlySet<string> | Readonly<Record<string, number>>;
  readonly perfNowInEncode?: Readonly<Record<string, number>>;
  readonly ringGen?: Readonly<Record<string, number>>;
  readonly worldgenNonPotWrap?: Readonly<Record<string, number>>;
  readonly forcedColorsButtons?: Readonly<Record<string, number>>;
  readonly forcedColorsSpecificity?: Readonly<Record<string, number>>;
  readonly forcedColorsFocus?: Readonly<Record<string, number>>;
}

const PASS_ORDER_CLOUD_OFFSET_RE = /(?:=|return|:)\s*PASS_ORDER\s*\.\s*clouds\s*\+\s*(\d+)/g;
const BEGIN_RENDER_PASS_RE = /\bbeginRenderPass\s*\(/g;
const BEGIN_RENDER_PASS_SEARCH_RE = /\bbeginRenderPass\s*\(/;
const PASS_END_CALL_SEARCH_RE = /(?:\?\.|\.)\s*end\s*\(/;
const APPLY_SHARED_VIEWPORT_RE = /\bapplySharedColorViewport\s*\(/;
const ENCODE_SIG_RE = /\bencode\s*\(/g;
const PERF_NOW_RE = /\bperformance\s*\.\s*now\s*\(/g;
const RING_GEN_RE = /\bring\s*\??\.\s*gen\b/g;
const FLOOR_TILES_AROUND_RE = /\bMath\s*\.\s*floor\s*\(\s*(?:ctx\s*\.\s*)?tilesAround0\s*\//g;
const FORCED_COLORS_MEDIA_HEADER_RE = /@media\s*\(\s*forced-colors\s*:\s*active\s*\)/;
const FORCED_COLORS_BTN_SELECTOR_RE =
  /\bbutton\.aw-[a-z0-9_-]+|\.aw-[a-z0-9_-]*(?:btn|button|pill|close|toggle|chip|tab|trigger)(?=$|[\s,.:>[~+])/i;
const FORCED_COLORS_CANVAS_RE = /\bCanvas(?:Text)?\b/;
const FORCED_COLORS_STATE_RE =
  /(:hover|:disabled|\[aria-pressed[^\]]*\]|\[data-active[^\]]*\]|\[data-enabled[^\]]*\])/;
const FORCED_COLORS_VISUAL_PROP_RE =
  /\b(?:background|background-color|color|border|border-color|outline|box-shadow|opacity|fill|stroke)\s*:/i;
const CSS_CLASS_TOKEN_RE = /\.[a-zA-Z_-][a-zA-Z0-9_-]*/g;
const INTERACTIVE_DOM_RE =
  /<(?:button|input|select)\b|createElement\s*\(\s*['"](?:button|input|select)['"]/i;
const INTERACTIVE_CSS_SELECTOR_RE =
  /(?:\b(?:button|input|select)\b|:focus(?:-visible)?\b|:hover\b|\[aria-pressed\b)/i;
const HIGHLIGHT_TOKEN_RE = /\bHighlight\b/;

function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

function lineAt(text: string, index: number): number {
  let lines = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) lines++;
  }
  return lines;
}

function isBranchBlockBrace(text: string, openBrace: number): boolean {
  const head = text.slice(0, openBrace).trimEnd();
  if (/\belse$/.test(head)) return true;
  if (!head.endsWith(')')) return false;
  const openParen = findMatchingDelim(head, head.length - 1, '(', ')', -1);
  return openParen > 0 && /\bif$/.test(head.slice(0, openParen).trimEnd());
}

function findElseChainEnd(text: string, branchClose: number, outerLimit: number): number {
  let end = branchClose;
  while (end < outerLimit) {
    const elseM = /^\s*else\b/.exec(text.slice(end, outerLimit));
    if (!elseM) break;
    let next = end + elseM[0].length;
    const ifM = /^\s*if\s*\(/.exec(text.slice(next, outerLimit));
    if (ifM) {
      const closeParen = findMatchingDelim(text, next + ifM[0].length - 1, '(', ')');
      if (closeParen === -1) break;
      next = closeParen + 1;
    }
    const braceM = /^\s*\{/.exec(text.slice(next, outerLimit));
    if (!braceM) break;
    const close = findMatchingDelim(text, next + braceM[0].length - 1, '{', '}');
    if (close === -1) break;
    end = close + 1;
  }
  return end;
}

function passHasViewportBeforeBoundary(
  text: string,
  sliceStart: number,
  scanFrom: number,
  limit: number,
): boolean {
  const tail = text.slice(scanFrom, limit);
  const endMatch = PASS_END_CALL_SEARCH_RE.exec(tail);
  const nextBegin = BEGIN_RENDER_PASS_SEARCH_RE.exec(tail);
  let end = endMatch ? scanFrom + endMatch.index : limit;
  if (nextBegin) end = Math.min(end, scanFrom + nextBegin.index);
  return APPLY_SHARED_VIEWPORT_RE.test(text.slice(sliceStart, end));
}

function hasPairedViewportCall(text: string, beginIdx: number): boolean {
  const stack: number[] = [];
  for (let i = 0; i < beginIdx; i++) {
    if (text[i] === '{') stack.push(i);
    else if (text[i] === '}') stack.pop();
  }
  const branchOpens: number[] = [];
  while (stack.length > 0 && isBranchBlockBrace(text, stack.at(-1) as number)) {
    branchOpens.push(stack.pop() as number);
  }
  const outerOpen = stack.at(-1);
  const outerClose =
    outerOpen === undefined ? text.length : findMatchingDelim(text, outerOpen, '{', '}');
  const outerLimit = outerClose === -1 ? text.length : outerClose + 1;
  const scanStart = beginIdx + 'beginRenderPass('.length;
  if (branchOpens.length === 0) {
    return passHasViewportBeforeBoundary(text, beginIdx, scanStart, outerLimit);
  }
  let chainEnd = beginIdx;
  for (const branchOpen of branchOpens) {
    const close = findMatchingDelim(text, branchOpen, '{', '}');
    if (close === -1) continue;
    const branchClose = close + 1;
    if (passHasViewportBeforeBoundary(text, beginIdx, scanStart, branchClose)) return true;
    chainEnd = Math.max(chainEnd, findElseChainEnd(text, branchClose, outerLimit));
  }
  return passHasViewportBeforeBoundary(text, chainEnd, chainEnd, outerLimit);
}

function findMatchingDelim(
  text: string,
  startIdx: number,
  openChar: string,
  closeChar: string,
  step: 1 | -1 = 1,
): number {
  let depth = 0;
  for (let i = startIdx; i >= 0 && i < text.length; i += step) {
    const ch = text[i];
    if (ch === (step === 1 ? openChar : closeChar)) depth++;
    else if (ch === (step === 1 ? closeChar : openChar)) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function listRuntimeCssOrTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'fixtures') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...listRuntimeCssOrTsFiles(p));
    } else if (
      (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !e.name.endsWith('.d.ts')) ||
      e.name.endsWith('.css')
    ) {
      out.push(p);
    }
  }
  return out.sort();
}

const pushNewlinesOnly = (chunks: string[], text: string, start: number, end: number): void => {
  chunks.push(text.slice(start, end).replace(/[^\n]/g, ' '));
};

/**
 * Extracts CSS-bearing string literals from comment-stripped TypeScript (`isCss=false`),
 * replacing `${...}` template interpolations with `EXPR` while preserving newlines so nested JS
 * braces cannot break CSS rule parsing while line offsets stay exact.
 */
function flattenCssStringsPreserveLines(src: string, isCss: boolean): string {
  const cleaned = stripCommentsPreserveStrings(src, isCss);
  if (isCss) return cleaned;

  const chunks: string[] = [];
  let i = 0;
  const n = cleaned.length;
  const templates: number[] = [];
  let inTemplate = false;
  let copyStart = -1;

  while (i < n) {
    const c = cleaned[i] as string;
    const d = cleaned[i + 1];

    if (inTemplate) {
      if (copyStart === -1) copyStart = i;
      if (c === '\\' && i + 1 < n) {
        i += 2;
      } else if (c === '`') {
        if (copyStart < i) chunks.push(cleaned.slice(copyStart, i));
        chunks.push(' ');
        copyStart = -1;
        inTemplate = false;
        i++;
      } else if (c === '$' && d === '{') {
        if (copyStart < i) chunks.push(cleaned.slice(copyStart, i));
        chunks.push('EXPR');
        copyStart = -1;
        inTemplate = false;
        templates.push(0);
        i += 2;
      } else {
        i++;
      }
      continue;
    }

    if (c === "'" || c === '"') {
      chunks.push(' ');
      i++;
      const strStart = i;
      while (i < n && cleaned[i] !== c && cleaned[i] !== '\n') {
        if (cleaned[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        i++;
      }
      if (strStart < i) chunks.push(cleaned.slice(strStart, i));
      if (i < n && cleaned[i] === c) {
        chunks.push(' ');
        i++;
      }
      continue;
    }

    if (c === '`') {
      chunks.push(' ');
      inTemplate = true;
      copyStart = i + 1;
      i++;
      continue;
    }

    if (templates.length > 0) {
      const top = templates.length - 1;
      const depth = templates[top] ?? 0;
      if (c === '{') {
        templates[top] = depth + 1;
        chunks.push(' ');
      } else if (c === '}') {
        if (depth === 0) {
          templates.pop();
          inTemplate = true;
          copyStart = i + 1;
          chunks.push(' ');
        } else {
          templates[top] = depth - 1;
          chunks.push(' ');
        }
      } else {
        chunks.push(c === '\n' ? '\n' : ' ');
      }
      i++;
      continue;
    }

    const gapStart = i;
    while (
      i < n &&
      cleaned[i] !== "'" &&
      cleaned[i] !== '"' &&
      cleaned[i] !== '`' &&
      !(templates.length > 0 && (cleaned[i] === '{' || cleaned[i] === '}'))
    ) {
      i++;
    }
    pushNewlinesOnly(chunks, cleaned, gapStart, i);
  }
  return chunks.join('');
}

interface RenderScanOptions {
  readonly passOrder: boolean;
  readonly renderHygiene: boolean;
  readonly ringGen: boolean;
}

function scanRenderDirectory(
  root: string,
  allowlists: PrQualityGuardAllowlists,
  opts: RenderScanOptions,
): string[] {
  const renderSrc = join(root, 'packages/render/src');
  if (!existsSync(renderSrc)) return [];

  const legacyOffsets = allowlists.cloudOffsets ?? LEGACY_CLOUD_OFFSET_COLLISIONS;
  const missingViewportAllow = allowlists.missingViewport ?? LEGACY_MISSING_VIEWPORT_PASSES;
  const perfAllow = allowlists.perfNowInEncode ?? LEGACY_ENCODE_PERF_NOW_ALLOWLIST;
  const ringGenAllow = allowlists.ringGen ?? LEGACY_RING_GEN_ALLOWLIST;

  const byOffset = new Map<number, Map<string, string>>();
  const errors: string[] = [];

  for (const file of listTs(renderSrc)) {
    if (file.endsWith('.test.ts') || file.endsWith('.d.ts')) continue;
    const rel = toPosix(relative(root, file));
    const afterRenderSrc = rel.slice('packages/render/src/'.length);
    const slashIdx = afterRenderSrc.indexOf('/');
    const feature = slashIdx > 0 ? afterRenderSrc.slice(0, slashIdx) : '';
    const isTopLevelPassTs = slashIdx > 0 && afterRenderSrc.slice(slashIdx + 1) === 'pass.ts';

    const wantsPassOrder = opts.passOrder && feature.length > 0;
    const wantsHygiene = opts.renderHygiene && isTopLevelPassTs;
    const wantsRingGen = opts.ringGen;
    if (!wantsPassOrder && !wantsHygiene && !wantsRingGen) continue;

    // Skip huge WASM byte bundles cleanly while scanning source files once.
    const raw = readSnapshotText(file);
    const mayPassOrder = wantsPassOrder && raw.includes('PASS_ORDER') && raw.includes('clouds');
    const mayBeginPass = wantsHygiene && raw.includes('beginRenderPass(');
    const mayPerfNow = wantsHygiene && raw.includes('performance.now');
    const mayRingGen = wantsRingGen && raw.includes('.gen');

    if (!mayPassOrder && !mayBeginPass && !mayPerfNow && !mayRingGen) continue;

    const code = readSnapshotStrippedCode(file, stripNonCode);

    if (mayPassOrder) {
      for (const m of code.matchAll(PASS_ORDER_CLOUD_OFFSET_RE)) {
        const offset = Number(m[1]);
        const line = lineAt(code, m.index ?? 0);
        let features = byOffset.get(offset);
        if (!features) {
          features = new Map<string, string>();
          byOffset.set(offset, features);
        }
        if (!features.has(feature)) {
          features.set(feature, `${rel}:${line}`);
        }
      }
    }

    if (mayBeginPass) {
      const missingLines: number[] = [];
      for (const bm of code.matchAll(BEGIN_RENDER_PASS_RE)) {
        const idx = bm.index ?? 0;
        if (!hasPairedViewportCall(code, idx)) {
          missingLines.push(lineAt(code, idx));
        }
      }
      const allowed =
        missingViewportAllow instanceof Set
          ? missingViewportAllow.has(rel)
            ? missingLines.length
            : 0
          : Object.hasOwn(missingViewportAllow, rel)
            ? ((missingViewportAllow as Readonly<Record<string, number>>)[rel] ?? 0)
            : 0;
      for (const line of missingLines.slice(allowed)) {
        errors.push(
          `${rel}:${line}: standalone 'beginRenderPass(' must pair with 'applySharedColorViewport(' so scaled internal render targets draw to the right viewport`,
        );
      }
    }

    if (mayPerfNow) {
      const perfLines: number[] = [];
      for (const m of code.matchAll(ENCODE_SIG_RE)) {
        const closeParen = findMatchingDelim(code, (m.index ?? 0) + m[0].length - 1, '(', ')');
        const brace = closeParen === -1 ? -1 : code.indexOf('{', closeParen + 1);
        if (brace === -1 || code.slice(closeParen + 1, brace).includes(';')) continue;
        const closeBrace = findMatchingDelim(code, brace, '{', '}');
        const body = code.slice(brace, closeBrace === -1 ? code.length : closeBrace + 1);
        for (const pm of body.matchAll(PERF_NOW_RE))
          perfLines.push(lineAt(code, brace + (pm.index ?? 0)));
      }
      const allowed = Object.hasOwn(perfAllow, rel) ? (perfAllow[rel] ?? 0) : 0;
      for (const line of perfLines.slice(allowed)) {
        errors.push(
          `${rel}:${line}: raw 'performance.now()' inside encode() is forbidden; route frame timing via obs / measureBudget instead`,
        );
      }
    }

    if (mayRingGen) {
      const genLines = [...code.matchAll(RING_GEN_RE)].map((m) => lineAt(code, m.index ?? 0));
      const allowed = Object.hasOwn(ringGenAllow, rel) ? (ringGenAllow[rel] ?? 0) : 0;
      for (const line of genLines.slice(allowed)) {
        errors.push(`${rel}:${line}: replace non-existent 'ring.gen' with 'ring.generator'`);
      }
    }
  }

  if (opts.passOrder) {
    for (const [offset, features] of [...byOffset.entries()].sort((a, b) => a[0] - b[0])) {
      if (features.size <= 1) continue;
      const allowed = Object.hasOwn(legacyOffsets, offset) ? legacyOffsets[offset] : undefined;
      const allowedSet = allowed ? new Set(allowed) : null;
      if (allowedSet !== null && [...features.keys()].every((feat) => allowedSet.has(feat)))
        continue;
      const sorted = [...features.entries()].sort((a, b) => a[0].localeCompare(b[0]));
      const sites = sorted.map(([feat, loc]) => `${feat} (${loc})`).join(', ');
      for (const [feat, loc] of sorted) {
        if (allowedSet?.has(feat)) continue;
        errors.push(
          `${loc}: duplicate PASS_ORDER.clouds + ${offset} (${310 + offset}) collides across render passes: ${sites}`,
        );
      }
    }
  }

  return errors;
}

/** Rule 1: Flag duplicate `PASS_ORDER.clouds + N` assignments across `packages/render/src/<feature>/*.ts`. */
export const checkPassOrderUniqueness = (
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
): string[] =>
  scanRenderDirectory(root, allowlists, { passOrder: true, renderHygiene: false, ringGen: false });

/** Rule 2: Require `applySharedColorViewport` alongside `beginRenderPass(` and ban `performance.now()` in `encode()`. */
export const checkRenderPassHygiene = (
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
): string[] =>
  scanRenderDirectory(root, allowlists, { passOrder: false, renderHygiene: true, ringGen: false });

/** Rule 3: Forbid legacy `ring.gen` / `ring?.gen` property access in `packages/render/src/**` (use `ring.generator`). */
export const checkRingGenProperty = (
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
): string[] =>
  scanRenderDirectory(root, allowlists, { passOrder: false, renderHygiene: false, ringGen: true });

/** Rule 4: Flag `Math.floor(ctx.tilesAround0 / step)` inside `packages/worldgen/src/generators/*.ts`. */
export function checkWorldgenNonPotWrap(
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
): string[] {
  const genDir = join(root, 'packages/worldgen/src/generators');
  if (!existsSync(genDir)) return [];
  const allow = allowlists.worldgenNonPotWrap ?? LEGACY_WORLDGEN_NON_POT_WRAP_ALLOWLIST;
  const errors: string[] = [];

  for (const entry of readdirSync(genDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) continue;
    const file = join(genDir, entry.name);
    const raw = readSnapshotText(file);
    if (!raw.includes('tilesAround0')) continue;
    const rel = toPosix(relative(root, file));
    const code = readSnapshotStrippedCode(file, stripNonCode);
    const lines: number[] = [];
    for (const m of code.matchAll(FLOOR_TILES_AROUND_RE)) {
      lines.push(lineAt(code, m.index ?? 0));
    }
    const allowed = Object.hasOwn(allow, rel) ? (allow[rel] ?? 0) : 0;
    for (const line of lines.slice(allowed)) {
      errors.push(
        `${rel}:${line}: unsafe non-PoT coarse-LOD wrap 'Math.floor(tilesAround0 / step)'; guard with 'ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts'`,
      );
    }
  }
  return errors;
}

type CssSpecificity = readonly [number, number, number];

interface ParsedCssRule {
  readonly isForced: boolean;
  readonly selectors: readonly string[];
  readonly decls: string;
  readonly line: number;
}

function findTopLevelBreak(sel: string, stopRe: RegExp, fromLast: boolean): number[] {
  const hits: number[] = [];
  let paren = 0;
  let bracket = 0;
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i] as string;
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (paren === 0 && bracket === 0 && stopRe.test(ch)) {
      if (fromLast) hits[0] = i;
      else hits.push(i);
    }
  }
  return hits;
}

function splitCssSelectors(selText: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const idx of findTopLevelBreak(selText, /,/, false)) {
    const part = selText.slice(start, idx).trim();
    if (part) out.push(part);
    start = idx + 1;
  }
  const tail = selText.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

const subjectCssCompound = (sel: string): string =>
  sel.slice((findTopLevelBreak(sel, /[\s>+~]/, true)[0] ?? -1) + 1);

const compareSpecificity = (x: CssSpecificity, y: CssSpecificity): number =>
  x[0] - y[0] || x[1] - y[1] || x[2] - y[2];

function stripPseudoWrapperArgs(
  sel: string,
  fnNames: readonly string[],
  onArgs: (argsText: string) => void,
): string {
  let out = '';
  let i = 0;
  while (i < sel.length) {
    let matchedName = '';
    for (const fn of fnNames) {
      if (sel.startsWith(fn, i)) {
        matchedName = fn;
        break;
      }
    }
    if (!matchedName) {
      out += sel[i];
      i++;
      continue;
    }
    const openParen = i + matchedName.length - 1;
    const closeParen = findMatchingDelim(sel, openParen, '(', ')');
    if (closeParen === -1) {
      out += sel[i];
      i++;
      continue;
    }
    onArgs(sel.slice(openParen + 1, closeParen));
    out += ' ';
    i = closeParen + 1;
  }
  return out;
}

function selectorSpecificity(sel: string): CssSpecificity {
  let a = 0;
  let b = 0;
  let c = 0;

  let s = stripPseudoWrapperArgs(sel, [':where('], () => {});
  s = stripPseudoWrapperArgs(s, [':is(', ':not(', ':has('], (argsText) => {
    let best: CssSpecificity = [0, 0, 0];
    for (const arg of splitCssSelectors(argsText)) {
      const argSpec = selectorSpecificity(arg);
      if (compareSpecificity(argSpec, best) > 0) best = argSpec;
    }
    a += best[0];
    b += best[1];
    c += best[2];
  });

  for (const [re, slot] of [
    [/::[a-zA-Z_-][a-zA-Z0-9_-]*/g, 2],
    [/\[[^\]]*\]/g, 1],
    [/#[a-zA-Z_-][a-zA-Z0-9_-]*/g, 0],
    [/\.[a-zA-Z_-][a-zA-Z0-9_-]*/g, 1],
    [/:[a-zA-Z_-][a-zA-Z0-9_-]*/g, 1],
  ] as const) {
    s = s.replace(re, () => {
      if (slot === 0) a++;
      else if (slot === 1) b++;
      else c++;
      return ' ';
    });
  }
  for (const tok of s.split(/[\s>+~]+/)) {
    if (!tok || tok === '*' || tok === 'EXPR') continue;
    if (/^[a-zA-Z][a-zA-Z0-9-]*$/.test(tok)) c++;
  }
  return [a, b, c];
}

function extractCssRules(
  blockText: string,
  blockOffset: number,
  fullCss: string,
  isForced: boolean,
  out: ParsedCssRule[],
  fcLines: number[],
): void {
  let pos = 0;
  while (pos < blockText.length) {
    const open = blockText.indexOf('{', pos);
    if (open === -1) break;
    const close = findMatchingDelim(blockText, open, '{', '}');
    if (close === -1) break;
    const header = blockText.slice(pos, open).trim();
    const body = blockText.slice(open + 1, close);
    const absOpen = blockOffset + open;
    if (header.startsWith('@')) {
      const innerForced = FORCED_COLORS_MEDIA_HEADER_RE.test(header);
      if (innerForced) fcLines.push(lineAt(fullCss, absOpen));
      if (!header.startsWith('@keyframes') && !header.startsWith('@-webkit-keyframes')) {
        extractCssRules(body, absOpen + 1, fullCss, isForced || innerForced, out, fcLines);
      }
    } else if (header.length > 0) {
      out.push({
        isForced,
        selectors: splitCssSelectors(header),
        decls: body,
        line: lineAt(fullCss, absOpen),
      });
    }
    pos = close + 1;
  }
}

interface ForcedColorsScanOptions {
  readonly buttons: boolean;
  readonly states: boolean;
}

function scanForcedColorsCss(
  root: string,
  allowlists: PrQualityGuardAllowlists,
  dirs: readonly string[],
  opts: ForcedColorsScanOptions,
): string[] {
  const btnAllow = allowlists.forcedColorsButtons ?? LEGACY_FORCED_COLORS_BUTTON_ALLOWLIST;
  const specAllow =
    allowlists.forcedColorsSpecificity ?? LEGACY_FORCED_COLORS_SPECIFICITY_ALLOWLIST;
  const focusAllow = allowlists.forcedColorsFocus ?? LEGACY_FORCED_COLORS_FOCUS_ALLOWLIST;
  const errors: string[] = [];

  for (const dir of dirs) {
    for (const file of listRuntimeCssOrTsFiles(join(root, dir))) {
      const raw = readSnapshotText(file);
      if (!raw.includes('forced-colors')) continue;
      const rel = toPosix(relative(root, file));
      const cssText = flattenCssStringsPreserveLines(raw, file.endsWith('.css'));
      const rules: ParsedCssRule[] = [];
      const fcLines: number[] = [];
      extractCssRules(cssText, 0, cssText, false, rules, fcLines);
      const fcRules = rules.filter((r) => r.isForced);
      if (fcRules.length === 0) continue;

      if (opts.buttons) {
        const badLines: number[] = [];
        for (const r of fcRules) {
          const joined = r.selectors.join(', ');
          if (FORCED_COLORS_BTN_SELECTOR_RE.test(joined) && FORCED_COLORS_CANVAS_RE.test(r.decls)) {
            badLines.push(r.line);
          }
        }
        const allowed = Object.hasOwn(btnAllow, rel) ? (btnAllow[rel] ?? 0) : 0;
        for (const line of badLines.slice(allowed)) {
          errors.push(
            `${rel}:${line}: @media (forced-colors: active) button rule uses Canvas/CanvasText instead of ButtonFace/ButtonText`,
          );
        }
      }

      if (opts.states) {
        const nonFcRules = rules.filter((r) => !r.isForced);
        const specHits = new Map<string, string>();

        for (const rOut of nonFcRules) {
          if (!FORCED_COLORS_VISUAL_PROP_RE.test(rOut.decls)) continue;
          for (const sOut of rOut.selectors) {
            const subjOut = subjectCssCompound(sOut);
            const sm = FORCED_COLORS_STATE_RE.exec(subjOut);
            if (!sm) continue;
            const specOut = selectorSpecificity(sOut);
            if (specOut[0] === 0 && specOut[1] < 2) continue;
            const stateRaw = sm[1] ?? sm[0];
            const stateTok = stateRaw.startsWith('[')
              ? (stateRaw.split('=')[0]?.replace(/\]$/, '') ?? stateRaw)
              : stateRaw;
            const classes: readonly string[] = subjOut.match(CSS_CLASS_TOKEN_RE) ?? [];
            for (const cls of classes) {
              const fcLowRule = fcRules.find((rf) =>
                rf.selectors.some((sf) => {
                  const sCls: readonly string[] =
                    subjectCssCompound(sf).match(CSS_CLASS_TOKEN_RE) ?? [];
                  return (
                    sCls.includes(cls) && compareSpecificity(selectorSpecificity(sf), specOut) < 0
                  );
                }),
              );
              if (!fcLowRule) continue;

              const fcCovered = fcRules.some((rf) =>
                rf.selectors.some((sf) => {
                  const subjFc = subjectCssCompound(sf);
                  const sCls: readonly string[] = subjFc.match(CSS_CLASS_TOKEN_RE) ?? [];
                  if (!sCls.includes(cls) && !subjFc.includes(`button${stateTok}`)) return false;
                  const fcSpec = selectorSpecificity(sf);
                  return (
                    compareSpecificity(fcSpec, specOut) >= 0 &&
                    (sf.includes(stateTok) || compareSpecificity(fcSpec, specOut) > 0)
                  );
                }),
              );
              if (!fcCovered) {
                const key = `${cls}${stateTok}`;
                if (!specHits.has(key)) {
                  specHits.set(
                    key,
                    `${rel}:${fcLowRule.line}: @media (forced-colors: active) rule for '${cls}' (${selectorSpecificity(fcLowRule.selectors[0] ?? cls).join(',')}) is overridden by '${sOut}' (${specOut.join(',')}) at line ${rOut.line}; match state specificity inside @media (forced-colors: active)`,
                  );
                }
              }
            }
          }
        }

        const specAllowed = Object.hasOwn(specAllow, rel) ? (specAllow[rel] ?? 0) : 0;
        for (const msg of [...specHits.values()].slice(specAllowed)) {
          errors.push(msg);
        }

        const isInteractive =
          INTERACTIVE_DOM_RE.test(raw) ||
          rules.some((r) => r.selectors.some((s) => INTERACTIVE_CSS_SELECTOR_RE.test(s)));
        if (isInteractive) {
          const hasFocusHighlight = fcRules.some(
            (r) =>
              r.selectors.some((s) => s.includes(':focus-visible')) &&
              HIGHLIGHT_TOKEN_RE.test(r.decls),
          );
          if (!hasFocusHighlight) {
            const focusAllowed = Object.hasOwn(focusAllow, rel) ? (focusAllow[rel] ?? 0) : 0;
            if (focusAllowed < 1) {
              const focusLine = fcLines[0] ?? 1;
              errors.push(
                `${rel}:${focusLine}: interactive @media (forced-colors: active) styles lack a ':focus-visible' rule using 'Highlight'`,
              );
            }
          }
        }
      }
    }
  }

  return errors;
}

/** Rule 5a: Flag `@media (forced-colors: active)` button CSS rules using `Canvas`/`CanvasText`. */
export const checkForcedColorsButtons = (
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
  dirs: readonly string[] = ['apps/web/src', 'packages/ui/src'],
): string[] => scanForcedColorsCss(root, allowlists, dirs, { buttons: true, states: false });

/** Rule 5b: Flag `@media (forced-colors: active)` specificity overrides and missing `:focus-visible` `Highlight`. */
export const checkForcedColorsStates = (
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
  dirs: readonly string[] = ['apps/web/src', 'packages/ui/src'],
): string[] => scanForcedColorsCss(root, allowlists, dirs, { buttons: false, states: true });

/** Runs all 5 static PR quality guards across the repository (`Closes #3110`). */
export const checkPrQualityGuards = (
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
): string[] => [
  ...scanRenderDirectory(root, allowlists, {
    passOrder: true,
    renderHygiene: true,
    ringGen: true,
  }),
  ...checkWorldgenNonPotWrap(root, allowlists),
  ...scanForcedColorsCss(root, allowlists, ['apps/web/src', 'packages/ui/src'], {
    buttons: true,
    states: true,
  }),
];

export type ReviewPillar =
  | 'correctness'
  | 'performance'
  | 'security'
  | 'visual-fidelity'
  | 'a11y-mobile'
  | 'architecture-bloat';

const PILLAR_ORDER: readonly ReviewPillar[] = [
  'correctness',
  'performance',
  'security',
  'visual-fidelity',
  'a11y-mobile',
  'architecture-bloat',
];

const CODE_PATH_RE = /^(?:apps|packages|tools)\/|\.(?:[cm]?[jt]sx?|wgsl|wat|jsonc?|toml|ya?ml)$/;
const CODE_ROOT_FILES = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'workspace-tasks.json',
  'biome.json',
]);
const SECURITY_DEEP_RE =
  /^(?:apps\/collector|packages\/mcp|tools\/mcp-explorer)\/|wrangler\.jsonc$|auth/i;

function normalizeRepoPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

/** Deterministic path-triggered review matrix (`#5447`), never suppressing baseline `#5351` verdicts. */
export function pillarsForPaths(paths: readonly string[]): ReviewPillar[] {
  const active = new Set<ReviewPillar>(['correctness', 'performance', 'security']);
  for (const raw of paths) {
    const p = normalizeRepoPath(raw);
    if (!p) continue;
    if (
      p.startsWith('packages/render/') ||
      p.startsWith('assets/') ||
      p.endsWith('.wgsl') ||
      p === 'docs/design/33-visual-target.md' ||
      p === 'docs/design/34-rendering-architecture.md'
    ) {
      active.add('visual-fidelity');
      active.add('performance');
    }
    if (
      p.startsWith('packages/ui/') ||
      p.startsWith('apps/web/src/') ||
      p === 'apps/web/index.html' ||
      p === 'docs/design/30-accessibility.md'
    ) {
      active.add('a11y-mobile');
    }
    if (CODE_PATH_RE.test(p) || CODE_ROOT_FILES.has(p)) {
      active.add('architecture-bloat');
    }
  }
  return PILLAR_ORDER.filter((pillar) => active.has(pillar));
}

/** Emits a compact deduplicated Markdown review checklist for `paths` (`#5447`). */
export function formatReviewMatrixPrompt(paths: readonly string[]): string {
  const normalized = paths.map(normalizeRepoPath).filter(Boolean);
  const pillars = pillarsForPaths(normalized);
  const hasRender = pillars.includes('visual-fidelity');
  const hasCollectorSecurity = normalized.some(
    (p) => SECURITY_DEEP_RE.test(p) || p === 'docs/design/40-security-and-agent-threat-model.md',
  );

  const sections: Record<ReviewPillar, string> = {
    correctness:
      '### 1. Correctness\n- Verify edge cases, deterministic state/seeds, error isolation, and real regression tests.',
    performance: hasRender
      ? '### 2. Performance\n- Verify GPU frame/pass timing budgets, hot-path zero-alloc discipline, lazy `import()` boundaries, and cold-boot gzip impact.'
      : '### 2. Performance\n- Check hot-path allocations, cold-boot/bundle budgets, and uncached check/test timings.',
    security: hasCollectorSecurity
      ? '### 3. Security\n- Audit trust-boundary input validation, Access/CORS/COEP headers, XSS safety, and cross-player agent/MCP isolation.'
      : '### 3. Security\n- Verify trust-boundary validation, XSS safety (`textContent`/`createElement`), and zero leaked secrets or bypasses.',
    'visual-fidelity':
      '### 4. Visual Fidelity & Subtlety\n- Confirm serene-world palette/tone restraint (subtle, zero garish clutter/seams), light continuity, and PNG inspection on reference vantages.',
    'a11y-mobile':
      '### 5. Accessibility & Mobile Ergonomics\n- Check `>= 44x44` tap targets, `0.875rem` base HUD type, `390x844` above-the-fold layout, forced-colors (`ButtonFace`/`ButtonText` + `:focus-visible` `Highlight`), `prefers-reduced-motion`, and keyboard/AT parity.',
    'architecture-bloat':
      '### 6. Architecture & Anti-Bloat\n- Keep modules single-purpose (`<= 600` LOC / no legacy growth), avoid duplicated registries, keep lazy boundaries intact, and leave zero dead exports.',
  };

  return pillars.map((p) => sections[p]).join('\n\n');
}

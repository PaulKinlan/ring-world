// Permanent static guard enforcing the canonical HUD stacking ladder (Refs #4734) across
// non-test runtime TypeScript and CSS modules under `apps/web/src/**`.
//
// Canonical rungs (defined in `apps/web/src/hud/z-ladder.ts`):
//   0..9  world / canvas overlays (arch sightlines, notable features, targeting)
//   15    resting `document.body` launcher pills (`15` or `var(--aw-z-hud-pill, 15)`)
//   30    `#arcward-ui` root at rest (reserved exclusively for `apps/web/src/hud/z-ladder.ts`)
//   50    open non-modal `document.body` drawers (`50` or `var(--aw-z-hud-popover, 50)`)
//   60    `#arcward-ui` root while a flyout/drawer is open (reserved for `hud/z-ladder.ts`)
//
// Any hardcoded raw `z-index` (in CSS files, TS CSS strings/templates, or DOM `style.zIndex` /
// `style.setProperty('z-index', ...)`) outside the canonical ladder is rejected unless the file
// is in the explicit small system-overlay allowlist or capped in the pre-#4734 legacy allowlist.
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { regexMayStart } from './determinism.ts';
import { stripCommentsPreserveStrings } from './no-aw-ui-hidden.ts';
import { readSnapshotText } from './snapshot.ts';

export const HUD_Z_LADDER_DIRS = ['apps/web/src'] as const;

export const HUD_Z_WORLD_MIN = 0;
export const HUD_Z_WORLD_MAX = 9;
export const HUD_Z_REST_PILL = 15;
export const HUD_Z_OPEN_DRAWER = 50;

/**
 * Explicit small allowlist of system-level overlays and the ladder stylesheet owner itself.
 * Trailing `/` entries match directory prefixes; file paths match exact POSIX relative paths.
 */
export const HUD_Z_SYSTEM_ALLOWLIST: readonly string[] = [
  'apps/web/src/bench/phone/',
  'apps/web/src/mobile/quality/unsupported.ts',
  'apps/web/src/perf-offer/',
  'apps/web/src/mobile/shell.ts',
  'apps/web/src/fallback/',
  'apps/web/src/integration/shader-debug-overlay.ts',
  'apps/web/src/hud/z-ladder.ts',
] as const;

/**
 * Strictly-capped pre-#4734 legacy non-ladder `z-index` counts remaining after `#4742` + `#4744`.
 * Zero occurrences are allowed anywhere else; removing legacy occurrences passes automatically so
 * follow-up cleanup PRs can burn this table down to empty without merge conflicts.
 */
export const LEGACY_HUD_Z_ALLOWLIST: Readonly<Record<string, number>> = {
  // Pre-#4734 low-tier HUD pills (10..14 — strictly below `#arcward-ui` at 30).
  'apps/web/src/digging/boot.ts': 2,
  'apps/web/src/habitat-telemetry/boot.ts': 1,
  'apps/web/src/perf-profiler/boot.ts': 1,
  'apps/web/src/photo-mode/ui.ts': 1,
  'apps/web/src/scale-guide/overlay.ts': 1,
  'apps/web/src/sky-patrol/overlay.ts': 1,
  'apps/web/src/starwell-beams/boot.ts': 1,
  'apps/web/src/survival/field-hud.ts': 1,
  // Pre-#4734 secondary pointer-events:none full-screen effect overlays.
  'apps/web/src/photo-studio/boot.ts': 1,
  'apps/web/src/quick-jump/boot.ts': 1,
  'apps/web/src/weather/profiles.ts': 1,
};

export interface HudZLadderOptions {
  readonly dirs?: readonly string[];
  readonly systemAllowlist?: readonly string[];
  readonly legacyAllowlist?: Readonly<Record<string, number>>;
}

export interface HudZViolation {
  readonly line: number;
  readonly value: string;
}

const CSS_KEYWORDS = new Set(['', 'auto', 'inherit', 'initial', 'unset', 'revert', 'revert-layer']);

const INT_RE = /^[+-]?\d+$/;
const IMPORTANT_SUFFIX_RE = /\s*!\s*important\s*$/i;
const CANONICAL_VAR_RE = /^var\(\s*(--aw-z-hud-[a-z0-9-]+)(?:\s*,\s*([^)]+))?\s*\)$/i;
const CSS_Z_INDEX_RE = /(?<![A-Za-z0-9_-])z-index\s*:\s*([^;}\n\r]*)/gi;
const HAS_Z_TOKEN_RE = /z-index|zIndex/i;
const HAS_CSS_Z_RE = /z-index/i;
const LOCAL_CONST_RE = /\bconst\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=\n]+)?=\s*([^;\n]+)/g;
const STYLE_Z_ASSIGN_RE = /\.\s*style\s*\.\s*zIndex\s*=(?!=)\s*([^;\n]+)/g;
const STYLE_SET_PROP_RE =
  /\.\s*style\s*\.\s*setProperty\s*\(\s*(['"`])z-index\1\s*,\s*([^,)\n]+)/gi;

interface LiteralSpan {
  readonly text: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly followedByExpr?: {
    readonly expr: string;
    readonly startIndex: number;
  };
}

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

/** Strips CSS `/* ... *\/` comments while keeping newlines and byte offsets intact. */
function stripCssBlockComments(text: string): string {
  if (!text.includes('/*')) return text;
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (text[i] === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      for (; i < stop; i++) {
        out += text[i] === '\n' ? '\n' : ' ';
      }
      continue;
    }
    out += text[i] as string;
    i++;
  }
  return out;
}

/** Returns true if a numeric rung sits on the canonical HUD ladder (`0..9`, `15`, or `50`). */
export function isAllowedHudZNumber(n: number): boolean {
  if (!Number.isInteger(n)) return false;
  return (
    (n >= HUD_Z_WORLD_MIN && n <= HUD_Z_WORLD_MAX) ||
    n === HUD_Z_REST_PILL ||
    n === HUD_Z_OPEN_DRAWER
  );
}

/**
 * Validates a CSS `z-index` value token against the canonical HUD stacking ladder:
 * - CSS reset keywords (`auto`, `inherit`, `initial`, `unset`, `revert`, `revert-layer`, or empty `''`)
 * - Raw integers in `0..9` (world overlays), `15` (rest pill), or `50` (open drawer)
 * - Canonical `var(--aw-z-hud-*)` tokens (with optional canonical integer fallback:
 *   `--aw-z-hud-pill` fallback must be `15`, `--aw-z-hud-popover` fallback must be `50`,
 *   and any other `--aw-z-hud-*` fallback must be in `0..9`, `15`, or `50`).
 */
export function isAllowedHudZValue(rawValue: string): boolean {
  const cleaned = rawValue.trim().replace(IMPORTANT_SUFFIX_RE, '').trim();
  if (CSS_KEYWORDS.has(cleaned.toLowerCase())) return true;

  if (INT_RE.test(cleaned)) {
    return isAllowedHudZNumber(Number.parseInt(cleaned, 10));
  }

  const varMatch = CANONICAL_VAR_RE.exec(cleaned);
  if (!varMatch) return false;

  const token = (varMatch[1] ?? '').toLowerCase();
  const fallback = varMatch[2]?.trim();
  if (fallback === undefined) return true;
  if (!INT_RE.test(fallback)) return false;

  const fallbackNum = Number.parseInt(fallback, 10);
  if (token === '--aw-z-hud-pill') return fallbackNum === HUD_Z_REST_PILL;
  if (token === '--aw-z-hud-popover') return fallbackNum === HUD_Z_OPEN_DRAWER;
  return isAllowedHudZNumber(fallbackNum);
}

/** Checks whether a POSIX repo-relative file path is covered by `systemAllowlist`. */
export function isSystemOverlayAllowed(
  relPath: string,
  systemAllowlist: readonly string[] = HUD_Z_SYSTEM_ALLOWLIST,
): boolean {
  const posix = toPosix(relPath);
  for (const entry of systemAllowlist) {
    if (entry.endsWith('/')) {
      if (posix.startsWith(entry)) return true;
    } else if (posix === entry) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts string and template-literal text spans from comment-stripped TypeScript source while
 * tracking `${...}` interpolations and producing a parallel string with literal bodies blanked out
 * (newlines preserved) so JS-level `style.zIndex` checks never match inside string literals.
 */
function scanTsSource(code: string): { spans: LiteralSpan[]; codeOutsideStrings: string } {
  const spans: LiteralSpan[] = [];
  let outside = '';
  const n = code.length;
  let i = 0;

  interface TemplateFrame {
    braceDepth: number;
    exprStart: number;
    pendingSpanIndex: number;
  }

  const templates: TemplateFrame[] = [];
  let inTemplate = false;
  let tplStart = 0;

  while (i < n) {
    const c = code[i] as string;
    const d = code[i + 1];

    if (inTemplate) {
      if (c === '\\') {
        if (i + 1 < n) {
          outside += code[i + 1] === '\n' ? ' \n' : '  ';
          i += 2;
        } else {
          outside += ' ';
          i++;
        }
      } else if (c === '`') {
        spans.push({ text: code.slice(tplStart, i), startIndex: tplStart, endIndex: i });
        inTemplate = false;
        outside += '`';
        i++;
      } else if (c === '$' && d === '{') {
        const spanIndex = spans.length;
        spans.push({ text: code.slice(tplStart, i), startIndex: tplStart, endIndex: i });
        inTemplate = false;
        templates.push({ braceDepth: 0, exprStart: i + 2, pendingSpanIndex: spanIndex });
        outside += '${';
        i += 2;
      } else {
        outside += c === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    if (c === '/' && d !== '/' && d !== '*' && regexMayStart(outside)) {
      outside += c;
      i++;
      let inClass = false;
      while (i < n && code[i] !== '\n' && (inClass || code[i] !== '/')) {
        if (code[i] === '\\' && i + 1 < n && code[i + 1] !== '\n') {
          outside += '  ';
          i += 2;
          continue;
        }
        if (code[i] === '[') inClass = true;
        else if (code[i] === ']') inClass = false;
        outside += ' ';
        i++;
      }
      if (i < n && code[i] === '/') {
        outside += '/';
        i++;
      }
      continue;
    }

    if (c === "'" || c === '"') {
      const start = i + 1;
      outside += c;
      i++;
      while (i < n && code[i] !== c && code[i] !== '\n') {
        if (code[i] === '\\' && i + 1 < n) {
          outside += code[i + 1] === '\n' ? ' \n' : '  ';
          i += 2;
          continue;
        }
        outside += ' ';
        i++;
      }
      spans.push({ text: code.slice(start, i), startIndex: start, endIndex: i });
      if (i < n && code[i] === c) {
        outside += c;
        i++;
      }
      continue;
    }

    if (c === '`') {
      inTemplate = true;
      tplStart = i + 1;
      outside += '`';
      i++;
      continue;
    }

    if (templates.length > 0) {
      const top = templates[templates.length - 1] as TemplateFrame;
      if (c === '{') {
        top.braceDepth++;
      } else if (c === '}') {
        if (top.braceDepth === 0) {
          const prev = spans[top.pendingSpanIndex];
          if (prev) {
            spans[top.pendingSpanIndex] = {
              ...prev,
              followedByExpr: {
                expr: code.slice(top.exprStart, i),
                startIndex: top.exprStart,
              },
            };
          }
          templates.pop();
          inTemplate = true;
          tplStart = i + 1;
          outside += '}';
          i++;
          continue;
        }
        top.braceDepth--;
      }
    }

    outside += c;
    i++;
  }

  return { spans, codeOutsideStrings: outside };
}

function unquoteSimpleLiteral(expr: string): string | null {
  const s = expr.trim();
  if (s.length < 2) return null;
  const q = s[0];
  if ((q !== "'" && q !== '"' && q !== '`') || s[s.length - 1] !== q) return null;
  const body = s.slice(1, -1);
  if (q === '`' && body.includes('${')) return null;
  if (body.includes(q)) return null;
  return body;
}

/** Ladder constants reserved exclusively for `apps/web/src/hud/z-ladder.ts` (`#arcward-ui`). */
const RESERVED_UI_ROOT_CONSTS: Readonly<Record<string, string>> = {
  HUD_Z_UI_ROOT: '30',
  HUD_Z_UI_ROOT_OPEN: '60',
};

/** Collects unambiguous local `const NAME = <literal>` bindings for resolving interpolated z-indices. */
function collectLocalLiteralConsts(codeWithStrings: string): Map<string, string | null> {
  const map = new Map<string, string | null>(Object.entries(RESERVED_UI_ROOT_CONSTS));
  for (const m of codeWithStrings.matchAll(LOCAL_CONST_RE)) {
    const name = m[1] ?? '';
    const rhs = (m[2] ?? '')
      .trim()
      .replace(/\s+as\s+const\s*$/, '')
      .trim();
    if (!name || !rhs) continue;
    let value: string | null = null;
    if (INT_RE.test(rhs)) {
      value = rhs;
    } else {
      const str = unquoteSimpleLiteral(rhs);
      if (str !== null) value = str;
    }
    if (value === null) continue;
    if (map.has(name) && map.get(name) !== value) {
      map.set(name, null);
    } else if (!map.has(name)) {
      map.set(name, value);
    }
  }
  return map;
}

/** Trims unbalanced trailing closing delimiters (`}` / `)`) from single-line JS statement RHS slices. */
function trimTrailingStatementDelimiters(raw: string): string {
  let s = raw.trim();
  while (s.endsWith('}') || s.endsWith(')')) {
    const close = s[s.length - 1];
    const open = close === '}' ? '{' : '(';
    let balance = 0;
    let quote: string | null = null;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i] as string;
      if (quote) {
        if (ch === '\\') i++;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') quote = ch;
      else if (ch === open) balance++;
      else if (ch === close) balance--;
    }
    if (balance < 0) {
      s = s.slice(0, -1).trim();
    } else {
      break;
    }
  }
  return s;
}

/**
 * Extracts static candidate `z-index` literal values from a simple JS expression:
 * numeric literals (`26`), string literals (`'26'`), `String(26)`, single-expr templates (`` `${26}` ``),
 * local `const` identifiers, and ternary branches (`cond ? '15' : '50'`).
 * Dynamic/unknown expressions return `[]`.
 */
function extractStaticExprValues(
  rawExpr: string,
  localConsts: ReadonlyMap<string, string | null>,
  depth = 0,
): string[] {
  if (depth > 4) return [];
  let expr = trimTrailingStatementDelimiters(rawExpr)
    .replace(/\s+as\s+[A-Za-z_$][\w$<>|&\s]*$/, '')
    .trim();
  while (expr.startsWith('(') && expr.endsWith(')')) {
    const inner = expr.slice(1, -1).trim();
    if (!inner) break;
    expr = inner;
  }
  if (!expr) return [];

  // `String(<inner>)`
  const stringCall = /^String\s*\((.+)\)$/.exec(expr);
  if (stringCall?.[1]) {
    return extractStaticExprValues(stringCall[1], localConsts, depth + 1);
  }

  // Single-interpolation template literal: `` `${expr}` ``
  if (expr.startsWith('`${') && expr.endsWith('}`')) {
    const inner = expr.slice(3, -2);
    if (!inner.includes('`') && !inner.includes('${')) {
      return extractStaticExprValues(inner, localConsts, depth + 1);
    }
  }

  // Simple numeric literal.
  if (INT_RE.test(expr)) return [expr];

  // Simple quoted string / non-interpolated template literal.
  const quoted = unquoteSimpleLiteral(expr);
  if (quoted !== null) return [quoted];

  // Simple identifier bound to an unambiguous local numeric/string literal constant.
  if (/^[A-Za-z_$][\w$]*$/.test(expr)) {
    const resolved = localConsts.get(expr);
    return resolved !== undefined && resolved !== null ? [resolved] : [];
  }

  // Simple top-level ternary `cond ? a : b` (check both branches).
  const qIdx = expr.indexOf('?');
  if (qIdx !== -1) {
    const rest = expr.slice(qIdx + 1);
    const colonIdx = findTopLevelColon(rest);
    if (colonIdx !== -1) {
      const a = rest.slice(0, colonIdx);
      const b = rest.slice(colonIdx + 1);
      return [
        ...extractStaticExprValues(a, localConsts, depth + 1),
        ...extractStaticExprValues(b, localConsts, depth + 1),
      ];
    }
  }

  return [];
}

function findTopLevelColon(s: string): number {
  let paren = 0;
  let quote: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] as string;
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '(') {
      paren++;
    } else if (ch === ')') {
      paren = Math.max(0, paren - 1);
    } else if (ch === ':' && paren === 0) {
      return i;
    }
  }
  return -1;
}

/**
 * Inspects a single runtime `.ts` or `.css` file source string and returns every HUD stacking
 * ladder violation (1-based line number and offending raw value).
 */
export function checkHudZLadderInSource(raw: string, isCss: boolean): HudZViolation[] {
  if (!HAS_Z_TOKEN_RE.test(raw)) {
    return [];
  }

  const violations: HudZViolation[] = [];
  const stripped = stripCommentsPreserveStrings(raw, isCss);

  if (isCss) {
    for (const m of stripped.matchAll(CSS_Z_INDEX_RE)) {
      const val = (m[1] ?? '').trim();
      if (!val) continue;
      if (!isAllowedHudZValue(val)) {
        violations.push({ line: lineAt(stripped, m.index ?? 0), value: val });
      }
    }
    return violations;
  }

  const { spans, codeOutsideStrings } = scanTsSource(stripped);
  const localConsts = collectLocalLiteralConsts(stripped);

  // 1. CSS `z-index: ...` declarations inside string and template literals.
  for (const span of spans) {
    if (!HAS_CSS_Z_RE.test(span.text)) continue;
    const cleanSpan = stripCssBlockComments(span.text);
    for (const m of cleanSpan.matchAll(CSS_Z_INDEX_RE)) {
      const matchStart = m.index ?? 0;
      const matchEnd = matchStart + m[0].length;
      const val = (m[1] ?? '').trim();

      if (val === '' && matchEnd === cleanSpan.length && span.followedByExpr) {
        const candidates = extractStaticExprValues(span.followedByExpr.expr, localConsts);
        for (const cand of candidates) {
          if (!isAllowedHudZValue(cand)) {
            violations.push({
              line: lineAt(stripped, span.followedByExpr.startIndex),
              value: cand,
            });
          }
        }
        continue;
      }

      if (!val) continue;
      if (!isAllowedHudZValue(val)) {
        violations.push({
          line: lineAt(stripped, span.startIndex + matchStart),
          value: val,
        });
      }
    }
  }

  // 2. DOM `el.style.zIndex = <expr>` assignments outside string literals.
  if (codeOutsideStrings.includes('zIndex')) {
    for (const m of codeOutsideStrings.matchAll(STYLE_Z_ASSIGN_RE)) {
      const idx = m.index ?? 0;
      const eqPos = stripped.indexOf('=', idx);
      if (eqPos === -1) continue;
      const rhsEnd = idx + m[0].length;
      const rawRhs = stripped.slice(eqPos + 1, rhsEnd).trim();
      const candidates = extractStaticExprValues(rawRhs, localConsts);
      for (const cand of candidates) {
        if (!isAllowedHudZValue(cand)) {
          violations.push({ line: lineAt(stripped, idx), value: cand });
        }
      }
    }
  }

  // 3. DOM `el.style.setProperty('z-index', <expr>)` calls outside string literals.
  if (codeOutsideStrings.includes('setProperty')) {
    for (const m of stripped.matchAll(STYLE_SET_PROP_RE)) {
      const idx = m.index ?? 0;
      // Ignore matches occurring inside a string literal.
      if (codeOutsideStrings[idx] !== '.') continue;
      const rawValExpr = (m[2] ?? '').trim();
      const candidates = extractStaticExprValues(rawValExpr, localConsts);
      for (const cand of candidates) {
        if (!isAllowedHudZValue(cand)) {
          violations.push({ line: lineAt(stripped, idx), value: cand });
        }
      }
    }
  }

  violations.sort((a, b) => a.line - b.line);
  return violations;
}

/**
 * Runs the canonical HUD stacking ladder guard across every non-test `.ts`/`.css` module under
 * `dirs` (`apps/web/src/**` by default).
 */
export function checkHudZLadder(root: string, options: HudZLadderOptions = {}): string[] {
  const dirs = options.dirs ?? HUD_Z_LADDER_DIRS;
  const systemAllowlist = options.systemAllowlist ?? HUD_Z_SYSTEM_ALLOWLIST;
  const legacyAllowlist = options.legacyAllowlist ?? LEGACY_HUD_Z_ALLOWLIST;
  const errors: string[] = [];

  for (const dir of dirs) {
    for (const file of listRuntimeFiles(join(root, dir))) {
      const rel = toPosix(relative(root, file));
      if (isSystemOverlayAllowed(rel, systemAllowlist)) continue;

      const raw = readSnapshotText(file);
      const violations = checkHudZLadderInSource(raw, file.endsWith('.css'));
      if (violations.length === 0) continue;

      const allowed = Object.hasOwn(legacyAllowlist, rel) ? (legacyAllowlist[rel] ?? 0) : 0;
      for (const v of violations.slice(allowed)) {
        errors.push(
          `${rel}:${v.line}: raw z-index '${v.value}' is outside the canonical HUD ladder (allowed: 0..9 world, 15 rest pill, 50 open drawer, or var(--aw-z-hud-pill, 15) / var(--aw-z-hud-popover, 50); Refs #4734)`,
        );
      }
    }
  }

  return errors;
}

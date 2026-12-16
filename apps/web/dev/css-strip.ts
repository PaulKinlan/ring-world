// Build-only CSS template literal trim (#6868, Refs #5374):
// Strips CSS block comments (`/* ... */` outside quoted strings), leading/trailing indentation,
// and blank lines inside `*_CSS` / `*_STYLE` / `CSS` / `STYLE` template literals in
// `packages/ui/src/**` and `apps/web/src/**`, preserving CSS spacing inside `calc(...)`, `@media`,
// `url(...)`, quoted strings, and `${...}` template interpolations verbatim.
import type { Plugin } from 'vite';

const CSS_TARGET_RE = /(?:^|\/)(?:packages\/ui|apps\/web)\/src\/.+\.ts$/;
const EXCLUDED_TS_RE = /\.(?:d|test|browser\.test|bench|worker)\.ts$/;
const CSS_IDENT_RE = /^(?:[A-Z0-9_]+_(?:CSS|STYLE)|CSS|STYLE)$/;

/** True when Vite module `id` is a UI/web TypeScript source whose CSS literals should be stripped. */
export function isCssStripTargetId(id: string): boolean {
  if (!id || id.includes('?')) return false;
  const posix = id.replaceAll('\\', '/');
  return CSS_TARGET_RE.test(posix) && !EXCLUDED_TS_RE.test(posix);
}

function isIdentStart(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function isEscaped(src: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && src[i] === '\\'; i--) backslashes++;
  return (backslashes & 1) === 1;
}

/**
 * Strips CSS `/* ... * /` comments outside `'...'` and `"..."` strings inside one static
 * template quasi, inserting a single space when needed to prevent token gluing.
 */
function stripCssComments(quasi: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  let i = 0;
  while (i < quasi.length) {
    const ch = quasi[i] ?? '';
    if (quote !== null) {
      out += ch;
      if (ch === '\n' && !isEscaped(quasi, i)) {
        quote = null;
      } else if (ch === quote && !isEscaped(quasi, i)) {
        quote = null;
      }
      i++;
      continue;
    }
    if ((ch === '"' || ch === "'") && !isEscaped(quasi, i)) {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && quasi[i + 1] === '*') {
      const close = quasi.indexOf('*/', i + 2);
      if (close < 0) {
        out += quasi.slice(i);
        break;
      }
      const after = close + 2;
      const prev = out.length > 0 ? out[out.length - 1] : undefined;
      const next = after < quasi.length ? quasi[after] : undefined;
      if (prev !== undefined && next !== undefined && !/\s/.test(prev) && !/\s/.test(next)) {
        out += ' ';
      }
      i = after;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Strips CSS comments, indentation, and blank lines from one template literal quasi while
 * preserving boundary whitespace/newlines touching adjacent `${...}` interpolations.
 */
export function stripCssQuasi(quasi: string, hasPrevExpr: boolean, hasNextExpr: boolean): string {
  const noComments = stripCssComments(quasi);
  if (!hasPrevExpr && !hasNextExpr) {
    return noComments
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .join('\n');
  }

  const lines = noComments.split('\n');
  if (lines.length === 1) {
    const line = lines[0] ?? '';
    if (hasPrevExpr && hasNextExpr) return line;
    return hasPrevExpr ? line.trimEnd() : line.trimStart();
  }

  const kept: string[] = [];
  let leadNewline = false;
  let trailNewline = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    if (i === 0 && hasPrevExpr) {
      const trimmedEnd = raw.trimEnd();
      if (trimmedEnd.length === 0) {
        leadNewline = true;
      } else {
        kept.push(trimmedEnd);
      }
      continue;
    }
    if (i === lines.length - 1 && hasNextExpr) {
      const trimmedStart = raw.trimStart();
      if (trimmedStart.length === 0) {
        trailNewline = true;
      } else {
        kept.push(trimmedStart);
      }
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed.length > 0) kept.push(trimmed);
  }

  const body = kept.join('\n');
  if (leadNewline && trailNewline) return body.length > 0 ? `\n${body}\n` : '\n';
  if (leadNewline) return body.length > 0 ? `\n${body}` : '\n';
  if (trailNewline) return body.length > 0 ? `${body}\n` : '\n';
  return body;
}

function skipJsQuotedString(src: string, start: number): number {
  const quote = src[start];
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return src.length;
}

function skipJsTemplateExpression(src: string, start: number): number {
  let depth = 1;
  let i = start;
  while (i < src.length && depth > 0) {
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      i = skipJsQuotedString(src, i);
      continue;
    }
    if (ch === '`') {
      i = skipJsTemplateLiteral(src, i);
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      i = nl < 0 ? src.length : nl + 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2);
      i = close < 0 ? src.length : close + 2;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    i++;
  }
  return i;
}

function skipJsTemplateLiteral(src: string, start: number): number {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') return i + 1;
    if (ch === '$' && src[i + 1] === '{') {
      i = skipJsTemplateExpression(src, i + 2);
      continue;
    }
    i++;
  }
  return src.length;
}

interface ParsedTemplate {
  readonly quasis: readonly string[];
  readonly exprs: readonly string[];
  readonly end: number;
}

function parseTemplateLiteral(src: string, backtickIdx: number): ParsedTemplate | null {
  const quasis: string[] = [];
  const exprs: string[] = [];
  let quasiStart = backtickIdx + 1;
  let i = quasiStart;

  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      quasis.push(src.slice(quasiStart, i));
      return { quasis, exprs, end: i + 1 };
    }
    if (ch === '$' && src[i + 1] === '{') {
      quasis.push(src.slice(quasiStart, i));
      const exprStart = i + 2;
      const exprEnd = skipJsTemplateExpression(src, exprStart);
      if (exprEnd > src.length || src[exprEnd - 1] !== '}') return null;
      exprs.push(src.slice(exprStart, exprEnd - 1));
      quasiStart = exprEnd;
      i = exprEnd;
      continue;
    }
    i++;
  }
  return null;
}

function matchCssTemplateDecl(src: string, kwIndex: number): number | null {
  const prev = kwIndex > 0 ? src[kwIndex - 1] : undefined;
  if (isIdentPart(prev) || prev === '.') return null;

  let kwLen = 0;
  if (src.startsWith('const', kwIndex)) kwLen = 5;
  else if (src.startsWith('let', kwIndex)) kwLen = 3;
  else return null;

  let i = kwIndex + kwLen;
  if (!/\s/.test(src[i] ?? '')) return null;
  while (i < src.length && /\s/.test(src[i] ?? '')) i++;

  const idStart = i;
  if (!isIdentStart(src[i])) return null;
  while (i < src.length && isIdentPart(src[i])) i++;
  const ident = src.slice(idStart, i);
  if (!CSS_IDENT_RE.test(ident)) return null;

  while (i < src.length && /\s/.test(src[i] ?? '')) i++;
  if (src[i] === ':') {
    i++;
    while (i < src.length && src[i] !== '=') {
      const ch = src[i];
      if (ch === ';' || ch === '\n' || ch === '{' || ch === '`' || ch === '"' || ch === "'") {
        return null;
      }
      i++;
    }
  }
  if (src[i] !== '=' || src[i + 1] === '=') return null;
  i++;
  while (i < src.length && /\s/.test(src[i] ?? '')) i++;
  return src[i] === '`' ? i : null;
}

/**
 * Strips comments and formatting whitespace inside static/interpolated CSS template literals
 * declared in `src`. Returns `src` unchanged if no CSS literals were modified.
 */
export function stripCssLiteralsInSource(src: string): string {
  if (!src.includes('`') || (!src.includes('CSS') && !src.includes('STYLE'))) return src;

  let out = '';
  let lastCopied = 0;
  let changed = false;
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      i = skipJsQuotedString(src, i);
      continue;
    }
    if (ch === '`') {
      i = skipJsTemplateLiteral(src, i);
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      i = nl < 0 ? src.length : nl + 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2);
      i = close < 0 ? src.length : close + 2;
      continue;
    }
    if (ch === 'c' || ch === 'l') {
      const backtickIdx = matchCssTemplateDecl(src, i);
      if (backtickIdx !== null) {
        const parsed = parseTemplateLiteral(src, backtickIdx);
        if (parsed) {
          let rebuilt = '`';
          for (let q = 0; q < parsed.quasis.length; q++) {
            const rawQuasi = parsed.quasis[q] ?? '';
            const stripped = stripCssQuasi(rawQuasi, q > 0, q < parsed.exprs.length);
            rebuilt += stripped;
            if (q < parsed.exprs.length) {
              rebuilt += `\${${parsed.exprs[q]}}`;
            }
          }
          rebuilt += '`';
          const originalLiteral = src.slice(backtickIdx, parsed.end);
          if (rebuilt !== originalLiteral) {
            out += src.slice(lastCopied, backtickIdx) + rebuilt;
            lastCopied = parsed.end;
            changed = true;
          }
          i = parsed.end;
          continue;
        }
      }
    }
    i++;
  }

  if (!changed) return src;
  return out + src.slice(lastCopied);
}

/**
 * Build-only Vite plugin stripping CSS comments and formatting indentation from `*_CSS` /
 * `*_STYLE` / `CSS` / `STYLE` template literals in `packages/ui/src/**` and `apps/web/src/**`.
 */
export function cssStrip(): Plugin {
  return {
    name: 'arcward-css-strip',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (!isCssStripTargetId(id)) return null;
      const stripped = stripCssLiteralsInSource(code);
      if (stripped === code) return null;
      return { code: stripped, map: null };
    },
  };
}

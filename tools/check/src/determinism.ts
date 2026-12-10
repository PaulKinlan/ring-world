// Generation packages must use only exactly specified arithmetic (plan section 3).
import { relative, resolve } from 'node:path';
import { readSnapshotStrippedCode, readSnapshotText } from './snapshot.ts';
import { listTs } from './workspace.ts';

export const DETERMINISTIC_PACKAGES = [
  'packages/core',
  'packages/detmath',
  'packages/rng',
  'packages/noise',
  'packages/ringspec',
  'packages/light',
  'packages/worldgen',
];

const BANNED = [
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'atan2',
  'sinh',
  'cosh',
  'tanh',
  'asinh',
  'acosh',
  'atanh',
  'exp',
  'expm1',
  'log',
  'log1p',
  'log2',
  'log10',
  'pow',
  'hypot',
  'cbrt',
  'random',
];
const BANNED_RE = new RegExp(
  `\\bMath\\s*\\.\\s*(${BANNED.join('|')})\\b|\\*\\*|\\bDate\\s*\\.\\s*now\\b|\\bnew\\s+Date\\b`,
  'g',
);

function blankSlice(src: string, start: number, end: number): string {
  if (end <= start) return '';
  const firstNl = src.indexOf('\n', start);
  if (firstNl === -1 || firstNl >= end) return ' '.repeat(end - start);
  let out = '';
  let cursor = start;
  let nl = firstNl;
  while (nl !== -1 && nl < end) {
    if (nl > cursor) out += ' '.repeat(nl - cursor);
    out += '\n';
    cursor = nl + 1;
    nl = src.indexOf('\n', cursor);
  }
  if (cursor < end) out += ' '.repeat(end - cursor);
  return out;
}

/** Extracts the trailing non-whitespace context slice from `parts` without flattening the whole string. */
export function trailingCodeTail(parts: readonly string[], maxLen = 64): string {
  let out = '';
  for (let p = parts.length - 1; p >= 0 && out.length < maxLen; p--) {
    const chunk = parts[p] as string;
    if (chunk.length === 0) continue;
    let end = chunk.length - 1;
    while (end >= 0 && isAsciiSpace(chunk.charCodeAt(end))) end--;
    if (end < 0) {
      if (out.length === 0) continue;
      if (!isAsciiSpace(out.charCodeAt(0))) out = ` ${out}`;
      continue;
    }
    const need = maxLen - out.length;
    const takeStart = Math.max(0, end + 1 - need);
    out =
      chunk.slice(takeStart, end + 1) +
      (out.length > 0 && end < chunk.length - 1 ? ` ${out}` : out);
  }
  return out;
}

/**
 * Replaces comments and the contents of string, template and regex literals with spaces
 * (and each literal's closing delimiter with `_`), keeping every newline and the length,
 * so the scan sees only code and line numbers still match. Code inside
 * `${...}` of a template is kept.
 */
export function stripNonCode(src: string): string {
  const parts: string[] = [];
  let i = 0;
  const n = src.length;
  // Stack of template nesting: each entry is the brace depth inside a `${...}`.
  const templates: number[] = [];
  let inTemplate = false;
  while (i < n) {
    if (inTemplate) {
      const start = i;
      while (i < n) {
        const ch = src.charCodeAt(i);
        if (ch === 0x5c) {
          i += i + 1 < n ? 2 : 1;
        } else if (ch === 0x60) {
          parts.push(blankSlice(src, start, i), '_');
          inTemplate = false;
          i++;
          break;
        } else if (ch === 0x24 && src.charCodeAt(i + 1) === 0x7b) {
          parts.push(blankSlice(src, start, i), '  ');
          inTemplate = false;
          templates.push(0);
          i += 2;
          break;
        } else {
          i++;
        }
      }
      if (inTemplate) parts.push(blankSlice(src, start, i));
      continue;
    }
    const ch = src.charCodeAt(i);
    if (ch === 0x2f) {
      const d = src.charCodeAt(i + 1);
      if (d === 0x2f) {
        const nl = src.indexOf('\n', i + 2);
        const stop = nl === -1 ? n : nl;
        parts.push(' '.repeat(stop - i));
        i = stop;
      } else if (d === 0x2a) {
        const end = src.indexOf('*/', i + 2);
        const stop = end === -1 ? n : end + 2;
        parts.push(blankSlice(src, i, stop));
        i = stop;
      } else if (regexMayStart(trailingCodeTail(parts))) {
        // A regular-expression literal: blank it, minding escapes and [classes].
        const start = i;
        i++;
        let inClass = false;
        while (i < n && src.charCodeAt(i) !== 0x0a && (inClass || src.charCodeAt(i) !== 0x2f)) {
          const rc = src.charCodeAt(i);
          if (rc === 0x5c && i + 1 < n && src.charCodeAt(i + 1) !== 0x0a) {
            i += 2;
            continue;
          }
          if (rc === 0x5b) inClass = true;
          else if (rc === 0x5d) inClass = false;
          i++;
        }
        parts.push(blankSlice(src, start, i));
        if (i < n && src.charCodeAt(i) === 0x2f) {
          parts.push('_');
          i++;
        }
      } else {
        parts.push('/');
        i++;
      }
    } else if (ch === 0x27 || ch === 0x22) {
      const start = i;
      i++;
      while (i < n) {
        const sc = src.charCodeAt(i);
        if (sc === ch || sc === 0x0a) break;
        if (sc === 0x5c && i + 1 < n) {
          i += 2;
          continue;
        }
        i++;
      }
      parts.push(blankSlice(src, start, i));
      if (i < n && src.charCodeAt(i) === ch) {
        parts.push('_');
        i++;
      }
    } else if (ch === 0x60) {
      inTemplate = true;
      parts.push(' ');
      i++;
    } else if (templates.length > 0 && (ch === 0x7b || ch === 0x7d)) {
      const top = templates.length - 1;
      if (ch === 0x7b) {
        templates[top] = (templates[top] as number) + 1;
        parts.push('{');
        i++;
      } else if (templates[top] === 0) {
        templates.pop();
        inTemplate = true;
        parts.push(' ');
        i++;
      } else {
        templates[top] = (templates[top] as number) - 1;
        parts.push('}');
        i++;
      }
    } else {
      const runStart = i;
      i++;
      if (templates.length > 0) {
        while (i < n) {
          const c = src.charCodeAt(i);
          if (c === 0x2f || c === 0x27 || c === 0x22 || c === 0x60 || c === 0x7b || c === 0x7d) {
            break;
          }
          i++;
        }
      } else {
        while (i < n) {
          const c = src.charCodeAt(i);
          if (c === 0x2f || c === 0x27 || c === 0x22 || c === 0x60) break;
          i++;
        }
      }
      parts.push(src.slice(runStart, i));
    }
  }
  return parts.join('');
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'typeof',
  'case',
  'in',
  'of',
  'void',
  'do',
  'else',
  'yield',
  'await',
]);

function isAsciiSpace(code: number): boolean {
  return (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    code === 0x0c ||
    code === 0x0b ||
    code === 0xa0 ||
    code === 0xfeff
  );
}

function isIdentChar(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x5f ||
    code === 0x24
  );
}

function skipSpaceBack(str: string, from: number): number {
  let i = from;
  while (i >= 0 && isAsciiSpace(str.charCodeAt(i))) i--;
  return i;
}

function endsWithRegexKeyword(str: string, endIdx: number): boolean {
  let start = endIdx;
  while (start >= 0 && isIdentChar(str.charCodeAt(start))) start--;
  const wordStart = start + 1;
  if (wordStart > endIdx) return false;
  if (start >= 0 && str.charCodeAt(start) === 0x2e) return false; // property access: foo.return
  return REGEX_PRECEDING_KEYWORDS.has(str.slice(wordStart, endIdx + 1));
}

/**
 * Whether a `/` after the code so far starts a regular expression and is not a division.
 * O(1) backward scan — never flattens or scans the entire prefix string.
 */
export function regexMayStart(codeSoFar: string): boolean {
  const end = skipSpaceBack(codeSoFar, codeSoFar.length - 1);
  if (end < 0) return true;
  const last = codeSoFar.charCodeAt(end);
  if (
    (last === 0x2b && end > 0 && codeSoFar.charCodeAt(end - 1) === 0x2b) ||
    (last === 0x2d && end > 0 && codeSoFar.charCodeAt(end - 1) === 0x2d)
  ) {
    return false; // n++ / 2 or n-- / 2
  }
  if (last === 0x21) {
    // Distinguish TypeScript postfix non-null assertions (`count! / 2`, `arr[0]! / 2`, `fn()! / 2`)
    // from prefix logical negation (`!/re/.test(x)`, `return !/re/.test(x)`).
    const prevEnd = skipSpaceBack(codeSoFar, end - 1);
    if (prevEnd >= 0) {
      const prevCode = codeSoFar.charCodeAt(prevEnd);
      if (
        !endsWithRegexKeyword(codeSoFar, prevEnd) &&
        (isIdentChar(prevCode) || prevCode === 0x29 || prevCode === 0x5d)
      ) {
        return false;
      }
    }
    return true;
  }
  if ('(,=:[&|?{};+-*%<>~^'.includes(codeSoFar[end] as string)) return true;
  return endsWithRegexKeyword(codeSoFar, end);
}

/** Test files may use Math.* freely (to compare against), so only non-test sources are checked. */
export function checkDeterminism(root: string, dirs = DETERMINISTIC_PACKAGES): string[] {
  const errors: string[] = [];
  for (const dir of dirs) {
    for (const file of listTs(resolve(root, dir, 'src'))) {
      if (file.endsWith('.test.ts') || file.endsWith('.bench.ts')) continue;
      const raw = readSnapshotText(file);
      if (!raw.includes('Math') && !raw.includes('**') && !raw.includes('Date')) continue;
      const code = readSnapshotStrippedCode(file, stripNonCode);
      for (const m of code.matchAll(BANNED_RE)) {
        const line = code.slice(0, m.index).split('\n').length;
        const what = m[0].replace(/\s+/g, '');
        errors.push(
          `${relative(root, file)}:${line}: '${what}' is not deterministic across engines; use @arcward/detmath`,
        );
      }
    }
  }
  return errors;
}

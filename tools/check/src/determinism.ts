// Generation packages must use only exactly specified arithmetic (plan section 3).
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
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

/**
 * Replaces comments and the contents of string, template and regex literals with spaces
 * (and each literal's closing delimiter with `_`), keeping every newline and the length,
 * so the scan sees only code and line numbers still match. Code inside
 * `${...}` of a template is kept.
 */
export function stripNonCode(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  const blank = (c: string): string => (c === '\n' ? '\n' : ' ');
  // Stack of template nesting: each entry is the brace depth inside a `${...}`.
  const templates: number[] = [];
  let inTemplate = false;
  while (i < n) {
    const c = src[i] as string;
    const d = src[i + 1];
    if (inTemplate) {
      if (c === '\\') {
        if (i + 1 < n) {
          out += ` ${blank(d as string)}`;
          i += 2;
        } else {
          out += ' ';
          i++;
        }
      } else if (c === '`') {
        inTemplate = false;
        out += '_';
        i++;
      } else if (c === '$' && d === '{') {
        inTemplate = false;
        templates.push(0);
        out += '  ';
        i += 2;
      } else {
        out += blank(c);
        i++;
      }
      continue;
    }
    if (c === '/' && d !== '/' && d !== '*' && regexMayStart(out)) {
      // A regular-expression literal: blank it, minding escapes and [classes], so a quote
      // or ** inside it is not read as code.
      out += ' ';
      i++;
      let inClass = false;
      while (i < n && src[i] !== '\n' && (inClass || src[i] !== '/')) {
        if (src[i] === '\\' && i + 1 < n && src[i + 1] !== '\n') {
          out += '  ';
          i += 2;
          continue;
        }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        out += blank(src[i] as string);
        i++;
      }
      if (i < n && src[i] === '/') {
        out += '_';
        i++;
      }
    } else if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') {
        out += ' ';
        i++;
      }
    } else if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      for (; i < stop; i++) out += blank(src[i] as string);
    } else if (c === "'" || c === '"') {
      out += ' ';
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\' && i + 1 < n) {
          out += ` ${blank(src[i + 1] as string)}`;
          i += 2;
          continue;
        }
        out += blank(src[i] as string);
        i++;
      }
      if (i < n && src[i] === c) {
        out += '_';
        i++;
      }
    } else if (c === '`') {
      inTemplate = true;
      out += ' ';
      i++;
    } else {
      if (templates.length > 0) {
        const top = templates.length - 1;
        if (c === '{') templates[top] = (templates[top] as number) + 1;
        else if (c === '}') {
          if (templates[top] === 0) {
            templates.pop();
            inTemplate = true;
            out += ' ';
            i++;
            continue;
          }
          templates[top] = (templates[top] as number) - 1;
        }
      }
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * Whether a `/` after the code so far starts a regular expression and is not a division.
 * A closed string, template or regex literal leaves a `_` in the output, so it counts as
 * an operand like any name. After `)` this says division, which is right for `(a) / b`
 * and wrong for the rare `if (x) /re/.test(y)`; the cost of that case is a false report
 * (loud), never a hidden one.
 */
export function regexMayStart(codeSoFar: string): boolean {
  const before = codeSoFar.trimEnd();
  if (before === '') return true;
  if (before.endsWith('++') || before.endsWith('--')) return false; // n++ / 2
  const last = before[before.length - 1] as string;
  if (last === '!') {
    // Distinguish TypeScript postfix non-null assertions (`count! / 2`, `arr[0]! / 2`, `fn()! / 2`)
    // from prefix logical negation (`!/re/.test(x)`, `return !/re/.test(x)`).
    const prev = before.slice(0, -1).trimEnd();
    if (prev !== '') {
      const prevLast = prev[prev.length - 1] as string;
      const prevIsKeyword =
        /(?:^|[^\w$.])(?:return|throw|typeof|case|in|of|void|do|else|yield|await)$/.test(prev);
      if (!prevIsKeyword && /[\w$)\]]/.test(prevLast)) return false;
    }
    return true;
  }
  if ('(,=:[&|?{};+-*%<>~^'.includes(last)) return true;
  return /(?:^|[^\w$.])(?:return|throw|typeof|case|in|of|void|do|else|yield|await)$/.test(before);
}

/** Test files may use Math.* freely (to compare against), so only non-test sources are checked. */
export function checkDeterminism(root: string, dirs = DETERMINISTIC_PACKAGES): string[] {
  const errors: string[] = [];
  for (const dir of dirs) {
    for (const file of listTs(resolve(root, dir, 'src'))) {
      if (file.endsWith('.test.ts') || file.endsWith('.bench.ts')) continue;
      const code = stripNonCode(readFileSync(file, 'utf8'));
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

// Stack trace line parser and formatter for V8, SpiderMonkey and JavaScriptCore.
export interface ParsedFrame {
  /** Original raw line as received. */
  readonly raw: string;
  /** Function name if present (empty string for anonymous frames). */
  readonly fn: string;
  /** File URL or pathname without `:line:col`. */
  readonly file: string;
  /** Extracted URL pathname (e.g. `/assets/main-3f9a1c2b.js`) or null if non-HTTP/local. */
  readonly pathname: string | null;
  /** 1-based generated line number. */
  readonly line: number;
  /** 1-based generated column number. */
  readonly column: number;
}

/** Upper bound on a single stack trace line length to prevent pathological input scanning. */
const MAX_FRAME_LINE_LENGTH = 4096;
const DIGITS_ONLY = /^\d+$/;
const V8_AT_PREFIX = /^at\s+/;
const V8_ASYNC_PREFIX = /^async\s+/;

/** Extracts the asset pathname from a frame file string, or `null` if unusable. */
export function framePathname(file: string): string | null {
  if (typeof file !== 'string') return null;
  const trimmed = file.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) {
    return trimmed.replace(/[?#].*$/, '');
  }
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.pathname;
  } catch {
    return null;
  }
}

function splitLocation(loc: string): { file: string; line: number; column: number } | null {
  const colColon = loc.lastIndexOf(':');
  if (colColon <= 0) return null;
  const lineColon = loc.lastIndexOf(':', colColon - 1);
  if (lineColon <= 0) return null;
  const lineStr = loc.slice(lineColon + 1, colColon);
  const colStr = loc.slice(colColon + 1);
  if (!DIGITS_ONLY.test(lineStr) || !DIGITS_ONLY.test(colStr)) return null;
  const line = Number(lineStr);
  const column = Number(colStr);
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 1 || column < 1) {
    return null;
  }
  const file = loc.slice(0, lineColon).trim();
  if (!file) return null;
  return { file, line, column };
}

function parseV8Frame(
  trimmed: string,
): { fn: string; file: string; line: number; column: number } | null {
  const atMatch = V8_AT_PREFIX.exec(trimmed);
  if (!atMatch) return null;
  let rest = trimmed.slice(atMatch[0].length);
  const asyncMatch = V8_ASYNC_PREFIX.exec(rest);
  if (asyncMatch) rest = rest.slice(asyncMatch[0].length);

  let fn = '';
  let loc = rest;
  if (rest.endsWith(')')) {
    const openParen = rest.lastIndexOf('(');
    if (openParen > 0 && /\s/.test(rest[openParen - 1] ?? '')) {
      fn = rest.slice(0, openParen).trim();
      loc = rest.slice(openParen + 1, -1);
    } else {
      loc = rest.slice(0, -1);
    }
  }
  const parsed = splitLocation(loc);
  if (!parsed) return null;
  return { fn, ...parsed };
}

function parseSpiderMonkeyFrame(
  trimmed: string,
): { fn: string; file: string; line: number; column: number } | null {
  const atIdx = trimmed.indexOf('@');
  if (atIdx < 0) return null;
  const fn = trimmed.slice(0, atIdx).trim();
  const parsed = splitLocation(trimmed.slice(atIdx + 1));
  if (!parsed) return null;
  return { fn, ...parsed };
}

/** Parses one stack trace line into a generated frame, or `null` for header/non-frame lines. */
export function parseStackFrame(rawLine: string): ParsedFrame | null {
  if (typeof rawLine !== 'string') return null;
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.length > MAX_FRAME_LINE_LENGTH) return null;
  const parsed = parseV8Frame(trimmed) ?? parseSpiderMonkeyFrame(trimmed);
  if (!parsed) return null;
  return {
    raw: rawLine,
    fn: parsed.fn,
    file: parsed.file,
    pathname: framePathname(parsed.file),
    line: parsed.line,
    column: parsed.column,
  };
}

/**
 * Formats a resolved stack frame in canonical V8 style (`    at fn (source:line:col)`),
 * which `apps/collector/src/lib/fingerprint.ts` parses directly.
 */
export function formatResolvedFrame(
  source: string,
  line: number,
  column: number,
  fn?: string,
): string {
  const cleanSource = typeof source === 'string' ? source : '<unknown>';
  const cleanLine = Number.isFinite(line) ? Math.max(0, Math.trunc(line)) : 0;
  const cleanColumn = Number.isFinite(column) ? Math.max(0, Math.trunc(column)) : 0;
  const cleanFn = typeof fn === 'string' ? fn.trim() : '';
  return cleanFn
    ? `    at ${cleanFn} (${cleanSource}:${cleanLine}:${cleanColumn})`
    : `    at ${cleanSource}:${cleanLine}:${cleanColumn}`;
}

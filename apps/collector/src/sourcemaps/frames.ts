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

const V8_FRAME = /^\s*at\s+(?:async\s+)?(?:(.*?)\s+\()?(.*?):(\d+):(\d+)\)?\s*$/;
const SM_FRAME = /^\s*(.*?)@(.*?):(\d+):(\d+)\s*$/;

/** Extracts the asset pathname from a frame file string, or `null` if unusable. */
export function framePathname(file: string): string | null {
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

/** Parses one stack trace line into a generated frame, or `null` for header/non-frame lines. */
export function parseStackFrame(rawLine: string): ParsedFrame | null {
  let m = V8_FRAME.exec(rawLine);
  if (!m) m = SM_FRAME.exec(rawLine);
  if (!m) return null;
  const fn = (m[1] ?? '').trim();
  const file = (m[2] ?? '').trim();
  const line = Number(m[3]);
  const column = Number(m[4]);
  if (!file || !Number.isInteger(line) || !Number.isInteger(column) || line < 1 || column < 1) {
    return null;
  }
  return {
    raw: rawLine,
    fn,
    file,
    pathname: framePathname(file),
    line,
    column,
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
  const cleanFn = fn?.trim();
  return cleanFn
    ? `    at ${cleanFn} (${source}:${line}:${column})`
    : `    at ${source}:${line}:${column}`;
}

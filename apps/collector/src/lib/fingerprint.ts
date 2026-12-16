import { shortHash } from './privacy.ts';

const TOP_FRAMES = 3;
const MAX_FRAME_LINE_LEN = 4096;

/**
 * Groups the same error across sessions and builds: a hash of the message (with
 * numbers and quoted values blanked) and the top frames of the stack (function and
 * file, without line and column, query strings or build hashes).
 */
export function fingerprint(
  message: string,
  stack: string | undefined,
  automated?: boolean,
): Promise<string> {
  const msg = normaliseMessage(message);
  const frames = topFrames(stack ?? '', TOP_FRAMES);
  // Keep legacy groups intact, but never let a robot replace a player's sample.
  const cohort = automated === undefined ? '' : automated ? 'agent\n' : 'human\n';
  return shortHash(`${cohort}${msg}\n${frames.join('\n')}`, 24);
}

export function normaliseMessage(message: string): string {
  if (typeof message !== 'string') return '';
  return message
    .replace(/(["'`]).*?\1/g, '$1…$1')
    .replace(/0x[0-9a-f]+/gi, 'N')
    .replace(/\d+(\.\d+)?/g, 'N')
    .trim();
}

/** Frames from a V8, SpiderMonkey or JavaScriptCore stack, reduced to `fn@file`. */
export function topFrames(stack: string, n: number): string[] {
  if (typeof stack !== 'string' || !Number.isFinite(n) || n <= 0) return [];
  const limit = Math.floor(n);
  if (limit <= 0) return [];
  const out: string[] = [];
  for (const line of stack.split('\n')) {
    const frame = parseFrame(line.trim());
    if (frame) out.push(frame);
    if (out.length >= limit) break;
  }
  return out;
}

const DIGITS_ONLY = /^\d+$/;

function stripLineCol(loc: string): string | null {
  const colColon = loc.lastIndexOf(':');
  if (colColon < 0) return null;
  const lineColon = loc.lastIndexOf(':', colColon - 1);
  if (lineColon < 0) return null;
  const lineStr = loc.slice(lineColon + 1, colColon);
  const colStr = loc.slice(colColon + 1);
  if (!DIGITS_ONLY.test(lineStr) || !DIGITS_ONLY.test(colStr)) return null;
  return loc.slice(0, lineColon);
}

function parseFrame(line: string): string | null {
  if (!line || line.length > MAX_FRAME_LINE_LEN) return null;
  // V8: "at fn (file:line:col)" or "at file:line:col" (linear O(n) scan, no regex backtracking).
  if (line.startsWith('at ')) {
    const rest = line.slice(3);
    let fn = '';
    let loc = rest;
    const parenIdx = rest.indexOf(' (');
    if (parenIdx >= 0) {
      fn = rest.slice(0, parenIdx);
      loc = rest.slice(parenIdx + 2);
      if (loc.endsWith(')')) loc = loc.slice(0, -1);
    } else if (loc.endsWith(')')) {
      loc = loc.slice(0, -1);
    }
    const file = stripLineCol(loc);
    if (file !== null) {
      return `${fn || '<anon>'}@${normaliseFile(file)}`;
    }
  }
  // SpiderMonkey / JSC: "fn@file:line:col"
  const atIdx = line.indexOf('@');
  if (atIdx >= 0) {
    const fn = line.slice(0, atIdx);
    const file = stripLineCol(line.slice(atIdx + 1));
    if (file !== null) {
      return `${fn || '<anon>'}@${normaliseFile(file)}`;
    }
  }
  return null;
}

function normaliseFile(file: string): string {
  let path = file;
  try {
    path = new URL(file).pathname;
  } catch {
    // not a URL; keep as is
  }
  // Vite and Rollup add content hashes: main-3f9a1c2b.js -> main.js
  return path.replace(/[?#].*$/, '').replace(/-[A-Za-z0-9_]{8,}(\.\w+)$/, '$1');
}

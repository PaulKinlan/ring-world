import { shortHash } from './privacy.ts';

const TOP_FRAMES = 3;
const MAX_FRAME_LINE_LEN = 4096;

/**
 * Groups the same error across sessions and builds: a hash of the message (with
 * numbers and quoted values blanked) and the top frames of the stack (function and
 * file, without line and column, query strings or build hashes).
 */
export function fingerprint(message: string, stack: string | undefined): Promise<string> {
  const msg = normaliseMessage(message);
  const frames = topFrames(stack ?? '', TOP_FRAMES);
  return shortHash(`${msg}\n${frames.join('\n')}`, 24);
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

function parseFrame(line: string): string | null {
  if (!line || line.length > MAX_FRAME_LINE_LEN) return null;
  // V8: "at fn (file:line:col)" or "at file:line:col"
  let m = /^at (?:(.*?) \()?(.*?):\d+:\d+\)?$/.exec(line);
  // SpiderMonkey / JSC: "fn@file:line:col"
  if (!m) m = /^(.*?)@(.*?):\d+:\d+$/.exec(line);
  if (!m) return null;
  const fn = m[1] || '<anon>';
  return `${fn}@${normaliseFile(m[2] ?? '')}`;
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

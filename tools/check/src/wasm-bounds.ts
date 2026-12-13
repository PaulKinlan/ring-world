// Enforces explicit upper page bounds `(memory ... <initial> <max>)` across all `.wasm`
// binaries and `.wat` source files in `packages/`, `apps/`, and `demos/` so unbounded
// WebAssembly linear memories can never regress (#5851).
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  listWasmFiles,
  readName,
  readVarUint,
  stripWatCommentsAndStrings,
  toPosix,
  walkWasmSections,
} from './wasm-budget.ts';

export interface WasmMemoryLimit {
  readonly kind: 'import' | 'defined';
  readonly initial: number;
  readonly max: number | null;
}

function readLimits(
  bytes: Uint8Array,
  start: number,
  limit: number,
): { readonly initial: number; readonly max: number | null; readonly next: number } | null {
  if (start >= limit) return null;
  const flags = bytes[start] ?? 0;
  const initial = readVarUint(bytes, start + 1, limit);
  if (!initial) return null;
  if ((flags & 0x01) === 0) {
    return { initial: initial.value, max: null, next: initial.next };
  }
  const max = readVarUint(bytes, initial.next, limit);
  if (!max) return null;
  return { initial: initial.value, max: max.value, next: max.next };
}

/** Parses memory limit bounds from both WASM import section (id 2) and memory section (id 5). */
export function scanWasmMemoryBounds(bytes: Uint8Array): WasmMemoryLimit[] | string {
  const limits: WasmMemoryLimit[] = [];
  const err = walkWasmSections(bytes, (sectionId, start, end) => {
    if (sectionId === 2) {
      const count = readVarUint(bytes, start, end);
      if (!count) return 'invalid WASM import section (id 2)';
      let pos = count.next;
      for (let i = 0; i < count.value; i++) {
        const mod = readName(bytes, pos, end);
        const field = mod ? readName(bytes, mod.next, end) : null;
        if (!field || field.next >= end) return 'invalid WASM import entry (id 2)';
        const kind = bytes[field.next] ?? 0;
        pos = field.next + 1;
        if (kind === 0x00) {
          const t = readVarUint(bytes, pos, end);
          if (!t) return 'invalid WASM func import (id 2)';
          pos = t.next;
        } else if (kind === 0x01) {
          if (pos >= end) return 'invalid WASM table import (id 2)';
          const lim = readLimits(bytes, pos + 1, end);
          if (!lim) return 'invalid WASM table limits (id 2)';
          pos = lim.next;
        } else if (kind === 0x02) {
          const lim = readLimits(bytes, pos, end);
          if (!lim) return 'invalid WASM memory import limits (id 2)';
          limits.push({ kind: 'import', initial: lim.initial, max: lim.max });
          pos = lim.next;
        } else if (kind === 0x03) {
          if (pos + 2 > end) return 'invalid WASM global import (id 2)';
          pos += 2;
        } else if (kind === 0x04) {
          if (pos >= end) return 'invalid WASM tag import (id 2)';
          const t = readVarUint(bytes, pos + 1, end);
          if (!t) return 'invalid WASM tag type (id 2)';
          pos = t.next;
        } else {
          return 'invalid WASM import kind (id 2)';
        }
      }
      return pos === end ? null : 'trailing bytes in WASM import section (id 2)';
    }
    if (sectionId === 5) {
      const count = readVarUint(bytes, start, end);
      if (!count) return 'invalid WASM memory section (id 5)';
      let pos = count.next;
      for (let i = 0; i < count.value; i++) {
        const lim = readLimits(bytes, pos, end);
        if (!lim) return 'invalid WASM memory limits (id 5)';
        limits.push({ kind: 'defined', initial: lim.initial, max: lim.max });
        pos = lim.next;
      }
      return pos === end ? null : 'trailing bytes in WASM memory section (id 5)';
    }
    return null;
  });
  return err ?? limits;
}

const WAT_MEMORY_HEAD_RE = /\(\s*memory(?=$|[\s()])/g;

/**
 * Checks `.wat` `(memory ...)` declarations (outside comments/strings, including nested
 * `(export ...)` or `(import ... (memory ...))`) for explicit `<initial> <max>` page bounds.
 */
export function findUnboundedWatMemories(watSource: string): string[] {
  const code = stripWatCommentsAndStrings(watSource);
  const unbounded: string[] = [];
  for (const m of code.matchAll(WAT_MEMORY_HEAD_RE)) {
    const start = m.index ?? 0;
    let depth = 0;
    let end = -1;
    for (let i = start; i < code.length; i++) {
      const ch = code[i];
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end < 0) continue;
    const raw = code.slice(start, end);
    const cleaned = raw
      .replace(/^\(\s*memory\b/i, '')
      .replace(/\)$/, '')
      .replace(/\(\s*export\s*\)/gi, '')
      .trim();
    if (/^\(\s*data\b/i.test(cleaned)) continue;
    const numTokens = cleaned.split(/\s+/).filter((tok) => /^\d+$/.test(tok));
    if (numTokens.length === 1) {
      unbounded.push(raw.replace(/\s+/g, ' '));
    }
  }
  return unbounded;
}

/**
 * Enforces explicit maximum linear-memory page bounds across every `.wasm` binary and `.wat`
 * source under `packages/`, `apps/`, and `demos/`.
 */
export function checkWasmBounds(
  root: string,
  scanDirs: readonly string[] = ['packages', 'apps', 'demos'],
): string[] {
  const errors: string[] = [];
  for (const dir of scanDirs) {
    const base = join(root, dir);
    for (const file of listWasmFiles(base, '.wasm')) {
      const rel = toPosix(relative(root, file));
      const scanned = scanWasmMemoryBounds(readFileSync(file));
      if (typeof scanned === 'string') {
        errors.push(`${rel}: ${scanned}`);
        continue;
      }
      for (let i = 0; i < scanned.length; i++) {
        const mem = scanned[i];
        if (mem && mem.max === null) {
          errors.push(
            `${rel}: WASM ${mem.kind} memory[${i}] (initial=${mem.initial}) has no maximum page bound (expected (memory ... ${mem.initial} <max>))`,
          );
        }
      }
    }
    for (const watFile of listWasmFiles(base, '.wat')) {
      const rel = toPosix(relative(root, watFile));
      const unbounded = findUnboundedWatMemories(readFileSync(watFile, 'utf8'));
      for (const expr of unbounded) {
        errors.push(
          `${rel}: WAT memory declaration ${expr} lacks explicit maximum page bound (expected <initial> <max>)`,
        );
      }
    }
  }
  return errors;
}

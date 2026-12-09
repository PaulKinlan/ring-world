// Stack trace resolver: resolves top frames through a SourceMapStore on ingest.
import { formatResolvedFrame, type ParsedFrame, parseStackFrame } from './frames.ts';
import { lookupPosition, type OriginalPosition } from './map.ts';
import type { SourceMapStore } from './store.ts';

/** Default number of top stack frames resolved per error on ingest. */
export const DEFAULT_MAX_RESOLVED_FRAMES = 10;
const MAX_RESOLVED_FRAMES_CAP = 200;

export interface ResolvedFrame {
  readonly generated: ParsedFrame;
  readonly original: OriginalPosition | null;
  readonly formatted: string;
}

export interface ResolvedStackResult {
  /** Full stack with resolved top frames replaced by original file:line:col lines. */
  readonly resolved: string;
  /**
   * Stack formatted for `fingerprint()`: named original frames keep `fn (source:line:col)`
   * (line-shift tolerant), while unnamed original frames encode `<anon>:line:col` so distinct
   * unnamed sites in the same source file keep distinct fingerprints across builds.
   */
  readonly fingerprintStack: string;
  /** Number of frames successfully mapped to an original source location. */
  readonly resolvedCount: number;
  /** Structured details for the inspected top frames. */
  readonly frames: readonly ResolvedFrame[];
}

export interface ResolveStackOptions {
  /** Maximum number of frames to resolve from the top of the stack. Default 10. */
  maxFrames?: number;
}

/**
 * Resolves the top frames of a JavaScript stack trace using `store`.
 * Frames without a matching source map remain unchanged so no information is lost.
 */
export async function resolveStack(
  stack: string,
  store: SourceMapStore,
  opts: ResolveStackOptions | null = {},
): Promise<ResolvedStackResult> {
  if (typeof stack !== 'string') {
    return { resolved: '', fingerprintStack: '', resolvedCount: 0, frames: [] };
  }
  const rawMax = opts?.maxFrames;
  const maxFrames =
    typeof rawMax === 'number' && Number.isFinite(rawMax)
      ? Math.max(0, Math.min(MAX_RESOLVED_FRAMES_CAP, Math.floor(rawMax)))
      : DEFAULT_MAX_RESOLVED_FRAMES;
  const rawLines = stack.split('\n');
  const outLines: string[] = [];
  const fpLines: string[] = [];
  const frames: ResolvedFrame[] = [];
  let resolvedCount = 0;
  let seenFrames = 0;

  for (let i = 0; i < rawLines.length; i++) {
    if (seenFrames >= maxFrames) {
      const tail = rawLines.slice(i).join('\n');
      outLines.push(tail);
      fpLines.push(tail);
      break;
    }
    const rawLine = rawLines[i] as string;
    const parsed = parseStackFrame(rawLine);
    if (!parsed) {
      outLines.push(rawLine);
      fpLines.push(rawLine);
      continue;
    }
    seenFrames++;

    let original: OriginalPosition | null = null;
    if (parsed.pathname && store && typeof store.get === 'function') {
      try {
        const map = await store.get(parsed.pathname);
        if (map) {
          original = lookupPosition(map, parsed.line, parsed.column);
        }
      } catch {
        original = null;
      }
    }

    if (original) {
      resolvedCount++;
      // Omit generated minified names when the source map has no original symbol name,
      // so fingerprints remain stable across builds (the generated name stays on `generated.fn`).
      const fn = original.name || undefined;
      const formatted = formatResolvedFrame(original.source, original.line, original.column, fn);
      const fpLine = fn
        ? formatted
        : formatResolvedFrame(
            original.source,
            original.line,
            original.column,
            `<anon>:${original.line}:${original.column}`,
          );
      outLines.push(formatted);
      fpLines.push(fpLine);
      frames.push({ generated: parsed, original, formatted });
    } else {
      outLines.push(rawLine);
      fpLines.push(rawLine);
      frames.push({ generated: parsed, original: null, formatted: rawLine });
    }
  }

  return {
    resolved: outLines.join('\n'),
    fingerprintStack: fpLines.join('\n'),
    resolvedCount,
    frames,
  };
}

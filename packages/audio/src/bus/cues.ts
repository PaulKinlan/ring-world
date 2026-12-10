// Pure-CPU spatial AcousticCue event bus feeding both WCAG 2.2 AA directional captions
// (`30-accessibility.md`) and WebMCP / Remote MCP agent "hearing" (`37-mcp-webmcp-and-shared-worlds.md`).
import type { RingPos } from '@arcward/core';
import {
  type AcousticCue,
  type AcousticCueBusOptions,
  type AcousticCueInput,
  type AcousticCueListener,
  type ActiveCueQuery,
  DEFAULT_CUE_HISTORY,
  DEFAULT_CUE_TTL_MS,
  isAcousticCueKind,
  MAX_CUE_CAPTION_CHARS,
} from './types.ts';

const MIN_CUE_HISTORY = 8;
const MAX_CUE_HISTORY = 512;
const MIN_CUE_TTL_MS = 100;
const MAX_CUE_TTL_MS = 60_000;

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && (code < 0x7f || code >= 0xa0)) {
      out += raw[i];
    } else if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += ' ';
    }
  }
  return out.trim();
}

function sanitizeCaption(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = stripControlChars(raw);
  return cleaned.length > MAX_CUE_CAPTION_CHARS
    ? cleaned.slice(0, MAX_CUE_CAPTION_CHARS).trimEnd()
    : cleaned;
}

function normalizeBearingDeg(raw: number | null | undefined): number | null {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return null;
  const mod = ((raw % 360) + 360) % 360;
  const rounded = Math.round(mod * 10) / 10;
  return rounded >= 360 || rounded === 0 ? 0 : rounded;
}

function sanitizeDistM(raw: number | null | undefined): number | null {
  if (raw === null || raw === undefined || !Number.isFinite(raw) || raw < 0) return null;
  const rounded = Math.round(raw * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

function cloneValidPos(raw: RingPos | null | undefined): RingPos | null {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    !Object.hasOwn(raw, 'ts0') ||
    !Object.hasOwn(raw, 's') ||
    !Object.hasOwn(raw, 'u') ||
    !Object.hasOwn(raw, 'h') ||
    !Number.isFinite(raw.ts0) ||
    !Number.isFinite(raw.s) ||
    !Number.isFinite(raw.u) ||
    !Number.isFinite(raw.h)
  ) {
    return null;
  }
  return { ts0: raw.ts0, s: raw.s, u: raw.u, h: raw.h };
}

/**
 * Bounded, deterministic spatial audio cue hub with isolated subscriber dispatch.
 * Zero Web Audio or DOM dependencies — safe in Node, Cloudflare Workers, and browsers.
 */
export class AcousticCueBus {
  readonly #nowMs: () => number;
  readonly #maxHistory: number;
  readonly #defaultTtlMs: number;
  readonly #listeners = new Set<AcousticCueListener>();
  #buffer: AcousticCue[] = [];
  #nextSeq = 1;

  constructor(opts?: AcousticCueBusOptions | null) {
    const safeOpts: AcousticCueBusOptions =
      opts !== null && opts !== undefined && typeof opts === 'object' && !Array.isArray(opts)
        ? opts
        : {};
    this.#nowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();
    const rawHist = safeOpts.maxHistory;
    this.#maxHistory =
      rawHist !== undefined && Number.isFinite(rawHist)
        ? Math.max(MIN_CUE_HISTORY, Math.min(MAX_CUE_HISTORY, Math.floor(rawHist)))
        : DEFAULT_CUE_HISTORY;
    const rawTtl = safeOpts.defaultTtlMs;
    this.#defaultTtlMs =
      rawTtl !== undefined && Number.isFinite(rawTtl)
        ? Math.max(MIN_CUE_TTL_MS, Math.min(MAX_CUE_TTL_MS, Math.floor(rawTtl)))
        : DEFAULT_CUE_TTL_MS;
  }

  /** Emits a validated `AcousticCue`, appends to the bounded ring buffer, and notifies subscribers. */
  emit(input: AcousticCueInput): AcousticCue | null {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return null;
    }
    const raw = input as unknown as Record<string, unknown>;
    const kind = Object.hasOwn(raw, 'kind') ? raw.kind : undefined;
    if (!isAcousticCueKind(kind)) {
      return null;
    }
    const caption = sanitizeCaption(Object.hasOwn(raw, 'caption') ? raw.caption : undefined);
    if (!caption) return null;

    const rawIntensity = Object.hasOwn(raw, 'intensity') ? raw.intensity : undefined;
    const intensityRaw =
      typeof rawIntensity === 'number' && Number.isFinite(rawIntensity) ? rawIntensity : 0;
    const intensity = Math.round(Math.max(0, Math.min(1, intensityRaw)) * 1_000) / 1_000;
    if (intensity <= 0) return null;

    let now = 0;
    try {
      const t = this.#nowMs();
      now = Number.isFinite(t) ? t : 0;
    } catch {
      now = 0;
    }

    const rawTtl = Object.hasOwn(raw, 'ttlMs') ? raw.ttlMs : undefined;
    const ttlMs =
      typeof rawTtl === 'number' && Number.isFinite(rawTtl)
        ? Math.max(MIN_CUE_TTL_MS, Math.min(MAX_CUE_TTL_MS, Math.floor(rawTtl)))
        : this.#defaultTtlMs;

    const seq = this.#nextSeq++;
    const ownId = Object.hasOwn(raw, 'id') ? raw.id : undefined;
    const rawId = typeof ownId === 'string' ? stripControlChars(ownId).slice(0, 64) : '';
    const id = rawId || `${kind}:${seq}`;

    const ownBearing = Object.hasOwn(raw, 'bearingDeg')
      ? (raw.bearingDeg as number | null | undefined)
      : undefined;
    const ownDist = Object.hasOwn(raw, 'distM')
      ? (raw.distM as number | null | undefined)
      : undefined;
    const ownPos = Object.hasOwn(raw, 'pos') ? (raw.pos as RingPos | null | undefined) : undefined;

    const cue: AcousticCue = {
      id,
      seq,
      kind,
      caption,
      intensity,
      bearingDeg: normalizeBearingDeg(ownBearing),
      distM: sanitizeDistM(ownDist),
      pos: cloneValidPos(ownPos),
      timestampMs: now,
      expiresAtMs: now + ttlMs,
    };

    // Deduplicate in-place if the same explicit `id` is refreshed, keeping the buffer crisp.
    if (rawId) {
      const existingIdx = this.#buffer.findIndex((c) => c.id === rawId);
      if (existingIdx >= 0) {
        this.#buffer.splice(existingIdx, 1);
      }
    }
    this.#buffer.push(cue);
    if (this.#buffer.length > this.#maxHistory) {
      this.#buffer.splice(0, this.#buffer.length - this.#maxHistory);
    }

    const listeners = Array.from(this.#listeners);
    for (let i = 0; i < listeners.length; i++) {
      const listener = listeners[i];
      if (!listener) continue;
      try {
        listener(cue);
      } catch {
        // Isolate subscriber errors so one faulty UI/agent listener never breaks others.
      }
    }
    return cue;
  }

  /** Subscribes to newly emitted acoustic cues; returns an unsubscribe callback. */
  subscribe(listener: AcousticCueListener): () => void {
    if (typeof listener !== 'function') return () => {};
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * Returns non-expired cues at `nowMs` sorted by descending intensity, then newest `seq`.
   * Suitable for both live directional WCAG captions and `observeSurroundings` agent radar.
   */
  activeCues(nowMs?: number, query?: ActiveCueQuery | null): AcousticCue[] {
    let now = nowMs;
    if (now === undefined || !Number.isFinite(now)) {
      try {
        const t = this.#nowMs();
        now = Number.isFinite(t) ? t : 0;
      } catch {
        now = 0;
      }
    }

    const safeQuery: ActiveCueQuery =
      query !== null && query !== undefined && typeof query === 'object' && !Array.isArray(query)
        ? query
        : {};
    const minIntensity =
      safeQuery.minIntensity !== undefined && Number.isFinite(safeQuery.minIntensity)
        ? Math.max(0, safeQuery.minIntensity)
        : 0;
    const kindFilter =
      Array.isArray(safeQuery.kinds) && safeQuery.kinds.length > 0
        ? new Set<string>(safeQuery.kinds)
        : null;
    const maxCount =
      safeQuery.maxCount !== undefined &&
      Number.isFinite(safeQuery.maxCount) &&
      safeQuery.maxCount > 0
        ? Math.floor(safeQuery.maxCount)
        : this.#maxHistory;

    const out: AcousticCue[] = [];
    for (let i = 0; i < this.#buffer.length; i++) {
      const cue = this.#buffer[i];
      if (!cue) continue;
      if (cue.expiresAtMs <= now) continue;
      if (cue.intensity < minIntensity) continue;
      if (kindFilter && !kindFilter.has(cue.kind)) continue;
      out.push(cue);
    }

    out.sort((a, b) => b.intensity - a.intensity || b.seq - a.seq);
    if (out.length > maxCount) out.length = maxCount;
    return out;
  }

  /** Returns up to `limit` most recent cues in chronological order (including expired history). */
  recentCues(limit = this.#maxHistory): AcousticCue[] {
    const cap =
      Number.isFinite(limit) && limit > 0 ? Math.min(this.#buffer.length, Math.floor(limit)) : 0;
    if (cap === 0) return [];
    return this.#buffer.slice(this.#buffer.length - cap);
  }

  /** Clears buffered cues (preserves active subscribers). */
  clear(): void {
    this.#buffer = [];
  }

  /** Clears buffered cues and all listeners. */
  dispose(): void {
    this.#buffer = [];
    this.#listeners.clear();
  }
}

/** Creates a standalone `AcousticCueBus`. */
export function createAcousticCueBus(opts: AcousticCueBusOptions = {}): AcousticCueBus {
  return new AcousticCueBus(opts);
}

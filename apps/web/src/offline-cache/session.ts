// Tab-discard & crash state saver (`arcward.resume.v1`) for `?flags=offline-cache`:
// Debounced (`1.5 s` + immediate flush on `visibilitychange` hidden / `pagehide`) persistence of
// the explorer's last ring/O'Neill preset and `(ts0, s, u, h, yaw, pitch, mode)` across
// `sessionStorage` + `localStorage`, with strict schema/path sanitization and zero-throw guards.
import type { RingEnds, RingPos } from '@arcward/core';

/** Dual-storage key (`sessionStorage` + `localStorage`) for tab-discard / crash spot resume. */
export const RESUME_STORAGE_KEY = 'arcward.resume.v1';

/** Debounce interval (ms) for continuous live pose saves so movement never hammers storage. */
export const RESUME_DEBOUNCE_MS = 1_500;

/** Minimum displacement (metres) before offering a "Resume Last Spot" prompt on the same ring. */
export const RESUME_MIN_DISPLACEMENT_M = 5;

const MAX_RING_NAME_LEN = 80;
const MAX_PRESET_LEN = 48;
const MAX_PATH_LEN = 512;
const MAX_DEBOUNCE_MS = 3_600_000;
const DENIED_RESUME_PREFIXES = ['/admin', '/_/', '/api/', '/mcp', '/obs'] as const;

export interface ResumeSpotSnapshot {
  readonly v: 1;
  readonly savedAtMs: number;
  readonly ringName: string;
  readonly ringClass: string;
  readonly preset: string | null;
  readonly ends: RingEnds;
  readonly path: string;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly mode: 'walk' | 'fly';
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ResumeSessionTrackerOptions {
  /** Reads the live explorer snapshot whenever a debounced or lifecycle flush runs. */
  readonly readSnapshot: () => ResumeSpotSnapshot | null;
  /** Debounce delay in ms (default `1500`). */
  readonly debounceMs?: number;
  /** Injectable `sessionStorage` (defaults to `globalThis.sessionStorage`). */
  readonly sessionStorage?: StorageLike | null;
  /** Injectable `localStorage` (defaults to `globalThis.localStorage`). */
  readonly localStorage?: StorageLike | null;
  /** Injectable `window` for `pagehide` flush. */
  readonly win?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  /** Injectable `document` for `visibilitychange` flush. */
  readonly doc?:
    | (Pick<Document, 'addEventListener' | 'removeEventListener'> & {
        readonly visibilityState?: DocumentVisibilityState;
      })
    | null;
  /** Optional timer hooks for deterministic tests. */
  readonly setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
  /** Called whenever a snapshot is persisted cleanly. */
  readonly onSaved?: (snapshot: ResumeSpotSnapshot) => void;
}

export interface ResumeSessionTracker {
  /** Schedules a debounced (`1.5 s`) persistence flush. */
  scheduleSave(): void;
  /** Immediately flushes the latest snapshot to storage. */
  flushNow(): ResumeSpotSnapshot | null;
  /** Returns the most recently persisted snapshot in this session. */
  getLastSaved(): ResumeSpotSnapshot | null;
  /** Cancels timers and removes lifecycle listeners idempotently. */
  stop(): void;
}

/**
 * Sanitizes a same-origin relative path (`pathname + search`) for safe resume navigation.
 * Rejects protocol-relative (`//`), scheme URLs (`javascript:`, `http:`), `/admin`, and control chars.
 */
export function sanitizeResumePath(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_PATH_LEN) return '/';
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return '/';
  }
  if (hasControlChar(trimmed)) return '/';
  let parsed: URL;
  try {
    parsed = new URL(trimmed, 'https://arcward.app');
  } catch {
    return '/';
  }
  if (parsed.origin !== 'https://arcward.app') return '/';
  const lowerPath = parsed.pathname.toLowerCase();
  if (
    lowerPath.includes('%2e') ||
    lowerPath.includes('%5c') ||
    lowerPath.includes('%00') ||
    lowerPath === '/_'
  ) {
    return '/';
  }
  for (const denied of DENIED_RESUME_PREFIXES) {
    if (
      lowerPath === denied ||
      lowerPath.startsWith(denied.endsWith('/') ? denied : `${denied}/`)
    ) {
      return '/';
    }
  }
  return trimmed;
}

/** Extracts an optional O'Neill / generator preset tag from URL search params or RingSpec. */
export function extractPresetFromLocation(
  search: string | undefined,
  generator?: string,
  ends?: RingEnds,
): string | null {
  if (typeof search === 'string' && search.length > 0) {
    try {
      const params = new URLSearchParams(search);
      const raw = params.get('preset')?.trim();
      if (raw && raw.length <= MAX_PRESET_LEN && /^[a-z0-9-]+$/i.test(raw)) {
        return raw.toLowerCase();
      }
    } catch {
      // Ignore malformed search strings.
    }
  }
  if (ends === 'caps') {
    if (generator === 'oneill-banded-v1') return 'island-three-banded';
    return 'oneill-cylinder';
  }
  if (generator && generator !== 'ring-v1' && /^[a-z0-9-]+$/i.test(generator)) {
    return generator.slice(0, MAX_PRESET_LEN).toLowerCase();
  }
  return null;
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return true;
  }
  return false;
}

function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    out += value[i];
  }
  return out;
}

function normZero(n: number): number {
  return n === 0 ? 0 : n;
}

function roundFiniteScaled(value: unknown, scale: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const scaled = value * scale;
  if (!Number.isFinite(scaled)) return normZero(value);
  return normZero(Math.round(scaled) / scale);
}

/** Validates and parses a serialized `ResumeSpotSnapshot`, returning `null` if corrupt or invalid. */
export function parseResumeSpot(raw: string | null | undefined): ResumeSpotSnapshot | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (own(obj, 'v') !== 1) return null;

  const savedAtMs = own(obj, 'savedAtMs');
  if (typeof savedAtMs !== 'number' || !Number.isFinite(savedAtMs) || savedAtMs < 0) return null;

  const rawRingName = own(obj, 'ringName');
  const ringName = typeof rawRingName === 'string' ? rawRingName.trim() : '';
  if (!ringName || ringName.length > MAX_RING_NAME_LEN || hasControlChar(ringName)) return null;

  const rawRingClass = own(obj, 'ringClass');
  const ringClass = typeof rawRingClass === 'string' ? rawRingClass.trim() : 'great';
  if (!ringClass || ringClass.length > 48 || hasControlChar(ringClass)) return null;

  const rawPreset = own(obj, 'preset');
  let preset: string | null = null;
  if (typeof rawPreset === 'string' && rawPreset.trim().length > 0) {
    const clean = rawPreset.trim().slice(0, MAX_PRESET_LEN);
    if (/^[a-z0-9-]+$/i.test(clean)) preset = clean.toLowerCase();
  }

  const ends: RingEnds = own(obj, 'ends') === 'caps' ? 'caps' : 'rim';
  const mode: 'walk' | 'fly' = own(obj, 'mode') === 'fly' ? 'fly' : 'walk';
  const path = sanitizeResumePath(own(obj, 'path'));

  const rawPos = own(obj, 'pos');
  if (!rawPos || typeof rawPos !== 'object' || Array.isArray(rawPos)) return null;
  const posObj = rawPos as Record<string, unknown>;
  const ts0 = own(posObj, 'ts0');
  const s = own(posObj, 's');
  const u = own(posObj, 'u');
  const h = own(posObj, 'h');
  if (
    typeof ts0 !== 'number' ||
    typeof s !== 'number' ||
    typeof u !== 'number' ||
    typeof h !== 'number' ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h)
  ) {
    return null;
  }

  const lookArr = own(obj, 'look');
  if (!Array.isArray(lookArr) || lookArr.length < 2) return null;
  if (!Object.hasOwn(lookArr, 0) || !Object.hasOwn(lookArr, 1)) return null;
  const yaw = lookArr[0];
  const pitch = lookArr[1];
  if (
    typeof yaw !== 'number' ||
    typeof pitch !== 'number' ||
    !Number.isFinite(yaw) ||
    !Number.isFinite(pitch)
  ) {
    return null;
  }

  return {
    v: 1,
    savedAtMs: Math.floor(savedAtMs),
    ringName,
    ringClass,
    preset,
    ends,
    path,
    pos: { ts0: normZero(Math.trunc(ts0)), s: normZero(s), u: normZero(u), h: normZero(h) },
    look: [normZero(yaw), normZero(pitch)],
    mode,
  };
}

/** Serializes a validated `ResumeSpotSnapshot` to JSON. */
export function serializeResumeSpot(snapshot: ResumeSpotSnapshot): string {
  const safe =
    snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
      ? snapshot
      : ({} as Partial<ResumeSpotSnapshot>);
  const safeSavedAt =
    typeof safe.savedAtMs === 'number' && Number.isFinite(safe.savedAtMs) && safe.savedAtMs >= 0
      ? Math.floor(safe.savedAtMs)
      : Date.now();
  const rawPos =
    safe.pos && typeof safe.pos === 'object' && !Array.isArray(safe.pos) ? safe.pos : null;
  const safeTs0 =
    rawPos && typeof rawPos.ts0 === 'number' && Number.isFinite(rawPos.ts0)
      ? normZero(Math.trunc(rawPos.ts0))
      : 0;
  const safeS = roundFiniteScaled(rawPos?.s, 100);
  const safeU = roundFiniteScaled(rawPos?.u, 100);
  const safeH = roundFiniteScaled(rawPos?.h, 100);
  const rawLook = Array.isArray(safe.look) ? safe.look : null;
  const safeYaw = roundFiniteScaled(rawLook?.[0], 10_000);
  const safePitch = roundFiniteScaled(rawLook?.[1], 10_000);
  const cleanRingName =
    typeof safe.ringName === 'string'
      ? stripControlChars(safe.ringName).trim().slice(0, MAX_RING_NAME_LEN)
      : '';
  const cleanRingClass =
    typeof safe.ringClass === 'string' ? stripControlChars(safe.ringClass).trim().slice(0, 48) : '';
  let cleanPreset: string | null = null;
  if (typeof safe.preset === 'string' && safe.preset.trim().length > 0) {
    const candidate = safe.preset.trim().slice(0, MAX_PRESET_LEN);
    if (/^[a-z0-9-]+$/i.test(candidate)) cleanPreset = candidate.toLowerCase();
  }
  return JSON.stringify({
    v: 1,
    savedAtMs: safeSavedAt,
    ringName: cleanRingName || 'arcward',
    ringClass: cleanRingClass || 'great',
    preset: cleanPreset,
    ends: safe.ends === 'caps' ? 'caps' : 'rim',
    path: sanitizeResumePath(safe.path),
    pos: {
      ts0: safeTs0,
      s: safeS,
      u: safeU,
      h: safeH,
    },
    look: [safeYaw, safePitch],
    mode: safe.mode === 'fly' ? 'fly' : 'walk',
  });
}

function getDefaultStorage(kind: 'session' | 'local'): StorageLike | null {
  try {
    const store = kind === 'session' ? globalThis.sessionStorage : globalThis.localStorage;
    return store ?? null;
  } catch {
    return null;
  }
}

/**
 * Reads the freshest valid `ResumeSpotSnapshot` across `sessionStorage` and `localStorage`
 * (preferring the higher `savedAtMs`), returning `null` if none exists or storage is blocked.
 */
export function readResumeSpot(
  sessionStore: StorageLike | null = getDefaultStorage('session'),
  localStore: StorageLike | null = getDefaultStorage('local'),
): ResumeSpotSnapshot | null {
  let fromSession: ResumeSpotSnapshot | null = null;
  let fromLocal: ResumeSpotSnapshot | null = null;
  if (sessionStore) {
    try {
      fromSession = parseResumeSpot(sessionStore.getItem(RESUME_STORAGE_KEY));
    } catch {
      fromSession = null;
    }
  }
  if (localStore) {
    try {
      fromLocal = parseResumeSpot(localStore.getItem(RESUME_STORAGE_KEY));
    } catch {
      fromLocal = null;
    }
  }
  if (fromSession && fromLocal) {
    return fromSession.savedAtMs >= fromLocal.savedAtMs ? fromSession : fromLocal;
  }
  return fromSession ?? fromLocal;
}

/** Persists a `ResumeSpotSnapshot` to both `sessionStorage` and `localStorage`, returning true if at least one succeeded. */
export function writeResumeSpot(
  snapshot: ResumeSpotSnapshot,
  sessionStore: StorageLike | null = getDefaultStorage('session'),
  localStore: StorageLike | null = getDefaultStorage('local'),
): boolean {
  const encoded = serializeResumeSpot(snapshot);
  let wrote = false;
  if (sessionStore) {
    try {
      sessionStore.setItem(RESUME_STORAGE_KEY, encoded);
      wrote = true;
    } catch {
      // Ignore storage quota or security errors.
    }
  }
  if (localStore) {
    try {
      localStore.setItem(RESUME_STORAGE_KEY, encoded);
      wrote = true;
    } catch {
      // Ignore storage quota or security errors.
    }
  }
  return wrote;
}

/** Clears `arcward.resume.v1` from both `sessionStorage` and `localStorage`. */
export function clearResumeSpot(
  sessionStore: StorageLike | null = getDefaultStorage('session'),
  localStore: StorageLike | null = getDefaultStorage('local'),
): void {
  for (const store of [sessionStore, localStore]) {
    if (!store) continue;
    try {
      store.removeItem(RESUME_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
}

/**
 * Returns true when `saved` represents a meaningfully different ring, preset, or physical spot
 * (`>= minDisplacementM`) compared to `current`, so the boot toast avoids redundant prompts.
 */
export function isMeaningfullyDifferentSpot(
  saved: ResumeSpotSnapshot,
  current: Pick<ResumeSpotSnapshot, 'ringName' | 'preset' | 'pos'> | null,
  minDisplacementM = RESUME_MIN_DISPLACEMENT_M,
): boolean {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return false;
  if (!saved.pos || typeof saved.pos !== 'object' || Array.isArray(saved.pos)) return false;
  if (!current || typeof current !== 'object' || Array.isArray(current)) return true;
  if (!current.pos || typeof current.pos !== 'object' || Array.isArray(current.pos)) return true;
  if (saved.ringName !== current.ringName) return true;
  if (saved.preset !== current.preset) return true;
  if (saved.pos.ts0 !== current.pos.ts0) return true;
  const safeMin =
    typeof minDisplacementM === 'number' &&
    Number.isFinite(minDisplacementM) &&
    minDisplacementM >= 0
      ? minDisplacementM
      : RESUME_MIN_DISPLACEMENT_M;
  const ds = saved.pos.s - current.pos.s;
  const du = saved.pos.u - current.pos.u;
  const dh = saved.pos.h - current.pos.h;
  const distSq = ds * ds + du * du + dh * dh;
  return !Number.isFinite(distSq) || distSq >= safeMin * safeMin;
}

/** Formats a short human-readable relative age label (e.g. `just now`, `2m ago`, `3h ago`). */
export function formatResumeAge(savedAtMs: number, nowMs: number): string {
  if (!Number.isFinite(savedAtMs) || !Number.isFinite(nowMs)) return 'just now';
  const deltaS = Math.max(0, Math.floor((nowMs - savedAtMs) / 1000));
  if (deltaS < 45) return 'just now';
  if (deltaS < 3600) return `${Math.floor(deltaS / 60)}m ago`;
  if (deltaS < 86_400) return `${Math.floor(deltaS / 3600)}h ago`;
  return `${Math.floor(deltaS / 86_400)}d ago`;
}

/**
 * Creates a debounced (`1.5 s` + immediate `visibilitychange`/`pagehide` flush) session saver
 * for tab-discard and crash recovery.
 */
export function createResumeSessionTracker(
  opts: ResumeSessionTrackerOptions,
): ResumeSessionTracker {
  const safeOpts: Partial<ResumeSessionTrackerOptions> =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const readSnapshot =
    typeof safeOpts.readSnapshot === 'function' ? safeOpts.readSnapshot : () => null;
  const debounceMs =
    typeof safeOpts.debounceMs === 'number' &&
    Number.isFinite(safeOpts.debounceMs) &&
    safeOpts.debounceMs >= 0
      ? Math.min(MAX_DEBOUNCE_MS, Math.floor(safeOpts.debounceMs))
      : RESUME_DEBOUNCE_MS;
  const sessionStore =
    safeOpts.sessionStorage !== undefined ? safeOpts.sessionStorage : getDefaultStorage('session');
  const localStore =
    safeOpts.localStorage !== undefined ? safeOpts.localStorage : getDefaultStorage('local');
  const win =
    safeOpts.win !== undefined ? safeOpts.win : typeof window !== 'undefined' ? window : null;
  const doc =
    safeOpts.doc !== undefined ? safeOpts.doc : typeof document !== 'undefined' ? document : null;
  const setTimer =
    typeof safeOpts.setTimeoutFn === 'function'
      ? safeOpts.setTimeoutFn
      : (fn: () => void, ms: number) => setTimeout(fn, ms);
  const clearTimer =
    typeof safeOpts.clearTimeoutFn === 'function'
      ? safeOpts.clearTimeoutFn
      : (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
  const onSaved = typeof safeOpts.onSaved === 'function' ? safeOpts.onSaved : undefined;

  let stopped = false;
  let timerId: ReturnType<typeof setTimeout> | undefined;
  let lastSaved: ResumeSpotSnapshot | null = null;

  const clearPendingTimer = (): void => {
    if (timerId !== undefined) {
      const id = timerId;
      timerId = undefined;
      try {
        clearTimer(id);
      } catch {
        // Isolate custom timer cleanup errors so stop() always detaches listeners.
      }
    }
  };

  const flushNow = (): ResumeSpotSnapshot | null => {
    if (stopped) return null;
    clearPendingTimer();
    let snap: ResumeSpotSnapshot | null = null;
    try {
      snap = readSnapshot();
    } catch {
      return null;
    }
    if (!snap) return null;
    if (writeResumeSpot(snap, sessionStore, localStore)) {
      lastSaved = snap;
      try {
        onSaved?.(snap);
      } catch {
        // Isolate observer callback errors on flush.
      }
      return snap;
    }
    return null;
  };

  const scheduleSave = (): void => {
    if (stopped) return;
    if (timerId !== undefined) return;
    try {
      timerId = setTimer(() => {
        timerId = undefined;
        flushNow();
      }, debounceMs);
    } catch {
      timerId = undefined;
    }
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (doc?.visibilityState === 'hidden') {
      flushNow();
    }
  };

  const onPageHide = (): void => {
    if (stopped) return;
    flushNow();
  };

  try {
    doc?.addEventListener?.('visibilitychange', onVisibilityChange);
  } catch {
    // Isolate restricted document listener environments.
  }
  try {
    win?.addEventListener?.('pagehide', onPageHide);
  } catch {
    // Isolate restricted window listener environments.
  }

  return {
    scheduleSave,
    flushNow,
    getLastSaved: () => lastSaved,
    stop(): void {
      if (stopped) return;
      stopped = true;
      clearPendingTimer();
      try {
        doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      } catch {
        // Isolate teardown listener errors.
      }
      try {
        win?.removeEventListener?.('pagehide', onPageHide);
      } catch {
        // Isolate teardown listener errors.
      }
    },
  };
}

// Zero-`@arcward/core`-churn render-worker MessagePort bridge for `?flags=horizon-cues` (#5375):
// Transfers a dedicated MessagePort into `apps/web/src/workers/render.ts` (auto-discovered via
// `apps/web/src/workers/render-bridges-lazy.ts`) so `WorldExperienceController` streams
// `WorldExperienceSite[]`, `LifeDensityMode` serenity gain, and `prefers-reduced-motion` straight
// into `HorizonCuesPass`. Replays on WebGPU pass rebuilds (`onPasses`) and isolates rings (`onRing`).
import type { RenderPass, Rgb, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  type ExperiencePeakWindow,
  HORIZON_CUE_KINDS,
  HORIZON_CUES_MAX_SITES,
  type HorizonCueKind,
  type HorizonCueSiteInput,
  type RenderWorkerHooks,
  WORLD_EXPERIENCE_KINDS,
  type WorldExperienceKind,
} from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { HorizonCuesSink } from './types.ts';

export const HORIZON_CUES_FLAG = 'horizon-cues';
export const HORIZON_CUES_PORT_FLAG = '__arcwardHorizonCuesPort';
const MAX_HORIZON_CUES_RING_KEY_CHARS = 256;
const MAX_CORRIDOR_WAYPOINTS = 16;

const EXPERIENCE_KIND_SET: ReadonlySet<string> = new Set(WORLD_EXPERIENCE_KINDS);
const CUE_KIND_SET: ReadonlySet<string> = new Set(HORIZON_CUE_KINDS);
const PEAK_WINDOW_SET: ReadonlySet<string> = new Set<ExperiencePeakWindow>([
  'any',
  'dusk-night',
  'golden-hour',
  'midday',
]);

type HorizonCuesPortPayload =
  | {
      readonly type: 'setSites';
      readonly ringKey: RingKey;
      readonly sites: readonly HorizonCueSiteInput[];
    }
  | {
      readonly type: 'setSerenityGain';
      readonly gain: number;
      readonly densityScale: number;
    }
  | {
      readonly type: 'setReducedMotion';
      readonly reduced: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

/** Pass interface matching `packages/render/src/horizon-cues/pass.ts` (`HorizonCuesPass`). */
export interface HorizonCuesPassTaker {
  setSites(sites: readonly HorizonCueSiteInput[]): void;
  setSerenityGain?(gain: number, densityScale?: number): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface HorizonCuesSender extends HorizonCuesSink {
  setRingKey(rk: RingKey): void;
  setReducedMotion(reduced: boolean): void;
  clear(rk?: RingKey): void;
  close(): void;
}

function own<T extends object>(obj: T, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function normalizeRingKey(raw: unknown): RingKey | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_HORIZON_CUES_RING_KEY_CHARS) return null;
  return raw;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return normalizeRingKey(ringKey(spec));
  } catch {
    return null;
  }
}

const takesHorizonCues = (pass: RenderPass): pass is RenderPass & HorizonCuesPassTaker =>
  !!pass &&
  typeof pass === 'object' &&
  typeof (pass as Partial<HorizonCuesPassTaker>).setSites === 'function';

function clamp01(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.max(0, Math.min(1, value));
  return clamped === 0 ? 0 : clamped;
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.max(min, Math.min(max, value));
  return clamped === 0 ? 0 : clamped;
}

function sanitizeRingPos(raw: unknown): RingPos | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const ts0 = own(raw, 'ts0');
  const s = own(raw, 's');
  const u = own(raw, 'u');
  const h = own(raw, 'h');
  if (
    typeof ts0 !== 'number' ||
    !Number.isFinite(ts0) ||
    typeof s !== 'number' ||
    !Number.isFinite(s) ||
    typeof u !== 'number' ||
    !Number.isFinite(u) ||
    typeof h !== 'number' ||
    !Number.isFinite(h)
  ) {
    return null;
  }
  return {
    ts0: ts0 === 0 ? 0 : ts0,
    s: s === 0 ? 0 : s,
    u: u === 0 ? 0 : u,
    h: h === 0 ? 0 : h,
  };
}

function sanitizeCueRgb(raw: unknown): Rgb {
  if (!Array.isArray(raw) || raw.length !== 3) return [0.85, 0.78, 0.58];
  return [clamp01(raw[0], 0.85), clamp01(raw[1], 0.78), clamp01(raw[2], 0.58)];
}

function sanitizeCorridorWaypoints(raw: unknown): readonly RingPos[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const cap = Math.min(raw.length, MAX_CORRIDOR_WAYPOINTS);
  const out: RingPos[] = [];
  for (let i = 0; i < cap; i++) {
    const pos = sanitizeRingPos(raw[i]);
    if (pos) out.push(pos);
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeHorizonCueSite(raw: unknown): HorizonCueSiteInput | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const id = own(raw, 'id');
  const kind = own(raw, 'kind');
  const cueKind = own(raw, 'cueKind');
  const peakWindow = own(raw, 'peakWindow');
  const pos = sanitizeRingPos(own(raw, 'pos'));
  const nameSeed = own(raw, 'nameSeed');
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id.length > 160 ||
    typeof kind !== 'string' ||
    !EXPERIENCE_KIND_SET.has(kind) ||
    typeof cueKind !== 'string' ||
    !CUE_KIND_SET.has(cueKind) ||
    typeof peakWindow !== 'string' ||
    !PEAK_WINDOW_SET.has(peakWindow) ||
    !pos ||
    typeof nameSeed !== 'number' ||
    !Number.isFinite(nameSeed)
  ) {
    return null;
  }

  const rawRk = own(raw, 'ringKey');
  const rawStyle = own(raw, 'provinceStyleId');
  const rawUpdraft = own(raw, 'updraftMps');
  const rawDiscRadius = own(raw, 'discoveryRadiusM');
  const corridorWaypoints = sanitizeCorridorWaypoints(own(raw, 'corridorWaypoints'));

  return {
    id,
    kind: kind as WorldExperienceKind,
    ...(typeof rawRk === 'string' &&
    rawRk.length > 0 &&
    rawRk.length <= MAX_HORIZON_CUES_RING_KEY_CHARS
      ? { ringKey: rawRk }
      : {}),
    pos,
    ...(typeof rawStyle === 'string' && rawStyle.length > 0 && rawStyle.length <= 96
      ? { provinceStyleId: rawStyle }
      : {}),
    nameSeed: Math.trunc(nameSeed) >>> 0,
    radiusM: clampFinite(own(raw, 'radiusM'), 24, 600, 80),
    cueRangeM: clampFinite(own(raw, 'cueRangeM'), 400, 20_000, 12_000),
    cueKind: cueKind as HorizonCueKind,
    peakWindow: peakWindow as ExperiencePeakWindow,
    ...(typeof rawDiscRadius === 'number' && Number.isFinite(rawDiscRadius)
      ? { discoveryRadiusM: clampFinite(rawDiscRadius, 40, 600, 180) }
      : {}),
    ...(typeof rawUpdraft === 'number' && Number.isFinite(rawUpdraft)
      ? { updraftMps: clampFinite(rawUpdraft, 1, 30, 9) }
      : {}),
    ...(corridorWaypoints ? { corridorWaypoints } : {}),
    cueRgb: sanitizeCueRgb(own(raw, 'cueRgb')),
  };
}

/** Sanitizes incoming `HorizonCueSiteInput[]` batches into bounded safe GPU payloads. */
export function sanitizeHorizonCueSites(raw: unknown): HorizonCueSiteInput[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const cap = Math.min(raw.length, HORIZON_CUES_MAX_SITES);
  const out: HorizonCueSiteInput[] = [];
  for (let i = 0; i < cap; i++) {
    const clean = sanitizeHorizonCueSite(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

/** Creates a main-thread `HorizonCuesSink` streaming regional sites & serenity over `MessagePort`. */
export function createHorizonCuesSender(
  port: Pick<MessagePort, 'postMessage'> & { close?: () => void },
  initialRingKey: RingKey = '',
): HorizonCuesSender {
  let closed = false;
  let activeRingKey = normalizeRingKey(initialRingKey) ?? '';

  const post = (payload: HorizonCuesPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };

  return {
    setRingKey(rk: RingKey): void {
      const clean = normalizeRingKey(rk);
      if (clean) activeRingKey = clean;
    },
    setSites(sites: readonly HorizonCueSiteInput[]): void {
      if (!activeRingKey) return;
      post({ type: 'setSites', ringKey: activeRingKey, sites: sanitizeHorizonCueSites(sites) });
    },
    setSerenityGain(gain: number, densityScale = 1): void {
      post({
        type: 'setSerenityGain',
        gain: clamp01(gain, 1),
        densityScale: clamp01(densityScale, 1),
      });
    },
    setReducedMotion(reduced: boolean): void {
      post({ type: 'setReducedMotion', reduced: Boolean(reduced) });
    },
    clear(rk?: RingKey): void {
      post(rk ? { type: 'clear', ringKey: rk } : { type: 'clear' });
    },
    close(): void {
      if (closed) return;
      closed = true;
      try {
        port.postMessage({ type: 'clear' } satisfies HorizonCuesPortPayload);
      } catch {
        // Ignore already-closed ports.
      }
      try {
        port.close?.();
      } catch {
        // Ignore close errors.
      }
    },
  };
}

/**
 * Worker-side render bridge: connects `{ __arcwardHorizonCuesPort: true, port }` messages
 * into `HorizonCuesPass`, replaying cached sites/serenity/motion across WebGPU rebuilds.
 */
export function attachHorizonCuesRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks?: RenderWorkerHooks,
): RenderWorkerHooks {
  let takers: Array<RenderPass & HorizonCuesPassTaker> = [];
  let activeRingKey: RingKey | null = null;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly sites: readonly HorizonCueSiteInput[];
  } | null = null;
  let serenityGain = 1;
  let densityScale = 1;
  let reducedMotion = false;
  let attachedPort: MessagePort | null = null;

  const pushSites = (sites: readonly HorizonCueSiteInput[]): void => {
    for (let i = 0; i < takers.length; i++) {
      try {
        takers[i]?.setSites(sites);
      } catch (err) {
        try {
          obs.error(err, { kind: 'render.horizon-cues.setSites' });
        } catch {}
      }
    }
  };

  const pushSerenity = (gain: number, scale: number): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker || typeof taker.setSerenityGain !== 'function') continue;
      try {
        taker.setSerenityGain(gain, scale);
      } catch (err) {
        try {
          obs.error(err, { kind: 'render.horizon-cues.setSerenityGain' });
        } catch {}
      }
    }
  };

  const pushReducedMotion = (reduced: boolean): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker || typeof taker.setReducedMotion !== 'function') continue;
      try {
        taker.setReducedMotion(reduced);
      } catch (err) {
        try {
          obs.error(err, { kind: 'render.horizon-cues.setReducedMotion' });
        } catch {}
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    pushReducedMotion(reducedMotion);
    pushSerenity(serenityGain, densityScale);
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushSites(latestBatch.sites);
    } else {
      pushSites([]);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const msgType = own(data, 'type');

    if (msgType === 'clear') {
      const cleanKey = normalizeRingKey(own(data, 'ringKey'));
      if (own(data, 'ringKey') !== undefined && !cleanKey) return;
      if (!cleanKey || latestBatch?.ringKey === cleanKey) {
        latestBatch = null;
      }
      if (!cleanKey || activeRingKey === null || activeRingKey === cleanKey) {
        pushSites([]);
      }
      return;
    }

    if (msgType === 'setSerenityGain') {
      serenityGain = clamp01(own(data, 'gain'), serenityGain);
      densityScale = clamp01(own(data, 'densityScale'), densityScale);
      pushSerenity(serenityGain, densityScale);
      return;
    }

    if (msgType === 'setReducedMotion') {
      const rm = own(data, 'reduced');
      if (typeof rm === 'boolean') {
        reducedMotion = rm;
        pushReducedMotion(reducedMotion);
      }
      return;
    }

    if (msgType === 'setSites') {
      const cleanKey = normalizeRingKey(own(data, 'ringKey'));
      if (!cleanKey) return;
      const sites = sanitizeHorizonCueSites(own(data, 'sites'));
      latestBatch = { ringKey: cleanKey, sites };
      if (activeRingKey === null || cleanKey === activeRingKey) {
        pushSites(sites);
      }
    }
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    const data = ev?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (own(data, HORIZON_CUES_PORT_FLAG) !== true) return;
    const port = own(data, 'port');
    if (!port || typeof port !== 'object') return;
    const msgPort = port as MessagePort;
    if (typeof msgPort.postMessage !== 'function') return;

    if (attachedPort && attachedPort !== msgPort) {
      try {
        attachedPort.onmessage = null;
        attachedPort.close?.();
      } catch {}
    }
    attachedPort = msgPort;
    msgPort.onmessage = onPortMessage;
    msgPort.start?.();
    replayActive();
  });

  return {
    onInit(init) {
      try {
        baseHooks?.onInit?.(init);
      } catch {
        // Isolate downstream hook errors.
      }
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      if (nextKey !== activeRingKey) {
        activeRingKey = nextKey;
        replayActive();
      }
      try {
        baseHooks?.onRing?.(spec);
      } catch {
        // Isolate downstream hook errors.
      }
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      const passKey = safeRingKey(ring);
      if (passKey !== null) {
        activeRingKey = passKey;
      }
      takers = Array.isArray(passes) ? passes.filter(takesHorizonCues) : [];
      replayActive();
      try {
        baseHooks?.onPasses?.(passes, ring);
      } catch {
        // Isolate downstream hook errors.
      }
    },
  };
}

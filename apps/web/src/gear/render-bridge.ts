// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=gear` (#1808, #1617):
// Transfers a dedicated MessagePort into `apps/web/src/workers/render.ts` so the main-thread
// gear controller can drive `SurveyLensPass.setLensState(...)` and `setReducedMotion(...)`
// without touching `@arcward/core`'s MainToRender message union or pulling `@arcward/sim`
// into the render worker bundle. Inert with 0 draws when `?flags=gear` is off or visor is closed.
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const GEAR_RENDER_MODES = [
  'standard',
  'long-range',
  'script-decoder',
  'thermal-scanner',
] as const;
export type SurveyLensRenderMode = (typeof GEAR_RENDER_MODES)[number];

export interface SurveyRuinRenderMarker {
  readonly ringPos?: RingPos;
  readonly camRelPosM?: readonly [number, number, number];
  readonly radiusM: number;
  readonly strength?: number;
}

export interface SurveyLensRenderState {
  readonly active: boolean;
  readonly mode?: SurveyLensRenderMode;
  readonly intensity?: number;
  readonly rangeM?: number;
  readonly contourStepM?: number;
  readonly contourWeight?: number;
  readonly hydroWeight?: number;
  readonly ruinWeight?: number;
  readonly vignetteWeight?: number;
  readonly ruinMarkers?: readonly SurveyRuinRenderMarker[];
}

export interface GearPortMessage {
  readonly __arcwardGearPort: true;
  readonly port: MessagePort;
}

export type GearPortPayload =
  | {
      readonly type: 'setLens';
      readonly ringKey: RingKey;
      readonly state: SurveyLensRenderState | null;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface SurveyLensPassTaker {
  setLensState(state: SurveyLensRenderState | null): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface GearRenderSender {
  send(ringKey: RingKey, state: SurveyLensRenderState | null, reducedMotion?: boolean): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const VALID_MODES = new Set<string>(GEAR_RENDER_MODES);
const MAX_MARKERS = 4;
const MAX_GEAR_RING_KEY_CHARS = 256;

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Isolate telemetry exceptions from render-worker bridge dispatch.
  }
}

function isValidRingKey(raw: unknown): raw is RingKey {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_GEAR_RING_KEY_CHARS;
}

const takesSurveyLens = (pass: RenderPass): pass is RenderPass & SurveyLensPassTaker =>
  pass !== null &&
  typeof pass === 'object' &&
  typeof (pass as Partial<SurveyLensPassTaker>).setLensState === 'function';

function clampOptional(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.max(min, Math.min(max, value));
}

function sanitizeRingPos(raw: unknown): RingPos | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const p = raw as Record<string, unknown>;
  const ts0 = ownField(p, 'ts0');
  const s = ownField(p, 's');
  const u = ownField(p, 'u');
  const h = ownField(p, 'h');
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
    return undefined;
  }
  return { ts0, s, u, h };
}

function sanitizeCamRelPos(raw: unknown): readonly [number, number, number] | undefined {
  if (!Array.isArray(raw) || raw.length < 3) return undefined;
  const [x, y, z] = raw;
  if (
    typeof x !== 'number' ||
    !Number.isFinite(x) ||
    typeof y !== 'number' ||
    !Number.isFinite(y) ||
    typeof z !== 'number' ||
    !Number.isFinite(z)
  ) {
    return undefined;
  }
  return [x, y, z];
}

function sanitizeMarkers(raw: unknown): readonly SurveyRuinRenderMarker[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: SurveyRuinRenderMarker[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_MARKERS; i++) {
    const item = raw[i];
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawRadiusM = ownField(rec, 'radiusM');
    if (typeof rawRadiusM !== 'number' || !Number.isFinite(rawRadiusM) || rawRadiusM <= 0) {
      continue;
    }
    const radiusM = Math.max(4, Math.min(2_500, rawRadiusM));
    const strength = clampOptional(ownField(rec, 'strength'), 0, 1);
    if (strength !== undefined && strength <= 0) continue;

    const ringPos = sanitizeRingPos(ownField(rec, 'ringPos'));
    const camRelPosM = ringPos ? undefined : sanitizeCamRelPos(ownField(rec, 'camRelPosM'));
    if (!ringPos && !camRelPosM) continue;

    out.push({
      ...(ringPos ? { ringPos } : { camRelPosM }),
      radiusM,
      ...(strength !== undefined ? { strength } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

/** Sanitizes an untrusted MessagePort `SurveyLensRenderState` snapshot into bounded finite values. */
export function sanitizeSurveyLensRenderState(raw: unknown): SurveyLensRenderState | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  if (ownField(src, 'active') !== true) return null;

  const intensity = clampOptional(ownField(src, 'intensity'), 0, 1);
  if (intensity !== undefined && intensity <= 1e-4) return null;

  const rawMode = ownField(src, 'mode');
  const mode: SurveyLensRenderMode =
    typeof rawMode === 'string' && VALID_MODES.has(rawMode)
      ? (rawMode as SurveyLensRenderMode)
      : 'standard';
  const rangeM = clampOptional(ownField(src, 'rangeM'), 10, 50_000);
  const contourStepM = clampOptional(ownField(src, 'contourStepM'), 2, 200);
  const contourWeight = clampOptional(ownField(src, 'contourWeight'), 0, 2);
  const hydroWeight = clampOptional(ownField(src, 'hydroWeight'), 0, 2);
  const ruinWeight = clampOptional(ownField(src, 'ruinWeight'), 0, 2);
  const vignetteWeight = clampOptional(ownField(src, 'vignetteWeight'), 0, 1);
  const ruinMarkers = sanitizeMarkers(ownField(src, 'ruinMarkers'));

  return {
    active: true,
    mode,
    ...(intensity !== undefined ? { intensity } : {}),
    ...(rangeM !== undefined ? { rangeM } : {}),
    ...(contourStepM !== undefined ? { contourStepM } : {}),
    ...(contourWeight !== undefined ? { contourWeight } : {}),
    ...(hydroWeight !== undefined ? { hydroWeight } : {}),
    ...(ruinWeight !== undefined ? { ruinWeight } : {}),
    ...(vignetteWeight !== undefined ? { vignetteWeight } : {}),
    ...(ruinMarkers ? { ruinMarkers } : {}),
  };
}

/** Type guard for the private pre/post-init gear SurveyLens MessagePort handoff message. */
export function isGearPortMessage(value: unknown): value is GearPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (ownField(rec, '__arcwardGearPort') !== true) return false;
  const port = ownField(rec, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createGearRenderSender(port: MessagePort): GearRenderSender {
  const safePort =
    port && typeof port === 'object' && typeof port.postMessage === 'function' ? port : null;
  let closed = !safePort;
  const post = (payload: GearPortPayload): void => {
    if (closed || !safePort) return;
    try {
      safePort.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(rk: RingKey, rawState: SurveyLensRenderState | null, reducedMotion = false): void {
      if (!isValidRingKey(rk)) return;
      const clean = sanitizeSurveyLensRenderState(rawState);
      if (!clean) {
        post({ type: 'clear', ringKey: rk });
        return;
      }
      post({
        type: 'setLens',
        ringKey: rk,
        state: clean,
        reducedMotion: Boolean(reducedMotion),
      });
    },
    clear(rk?: RingKey): void {
      if (rk !== undefined && !isValidRingKey(rk)) return;
      post(rk !== undefined ? { type: 'clear', ringKey: rk } : { type: 'clear' });
    },
    close(): void {
      if (closed) return;
      closed = true;
      try {
        safePort?.close?.();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}

/**
 * Composes the Survey Lens `MessagePort` receiver onto `baseHooks` inside the render worker
 * (`apps/web/src/workers/render.ts` auto-discovers `attachGearRenderBridge` via `render-bridges.ts`).
 * Inert with zero GPU draws when `?flags=gear` is off or when the survey visor is closed.
 */
export function attachGearRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeHooks: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly state: SurveyLensRenderState;
    readonly reducedMotion: boolean;
  } | null = null;
  let takers: (RenderPass & SurveyLensPassTaker)[] = [];

  const safeRingKey = (spec: RingSpec | null | undefined): RingKey | null => {
    if (!spec || typeof spec !== 'object') return null;
    try {
      return ringKey(spec);
    } catch {
      return null;
    }
  };

  const pushToTakers = (state: SurveyLensRenderState | null, reducedMotion = false): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setLensState(state);
      } catch (err) {
        safeObsError(err, { kind: 'render.survey-lens.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(latestBatch.state, latestBatch.reducedMotion);
    } else {
      pushToTakers(null, latestBatch?.reducedMotion ?? false);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const data = raw as Record<string, unknown>;
    const msgType = ownField(data, 'type');
    if (msgType === 'clear') {
      const rk = ownField(data, 'ringKey');
      if (rk !== undefined && !isValidRingKey(rk)) return;
      if (rk === undefined || latestBatch?.ringKey === rk) {
        latestBatch = null;
      }
      if (rk === undefined || activeRingKey === null || rk === activeRingKey) {
        pushToTakers(null, latestBatch?.reducedMotion ?? false);
      }
      return;
    }
    if (msgType === 'setLens') {
      const rk = ownField(data, 'ringKey');
      if (!isValidRingKey(rk)) return;
      const cleanState = sanitizeSurveyLensRenderState(ownField(data, 'state'));
      const reducedMotion = ownField(data, 'reducedMotion') === true;
      if (!cleanState) {
        if (latestBatch?.ringKey === rk) {
          latestBatch = null;
        }
        if (activeRingKey === null || rk === activeRingKey) {
          pushToTakers(null, reducedMotion);
        }
        return;
      }
      latestBatch = { ringKey: rk, state: cleanState, reducedMotion };
      if (activeRingKey === null || rk === activeRingKey) {
        pushToTakers(cleanState, reducedMotion);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore listener removal errors on stale ports.
      }
      try {
        activePort.close();
      } catch {
        // Ignore close errors on already-closed ports.
      }
    }
    activePort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore port attachment errors on closed or stubbed ports.
    }
  };

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (!isGearPortMessage(ev?.data)) return;
      bindPort(ev.data.port);
    });
  } catch {
    // Isolate worker-scope registration failures.
  }

  return {
    onInit(init) {
      try {
        safeHooks.onInit?.(init);
      } catch (err) {
        safeObsError(err, { kind: 'render.survey-lens.onInit' });
      }
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        replayActive();
      }
      try {
        safeHooks.onRing?.(spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.survey-lens.onRing' });
      }
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      takers = Array.isArray(passes) ? passes.filter(takesSurveyLens) : [];
      replayActive();
      try {
        safeHooks.onPasses?.(passes, ring);
      } catch (err) {
        safeObsError(err, { kind: 'render.survey-lens.onPasses' });
      }
    },
  };
}

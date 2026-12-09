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

const takesSurveyLens = (pass: RenderPass): pass is RenderPass & SurveyLensPassTaker =>
  typeof (pass as Partial<SurveyLensPassTaker>).setLensState === 'function';

function clampOptional(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.max(min, Math.min(max, value));
}

function sanitizeRingPos(raw: unknown): RingPos | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const p = raw as Partial<RingPos>;
  if (
    typeof p.ts0 !== 'number' ||
    !Number.isFinite(p.ts0) ||
    typeof p.s !== 'number' ||
    !Number.isFinite(p.s) ||
    typeof p.u !== 'number' ||
    !Number.isFinite(p.u) ||
    typeof p.h !== 'number' ||
    !Number.isFinite(p.h)
  ) {
    return undefined;
  }
  return { ts0: p.ts0, s: p.s, u: p.u, h: p.h };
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
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Partial<SurveyRuinRenderMarker>;
    if (typeof rec.radiusM !== 'number' || !Number.isFinite(rec.radiusM) || rec.radiusM <= 0) {
      continue;
    }
    const radiusM = Math.max(4, Math.min(2_500, rec.radiusM));
    const strength = clampOptional(rec.strength, 0, 1);
    if (strength !== undefined && strength <= 0) continue;

    const ringPos = sanitizeRingPos(rec.ringPos);
    const camRelPosM = ringPos ? undefined : sanitizeCamRelPos(rec.camRelPosM);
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
  if (typeof raw !== 'object' || raw === null) return null;
  const src = raw as Partial<SurveyLensRenderState>;
  if (src.active !== true) return null;

  const intensity = clampOptional(src.intensity, 0, 1);
  if (intensity !== undefined && intensity <= 1e-4) return null;

  const mode: SurveyLensRenderMode =
    typeof src.mode === 'string' && VALID_MODES.has(src.mode)
      ? (src.mode as SurveyLensRenderMode)
      : 'standard';
  const rangeM = clampOptional(src.rangeM, 10, 50_000);
  const contourStepM = clampOptional(src.contourStepM, 2, 200);
  const contourWeight = clampOptional(src.contourWeight, 0, 2);
  const hydroWeight = clampOptional(src.hydroWeight, 0, 2);
  const ruinWeight = clampOptional(src.ruinWeight, 0, 2);
  const vignetteWeight = clampOptional(src.vignetteWeight, 0, 1);
  const ruinMarkers = sanitizeMarkers(src.ruinMarkers);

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
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardGearPort !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createGearRenderSender(port: MessagePort): GearRenderSender {
  let closed = false;
  const post = (payload: GearPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(rk: RingKey, rawState: SurveyLensRenderState | null, reducedMotion = false): void {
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
      post(rk !== undefined ? { type: 'clear', ringKey: rk } : { type: 'clear' });
    },
    close(): void {
      if (closed) return;
      closed = true;
      try {
        port.close();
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
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly state: SurveyLensRenderState;
    readonly reducedMotion: boolean;
  } | null = null;
  let takers: (RenderPass & SurveyLensPassTaker)[] = [];

  const pushToTakers = (state: SurveyLensRenderState | null, reducedMotion = false): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setLensState(state);
      } catch (err) {
        obs.error(err, { kind: 'render.survey-lens.set' });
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
    const data = ev.data as Partial<GearPortPayload> | null | undefined;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'clear') {
      if (data.ringKey === undefined || latestBatch?.ringKey === data.ringKey) {
        latestBatch = null;
      }
      if (data.ringKey === undefined || activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(null, latestBatch?.reducedMotion ?? false);
      }
      return;
    }
    if (data.type === 'setLens' && typeof data.ringKey === 'string' && data.ringKey.length > 0) {
      const cleanState = sanitizeSurveyLensRenderState(data.state);
      const reducedMotion = data.reducedMotion === true;
      if (!cleanState) {
        if (latestBatch?.ringKey === data.ringKey) {
          latestBatch = null;
        }
        if (activeRingKey === null || data.ringKey === activeRingKey) {
          pushToTakers(null, reducedMotion);
        }
        return;
      }
      latestBatch = { ringKey: data.ringKey, state: cleanState, reducedMotion };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(cleanState, reducedMotion);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort && activePort !== port) {
      activePort.removeEventListener('message', onPortMessage);
      try {
        activePort.close();
      } catch {
        // Ignore close errors on already-closed ports.
      }
    }
    activePort = port;
    port.addEventListener('message', onPortMessage);
    port.start?.();
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (!isGearPortMessage(ev.data)) return;
    bindPort(ev.data.port);
  });

  return {
    onInit(init) {
      baseHooks.onInit?.(init);
    },
    onRing(spec: RingSpec) {
      const nextKey = ringKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        replayActive();
      }
      baseHooks.onRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = ringKey(ring);
      takers = passes.filter(takesSurveyLens);
      replayActive();
      baseHooks.onPasses?.(passes, ring);
    },
  };
}

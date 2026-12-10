// Main-thread <-> Render-worker MessagePort bridge for `?flags=rim-aurora` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRimAuroraRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const RIM_AURORA_MAX_BRIDGE_ITEMS = 16;
export const MAX_RIM_AURORA_RING_KEY_CHARS = 256;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownProp(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function sanitizeRingKey(value: unknown): RingKey | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > MAX_RIM_AURORA_RING_KEY_CHARS) return null;
  return value;
}

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Never let telemetry failures disrupt worker hooks.
  }
}

export type AuroraPaletteId = 'emerald-teal' | 'violet-magenta' | 'solar-storm';

export interface AuroraCurtainRenderInput {
  readonly pos: RingPos;
  readonly spanS: number;
  readonly ribbonHeightM: number;
  readonly baseAltitudeM: number;
  readonly intensity: number;
  readonly palette: AuroraPaletteId;
  readonly phaseOffset?: number;
}

export interface AuroraActivityInput {
  readonly skyLight: number;
  readonly eclipseBoost: number;
  readonly activityLevel: number;
}

const VALID_PALETTES: Readonly<Record<AuroraPaletteId, true>> = {
  'emerald-teal': true,
  'violet-magenta': true,
  'solar-storm': true,
};

export interface RimAuroraPortMessage {
  readonly __arcwardRimAuroraPort: true;
  readonly port: MessagePort;
}

export type RimAuroraPortPayload =
  | {
      readonly type: 'setAurora';
      readonly ringKey: RingKey;
      readonly curtains: readonly AuroraCurtainRenderInput[];
      readonly activity: AuroraActivityInput;
      readonly active?: boolean;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'setReducedMotion';
      readonly reducedMotion: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface RimAuroraPassTaker extends RenderPass {
  setCurtains(curtains: readonly AuroraCurtainRenderInput[]): void;
  setActivity?(activity: AuroraActivityInput): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface RimAuroraSender {
  send(
    key: RingKey,
    curtains: readonly AuroraCurtainRenderInput[],
    activity: AuroraActivityInput,
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesRimAurora(pass: RenderPass): pass is RimAuroraPassTaker {
  const candidate = pass as Partial<RimAuroraPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'rim-aurora' && typeof candidate.setCurtains === 'function'
  );
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

export function isRimAuroraPortMessage(raw: unknown): raw is RimAuroraPortMessage {
  if (!isPlainRecord(raw)) return false;
  if (ownProp(raw, '__arcwardRimAuroraPort') !== true) return false;
  const port = ownProp(raw, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    !Array.isArray(port) &&
    typeof (port as MessagePort).addEventListener === 'function'
  );
}

export function sanitizeAuroraCurtainItem(raw: unknown): AuroraCurtainRenderInput | null {
  if (!isPlainRecord(raw)) return null;
  const p = ownProp(raw, 'pos');
  if (!isPlainRecord(p)) return null;
  const ts0 = ownProp(p, 'ts0');
  const s = ownProp(p, 's');
  const u = ownProp(p, 'u');
  const h = ownProp(p, 'h');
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
  const rawPalette = ownProp(raw, 'palette');
  const palette: AuroraPaletteId =
    typeof rawPalette === 'string' && Object.hasOwn(VALID_PALETTES, rawPalette)
      ? (rawPalette as AuroraPaletteId)
      : 'emerald-teal';
  const rawPhase = ownProp(raw, 'phaseOffset');

  return {
    pos: {
      ts0: ts0 === 0 ? 0 : ts0,
      s: s === 0 ? 0 : s,
      u: u === 0 ? 0 : u,
      h: h === 0 ? 0 : h,
    },
    spanS: clampFinite(ownProp(raw, 'spanS'), 120, 90_000, 3200),
    ribbonHeightM: clampFinite(ownProp(raw, 'ribbonHeightM'), 80, 80_000, 1600),
    baseAltitudeM: clampFinite(ownProp(raw, 'baseAltitudeM'), 200, 120_000, 1400),
    intensity: clampFinite(ownProp(raw, 'intensity'), 0, 1.5, 0.7),
    palette,
    ...(rawPhase !== undefined ? { phaseOffset: clampFinite(rawPhase, 0, 1, 0) } : {}),
  };
}

export function sanitizeAuroraCurtainItems(raw: unknown): readonly AuroraCurtainRenderInput[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: AuroraCurtainRenderInput[] = [];
  for (let i = 0; i < raw.length && out.length < RIM_AURORA_MAX_BRIDGE_ITEMS; i++) {
    const clean = sanitizeAuroraCurtainItem(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

export function sanitizeAuroraActivity(raw: unknown): AuroraActivityInput {
  if (!isPlainRecord(raw)) {
    return { skyLight: 0.4, eclipseBoost: 0, activityLevel: 0 };
  }
  return {
    skyLight: clampFinite(ownProp(raw, 'skyLight'), 0, 1, 0.4),
    eclipseBoost: clampFinite(ownProp(raw, 'eclipseBoost'), 0, 1, 0),
    activityLevel: clampFinite(ownProp(raw, 'activityLevel'), 0, 1.5, 0),
  };
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachRimAuroraRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeBaseHooks: RenderWorkerHooks = isPlainRecord(baseHooks)
    ? (baseHooks as RenderWorkerHooks)
    : {};
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestReducedMotion = false;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly curtains: readonly AuroraCurtainRenderInput[];
    readonly activity: AuroraActivityInput;
    readonly active: boolean;
  } | null = null;
  let takers: RimAuroraPassTaker[] = [];

  const pushToTakers = (
    curtains: readonly AuroraCurtainRenderInput[],
    activity: AuroraActivityInput,
    active: boolean,
    reducedMotion: boolean,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setActivity?.(activity);
        taker.setActive?.(active);
        taker.setCurtains(curtains);
      } catch (err) {
        safeObsError(err, { kind: 'render.rim-aurora.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(
        latestBatch.curtains,
        latestBatch.activity,
        latestBatch.active,
        latestReducedMotion,
      );
    } else {
      pushToTakers(
        [],
        { skyLight: 0.4, eclipseBoost: 0, activityLevel: 0 },
        false,
        latestReducedMotion,
      );
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data;
    if (!isPlainRecord(data)) return;
    const type = ownProp(data, 'type');
    if (type === 'clear') {
      const rawKey = ownProp(data, 'ringKey');
      if (rawKey !== undefined && typeof rawKey !== 'string') return;
      if (typeof rawKey !== 'string' || latestBatch?.ringKey === rawKey) {
        latestBatch = null;
      }
      if (typeof rawKey !== 'string' || activeRingKey === null || rawKey === activeRingKey) {
        pushToTakers(
          [],
          { skyLight: 0.4, eclipseBoost: 0, activityLevel: 0 },
          false,
          latestReducedMotion,
        );
      }
      return;
    }
    if (type === 'setReducedMotion') {
      const rawReduced = ownProp(data, 'reducedMotion');
      if (typeof rawReduced === 'boolean') {
        latestReducedMotion = rawReduced;
        for (const taker of takers) {
          try {
            taker.setReducedMotion?.(latestReducedMotion);
          } catch {
            // Isolate failing taker updates.
          }
        }
      }
      return;
    }
    if (type === 'setAurora') {
      const cleanKey = sanitizeRingKey(ownProp(data, 'ringKey'));
      const rawCurtains = ownProp(data, 'curtains');
      if (!cleanKey || !Array.isArray(rawCurtains)) return;
      const cleanCurtains = sanitizeAuroraCurtainItems(rawCurtains);
      const cleanActivity = sanitizeAuroraActivity(ownProp(data, 'activity'));
      const cleanActive = ownProp(data, 'active') !== false;
      const rawReduced = ownProp(data, 'reducedMotion');
      if (typeof rawReduced === 'boolean') {
        latestReducedMotion = rawReduced;
      }
      latestBatch = {
        ringKey: cleanKey,
        curtains: cleanCurtains,
        activity: cleanActivity,
        active: cleanActive,
      };
      if (activeRingKey === null || cleanKey === activeRingKey) {
        pushToTakers(cleanCurtains, cleanActivity, cleanActive, latestReducedMotion);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
        activePort.close?.();
      } catch {
        // Ignore teardown errors.
      }
    }
    activePort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore closed/stubbed ports.
    }
  };

  if (scope && typeof scope.addEventListener === 'function') {
    scope.addEventListener('message', (ev: MessageEvent) => {
      if (isRimAuroraPortMessage(ev?.data)) {
        bindPort(ev.data.port);
      }
    });
  }

  const baseOnInit = safeBaseHooks.onInit;
  const baseOnRing = safeBaseHooks.onRing;
  const baseOnPasses = safeBaseHooks.onPasses;

  return {
    ...safeBaseHooks,
    ...(baseOnInit
      ? {
          onInit: (init) => {
            try {
              baseOnInit(init);
            } catch (err) {
              safeObsError(err, { kind: 'render.rim-aurora.base-init' });
            }
          },
        }
      : {}),
    onRing(spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      replayActive();
      try {
        baseOnRing?.(spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.rim-aurora.base-ring' });
      }
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesRimAurora) : [];
      replayActive();
      try {
        baseOnPasses?.(passes, spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.rim-aurora.base-passes' });
      }
    },
  };
}

export function createRimAuroraSender(port: MessagePort | null | undefined): RimAuroraSender {
  let closed = false;
  const post = (payload: RimAuroraPortPayload): void => {
    if (closed || !port) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    send(key, curtains, activity, opts) {
      const cleanKey = sanitizeRingKey(key);
      if (!cleanKey) return;
      const safeOpts = isPlainRecord(opts) ? opts : null;
      const rawActive = safeOpts ? ownProp(safeOpts, 'active') : undefined;
      const rawReduced = safeOpts ? ownProp(safeOpts, 'reducedMotion') : undefined;
      post({
        type: 'setAurora',
        ringKey: cleanKey,
        curtains: sanitizeAuroraCurtainItems(curtains),
        activity: sanitizeAuroraActivity(activity),
        active: typeof rawActive === 'boolean' ? rawActive : true,
        ...(typeof rawReduced === 'boolean' ? { reducedMotion: rawReduced } : {}),
      });
    },
    setReducedMotion(reduced) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reduced) });
    },
    clear(key) {
      const cleanKey = sanitizeRingKey(key);
      post({ type: 'clear', ...(cleanKey ? { ringKey: cleanKey } : {}) });
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        port?.close();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}

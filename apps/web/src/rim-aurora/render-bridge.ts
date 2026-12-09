// Main-thread <-> Render-worker MessagePort bridge for `?flags=rim-aurora` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRimAuroraRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const RIM_AURORA_MAX_BRIDGE_ITEMS = 16;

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

function safeRingKey(spec: RingSpec): RingKey | null {
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

export function sanitizeAuroraCurtainItem(raw: unknown): AuroraCurtainRenderInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Partial<AuroraCurtainRenderInput>;
  const p = item.pos;
  if (
    !p ||
    typeof p !== 'object' ||
    Array.isArray(p) ||
    typeof p.ts0 !== 'number' ||
    typeof p.s !== 'number' ||
    typeof p.u !== 'number' ||
    typeof p.h !== 'number' ||
    !Number.isFinite(p.ts0) ||
    !Number.isFinite(p.s) ||
    !Number.isFinite(p.u) ||
    !Number.isFinite(p.h)
  ) {
    return null;
  }
  const palette: AuroraPaletteId =
    typeof item.palette === 'string' && Object.hasOwn(VALID_PALETTES, item.palette)
      ? (item.palette as AuroraPaletteId)
      : 'emerald-teal';

  return {
    pos: {
      ts0: p.ts0 === 0 ? 0 : p.ts0,
      s: p.s === 0 ? 0 : p.s,
      u: p.u === 0 ? 0 : p.u,
      h: p.h === 0 ? 0 : p.h,
    },
    spanS: clampFinite(item.spanS, 120, 90_000, 3200),
    ribbonHeightM: clampFinite(item.ribbonHeightM, 80, 80_000, 1600),
    baseAltitudeM: clampFinite(item.baseAltitudeM, 200, 120_000, 1400),
    intensity: clampFinite(item.intensity, 0, 1.5, 0.7),
    palette,
    ...(item.phaseOffset !== undefined
      ? { phaseOffset: clampFinite(item.phaseOffset, 0, 1, 0) }
      : {}),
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
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { skyLight: 0.4, eclipseBoost: 0, activityLevel: 0 };
  }
  const r = raw as Partial<AuroraActivityInput>;
  return {
    skyLight: clampFinite(r.skyLight, 0, 1, 0.4),
    eclipseBoost: clampFinite(r.eclipseBoost, 0, 1, 0),
    activityLevel: clampFinite(r.activityLevel, 0, 1.5, 0),
  };
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachRimAuroraRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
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
        obs.error(err, { kind: 'render.rim-aurora.set' });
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
    const data = ev?.data as Partial<RimAuroraPortPayload> | null | undefined;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type === 'clear') {
      if (typeof data.ringKey !== 'string' || latestBatch?.ringKey === data.ringKey) {
        latestBatch = null;
      }
      if (
        typeof data.ringKey !== 'string' ||
        activeRingKey === null ||
        data.ringKey === activeRingKey
      ) {
        pushToTakers(
          [],
          { skyLight: 0.4, eclipseBoost: 0, activityLevel: 0 },
          false,
          latestReducedMotion,
        );
      }
      return;
    }
    if (data.type === 'setReducedMotion') {
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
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
    if (
      data.type === 'setAurora' &&
      typeof data.ringKey === 'string' &&
      data.ringKey.length > 0 &&
      Array.isArray(data.curtains)
    ) {
      const cleanCurtains = sanitizeAuroraCurtainItems(data.curtains);
      const cleanActivity = sanitizeAuroraActivity(data.activity);
      const cleanActive = data.active !== false;
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
      }
      latestBatch = {
        ringKey: data.ringKey,
        curtains: cleanCurtains,
        activity: cleanActivity,
        active: cleanActive,
      };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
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

  scope.addEventListener('message', (ev: MessageEvent) => {
    const msg = ev?.data as Partial<RimAuroraPortMessage> | null | undefined;
    if (
      msg &&
      typeof msg === 'object' &&
      !Array.isArray(msg) &&
      Object.hasOwn(msg, '__arcwardRimAuroraPort') &&
      msg.__arcwardRimAuroraPort === true &&
      msg.port &&
      typeof (msg.port as MessagePort).addEventListener === 'function'
    ) {
      bindPort(msg.port);
    }
  });

  const baseOnInit = baseHooks.onInit;
  const baseOnRing = baseHooks.onRing;
  const baseOnPasses = baseHooks.onPasses;

  return {
    ...baseHooks,
    ...(baseOnInit ? { onInit: (init) => baseOnInit(init) } : {}),
    onRing(spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      replayActive();
      baseOnRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesRimAurora) : [];
      replayActive();
      baseOnPasses?.(passes, spec);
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
      post({
        type: 'setAurora',
        ringKey: key,
        curtains,
        activity,
        active: opts?.active ?? true,
        ...(opts?.reducedMotion !== undefined ? { reducedMotion: opts.reducedMotion } : {}),
      });
    },
    setReducedMotion(reduced) {
      post({ type: 'setReducedMotion', reducedMotion: reduced });
    },
    clear(key) {
      post({ type: 'clear', ...(key ? { ringKey: key } : {}) });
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

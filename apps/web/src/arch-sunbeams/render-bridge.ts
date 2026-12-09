// Main-thread <-> Render-worker MessagePort bridge for `?flags=arch-sunbeams` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachArchSunbeamsRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const ARCH_SUNBEAMS_MAX_BRIDGE_ITEMS = 16;

export type SunbeamPaletteId = 'amber-gold' | 'zenith-crisp';

export interface SunbeamShaftRenderInput {
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly lengthM: number;
  readonly intensity: number;
  readonly palette: SunbeamPaletteId;
  readonly phaseOffset?: number;
}

export interface SunbeamLightingInput {
  readonly skyLight: number;
  readonly sunVisible: boolean;
  readonly sunDirLocal: readonly [number, number, number];
  readonly penumbraFactor: number;
}

const VALID_PALETTES: Readonly<Record<SunbeamPaletteId, true>> = {
  'amber-gold': true,
  'zenith-crisp': true,
};

export interface ArchSunbeamsPortMessage {
  readonly __arcwardArchSunbeamsPort: true;
  readonly port: MessagePort;
}

export type ArchSunbeamsPortPayload =
  | {
      readonly type: 'setSunbeams';
      readonly ringKey: RingKey;
      readonly shafts: readonly SunbeamShaftRenderInput[];
      readonly lighting: SunbeamLightingInput;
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

export interface ArchSunbeamsPassTaker extends RenderPass {
  setShafts(shafts: readonly SunbeamShaftRenderInput[]): void;
  setLighting?(lighting: SunbeamLightingInput): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface ArchSunbeamsSender {
  send(
    key: RingKey,
    shafts: readonly SunbeamShaftRenderInput[],
    lighting: SunbeamLightingInput,
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesArchSunbeams(pass: RenderPass): pass is ArchSunbeamsPassTaker {
  const candidate = pass as Partial<ArchSunbeamsPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'arch-sunbeams' && typeof candidate.setShafts === 'function'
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

export function sanitizeSunbeamShaftItem(raw: unknown): SunbeamShaftRenderInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Partial<SunbeamShaftRenderInput>;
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
  const palette: SunbeamPaletteId =
    typeof item.palette === 'string' && Object.hasOwn(VALID_PALETTES, item.palette)
      ? (item.palette as SunbeamPaletteId)
      : 'amber-gold';

  return {
    pos: {
      ts0: p.ts0 === 0 ? 0 : p.ts0,
      s: p.s === 0 ? 0 : p.s,
      u: p.u === 0 ? 0 : p.u,
      h: p.h === 0 ? 0 : p.h,
    },
    radiusM: clampFinite(item.radiusM, 6, 480, 42),
    lengthM: clampFinite(item.lengthM, 40, 6000, 900),
    intensity: clampFinite(item.intensity, 0, 1.5, 0.75),
    palette,
    ...(item.phaseOffset !== undefined
      ? { phaseOffset: clampFinite(item.phaseOffset, 0, 1, 0) }
      : {}),
  };
}

export function sanitizeSunbeamShaftItems(raw: unknown): readonly SunbeamShaftRenderInput[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: SunbeamShaftRenderInput[] = [];
  for (let i = 0; i < raw.length && out.length < ARCH_SUNBEAMS_MAX_BRIDGE_ITEMS; i++) {
    const clean = sanitizeSunbeamShaftItem(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

export function sanitizeSunbeamLighting(raw: unknown): SunbeamLightingInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      skyLight: 0.5,
      sunVisible: true,
      sunDirLocal: [0.2, 0.08, 0.96],
      penumbraFactor: 0.5,
    };
  }
  const r = raw as Partial<SunbeamLightingInput>;
  const rawDir = r.sunDirLocal;
  const sunDirLocal: readonly [number, number, number] =
    Array.isArray(rawDir) && rawDir.length >= 3
      ? [
          clampFinite(rawDir[0], -1, 1, 0.2),
          clampFinite(rawDir[1], -1, 1, 0.08),
          clampFinite(rawDir[2], 0.12, 1, 0.96),
        ]
      : [0.2, 0.08, 0.96];
  return {
    skyLight: clampFinite(r.skyLight, 0, 1, 0.5),
    sunVisible: typeof r.sunVisible === 'boolean' ? r.sunVisible : true,
    sunDirLocal,
    penumbraFactor: clampFinite(r.penumbraFactor, 0, 1.5, 0.5),
  };
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachArchSunbeamsRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestReducedMotion = false;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly shafts: readonly SunbeamShaftRenderInput[];
    readonly lighting: SunbeamLightingInput;
    readonly active: boolean;
  } | null = null;
  let takers: ArchSunbeamsPassTaker[] = [];

  const pushToTakers = (
    shafts: readonly SunbeamShaftRenderInput[],
    lighting: SunbeamLightingInput,
    active: boolean,
    reducedMotion: boolean,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setLighting?.(lighting);
        taker.setActive?.(active);
        taker.setShafts(shafts);
      } catch (err) {
        obs.error(err, { kind: 'render.arch-sunbeams.set' });
      }
    }
  };

  const defaultLighting: SunbeamLightingInput = {
    skyLight: 0.5,
    sunVisible: true,
    sunDirLocal: [0.2, 0.08, 0.96],
    penumbraFactor: 0,
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(
        latestBatch.shafts,
        latestBatch.lighting,
        latestBatch.active,
        latestReducedMotion,
      );
    } else {
      pushToTakers([], defaultLighting, false, latestReducedMotion);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<ArchSunbeamsPortPayload> | null | undefined;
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
        pushToTakers([], defaultLighting, false, latestReducedMotion);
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
      data.type === 'setSunbeams' &&
      typeof data.ringKey === 'string' &&
      data.ringKey.length > 0 &&
      Array.isArray(data.shafts)
    ) {
      if (activeRingKey !== null && data.ringKey !== activeRingKey) return;
      const cleanShafts = sanitizeSunbeamShaftItems(data.shafts);
      const cleanLighting = sanitizeSunbeamLighting(data.lighting);
      const cleanActive = data.active !== false;
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
      }
      latestBatch = {
        ringKey: data.ringKey,
        shafts: cleanShafts,
        lighting: cleanLighting,
        active: cleanActive,
      };
      pushToTakers(cleanShafts, cleanLighting, cleanActive, latestReducedMotion);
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
    const msg = ev?.data as Partial<ArchSunbeamsPortMessage> | null | undefined;
    if (
      msg &&
      typeof msg === 'object' &&
      !Array.isArray(msg) &&
      Object.hasOwn(msg, '__arcwardArchSunbeamsPort') &&
      msg.__arcwardArchSunbeamsPort === true &&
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
      takers = Array.isArray(passes) ? passes.filter(takesArchSunbeams) : [];
      replayActive();
      baseOnPasses?.(passes, spec);
    },
  };
}

export function createArchSunbeamsSender(port: MessagePort | null | undefined): ArchSunbeamsSender {
  let closed = false;
  const post = (payload: ArchSunbeamsPortPayload): void => {
    if (closed || !port) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    send(key, shafts, lighting, opts) {
      post({
        type: 'setSunbeams',
        ringKey: key,
        shafts,
        lighting,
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

// Main-thread <-> Render-worker MessagePort bridge for `?flags=arch-sunbeams` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachArchSunbeamsRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const ARCH_SUNBEAMS_MAX_BRIDGE_ITEMS = 16;
export const MAX_ARCH_SUNBEAMS_RING_KEY_CHARS = 256;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownProp(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function sanitizeRingKey(value: unknown): RingKey | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > MAX_ARCH_SUNBEAMS_RING_KEY_CHARS) return null;
  return value;
}

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Never let telemetry throw inside render-worker hooks.
  }
}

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

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

export function isArchSunbeamsPortMessage(raw: unknown): raw is ArchSunbeamsPortMessage {
  if (!isPlainRecord(raw)) return false;
  if (ownProp(raw, '__arcwardArchSunbeamsPort') !== true) return false;
  const port = ownProp(raw, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    !Array.isArray(port) &&
    typeof (port as MessagePort).addEventListener === 'function'
  );
}

export function sanitizeSunbeamShaftItem(raw: unknown): SunbeamShaftRenderInput | null {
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
  const palette: SunbeamPaletteId =
    typeof rawPalette === 'string' && Object.hasOwn(VALID_PALETTES, rawPalette)
      ? (rawPalette as SunbeamPaletteId)
      : 'amber-gold';
  const rawPhaseOffset = ownProp(raw, 'phaseOffset');

  return {
    pos: {
      ts0: ts0 === 0 ? 0 : ts0,
      s: s === 0 ? 0 : s,
      u: u === 0 ? 0 : u,
      h: h === 0 ? 0 : h,
    },
    radiusM: clampFinite(ownProp(raw, 'radiusM'), 6, 480, 42),
    lengthM: clampFinite(ownProp(raw, 'lengthM'), 40, 6000, 900),
    intensity: clampFinite(ownProp(raw, 'intensity'), 0, 1.5, 0.75),
    palette,
    ...(rawPhaseOffset !== undefined ? { phaseOffset: clampFinite(rawPhaseOffset, 0, 1, 0) } : {}),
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
  if (!isPlainRecord(raw)) {
    return {
      skyLight: 0.5,
      sunVisible: true,
      sunDirLocal: [0.2, 0.08, 0.96],
      penumbraFactor: 0.5,
    };
  }
  const rawDir = ownProp(raw, 'sunDirLocal');
  const sunDirLocal: readonly [number, number, number] =
    Array.isArray(rawDir) && rawDir.length >= 3
      ? [
          clampFinite(rawDir[0], -1, 1, 0.2),
          clampFinite(rawDir[1], -1, 1, 0.08),
          clampFinite(rawDir[2], 0.12, 1, 0.96),
        ]
      : [0.2, 0.08, 0.96];
  const rawSunVisible = ownProp(raw, 'sunVisible');
  return {
    skyLight: clampFinite(ownProp(raw, 'skyLight'), 0, 1, 0.5),
    sunVisible: typeof rawSunVisible === 'boolean' ? rawSunVisible : true,
    sunDirLocal,
    penumbraFactor: clampFinite(ownProp(raw, 'penumbraFactor'), 0, 1.5, 0.5),
  };
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachArchSunbeamsRenderBridge(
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
        safeObsError(err, { kind: 'render.arch-sunbeams.set' });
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
        pushToTakers([], defaultLighting, false, latestReducedMotion);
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
    if (type === 'setSunbeams') {
      const cleanKey = sanitizeRingKey(ownProp(data, 'ringKey'));
      const rawShafts = ownProp(data, 'shafts');
      if (!cleanKey || !Array.isArray(rawShafts)) return;
      if (activeRingKey !== null && cleanKey !== activeRingKey) return;
      const cleanShafts = sanitizeSunbeamShaftItems(rawShafts);
      const cleanLighting = sanitizeSunbeamLighting(ownProp(data, 'lighting'));
      const cleanActive = ownProp(data, 'active') !== false;
      const rawReduced = ownProp(data, 'reducedMotion');
      if (typeof rawReduced === 'boolean') {
        latestReducedMotion = rawReduced;
      }
      latestBatch = {
        ringKey: cleanKey,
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

  if (scope && typeof scope.addEventListener === 'function') {
    scope.addEventListener('message', (ev: MessageEvent) => {
      if (isArchSunbeamsPortMessage(ev?.data)) {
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
              safeObsError(err, { kind: 'render.arch-sunbeams.base-init' });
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
        safeObsError(err, { kind: 'render.arch-sunbeams.base-ring' });
      }
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesArchSunbeams) : [];
      replayActive();
      try {
        baseOnPasses?.(passes, spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.arch-sunbeams.base-passes' });
      }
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
      const cleanKey = sanitizeRingKey(key);
      if (!cleanKey) return;
      const safeOpts = isPlainRecord(opts) ? opts : null;
      const rawActive = safeOpts ? ownProp(safeOpts, 'active') : undefined;
      const rawReduced = safeOpts ? ownProp(safeOpts, 'reducedMotion') : undefined;
      post({
        type: 'setSunbeams',
        ringKey: cleanKey,
        shafts: sanitizeSunbeamShaftItems(shafts),
        lighting: sanitizeSunbeamLighting(lighting),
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

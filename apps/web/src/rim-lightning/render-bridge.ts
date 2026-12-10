// Main-thread <-> Render-worker MessagePort bridge for `?flags=rim-lightning` (Refs #2331).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRimLightningRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const RIM_LIGHTNING_MAX_BRIDGE_ITEMS = 16;
export const MAX_RIM_LIGHTNING_RING_KEY_CHARS = 256;
export const RIM_LIGHTNING_WCAG_MAX_HZ = 0.22;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownProp(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function sanitizeRingKey(value: unknown): RingKey | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > MAX_RIM_LIGHTNING_RING_KEY_CHARS) return null;
  return value;
}

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Never let telemetry failures disrupt worker hooks.
  }
}

export type RimLightningPaletteId = 'ice-violet' | 'cobalt-cyan' | 'amber-anvil';

export interface RimLightningCellRenderInput {
  readonly pos: RingPos;
  readonly spanS: number;
  readonly sheetHeightM: number;
  readonly baseAltitudeM: number;
  readonly intensity: number;
  readonly palette: RimLightningPaletteId;
  readonly phaseOffset?: number;
}

export interface RimLightningActivityInput {
  readonly skyLight: number;
  readonly stormIntensity: number;
  readonly eclipseBoost: number;
  readonly pulseHz?: number;
}

const VALID_PALETTES: Readonly<Record<RimLightningPaletteId, true>> = {
  'ice-violet': true,
  'cobalt-cyan': true,
  'amber-anvil': true,
};

export interface RimLightningPortMessage {
  readonly __arcwardRimLightningPort: true;
  readonly port: MessagePort;
}

export type RimLightningPortPayload =
  | {
      readonly type: 'setLightning';
      readonly ringKey: RingKey;
      readonly cells: readonly RimLightningCellRenderInput[];
      readonly activity: RimLightningActivityInput;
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

export interface RimLightningPassTaker extends RenderPass {
  setCells(cells: readonly RimLightningCellRenderInput[]): void;
  setActivity?(activity: RimLightningActivityInput): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface RimLightningSender {
  send(
    key: RingKey,
    cells: readonly RimLightningCellRenderInput[],
    activity: RimLightningActivityInput,
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesRimLightning(pass: RenderPass): pass is RimLightningPassTaker {
  const candidate = pass as Partial<RimLightningPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'rim-lightning' && typeof candidate.setCells === 'function'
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

export function isRimLightningPortMessage(raw: unknown): raw is RimLightningPortMessage {
  if (!isPlainRecord(raw)) return false;
  if (ownProp(raw, '__arcwardRimLightningPort') !== true) return false;
  const port = ownProp(raw, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    !Array.isArray(port) &&
    typeof (port as MessagePort).addEventListener === 'function'
  );
}

export function sanitizeRimLightningCellItem(raw: unknown): RimLightningCellRenderInput | null {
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
  const palette: RimLightningPaletteId =
    typeof rawPalette === 'string' && Object.hasOwn(VALID_PALETTES, rawPalette)
      ? (rawPalette as RimLightningPaletteId)
      : 'ice-violet';
  const rawPhase = ownProp(raw, 'phaseOffset');

  return {
    pos: {
      ts0: ts0 === 0 ? 0 : ts0,
      s: s === 0 ? 0 : s,
      u: u === 0 ? 0 : u,
      h: h === 0 ? 0 : h,
    },
    spanS: clampFinite(ownProp(raw, 'spanS'), 120, 90_000, 3200),
    sheetHeightM: clampFinite(ownProp(raw, 'sheetHeightM'), 80, 80_000, 1800),
    baseAltitudeM: clampFinite(ownProp(raw, 'baseAltitudeM'), 120, 120_000, 1100),
    intensity: clampFinite(ownProp(raw, 'intensity'), 0, 1.5, 0.7),
    palette,
    ...(rawPhase !== undefined ? { phaseOffset: clampFinite(rawPhase, 0, 1, 0) } : {}),
  };
}

export function sanitizeRimLightningCellItems(
  raw: unknown,
): readonly RimLightningCellRenderInput[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: RimLightningCellRenderInput[] = [];
  for (let i = 0; i < raw.length && out.length < RIM_LIGHTNING_MAX_BRIDGE_ITEMS; i++) {
    const clean = sanitizeRimLightningCellItem(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

export function sanitizeRimLightningActivity(raw: unknown): RimLightningActivityInput {
  if (!isPlainRecord(raw)) {
    return {
      skyLight: 0.4,
      stormIntensity: 0,
      eclipseBoost: 0,
      pulseHz: RIM_LIGHTNING_WCAG_MAX_HZ,
    };
  }
  const rawPulse = ownProp(raw, 'pulseHz');
  return {
    skyLight: clampFinite(ownProp(raw, 'skyLight'), 0, 1, 0.4),
    stormIntensity: clampFinite(ownProp(raw, 'stormIntensity'), 0, 1.5, 0),
    eclipseBoost: clampFinite(ownProp(raw, 'eclipseBoost'), 0, 1, 0),
    pulseHz:
      rawPulse !== undefined
        ? clampFinite(rawPulse, 0, RIM_LIGHTNING_WCAG_MAX_HZ, RIM_LIGHTNING_WCAG_MAX_HZ)
        : RIM_LIGHTNING_WCAG_MAX_HZ,
  };
}

const DEFAULT_ACTIVITY: RimLightningActivityInput = {
  skyLight: 0.4,
  stormIntensity: 0,
  eclipseBoost: 0,
  pulseHz: RIM_LIGHTNING_WCAG_MAX_HZ,
};

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachRimLightningRenderBridge(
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
    readonly cells: readonly RimLightningCellRenderInput[];
    readonly activity: RimLightningActivityInput;
    readonly active: boolean;
  } | null = null;
  let takers: RimLightningPassTaker[] = [];

  const pushToTakers = (
    cells: readonly RimLightningCellRenderInput[],
    activity: RimLightningActivityInput,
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
        taker.setCells(cells);
      } catch (err) {
        safeObsError(err, { kind: 'render.rim-lightning.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(
        latestBatch.cells,
        latestBatch.activity,
        latestBatch.active,
        latestReducedMotion,
      );
    } else {
      pushToTakers([], DEFAULT_ACTIVITY, false, latestReducedMotion);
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
        pushToTakers([], DEFAULT_ACTIVITY, false, latestReducedMotion);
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
    if (type === 'setLightning') {
      const cleanKey = sanitizeRingKey(ownProp(data, 'ringKey'));
      const rawCells = ownProp(data, 'cells');
      if (!cleanKey || !Array.isArray(rawCells)) return;
      const cleanCells = sanitizeRimLightningCellItems(rawCells);
      const cleanActivity = sanitizeRimLightningActivity(ownProp(data, 'activity'));
      const cleanActive = ownProp(data, 'active') !== false;
      const rawReduced = ownProp(data, 'reducedMotion');
      if (typeof rawReduced === 'boolean') {
        latestReducedMotion = rawReduced;
      }
      latestBatch = {
        ringKey: cleanKey,
        cells: cleanCells,
        activity: cleanActivity,
        active: cleanActive,
      };
      if (activeRingKey === null || cleanKey === activeRingKey) {
        pushToTakers(cleanCells, cleanActivity, cleanActive, latestReducedMotion);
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
      if (isRimLightningPortMessage(ev?.data)) {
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
              safeObsError(err, { kind: 'render.rim-lightning.base-init' });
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
        safeObsError(err, { kind: 'render.rim-lightning.base-ring' });
      }
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesRimLightning) : [];
      replayActive();
      try {
        baseOnPasses?.(passes, spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.rim-lightning.base-passes' });
      }
    },
  };
}

export function createRimLightningSender(port: MessagePort | null | undefined): RimLightningSender {
  let closed = false;
  const post = (payload: RimLightningPortPayload): void => {
    if (closed || !port) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    send(key, cells, activity, opts) {
      const cleanKey = sanitizeRingKey(key);
      if (!cleanKey) return;
      const safeOpts = isPlainRecord(opts) ? opts : null;
      const rawActive = safeOpts ? ownProp(safeOpts, 'active') : undefined;
      const rawReduced = safeOpts ? ownProp(safeOpts, 'reducedMotion') : undefined;
      post({
        type: 'setLightning',
        ringKey: cleanKey,
        cells: sanitizeRimLightningCellItems(cells),
        activity: sanitizeRimLightningActivity(activity),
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

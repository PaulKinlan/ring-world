// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=echo-stones` (#193 / #1720):
// Transfers a dedicated MessagePort into `apps/web/src/workers/render.ts` (auto-discovered via
// `apps/web/src/workers/render-bridges.ts`) so the main-thread relay pushes active Echo-Stone
// positions, playback pulse activation, weathering patina, and reduced-motion preference straight
// into `EchoStonesPass` without changing `@arcward/core`'s MainToRender union. Replays on
// WebGPU recovery (`onPasses`) and isolates state across ring switches (`onRing`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const ECHO_STONES_FLAG = 'echo-stones';
export const ECHO_STONE_PULSE_EVENT = 'arcward:echo-stone-pulse';
export const MAX_VISIBLE_ECHO_STONES = 48;
export const MAX_ECHO_STONES_RING_KEY_CHARS = 256;

export interface EchoStonePulseDetail {
  readonly stoneId?: string;
  readonly seed?: number;
  readonly active: boolean;
  readonly intensity?: number;
}

/** Deterministic non-zero uint32 hash matching stone render items across main thread and render bridge. */
export function hashEchoStoneId(id: string): number {
  let h = 0x811c_9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x0100_0193);
  }
  return h >>> 0 || 1;
}

/** Dispatches a public 3D Echo-Stone monolith pulse event cleanly (no-op if Echo-Stones bridge is inactive). */
export function dispatchEchoStonePulse(
  target: Pick<EventTarget, 'dispatchEvent'> | null | undefined,
  detail: EchoStonePulseDetail,
): void {
  if (!target || typeof target.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
    return;
  }
  try {
    target.dispatchEvent(new CustomEvent<EchoStonePulseDetail>(ECHO_STONE_PULSE_EVENT, { detail }));
  } catch {
    // Isolate detached or stub EventTarget errors from callers.
  }
}

export const ECHO_TIMBRES = ['crystal', 'brass', 'basalt', 'reed'] as const;
export type EchoTimbre = (typeof ECHO_TIMBRES)[number];

export const ECHO_CADENCES = [
  'beacon',
  'welcome',
  'warning',
  'wonder',
  'farewell',
  'mystery',
] as const;
export type EchoCadence = (typeof ECHO_CADENCES)[number];

const TIMBRE_SET: ReadonlySet<string> = new Set(ECHO_TIMBRES);
const CADENCE_SET: ReadonlySet<string> = new Set(ECHO_CADENCES);

/** Visual payload matching `EchoStoneRenderItem` in `packages/render/src/echo-stones/types.ts`. */
export interface EchoStoneRenderItem {
  readonly pos: RingPos;
  readonly normal?: readonly [number, number, number];
  readonly timbre: EchoTimbre;
  readonly cadence: EchoCadence;
  readonly patina?: number;
  readonly activation?: number;
  readonly scale?: number;
  readonly seed?: number;
}

export interface EchoStonesPortMessage {
  readonly __arcwardEchoStonesPort: true;
  readonly port: MessagePort;
}

export type EchoStonesPortPayload =
  | {
      readonly type: 'setStones';
      readonly ringKey: RingKey;
      readonly items: readonly EchoStoneRenderItem[];
    }
  | {
      readonly type: 'pulseStone';
      readonly ringKey: RingKey;
      readonly seed: number;
      readonly active: boolean;
      readonly intensity?: number;
    }
  | {
      readonly type: 'setReducedMotion';
      readonly reduced: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

/** Pass interface matching `packages/render/src/echo-stones/pass.ts` (`EchoStonesPass`). */
export interface EchoStonesPassTaker {
  setEchoStones(items: readonly EchoStoneRenderItem[] | null): void;
  setReducedMotion?(reduced: boolean): void;
  setDrawDistance?(distM: number): void;
}

export interface EchoStonesSender {
  sendStones(rk: RingKey, items: readonly EchoStoneRenderItem[]): void;
  pulseStone(rk: RingKey, stoneOrSeed: number | string, active: boolean, intensity?: number): void;
  setReducedMotion(reduced: boolean): void;
  clear(rk?: RingKey): void;
  close(): void;
}

function own<T extends object>(obj: T, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function normalizeRingKey(raw: unknown): RingKey | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_ECHO_STONES_RING_KEY_CHARS) return null;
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

const takesEchoStones = (pass: RenderPass): pass is RenderPass & EchoStonesPassTaker =>
  !!pass &&
  typeof pass === 'object' &&
  typeof (pass as Partial<EchoStonesPassTaker>).setEchoStones === 'function';

function clamp01(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  const clamped = Math.max(0, Math.min(1, value));
  return clamped === 0 ? 0 : clamped;
}

function clampScale(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 1;
  return Math.max(0.5, Math.min(2, value));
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

function sanitizeNormal(raw: unknown): readonly [number, number, number] | undefined {
  if (!Array.isArray(raw) || raw.length !== 3) return undefined;
  const [x, y, z] = raw;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return undefined;
  }
  const len = Math.hypot(x, y, z);
  if (!(len > 1e-6)) return undefined;
  const nx = x / len;
  const ny = y / len;
  const nz = z / len;
  return [nx === 0 ? 0 : nx, ny === 0 ? 0 : ny, nz === 0 ? 0 : nz];
}

/** Validates and normalizes Echo-Stone render items crossing the MessagePort boundary. */
export function sanitizeEchoStoneRenderItems(
  raw: unknown,
  maxItems = MAX_VISIBLE_ECHO_STONES,
): EchoStoneRenderItem[] {
  if (!Array.isArray(raw) || !Number.isFinite(maxItems) || maxItems <= 0) return [];
  const cap = Math.min(Math.floor(maxItems), MAX_VISIBLE_ECHO_STONES);
  const out: EchoStoneRenderItem[] = [];
  for (let i = 0; i < raw.length && out.length < cap; i++) {
    const entry = raw[i];
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const pos = sanitizeRingPos(own(entry, 'pos'));
    if (!pos) continue;
    const rawTimbre = own(entry, 'timbre');
    const rawCadence = own(entry, 'cadence');
    const timbre: EchoTimbre =
      typeof rawTimbre === 'string' && TIMBRE_SET.has(rawTimbre)
        ? (rawTimbre as EchoTimbre)
        : 'crystal';
    const cadence: EchoCadence =
      typeof rawCadence === 'string' && CADENCE_SET.has(rawCadence)
        ? (rawCadence as EchoCadence)
        : 'beacon';
    const rawPatina = own(entry, 'patina');
    const rawActivation = own(entry, 'activation');
    const rawScale = own(entry, 'scale');
    const rawSeed = own(entry, 'seed');
    const patina = clamp01(typeof rawPatina === 'number' ? rawPatina : undefined, 0);
    const activation = clamp01(typeof rawActivation === 'number' ? rawActivation : undefined, 0.25);
    const scale = clampScale(typeof rawScale === 'number' ? rawScale : undefined);
    const normal = sanitizeNormal(own(entry, 'normal'));
    const seed =
      typeof rawSeed === 'number' && Number.isFinite(rawSeed)
        ? rawSeed === 0
          ? 0
          : rawSeed
        : undefined;

    out.push({
      pos,
      timbre,
      cadence,
      patina,
      activation,
      scale,
      ...(normal ? { normal } : {}),
      ...(seed !== undefined ? { seed } : {}),
    });
  }
  return out;
}

/** Type guard for the private pre/post-init Echo-Stones MessagePort handoff message. */
export function isEchoStonesPortMessage(value: unknown): value is EchoStonesPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (own(value, '__arcwardEchoStonesPort') !== true) return false;
  const port = own(value, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    !Array.isArray(port) &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

function normalizePulseSeed(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const u = Math.trunc(raw) >>> 0;
    return u === 0 ? 1 : u;
  }
  if (typeof raw === 'string' && raw.length > 0 && raw.length <= 64) {
    return hashEchoStoneId(raw);
  }
  return 0;
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createEchoStonesSender(port: MessagePort | null | undefined): EchoStonesSender {
  let closed = false;
  const post = (payload: EchoStonesPortPayload): void => {
    if (closed || !port || typeof port.postMessage !== 'function') return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };

  return {
    sendStones(rk: RingKey, items: readonly EchoStoneRenderItem[]): void {
      const cleanKey = normalizeRingKey(rk);
      if (!cleanKey) return;
      post({
        type: 'setStones',
        ringKey: cleanKey,
        items: sanitizeEchoStoneRenderItems(items),
      });
    },
    pulseStone(
      rk: RingKey,
      stoneOrSeed: number | string,
      active: boolean,
      intensity?: number,
    ): void {
      const cleanKey = normalizeRingKey(rk);
      const cleanSeed = normalizePulseSeed(stoneOrSeed);
      if (!cleanKey || cleanSeed === 0) return;
      const isActive = Boolean(active);
      const cleanIntensity = clamp01(intensity, isActive ? 1 : 0);
      post({
        type: 'pulseStone',
        ringKey: cleanKey,
        seed: cleanSeed,
        active: isActive && cleanIntensity > 0,
        intensity: cleanIntensity,
      });
    },
    setReducedMotion(reduced: boolean): void {
      post({ type: 'setReducedMotion', reduced: Boolean(reduced) });
    },
    clear(rk?: RingKey): void {
      const cleanKey = rk === undefined ? null : normalizeRingKey(rk);
      post(cleanKey ? { type: 'clear', ringKey: cleanKey } : { type: 'clear' });
    },
    close(): void {
      if (closed) return;
      closed = true;
      try {
        port?.close?.();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}

/**
 * Composes a `?flags=echo-stones` `MessagePort` receiver onto `baseHooks` inside the render worker.
 * Inert with zero overhead when `?flags=echo-stones` is off (no port arrives, no pass accepts
 * `setEchoStones`).
 */
export function attachEchoStonesRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeBase: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let reducedMotion = false;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly items: readonly EchoStoneRenderItem[];
  } | null = null;
  let pulseRingKey: RingKey | null = null;
  const activePulses = new Map<number, number>();
  let takers: EchoStonesPassTaker[] = [];

  const applyPulsesToItems = (
    rk: RingKey,
    items: readonly EchoStoneRenderItem[],
  ): readonly EchoStoneRenderItem[] => {
    if (activePulses.size === 0 || pulseRingKey !== rk || items.length === 0) {
      return items;
    }
    let out: EchoStoneRenderItem[] | null = null;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || item.seed === undefined) continue;
      const pulse = activePulses.get(item.seed);
      if (pulse === undefined) continue;
      if (!out) out = items.slice();
      out[i] = {
        ...item,
        activation: Math.max(item.activation ?? 0.25, pulse),
        scale: Math.max(item.scale ?? 1, 1 + 0.1 * pulse),
      };
    }
    return out ?? items;
  };

  const pushStonesToTakers = (items: readonly EchoStoneRenderItem[]): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setEchoStones(items);
      } catch (err) {
        try {
          obs.error(err, { kind: 'render.echo-stones.setEchoStones' });
        } catch {
          // Isolate telemetry failures inside bridge callbacks.
        }
      }
    }
  };

  const pushReducedMotionToTakers = (reduced: boolean): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker || typeof taker.setReducedMotion !== 'function') continue;
      try {
        taker.setReducedMotion(reduced);
      } catch (err) {
        try {
          obs.error(err, { kind: 'render.echo-stones.setReducedMotion' });
        } catch {
          // Isolate telemetry failures inside bridge callbacks.
        }
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    pushReducedMotionToTakers(reducedMotion);
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushStonesToTakers(applyPulsesToItems(latestBatch.ringKey, latestBatch.items));
    } else {
      pushStonesToTakers([]);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const msgType = own(data, 'type');
    if (msgType === 'clear') {
      const rawKey = own(data, 'ringKey');
      if (rawKey !== undefined) {
        const cleanKey = normalizeRingKey(rawKey);
        if (!cleanKey) return;
        if (latestBatch?.ringKey === cleanKey) {
          latestBatch = null;
        }
        if (pulseRingKey === cleanKey) {
          activePulses.clear();
          pulseRingKey = null;
        }
        if (activeRingKey === null || cleanKey === activeRingKey) {
          pushStonesToTakers([]);
        }
        return;
      }
      latestBatch = null;
      activePulses.clear();
      pulseRingKey = null;
      pushStonesToTakers([]);
      return;
    }
    if (msgType === 'setReducedMotion') {
      const rm = own(data, 'reduced');
      if (typeof rm === 'boolean') {
        reducedMotion = rm;
        pushReducedMotionToTakers(reducedMotion);
      }
      return;
    }
    if (msgType === 'pulseStone') {
      const cleanKey = normalizeRingKey(own(data, 'ringKey'));
      if (!cleanKey) return;
      const seed = normalizePulseSeed(own(data, 'seed'));
      if (seed === 0) return;
      const isActive = own(data, 'active') === true;
      const rawIntensity = own(data, 'intensity');
      const intensity = clamp01(
        typeof rawIntensity === 'number' ? rawIntensity : undefined,
        isActive ? 1 : 0,
      );
      if (pulseRingKey !== cleanKey) {
        activePulses.clear();
        pulseRingKey = cleanKey;
      }
      if (isActive && intensity > 0) {
        if (!activePulses.has(seed) && activePulses.size >= MAX_VISIBLE_ECHO_STONES) {
          const oldest = activePulses.keys().next().value;
          if (oldest !== undefined) activePulses.delete(oldest);
        }
        activePulses.set(seed, intensity);
      } else {
        activePulses.delete(seed);
      }
      if (
        takers.length > 0 &&
        latestBatch !== null &&
        latestBatch.ringKey === cleanKey &&
        (activeRingKey === null || cleanKey === activeRingKey)
      ) {
        pushStonesToTakers(applyPulsesToItems(latestBatch.ringKey, latestBatch.items));
      }
      return;
    }
    if (msgType === 'setStones') {
      const cleanKey = normalizeRingKey(own(data, 'ringKey'));
      if (!cleanKey) return;
      const sanitized = sanitizeEchoStoneRenderItems(own(data, 'items'));
      latestBatch = { ringKey: cleanKey, items: sanitized };
      if (activeRingKey === null || cleanKey === activeRingKey) {
        pushStonesToTakers(applyPulsesToItems(cleanKey, sanitized));
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore teardown errors on prior port.
      }
      try {
        activePort.close?.();
      } catch {
        // Ignore close errors on already-closed ports.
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

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (!isEchoStonesPortMessage(ev?.data)) return;
      bindPort(ev.data.port);
    });
  } catch {
    // Ignore malformed or read-only worker scopes.
  }

  return {
    onInit(init) {
      try {
        safeBase.onInit?.(init);
      } catch {
        // Isolate downstream hook errors.
      }
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        activePulses.clear();
        pulseRingKey = null;
        replayActive();
      }
      try {
        safeBase.onRing?.(spec);
      } catch {
        // Isolate downstream hook errors.
      }
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      takers = Array.isArray(passes) ? passes.filter(takesEchoStones) : [];
      replayActive();
      try {
        safeBase.onPasses?.(passes, ring);
      } catch {
        // Isolate downstream hook errors.
      }
    },
  };
}

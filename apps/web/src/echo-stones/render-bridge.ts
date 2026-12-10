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
export const MAX_VISIBLE_ECHO_STONES = 48;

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
  setReducedMotion(reduced: boolean): void;
  clear(rk?: RingKey): void;
  close(): void;
}

const takesEchoStones = (pass: RenderPass): pass is RenderPass & EchoStonesPassTaker =>
  typeof (pass as Partial<EchoStonesPassTaker>).setEchoStones === 'function';

function clamp01(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function clampScale(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 1;
  return Math.max(0.5, Math.min(2, value));
}

function sanitizeRingPos(raw: unknown): RingPos | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  if (
    !Object.hasOwn(raw, 'ts0') ||
    !Object.hasOwn(raw, 's') ||
    !Object.hasOwn(raw, 'u') ||
    !Object.hasOwn(raw, 'h')
  ) {
    return null;
  }
  const r = raw as Partial<RingPos>;
  if (
    typeof r.ts0 !== 'number' ||
    !Number.isFinite(r.ts0) ||
    typeof r.s !== 'number' ||
    !Number.isFinite(r.s) ||
    typeof r.u !== 'number' ||
    !Number.isFinite(r.u) ||
    typeof r.h !== 'number' ||
    !Number.isFinite(r.h)
  ) {
    return null;
  }
  return { ts0: r.ts0, s: r.s, u: r.u, h: r.h };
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
  return [x / len, y / len, z / len];
}

/** Validates and normalizes Echo-Stone render items crossing the MessagePort boundary. */
export function sanitizeEchoStoneRenderItems(
  raw: unknown,
  maxItems = MAX_VISIBLE_ECHO_STONES,
): EchoStoneRenderItem[] {
  if (!Array.isArray(raw) || maxItems <= 0) return [];
  const cap = Math.floor(maxItems);
  const out: EchoStoneRenderItem[] = [];
  for (let i = 0; i < raw.length && out.length < cap; i++) {
    const entry = raw[i];
    if (typeof entry !== 'object' || entry === null) continue;
    const rec = entry as Record<string, unknown>;
    const pos = sanitizeRingPos(rec.pos);
    if (!pos) continue;
    const rawTimbre = rec.timbre;
    const rawCadence = rec.cadence;
    const timbre: EchoTimbre =
      typeof rawTimbre === 'string' && TIMBRE_SET.has(rawTimbre)
        ? (rawTimbre as EchoTimbre)
        : 'crystal';
    const cadence: EchoCadence =
      typeof rawCadence === 'string' && CADENCE_SET.has(rawCadence)
        ? (rawCadence as EchoCadence)
        : 'beacon';
    const patina = clamp01(typeof rec.patina === 'number' ? rec.patina : undefined, 0);
    const activation = clamp01(
      typeof rec.activation === 'number' ? rec.activation : undefined,
      0.25,
    );
    const scale = clampScale(typeof rec.scale === 'number' ? rec.scale : undefined);
    const normal = sanitizeNormal(rec.normal);
    const seed = typeof rec.seed === 'number' && Number.isFinite(rec.seed) ? rec.seed : undefined;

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
  if (!Object.hasOwn(value, '__arcwardEchoStonesPort') || !Object.hasOwn(value, 'port')) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardEchoStonesPort !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createEchoStonesSender(port: MessagePort): EchoStonesSender {
  let closed = false;
  const post = (payload: EchoStonesPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };

  return {
    sendStones(rk: RingKey, items: readonly EchoStoneRenderItem[]): void {
      post({
        type: 'setStones',
        ringKey: rk,
        items: sanitizeEchoStoneRenderItems(items),
      });
    },
    setReducedMotion(reduced: boolean): void {
      post({ type: 'setReducedMotion', reduced: Boolean(reduced) });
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
 * Composes a `?flags=echo-stones` `MessagePort` receiver onto `baseHooks` inside the render worker.
 * Inert with zero overhead when `?flags=echo-stones` is off (no port arrives, no pass accepts
 * `setEchoStones`).
 */
export function attachEchoStonesRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let reducedMotion = false;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly items: readonly EchoStoneRenderItem[];
  } | null = null;
  let takers: EchoStonesPassTaker[] = [];

  const pushStonesToTakers = (items: readonly EchoStoneRenderItem[]): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setEchoStones(items);
      } catch (err) {
        obs.error(err, { kind: 'render.echo-stones.setEchoStones' });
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
        obs.error(err, { kind: 'render.echo-stones.setReducedMotion' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    pushReducedMotionToTakers(reducedMotion);
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushStonesToTakers(latestBatch.items);
    } else {
      pushStonesToTakers([]);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev.data as Partial<EchoStonesPortPayload> | null | undefined;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'clear') {
      if (data.ringKey === undefined || latestBatch?.ringKey === data.ringKey) {
        latestBatch = null;
      }
      if (data.ringKey === undefined || activeRingKey === null || data.ringKey === activeRingKey) {
        pushStonesToTakers([]);
      }
      return;
    }
    if (data.type === 'setReducedMotion') {
      reducedMotion = Boolean(data.reduced);
      pushReducedMotionToTakers(reducedMotion);
      return;
    }
    if (data.type === 'setStones' && typeof data.ringKey === 'string') {
      const sanitized = sanitizeEchoStoneRenderItems(data.items);
      latestBatch = { ringKey: data.ringKey, items: sanitized };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushStonesToTakers(sanitized);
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
    if (!isEchoStonesPortMessage(ev.data)) return;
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
      takers = passes.filter(takesEchoStones);
      replayActive();
      baseHooks.onPasses?.(passes, ring);
    },
  };
}

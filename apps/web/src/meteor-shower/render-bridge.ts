// Main-thread <-> Render-worker MessagePort bridge for `?flags=meteor-shower` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachMeteorShowerRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const METEOR_SHOWER_MAX_BRIDGE_ITEMS = 16;
export const METEOR_SHOWER_PORT_KEY = '__arcwardMeteorShowerPort';

export type MeteorIonPalette = 'bolide' | 'emerald' | 'amber';

export interface MeteorStreakInput {
  readonly pos: RingPos;
  readonly dirS: number;
  readonly dirU: number;
  readonly dirH: number;
  readonly lengthM: number;
  readonly widthM: number;
  readonly dropM: number;
  readonly intensity: number;
  readonly palette: MeteorIonPalette;
  readonly phaseSeed?: number;
}

export interface MeteorShowerPortMessage {
  readonly __arcwardMeteorShowerPort: true;
  readonly port: MessagePort;
}

export type MeteorShowerPortPayload =
  | {
      readonly type: 'setMeteorShower';
      readonly ringKey: RingKey;
      readonly nodes: readonly MeteorStreakInput[];
      readonly daylight?: number;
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

export interface MeteorShowerPassTaker extends RenderPass {
  setNodes(nodes: readonly MeteorStreakInput[]): void;
  setDaylight?(daylight: number): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface MeteorShowerSender {
  send(
    key: RingKey,
    nodes: readonly MeteorStreakInput[],
    opts?: {
      readonly daylight?: number;
      readonly active?: boolean;
      readonly reducedMotion?: boolean;
    },
  ): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesMeteorShower(pass: RenderPass): pass is MeteorShowerPassTaker {
  const candidate = pass as Partial<MeteorShowerPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'meteor-shower' && typeof candidate.setNodes === 'function'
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

export function sanitizeMeteorStreakItem(raw: unknown): MeteorStreakInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Partial<MeteorStreakInput>;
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

  const dirS = clampFinite(item.dirS, -100, 100, 0);
  const dirU = clampFinite(item.dirU, -100, 100, 0);
  const dirH = clampFinite(item.dirH, -100, 100, 0);
  if (dirS * dirS + dirU * dirU + dirH * dirH <= 1e-8) return null;

  const palette: MeteorIonPalette =
    item.palette === 'emerald' || item.palette === 'amber' ? item.palette : 'bolide';

  return {
    pos: { ts0: p.ts0, s: p.s, u: p.u, h: p.h },
    dirS,
    dirU,
    dirH,
    lengthM: clampFinite(item.lengthM, 10, 45_000, 8_000),
    widthM: clampFinite(item.widthM, 1.5, 160, 26),
    dropM: clampFinite(item.dropM, 0, 4_000, 320),
    intensity: clampFinite(item.intensity, 0, 2.0, 1),
    palette,
    phaseSeed: clampFinite(item.phaseSeed, -100, 100, 0),
  };
}

function sanitizeNodeArray(raw: unknown): MeteorStreakInput[] {
  if (!Array.isArray(raw)) return [];
  const out: MeteorStreakInput[] = [];
  for (let i = 0; i < raw.length && out.length < METEOR_SHOWER_MAX_BRIDGE_ITEMS; i++) {
    const clean = sanitizeMeteorStreakItem(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

export function createMeteorShowerSender(port: MessagePort): MeteorShowerSender {
  let closed = false;
  return {
    send(key, nodes, opts) {
      if (closed || typeof key !== 'string' || !key) return;
      try {
        port.postMessage({
          type: 'setMeteorShower',
          ringKey: key,
          nodes,
          daylight: opts?.daylight,
          active: opts?.active,
          reducedMotion: opts?.reducedMotion,
        } satisfies MeteorShowerPortPayload);
      } catch {
        // Ignore send errors on closed/torn-down channels.
      }
    },
    setReducedMotion(reducedMotion) {
      if (closed) return;
      try {
        port.postMessage({
          type: 'setReducedMotion',
          reducedMotion: Boolean(reducedMotion),
        } satisfies MeteorShowerPortPayload);
      } catch {
        // Ignore send errors on closed/torn-down channels.
      }
    },
    clear(key) {
      if (closed) return;
      try {
        port.postMessage({
          type: 'clear',
          ...(key ? { ringKey: key } : {}),
        } satisfies MeteorShowerPortPayload);
      } catch {
        // Ignore send errors on closed/torn-down channels.
      }
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        port.close();
      } catch {
        // Ignore double-close.
      }
    },
  };
}

function isMeteorShowerPortMsg(raw: unknown): raw is MeteorShowerPortMessage {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Partial<MeteorShowerPortMessage>;
  return candidate.__arcwardMeteorShowerPort === true && !!candidate.port;
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=meteor-shower`,
 * updating `MeteorShowerPass` while preserving upstream `baseHooks` cleanly.
 */
export function attachMeteorShowerRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: MeteorShowerPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastNodes: MeteorStreakInput[] = [];
  let lastDaylight = 0;
  let lastActive = true;
  let lastReducedMotion = false;
  let attachedPort: MessagePort | null = null;

  const pushToPass = (): void => {
    for (const taker of takers) {
      try {
        taker.setReducedMotion?.(lastReducedMotion);
        taker.setDaylight?.(lastDaylight);
        if (!lastRingKey || (activeRingKey !== null && lastRingKey !== activeRingKey)) {
          taker.setNodes([]);
          taker.setActive?.(false);
        } else {
          taker.setNodes(lastNodes);
          taker.setActive?.(lastActive);
        }
      } catch (err) {
        obs.error(err, { kind: 'render.meteor_shower.set' });
      }
    }
  };

  const handlePayload = (raw: unknown): void => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const msg = raw as Partial<MeteorShowerPortPayload>;
    if (msg.type === 'setReducedMotion') {
      lastReducedMotion = Boolean(msg.reducedMotion);
      for (const taker of takers) {
        try {
          taker.setReducedMotion?.(lastReducedMotion);
        } catch {
          // Isolate failing pass updates.
        }
      }
      return;
    }
    if (msg.type === 'clear') {
      if (msg.ringKey && lastRingKey && msg.ringKey !== lastRingKey) return;
      lastNodes = [];
      lastRingKey = null;
      lastActive = false;
      pushToPass();
      return;
    }
    if (msg.type !== 'setMeteorShower') return;
    if (typeof msg.ringKey !== 'string' || !msg.ringKey) return;
    if (activeRingKey !== null && msg.ringKey !== activeRingKey) return;
    lastRingKey = msg.ringKey;
    lastNodes = sanitizeNodeArray(msg.nodes);
    lastDaylight = clampFinite(msg.daylight, 0, 1, 0);
    if (typeof msg.active === 'boolean') lastActive = msg.active;
    if (typeof msg.reducedMotion === 'boolean') lastReducedMotion = msg.reducedMotion;
    pushToPass();
  };

  const onPortMessage = (event: MessageEvent<unknown>): void => {
    try {
      handlePayload(event.data);
    } catch (err) {
      obs.error(err, { kind: 'render.meteor_shower.bridge' });
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (attachedPort === port) return;
    if (attachedPort) {
      try {
        attachedPort.removeEventListener('message', onPortMessage);
        attachedPort.close?.();
      } catch {
        // Ignore teardown errors on stale ports.
      }
    }
    attachedPort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore closed/stubbed ports.
    }
  };

  scope.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (isMeteorShowerPortMsg(event.data)) {
      bindPort(event.data.port);
    }
  });

  const baseOnInit = baseHooks.onInit;
  const baseOnRing = baseHooks.onRing;
  const baseOnPasses = baseHooks.onPasses;

  return {
    ...baseHooks,
    ...(baseOnInit ? { onInit: (init) => baseOnInit(init) } : {}),
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      if (nextKey !== activeRingKey) {
        activeRingKey = nextKey;
        if (lastRingKey !== nextKey) {
          lastNodes = [];
        }
      }
      pushToPass();
      baseOnRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesMeteorShower) : [];
      pushToPass();
      baseOnPasses?.(passes, spec);
    },
  };
}

export { attachMeteorShowerRenderBridge as attachRenderBridge };

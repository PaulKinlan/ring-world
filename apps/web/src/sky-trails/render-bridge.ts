// Main-thread <-> Render-worker MessagePort bridge for `?flags=sky-trails` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachSkyTrailsRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const SKY_TRAILS_MAX_BRIDGE_ITEMS = 16;
export const SKY_TRAILS_PORT_KEY = '__arcwardSkyTrailsPort';

export type SkyTrailKind = 'cargo' | 'glider';

export interface SkyTrailNodeInput {
  readonly pos: RingPos;
  readonly tanS: number;
  readonly tanU: number;
  readonly tanH: number;
  readonly lengthM: number;
  readonly widthM: number;
  readonly curveU: number;
  readonly intensity: number;
  readonly kind: SkyTrailKind;
  readonly phaseSeed?: number;
}

export interface SkyTrailsPortMessage {
  readonly __arcwardSkyTrailsPort: true;
  readonly port: MessagePort;
}

export type SkyTrailsPortPayload =
  | {
      readonly type: 'setSkyTrails';
      readonly ringKey: RingKey;
      readonly nodes: readonly SkyTrailNodeInput[];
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

export interface SkyTrailsPassTaker extends RenderPass {
  setNodes(nodes: readonly SkyTrailNodeInput[]): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface SkyTrailsSender {
  send(
    key: RingKey,
    nodes: readonly SkyTrailNodeInput[],
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesSkyTrails(pass: RenderPass): pass is SkyTrailsPassTaker {
  const candidate = pass as Partial<SkyTrailsPassTaker> | null | undefined;
  return !!candidate && candidate.name === 'sky-trails' && typeof candidate.setNodes === 'function';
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

export function sanitizeSkyTrailItem(raw: unknown): SkyTrailNodeInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Partial<SkyTrailNodeInput>;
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

  const tanS = clampFinite(item.tanS, -100, 100, 0);
  const tanU = clampFinite(item.tanU, -100, 100, 0);
  const tanH = clampFinite(item.tanH, -100, 100, 0);
  if (tanS * tanS + tanU * tanU + tanH * tanH <= 1e-8) return null;

  return {
    pos: { ts0: p.ts0, s: p.s, u: p.u, h: p.h },
    tanS,
    tanU,
    tanH,
    lengthM: clampFinite(item.lengthM, 10, 60_000, 10_000),
    widthM: clampFinite(item.widthM, 1.5, 180, 24),
    curveU: clampFinite(item.curveU, -4_000, 4_000, 0),
    intensity: clampFinite(item.intensity, 0, 2.0, 1),
    kind: item.kind === 'glider' ? 'glider' : 'cargo',
    phaseSeed: clampFinite(item.phaseSeed, -100, 100, 0),
  };
}

function sanitizeNodeArray(raw: unknown): SkyTrailNodeInput[] {
  if (!Array.isArray(raw)) return [];
  const out: SkyTrailNodeInput[] = [];
  for (let i = 0; i < raw.length && out.length < SKY_TRAILS_MAX_BRIDGE_ITEMS; i++) {
    const clean = sanitizeSkyTrailItem(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

export function createSkyTrailsSender(port: MessagePort): SkyTrailsSender {
  let closed = false;
  return {
    send(key, nodes, opts) {
      if (closed || typeof key !== 'string' || !key) return;
      try {
        port.postMessage({
          type: 'setSkyTrails',
          ringKey: key,
          nodes,
          active: opts?.active,
          reducedMotion: opts?.reducedMotion,
        } satisfies SkyTrailsPortPayload);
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
        } satisfies SkyTrailsPortPayload);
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
        } satisfies SkyTrailsPortPayload);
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

function isSkyTrailsPortMsg(raw: unknown): raw is SkyTrailsPortMessage {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Partial<SkyTrailsPortMessage>;
  return candidate.__arcwardSkyTrailsPort === true && !!candidate.port;
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=sky-trails`,
 * updating `SkyTrailsPass` while preserving any upstream `baseHooks` cleanly.
 */
export function attachSkyTrailsRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: SkyTrailsPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastNodes: SkyTrailNodeInput[] = [];
  let lastActive = true;
  let lastReducedMotion = false;
  let attachedPort: MessagePort | null = null;

  const pushToPass = (): void => {
    for (const taker of takers) {
      try {
        taker.setReducedMotion?.(lastReducedMotion);
        if (!lastRingKey || (activeRingKey !== null && lastRingKey !== activeRingKey)) {
          taker.setNodes([]);
          taker.setActive?.(false);
        } else {
          taker.setNodes(lastNodes);
          taker.setActive?.(lastActive);
        }
      } catch (err) {
        obs.error(err, { kind: 'render.sky_trails.set' });
      }
    }
  };

  const handlePayload = (raw: unknown): void => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const msg = raw as Partial<SkyTrailsPortPayload>;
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
    if (msg.type !== 'setSkyTrails') return;
    if (typeof msg.ringKey !== 'string' || !msg.ringKey) return;
    if (activeRingKey !== null && msg.ringKey !== activeRingKey) return;
    lastRingKey = msg.ringKey;
    lastNodes = sanitizeNodeArray(msg.nodes);
    if (typeof msg.active === 'boolean') lastActive = msg.active;
    if (typeof msg.reducedMotion === 'boolean') lastReducedMotion = msg.reducedMotion;
    pushToPass();
  };

  const onPortMessage = (event: MessageEvent<unknown>): void => {
    try {
      handlePayload(event.data);
    } catch (err) {
      obs.error(err, { kind: 'render.sky_trails.bridge' });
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
    if (isSkyTrailsPortMsg(event.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesSkyTrails) : [];
      pushToPass();
      baseOnPasses?.(passes, spec);
    },
  };
}

export { attachSkyTrailsRenderBridge as attachRenderBridge };

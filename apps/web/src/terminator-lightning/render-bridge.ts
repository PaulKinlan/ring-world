// Main-thread <-> Render-worker MessagePort bridge for `?flags=rim-lightning` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachTerminatorLightningRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const RIM_LIGHTNING_MAX_BRIDGE_ITEMS = 16;
export const RIM_LIGHTNING_PORT_KEY = '__arcwardRimLightningPort';

export interface TerminatorStormCellInput {
  readonly pos: RingPos;
  readonly axisS: number;
  readonly axisU: number;
  readonly axisH: number;
  readonly heightM: number;
  readonly widthM: number;
  readonly spriteOffsetM: number;
  readonly intensity: number;
  readonly phaseSeed?: number;
}

export interface RimLightningPortMessage {
  readonly __arcwardRimLightningPort: true;
  readonly port: MessagePort;
}

export type RimLightningPortPayload =
  | {
      readonly type: 'setRimLightning';
      readonly ringKey: RingKey;
      readonly cells: readonly TerminatorStormCellInput[];
      readonly stormActivity?: number;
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

export interface TerminatorLightningPassTaker extends RenderPass {
  setCells(cells: readonly TerminatorStormCellInput[]): void;
  setStormActivity?(activity: number): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface RimLightningSender {
  send(
    key: RingKey,
    cells: readonly TerminatorStormCellInput[],
    opts?: {
      readonly stormActivity?: number;
      readonly active?: boolean;
      readonly reducedMotion?: boolean;
    },
  ): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesTerminatorLightning(pass: RenderPass): pass is TerminatorLightningPassTaker {
  const candidate = pass as Partial<TerminatorLightningPassTaker> | null | undefined;
  return (
    !!candidate &&
    candidate.name === 'terminator-lightning' &&
    typeof candidate.setCells === 'function'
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

export function sanitizeStormCellItem(raw: unknown): TerminatorStormCellInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Partial<TerminatorStormCellInput>;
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

  const axisS = clampFinite(item.axisS, -100, 100, 0);
  const axisU = clampFinite(item.axisU, -100, 100, 0);
  const axisH = clampFinite(item.axisH, -100, 100, 1);
  if (axisS * axisS + axisU * axisU + axisH * axisH <= 1e-8) return null;

  return {
    pos: { ts0: p.ts0, s: p.s, u: p.u, h: p.h },
    axisS,
    axisU,
    axisH,
    heightM: clampFinite(item.heightM, 10, 24_000, 4_200),
    widthM: clampFinite(item.widthM, 8, 1_600, 220),
    spriteOffsetM: clampFinite(item.spriteOffsetM, 400, 16_000, 2_800),
    intensity: clampFinite(item.intensity, 0, 2.0, 1),
    phaseSeed: clampFinite(item.phaseSeed, -100, 100, 0),
  };
}

function sanitizeCellArray(raw: unknown): TerminatorStormCellInput[] {
  if (!Array.isArray(raw)) return [];
  const out: TerminatorStormCellInput[] = [];
  for (let i = 0; i < raw.length && out.length < RIM_LIGHTNING_MAX_BRIDGE_ITEMS; i++) {
    const clean = sanitizeStormCellItem(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

export function createRimLightningSender(port: MessagePort): RimLightningSender {
  let closed = false;
  return {
    send(key, cells, opts) {
      if (closed || typeof key !== 'string' || !key) return;
      try {
        port.postMessage({
          type: 'setRimLightning',
          ringKey: key,
          cells,
          stormActivity: opts?.stormActivity,
          active: opts?.active,
          reducedMotion: opts?.reducedMotion,
        } satisfies RimLightningPortPayload);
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
        } satisfies RimLightningPortPayload);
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
        } satisfies RimLightningPortPayload);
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

function isRimLightningPortMsg(raw: unknown): raw is RimLightningPortMessage {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Partial<RimLightningPortMessage>;
  return candidate.__arcwardRimLightningPort === true && !!candidate.port;
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=rim-lightning`,
 * updating `TerminatorLightningPass` while preserving upstream `baseHooks` cleanly.
 */
export function attachTerminatorLightningRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: TerminatorLightningPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastCells: TerminatorStormCellInput[] = [];
  let lastActivity = 1.0;
  let lastActive = true;
  let lastReducedMotion = false;
  let attachedPort: MessagePort | null = null;

  const pushToPass = (): void => {
    for (const taker of takers) {
      try {
        taker.setReducedMotion?.(lastReducedMotion);
        taker.setStormActivity?.(lastActivity);
        if (!lastRingKey || (activeRingKey !== null && lastRingKey !== activeRingKey)) {
          taker.setCells([]);
          taker.setActive?.(false);
        } else {
          taker.setCells(lastCells);
          taker.setActive?.(lastActive);
        }
      } catch (err) {
        obs.error(err, { kind: 'render.rim_lightning.set' });
      }
    }
  };

  const handlePayload = (raw: unknown): void => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const msg = raw as Partial<RimLightningPortPayload>;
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
      lastCells = [];
      lastRingKey = null;
      lastActive = false;
      pushToPass();
      return;
    }
    if (msg.type !== 'setRimLightning') return;
    if (typeof msg.ringKey !== 'string' || !msg.ringKey) return;
    if (activeRingKey !== null && msg.ringKey !== activeRingKey) return;
    lastRingKey = msg.ringKey;
    lastCells = sanitizeCellArray(msg.cells);
    lastActivity = clampFinite(msg.stormActivity, 0, 1.5, 1.0);
    if (typeof msg.active === 'boolean') lastActive = msg.active;
    if (typeof msg.reducedMotion === 'boolean') lastReducedMotion = msg.reducedMotion;
    pushToPass();
  };

  const onPortMessage = (event: MessageEvent<unknown>): void => {
    try {
      handlePayload(event.data);
    } catch (err) {
      obs.error(err, { kind: 'render.rim_lightning.bridge' });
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
    if (isRimLightningPortMsg(event.data)) {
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
          lastCells = [];
        }
      }
      pushToPass();
      baseOnRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesTerminatorLightning) : [];
      pushToPass();
      baseOnPasses?.(passes, spec);
    },
  };
}

export { attachTerminatorLightningRenderBridge as attachRenderBridge };

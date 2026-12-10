// Main-thread <-> Render-worker MessagePort bridge for `?flags=meteor-shower` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachMeteorShowerRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const METEOR_SHOWER_MAX_BRIDGE_ITEMS = 16;
export const METEOR_SHOWER_PORT_KEY = '__arcwardMeteorShowerPort';
export const MAX_METEOR_SHOWER_RING_KEY_CHARS = 256;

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

function own<T extends object>(obj: T, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function normalizeRingKey(raw: unknown): RingKey | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_METEOR_SHOWER_RING_KEY_CHARS) return null;
  return raw;
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return normalizeRingKey(ringKey(spec));
  } catch {
    return null;
  }
}

export function sanitizeMeteorStreakItem(raw: unknown): MeteorStreakInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = own(raw, 'pos');
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const ts0 = own(p, 'ts0');
  const s = own(p, 's');
  const u = own(p, 'u');
  const h = own(p, 'h');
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

  const dirS = clampFinite(own(raw, 'dirS'), -100, 100, 0);
  const dirU = clampFinite(own(raw, 'dirU'), -100, 100, 0);
  const dirH = clampFinite(own(raw, 'dirH'), -100, 100, 0);
  if (dirS * dirS + dirU * dirU + dirH * dirH <= 1e-8) return null;

  const paletteRaw = own(raw, 'palette');
  const palette: MeteorIonPalette =
    paletteRaw === 'emerald' || paletteRaw === 'amber' ? paletteRaw : 'bolide';

  return {
    pos: {
      ts0: ts0 === 0 ? 0 : ts0,
      s: s === 0 ? 0 : s,
      u: u === 0 ? 0 : u,
      h: h === 0 ? 0 : h,
    },
    dirS,
    dirU,
    dirH,
    lengthM: clampFinite(own(raw, 'lengthM'), 10, 45_000, 8_000),
    widthM: clampFinite(own(raw, 'widthM'), 1.5, 160, 26),
    dropM: clampFinite(own(raw, 'dropM'), 0, 4_000, 320),
    intensity: clampFinite(own(raw, 'intensity'), 0, 2.0, 1),
    palette,
    phaseSeed: clampFinite(own(raw, 'phaseSeed'), -100, 100, 0),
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

export function createMeteorShowerSender(port: MessagePort | null | undefined): MeteorShowerSender {
  let closed = false;
  const post = (payload: MeteorShowerPortPayload): void => {
    if (closed || !port || typeof port.postMessage !== 'function') return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore send errors on closed/torn-down channels.
    }
  };
  return {
    send(key, nodes, opts) {
      const cleanKey = normalizeRingKey(key);
      if (!cleanKey) return;
      const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : undefined;
      post({
        type: 'setMeteorShower',
        ringKey: cleanKey,
        nodes: sanitizeNodeArray(nodes),
        ...(safeOpts?.daylight !== undefined ? { daylight: safeOpts.daylight } : {}),
        ...(safeOpts?.active !== undefined ? { active: safeOpts.active } : {}),
        ...(typeof safeOpts?.reducedMotion === 'boolean'
          ? { reducedMotion: safeOpts.reducedMotion }
          : {}),
      });
    },
    setReducedMotion(reducedMotion) {
      post({
        type: 'setReducedMotion',
        reducedMotion: Boolean(reducedMotion),
      });
    },
    clear(key) {
      const cleanKey = normalizeRingKey(key);
      post({
        type: 'clear',
        ...(cleanKey ? { ringKey: cleanKey } : {}),
      });
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        port?.close?.();
      } catch {
        // Ignore double-close.
      }
    },
  };
}

export function isMeteorShowerPortMessage(raw: unknown): raw is MeteorShowerPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const port = own(raw, 'port');
  return (
    own(raw, METEOR_SHOWER_PORT_KEY) === true &&
    Boolean(port) &&
    typeof (port as MessagePort).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=meteor-shower`,
 * updating `MeteorShowerPass` while preserving upstream `baseHooks` cleanly.
 */
export function attachMeteorShowerRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeBase: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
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
        try {
          obs.error(err, { kind: 'render.meteor_shower.set' });
        } catch {
          // Isolate telemetry failures inside bridge callbacks.
        }
      }
    }
  };

  const handlePayload = (raw: unknown): void => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const msgType = own(raw, 'type');
    if (msgType === 'setReducedMotion') {
      const rm = own(raw, 'reducedMotion');
      if (typeof rm === 'boolean') {
        lastReducedMotion = rm;
        for (const taker of takers) {
          try {
            taker.setReducedMotion?.(lastReducedMotion);
          } catch {
            // Isolate failing pass updates.
          }
        }
      }
      return;
    }
    if (msgType === 'clear') {
      const rawKey = own(raw, 'ringKey');
      if (rawKey !== undefined) {
        const cleanKey = normalizeRingKey(rawKey);
        if (!cleanKey || (lastRingKey && cleanKey !== lastRingKey)) return;
      }
      lastNodes = [];
      lastRingKey = null;
      lastActive = false;
      pushToPass();
      return;
    }
    if (msgType !== 'setMeteorShower') return;
    const cleanKey = normalizeRingKey(own(raw, 'ringKey'));
    if (!cleanKey) return;
    if (activeRingKey !== null && cleanKey !== activeRingKey) return;
    lastRingKey = cleanKey;
    lastNodes = sanitizeNodeArray(own(raw, 'nodes'));
    lastDaylight = clampFinite(own(raw, 'daylight'), 0, 1, 0);
    const activeRaw = own(raw, 'active');
    if (typeof activeRaw === 'boolean') lastActive = activeRaw;
    const rmRaw = own(raw, 'reducedMotion');
    if (typeof rmRaw === 'boolean') lastReducedMotion = rmRaw;
    pushToPass();
  };

  const onPortMessage = (event: MessageEvent<unknown>): void => {
    try {
      handlePayload(event?.data);
    } catch (err) {
      try {
        obs.error(err, { kind: 'render.meteor_shower.bridge' });
      } catch {
        // Isolate telemetry failures.
      }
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

  try {
    scope?.addEventListener?.('message', (event: MessageEvent<unknown>) => {
      if (isMeteorShowerPortMessage(event?.data)) {
        bindPort(event.data.port);
      }
    });
  } catch {
    // Ignore malformed or read-only worker scopes.
  }

  const baseOnInit = safeBase.onInit;
  const baseOnRing = safeBase.onRing;
  const baseOnPasses = safeBase.onPasses;

  return {
    ...safeBase,
    ...(baseOnInit
      ? {
          onInit: (init) => {
            try {
              baseOnInit(init);
            } catch {
              // Isolate downstream hook errors.
            }
          },
        }
      : {}),
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      if (nextKey !== activeRingKey) {
        activeRingKey = nextKey;
        if (lastRingKey !== nextKey) {
          lastNodes = [];
        }
      }
      pushToPass();
      try {
        baseOnRing?.(spec);
      } catch {
        // Isolate downstream hook errors.
      }
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesMeteorShower) : [];
      pushToPass();
      try {
        baseOnPasses?.(passes, spec);
      } catch {
        // Isolate downstream hook errors.
      }
    },
  };
}

export { attachMeteorShowerRenderBridge as attachRenderBridge };

// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=landing-beacons`:
// Streams scanned landing-zone beacon pads into LandingBeaconsPass without touching
// `@arcward/core` or `apps/web/src/workers/render.ts`.
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export type LandingBeaconState = 'clear' | 'steep' | 'locked';

export interface LandingBeaconRenderInput {
  readonly id?: number;
  readonly pos: RingPos;
  readonly radiusM?: number;
  readonly slopeDeg?: number;
  readonly state?: LandingBeaconState;
}

export const LANDING_BEACONS_MAX_BRIDGE_ITEMS = 16;
export const LANDING_BEACONS_MAX_RING_KEY_CHARS = 256;

export interface LandingBeaconsPortMessage {
  readonly __arcwardLandingBeaconsPort: true;
  readonly port: MessagePort;
}

export type LandingBeaconsPortPayload =
  | {
      readonly type: 'setBeacons';
      readonly ringKey: RingKey;
      readonly beacons: readonly LandingBeaconRenderInput[];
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

export interface LandingBeaconsPassTaker {
  setBeacons(beacons: readonly LandingBeaconRenderInput[]): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface LandingBeaconsSender {
  send(
    ringKey: RingKey,
    beacons: readonly LandingBeaconRenderInput[],
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const takesLandingBeacons = (pass: RenderPass): pass is RenderPass & LandingBeaconsPassTaker =>
  typeof (pass as Partial<LandingBeaconsPassTaker>).setBeacons === 'function';

function clampFinite(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, v));
}

export function sanitizeLandingBeaconItem(raw: unknown): LandingBeaconRenderInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Object.hasOwn(raw, 'pos')) return null;
  const r = raw as Record<string, unknown>;
  const rawPos = r.pos as Record<string, unknown> | null | undefined;
  if (!rawPos || typeof rawPos !== 'object' || Array.isArray(rawPos)) return null;
  if (
    !Object.hasOwn(rawPos, 'ts0') ||
    !Object.hasOwn(rawPos, 's') ||
    !Object.hasOwn(rawPos, 'u') ||
    !Object.hasOwn(rawPos, 'h') ||
    typeof rawPos.ts0 !== 'number' ||
    !Number.isFinite(rawPos.ts0) ||
    typeof rawPos.s !== 'number' ||
    !Number.isFinite(rawPos.s) ||
    typeof rawPos.u !== 'number' ||
    !Number.isFinite(rawPos.u) ||
    typeof rawPos.h !== 'number' ||
    !Number.isFinite(rawPos.h)
  ) {
    return null;
  }
  const rawState = Object.hasOwn(raw, 'state') ? r.state : undefined;
  const state: LandingBeaconState =
    rawState === 'steep' || rawState === 'locked' ? rawState : 'clear';
  const rawId = Object.hasOwn(raw, 'id') ? r.id : undefined;
  const id = typeof rawId === 'number' && Number.isInteger(rawId) ? rawId : undefined;
  const rawRadius = Object.hasOwn(raw, 'radiusM') ? r.radiusM : undefined;
  const rawSlope = Object.hasOwn(raw, 'slopeDeg') ? r.slopeDeg : undefined;
  return {
    ...(id !== undefined ? { id } : {}),
    pos: { ts0: rawPos.ts0, s: rawPos.s, u: rawPos.u, h: rawPos.h },
    radiusM: clampFinite(rawRadius, 4, 48, 12),
    slopeDeg: clampFinite(rawSlope, 0, 89, 2),
    state,
  };
}

export function sanitizeLandingBeaconItems(raw: unknown): LandingBeaconRenderInput[] {
  if (!Array.isArray(raw)) return [];
  const out: LandingBeaconRenderInput[] = [];
  for (let i = 0; i < raw.length && out.length < LANDING_BEACONS_MAX_BRIDGE_ITEMS; i++) {
    const clean = sanitizeLandingBeaconItem(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

function safeRingKey(spec: RingSpec): RingKey | null {
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachLandingBeaconsRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestReducedMotion = false;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly beacons: readonly LandingBeaconRenderInput[];
    readonly active: boolean;
  } | null = null;
  let takers: LandingBeaconsPassTaker[] = [];

  const pushToTakers = (
    beacons: readonly LandingBeaconRenderInput[],
    active: boolean,
    reducedMotion: boolean,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setActive?.(active);
        taker.setBeacons(beacons);
      } catch (err) {
        try {
          obs.error(err, { kind: 'render.landing-beacons.set' });
        } catch {
          // Isolate telemetry errors inside worker hook.
        }
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(latestBatch.beacons, latestBatch.active, latestReducedMotion);
    } else {
      pushToTakers([], false, latestReducedMotion);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<LandingBeaconsPortPayload> | null | undefined;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (!Object.hasOwn(data, 'type')) return;
    const msgType = data.type;
    if (msgType === 'clear') {
      const rawKey = Object.hasOwn(data, 'ringKey')
        ? (data as { ringKey?: unknown }).ringKey
        : undefined;
      const validKey =
        typeof rawKey === 'string' && rawKey.length <= LANDING_BEACONS_MAX_RING_KEY_CHARS
          ? rawKey
          : undefined;
      if (validKey === undefined || latestBatch?.ringKey === validKey) {
        latestBatch = null;
      }
      if (validKey === undefined || activeRingKey === null || validKey === activeRingKey) {
        pushToTakers([], false, latestReducedMotion);
      }
      return;
    }
    if (msgType === 'setReducedMotion') {
      const rawRm = Object.hasOwn(data, 'reducedMotion')
        ? (data as { reducedMotion?: unknown }).reducedMotion
        : undefined;
      if (typeof rawRm === 'boolean') {
        latestReducedMotion = rawRm;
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
    if (msgType === 'setBeacons') {
      const rawKey = Object.hasOwn(data, 'ringKey')
        ? (data as { ringKey?: unknown }).ringKey
        : undefined;
      const rawBeacons = Object.hasOwn(data, 'beacons')
        ? (data as { beacons?: unknown }).beacons
        : undefined;
      if (
        typeof rawKey === 'string' &&
        rawKey.length > 0 &&
        rawKey.length <= LANDING_BEACONS_MAX_RING_KEY_CHARS &&
        Array.isArray(rawBeacons)
      ) {
        const cleanBeacons = sanitizeLandingBeaconItems(rawBeacons);
        const rawActive = Object.hasOwn(data, 'active')
          ? (data as { active?: unknown }).active
          : undefined;
        const cleanActive = rawActive !== false;
        const rawRm = Object.hasOwn(data, 'reducedMotion')
          ? (data as { reducedMotion?: unknown }).reducedMotion
          : undefined;
        if (typeof rawRm === 'boolean') {
          latestReducedMotion = rawRm;
        }
        latestBatch = {
          ringKey: rawKey,
          beacons: cleanBeacons,
          active: cleanActive,
        };
        if (activeRingKey === null || rawKey === activeRingKey) {
          pushToTakers(cleanBeacons, cleanActive, latestReducedMotion);
        }
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort && activePort !== port) {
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
    const msg = ev?.data as Partial<LandingBeaconsPortMessage> | null | undefined;
    if (
      msg &&
      typeof msg === 'object' &&
      !Array.isArray(msg) &&
      Object.hasOwn(msg, '__arcwardLandingBeaconsPort') &&
      msg.__arcwardLandingBeaconsPort === true &&
      Object.hasOwn(msg, 'port') &&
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
      takers = Array.isArray(passes) ? passes.filter(takesLandingBeacons) : [];
      replayActive();
      baseOnPasses?.(passes, spec);
    },
  };
}

export function createLandingBeaconsSender(
  port: MessagePort | null | undefined,
): LandingBeaconsSender {
  let closed = false;
  const post = (payload: LandingBeaconsPortPayload): void => {
    if (closed || !port) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    send(key, beacons, opts) {
      post({
        type: 'setBeacons',
        ringKey: key,
        beacons,
        ...(opts?.active !== undefined ? { active: opts.active } : {}),
        ...(opts?.reducedMotion !== undefined ? { reducedMotion: opts.reducedMotion } : {}),
      });
    },
    setReducedMotion(reducedMotion) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reducedMotion) });
    },
    clear(key) {
      post(key ? { type: 'clear', ringKey: key } : { type: 'clear' });
    },
    close() {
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

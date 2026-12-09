// Main-thread <-> Render-worker MessagePort bridge for `?flags=dust-devils` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachDustDevilsRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { DustDevilSpawnInput, DustDevilToneId } from './vortex.ts';

export const DUST_DEVILS_MAX_BRIDGE_ITEMS = 12;

const VALID_TONES: Readonly<Record<DustDevilToneId, true>> = {
  ochre: true,
  terracotta: true,
  limestone: true,
  silt: true,
};

export interface DustDevilsPortMessage {
  readonly __arcwardDustDevilsPort: true;
  readonly port: MessagePort;
}

export type DustDevilsPortPayload =
  | {
      readonly type: 'setDustDevils';
      readonly ringKey: RingKey;
      readonly devils: readonly DustDevilSpawnInput[];
      readonly sunVisible: number;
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

export interface DustDevilsPassTaker extends RenderPass {
  setDevils(devils: readonly DustDevilSpawnInput[]): void;
  setSunVisible?(sunVisible: number): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reducedMotion: boolean): void;
}

export interface DustDevilsSender {
  send(
    key: RingKey,
    devils: readonly DustDevilSpawnInput[],
    sunVisible: number,
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesDustDevils(pass: RenderPass): pass is DustDevilsPassTaker {
  const candidate = pass as Partial<DustDevilsPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'dust-devils' && typeof candidate.setDevils === 'function'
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

export function sanitizeDustDevilItem(raw: unknown): DustDevilSpawnInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Partial<DustDevilSpawnInput>;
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
  const tone: DustDevilToneId =
    typeof item.tone === 'string' && Object.hasOwn(VALID_TONES, item.tone)
      ? (item.tone as DustDevilToneId)
      : 'ochre';

  return {
    pos: {
      ts0: p.ts0 === 0 ? 0 : p.ts0,
      s: p.s === 0 ? 0 : p.s,
      u: p.u === 0 ? 0 : p.u,
      h: p.h === 0 ? 0 : p.h,
    },
    radiusM: clampFinite(item.radiusM, 3, 180, 18),
    heightM: clampFinite(item.heightM, 14, 900, 95),
    strength: clampFinite(item.strength, 0, 2, 1.0),
    tone,
    phaseOffset: clampFinite(item.phaseOffset, 0, 1, 0),
  };
}

export function sanitizeDustDevilItems(raw: unknown): readonly DustDevilSpawnInput[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: DustDevilSpawnInput[] = [];
  for (let i = 0; i < raw.length && out.length < DUST_DEVILS_MAX_BRIDGE_ITEMS; i++) {
    const clean = sanitizeDustDevilItem(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachDustDevilsRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestReducedMotion = false;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly devils: readonly DustDevilSpawnInput[];
    readonly sunVisible: number;
    readonly active: boolean;
  } | null = null;
  let takers: DustDevilsPassTaker[] = [];

  const pushToTakers = (
    devils: readonly DustDevilSpawnInput[],
    sunVisible: number,
    active: boolean,
    reducedMotion: boolean,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setSunVisible?.(sunVisible);
        taker.setActive?.(active);
        taker.setDevils(devils);
      } catch (err) {
        obs.error(err, { kind: 'render.dust-devils.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(
        latestBatch.devils,
        latestBatch.sunVisible,
        latestBatch.active,
        latestReducedMotion,
      );
    } else {
      pushToTakers([], 0, false, latestReducedMotion);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<DustDevilsPortPayload> | null | undefined;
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
        pushToTakers([], 0, false, latestReducedMotion);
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
      data.type === 'setDustDevils' &&
      typeof data.ringKey === 'string' &&
      data.ringKey.length > 0 &&
      Array.isArray(data.devils)
    ) {
      if (activeRingKey !== null && data.ringKey !== activeRingKey) return;
      const cleanDevils = sanitizeDustDevilItems(data.devils);
      const cleanSun = clampFinite(data.sunVisible, 0, 1, 1);
      const cleanActive = data.active !== false;
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
      }
      latestBatch = {
        ringKey: data.ringKey,
        devils: cleanDevils,
        sunVisible: cleanSun,
        active: cleanActive,
      };
      pushToTakers(cleanDevils, cleanSun, cleanActive, latestReducedMotion);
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
    const msg = ev?.data as Partial<DustDevilsPortMessage> | null | undefined;
    if (
      msg &&
      typeof msg === 'object' &&
      !Array.isArray(msg) &&
      Object.hasOwn(msg, '__arcwardDustDevilsPort') &&
      msg.__arcwardDustDevilsPort === true &&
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
      takers = Array.isArray(passes) ? passes.filter(takesDustDevils) : [];
      replayActive();
      baseOnPasses?.(passes, spec);
    },
  };
}

export function createDustDevilsSender(port: MessagePort | null | undefined): DustDevilsSender {
  let closed = false;
  const post = (payload: DustDevilsPortPayload): void => {
    if (closed || !port) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    send(key, devils, sunVisible, opts) {
      post({
        type: 'setDustDevils',
        ringKey: key,
        devils,
        sunVisible,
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

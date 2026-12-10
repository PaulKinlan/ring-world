// Main-thread <-> Render-worker MessagePort bridge for `?flags=sky-trails` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachSkyTrailsRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const SKY_TRAILS_MAX_BRIDGE_ITEMS = 16;
export const SKY_TRAILS_PORT_KEY = '__arcwardSkyTrailsPort';
export const MAX_SKY_TRAILS_RING_KEY_CHARS = 256;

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

export const SKY_TRAIL_PACKED_STRIDE = 13;

export type SkyTrailsPortPayload =
  | {
      readonly type: 'setSkyTrails';
      readonly ringKey: RingKey;
      readonly nodes: readonly SkyTrailNodeInput[];
      readonly active?: boolean;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'setSkyTrailsPacked';
      readonly ringKey: RingKey;
      readonly count: number;
      readonly data: Float64Array | Float32Array;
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

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

export function sanitizeSkyTrailItem(raw: unknown): SkyTrailNodeInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawPos = ownProp<unknown>(rec, 'pos');
  if (!rawPos || typeof rawPos !== 'object' || Array.isArray(rawPos)) {
    return null;
  }
  const p = rawPos as Record<string, unknown>;
  const ts0 = ownProp<unknown>(p, 'ts0');
  const s = ownProp<unknown>(p, 's');
  const u = ownProp<unknown>(p, 'u');
  const h = ownProp<unknown>(p, 'h');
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

  const tanS = clampFinite(ownProp<unknown>(rec, 'tanS'), -100, 100, 0);
  const tanU = clampFinite(ownProp<unknown>(rec, 'tanU'), -100, 100, 0);
  const tanH = clampFinite(ownProp<unknown>(rec, 'tanH'), -100, 100, 0);
  if (tanS * tanS + tanU * tanU + tanH * tanH <= 1e-8) return null;

  return {
    pos: {
      ts0: ts0 === 0 ? 0 : ts0,
      s: s === 0 ? 0 : s,
      u: u === 0 ? 0 : u,
      h: h === 0 ? 0 : h,
    },
    tanS,
    tanU,
    tanH,
    lengthM: clampFinite(ownProp<unknown>(rec, 'lengthM'), 10, 60_000, 10_000),
    widthM: clampFinite(ownProp<unknown>(rec, 'widthM'), 1.5, 180, 24),
    curveU: clampFinite(ownProp<unknown>(rec, 'curveU'), -4_000, 4_000, 0),
    intensity: clampFinite(ownProp<unknown>(rec, 'intensity'), 0, 2.0, 1),
    kind: ownProp<unknown>(rec, 'kind') === 'glider' ? 'glider' : 'cargo',
    phaseSeed: clampFinite(ownProp<unknown>(rec, 'phaseSeed'), -100, 100, 0),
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

/** Packs sanitized sky-trail nodes into a contiguous transferable typed array (stride 13). */
export function packSkyTrails(nodes: readonly SkyTrailNodeInput[]): Float64Array {
  const n = Math.min(SKY_TRAILS_MAX_BRIDGE_ITEMS, nodes.length);
  const out = new Float64Array(n * SKY_TRAIL_PACKED_STRIDE);
  for (let i = 0; i < n; i++) {
    const item = nodes[i];
    if (!item) continue;
    const base = i * SKY_TRAIL_PACKED_STRIDE;
    out[base] = item.pos.ts0;
    out[base + 1] = item.pos.s;
    out[base + 2] = item.pos.u;
    out[base + 3] = item.pos.h;
    out[base + 4] = item.tanS;
    out[base + 5] = item.tanU;
    out[base + 6] = item.tanH;
    out[base + 7] = item.lengthM;
    out[base + 8] = item.widthM;
    out[base + 9] = item.curveU;
    out[base + 10] = item.intensity;
    out[base + 11] = item.kind === 'glider' ? 1 : 0;
    out[base + 12] = item.phaseSeed ?? 0;
  }
  return out;
}

/** Unpacks and validates a transferred `Float64Array`/`Float32Array` sky-trails payload. */
export function unpackSkyTrails(raw: unknown, countRaw?: unknown): SkyTrailNodeInput[] {
  if (!(raw instanceof Float64Array || raw instanceof Float32Array)) return [];
  const maxByLen = Math.floor(raw.length / SKY_TRAIL_PACKED_STRIDE);
  const requested =
    typeof countRaw === 'number' && Number.isInteger(countRaw) && countRaw >= 0
      ? Math.min(countRaw, maxByLen)
      : maxByLen;
  const n = Math.min(SKY_TRAILS_MAX_BRIDGE_ITEMS, requested);
  const out: SkyTrailNodeInput[] = [];
  for (let i = 0; i < n; i++) {
    const base = i * SKY_TRAIL_PACKED_STRIDE;
    const ts0 = raw[base];
    const s = raw[base + 1];
    const u = raw[base + 2];
    const h = raw[base + 3];
    if (
      ts0 === undefined ||
      s === undefined ||
      u === undefined ||
      h === undefined ||
      !Number.isFinite(ts0) ||
      !Number.isFinite(s) ||
      !Number.isFinite(u) ||
      !Number.isFinite(h)
    ) {
      continue;
    }
    const tanS = clampFinite(raw[base + 4], -100, 100, 0);
    const tanU = clampFinite(raw[base + 5], -100, 100, 0);
    const tanH = clampFinite(raw[base + 6], -100, 100, 0);
    if (tanS * tanS + tanU * tanU + tanH * tanH <= 1e-8) continue;
    out.push({
      pos: {
        ts0: ts0 === 0 ? 0 : ts0,
        s: s === 0 ? 0 : s,
        u: u === 0 ? 0 : u,
        h: h === 0 ? 0 : h,
      },
      tanS,
      tanU,
      tanH,
      lengthM: clampFinite(raw[base + 7], 10, 60_000, 10_000),
      widthM: clampFinite(raw[base + 8], 1.5, 180, 24),
      curveU: clampFinite(raw[base + 9], -4_000, 4_000, 0),
      intensity: clampFinite(raw[base + 10], 0, 2.0, 1),
      kind: (raw[base + 11] ?? 0) >= 0.5 ? 'glider' : 'cargo',
      phaseSeed: clampFinite(raw[base + 12], -100, 100, 0),
    });
  }
  return out;
}

export function createSkyTrailsSender(port: MessagePort | null | undefined): SkyTrailsSender {
  let closed = false;
  return {
    send(key, nodes, opts) {
      if (
        closed ||
        !port ||
        typeof key !== 'string' ||
        key.length === 0 ||
        key.length > MAX_SKY_TRAILS_RING_KEY_CHARS
      ) {
        return;
      }
      const clean = sanitizeNodeArray(nodes);
      const data = packSkyTrails(clean);
      try {
        port.postMessage(
          {
            type: 'setSkyTrailsPacked',
            ringKey: key,
            count: clean.length,
            data,
            active: opts?.active,
            reducedMotion: opts?.reducedMotion,
          } satisfies SkyTrailsPortPayload,
          [data.buffer],
        );
      } catch {
        closed = true;
      }
    },
    setReducedMotion(reducedMotion) {
      if (closed || !port) return;
      try {
        port.postMessage({
          type: 'setReducedMotion',
          reducedMotion: Boolean(reducedMotion),
        } satisfies SkyTrailsPortPayload);
      } catch {
        closed = true;
      }
    },
    clear(key) {
      if (closed || !port) return;
      try {
        port.postMessage({
          type: 'clear',
          ...(key ? { ringKey: key } : {}),
        } satisfies SkyTrailsPortPayload);
      } catch {
        closed = true;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        port?.close();
      } catch {
        // Ignore double-close.
      }
    },
  };
}

export function isSkyTrailsPortMessage(raw: unknown): raw is SkyTrailsPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  const port = ownProp<unknown>(rec, 'port');
  return (
    Object.hasOwn(rec, SKY_TRAILS_PORT_KEY) &&
    rec[SKY_TRAILS_PORT_KEY] === true &&
    !!port &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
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
    const rec = raw as Record<string, unknown>;
    const msgType = ownProp<unknown>(rec, 'type');
    if (msgType === 'setReducedMotion') {
      const nextRm = ownProp<unknown>(rec, 'reducedMotion');
      if (typeof nextRm !== 'boolean') return;
      lastReducedMotion = nextRm;
      for (const taker of takers) {
        try {
          taker.setReducedMotion?.(lastReducedMotion);
        } catch {
          // Isolate failing pass updates.
        }
      }
      return;
    }
    if (msgType === 'clear') {
      const targetKey = ownProp<unknown>(rec, 'ringKey');
      if (targetKey !== undefined && typeof targetKey !== 'string') return;
      if (targetKey && lastRingKey && targetKey !== lastRingKey) return;
      lastNodes = [];
      lastRingKey = null;
      lastActive = false;
      pushToPass();
      return;
    }
    if (msgType !== 'setSkyTrails' && msgType !== 'setSkyTrailsPacked') return;
    const nextKey = ownProp<unknown>(rec, 'ringKey');
    if (
      typeof nextKey !== 'string' ||
      nextKey.length === 0 ||
      nextKey.length > MAX_SKY_TRAILS_RING_KEY_CHARS
    ) {
      return;
    }
    if (activeRingKey !== null && nextKey !== activeRingKey) return;
    if (msgType === 'setSkyTrailsPacked') {
      const rawData = ownProp<unknown>(rec, 'data');
      if (!(rawData instanceof Float64Array || rawData instanceof Float32Array)) return;
      lastNodes = unpackSkyTrails(rawData, ownProp<unknown>(rec, 'count'));
    } else {
      lastNodes = sanitizeNodeArray(ownProp<unknown>(rec, 'nodes'));
    }
    lastRingKey = nextKey;
    const nextActive = ownProp<unknown>(rec, 'active');
    if (typeof nextActive === 'boolean') lastActive = nextActive;
    const nextRm = ownProp<unknown>(rec, 'reducedMotion');
    if (typeof nextRm === 'boolean') lastReducedMotion = nextRm;
    pushToPass();
  };

  const onPortMessage = (event: MessageEvent<unknown>): void => {
    try {
      handlePayload(event?.data);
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

  try {
    scope?.addEventListener?.('message', (event: MessageEvent<unknown>) => {
      if (isSkyTrailsPortMessage(event?.data)) {
        bindPort(event.data.port);
      }
    });
  } catch {
    // Isolate non-standard worker scopes.
  }

  const safeHooks: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  const baseOnInit = typeof safeHooks.onInit === 'function' ? safeHooks.onInit : undefined;
  const baseOnRing = typeof safeHooks.onRing === 'function' ? safeHooks.onRing : undefined;
  const baseOnPasses = typeof safeHooks.onPasses === 'function' ? safeHooks.onPasses : undefined;

  return {
    ...safeHooks,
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

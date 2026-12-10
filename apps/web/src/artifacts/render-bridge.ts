// Main-thread <-> Render-worker MessagePort bridge for `?flags=physical-artifacts` (#194).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const PHYSICAL_ARTIFACTS_PORT_KEY = '__arcwardPhysicalArtifactsPort';
export const MAX_BRIDGED_ARTIFACTS = 64;

export type BridgedArtifactVisualKind = 'bottle' | 'chime' | 'relic';
export type BridgedArtifactMaterial = 'brass' | 'glass' | 'stone' | 'reed';
export type BridgedArtifactScale = 'pentatonic' | 'dorian' | 'lydian' | 'harmonic';

export interface BridgedArtifactRenderItem {
  readonly id?: string;
  readonly kind: BridgedArtifactVisualKind;
  readonly pos: RingPos;
  readonly normal?: readonly [number, number, number];
  readonly material?: BridgedArtifactMaterial;
  readonly scaleMode?: BridgedArtifactScale;
  readonly state?: 'drifting' | 'beached';
  readonly patina?: number;
  readonly resonance?: number;
  readonly scale?: number;
  readonly seed?: number;
}

export interface PhysicalArtifactsPortMessage {
  readonly __arcwardPhysicalArtifactsPort: true;
  readonly port: MessagePort;
}

export type PhysicalArtifactsPortPayload =
  | {
      readonly type: 'setArtifacts';
      readonly ringKey: RingKey;
      readonly items: readonly BridgedArtifactRenderItem[];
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

export interface PhysicalArtifactsPassTaker extends RenderPass {
  setArtifacts(items: readonly BridgedArtifactRenderItem[] | null): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface PhysicalArtifactsSender {
  send(key: RingKey, items: readonly BridgedArtifactRenderItem[], reducedMotion?: boolean): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

const VALID_KINDS = new Set<BridgedArtifactVisualKind>(['bottle', 'chime', 'relic']);
const VALID_MATERIALS = new Set<BridgedArtifactMaterial>(['brass', 'glass', 'stone', 'reed']);
const VALID_SCALES = new Set<BridgedArtifactScale>(['pentatonic', 'dorian', 'lydian', 'harmonic']);

function takesPhysicalArtifacts(pass: RenderPass): pass is PhysicalArtifactsPassTaker {
  const candidate = pass as Partial<PhysicalArtifactsPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'artifacts' && typeof candidate.setArtifacts === 'function'
  );
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object') return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isFiniteRingPos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const p = pos as Record<string, unknown>;
  const ts0 = ownField(p, 'ts0');
  const s = ownField(p, 's');
  const u = ownField(p, 'u');
  const h = ownField(p, 'h');
  return (
    typeof ts0 === 'number' &&
    Number.isFinite(ts0) &&
    typeof s === 'number' &&
    Number.isFinite(s) &&
    typeof u === 'number' &&
    Number.isFinite(u) &&
    typeof h === 'number' &&
    Number.isFinite(h)
  );
}

export function sanitizeArtifactRenderItems(raw: unknown): BridgedArtifactRenderItem[] {
  if (!Array.isArray(raw)) return [];
  const out: BridgedArtifactRenderItem[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_BRIDGED_ARTIFACTS; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const kind = ownField(rec, 'kind');
    if (typeof kind !== 'string' || !VALID_KINDS.has(kind as BridgedArtifactVisualKind)) continue;
    const rawPos = ownField(rec, 'pos');
    if (!isFiniteRingPos(rawPos)) continue;

    const cleanPos: RingPos = {
      ts0: rawPos.ts0,
      s: rawPos.s,
      u: rawPos.u,
      h: rawPos.h,
    };
    const rawMaterial = ownField(rec, 'material');
    const material =
      typeof rawMaterial === 'string' && VALID_MATERIALS.has(rawMaterial as BridgedArtifactMaterial)
        ? (rawMaterial as BridgedArtifactMaterial)
        : undefined;
    const rawScaleMode = ownField(rec, 'scaleMode');
    const scaleMode =
      typeof rawScaleMode === 'string' && VALID_SCALES.has(rawScaleMode as BridgedArtifactScale)
        ? (rawScaleMode as BridgedArtifactScale)
        : undefined;
    const rawState = ownField(rec, 'state');
    const state = rawState === 'drifting' || rawState === 'beached' ? rawState : undefined;
    const rawNormal = ownField(rec, 'normal');
    const normal =
      Array.isArray(rawNormal) &&
      rawNormal.length === 3 &&
      typeof rawNormal[0] === 'number' &&
      typeof rawNormal[1] === 'number' &&
      typeof rawNormal[2] === 'number' &&
      Number.isFinite(rawNormal[0]) &&
      Number.isFinite(rawNormal[1]) &&
      Number.isFinite(rawNormal[2])
        ? ([rawNormal[0], rawNormal[1], rawNormal[2]] as const)
        : undefined;
    const rawId = ownField(rec, 'id');
    const rawPatina = ownField(rec, 'patina');
    const rawResonance = ownField(rec, 'resonance');
    const rawScale = ownField(rec, 'scale');
    const rawSeed = ownField(rec, 'seed');

    out.push({
      ...(typeof rawId === 'string' && rawId.length > 0 ? { id: rawId.slice(0, 64) } : {}),
      kind: kind as BridgedArtifactVisualKind,
      pos: cleanPos,
      ...(normal ? { normal } : {}),
      ...(material ? { material } : {}),
      ...(scaleMode ? { scaleMode } : {}),
      ...(state ? { state } : {}),
      ...(typeof rawPatina === 'number' && Number.isFinite(rawPatina)
        ? { patina: clamp(rawPatina, 0, 1) }
        : {}),
      ...(typeof rawResonance === 'number' && Number.isFinite(rawResonance)
        ? { resonance: clamp(rawResonance, 0, 1) }
        : {}),
      ...(typeof rawScale === 'number' && Number.isFinite(rawScale)
        ? { scale: clamp(rawScale, 0.5, 2.5) }
        : {}),
      ...(typeof rawSeed === 'number' && Number.isFinite(rawSeed) ? { seed: rawSeed } : {}),
    });
  }
  return out;
}

const MAX_ARTIFACTS_RING_KEY_CHARS = 256;

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Isolate telemetry errors from render-worker bridge dispatch.
  }
}

function isValidRingKey(raw: unknown): raw is RingKey {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_ARTIFACTS_RING_KEY_CHARS;
}

export function createPhysicalArtifactsSender(port: MessagePort): PhysicalArtifactsSender {
  const safePort =
    port && typeof port === 'object' && typeof port.postMessage === 'function' ? port : null;
  let closed = !safePort;
  const post = (payload: PhysicalArtifactsPortPayload): void => {
    if (closed || !safePort) return;
    try {
      safePort.postMessage(payload);
    } catch {
      // Ignore send errors on closed or torn-down ports.
    }
  };
  return {
    send(key, items, reducedMotion) {
      if (!isValidRingKey(key)) return;
      const clean = sanitizeArtifactRenderItems(items);
      post({
        type: 'setArtifacts',
        ringKey: key,
        items: clean,
        ...(typeof reducedMotion === 'boolean' ? { reducedMotion } : {}),
      });
    },
    setReducedMotion(reducedMotion) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reducedMotion) });
    },
    clear(key) {
      if (key !== undefined && !isValidRingKey(key)) return;
      post({ type: 'clear', ...(key ? { ringKey: key } : {}) });
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        safePort?.close?.();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}

function isPhysicalArtifactsPortMessage(raw: unknown): raw is PhysicalArtifactsPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  if (ownField(rec, PHYSICAL_ARTIFACTS_PORT_KEY) !== true) return false;
  const port = ownField(rec, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=physical-artifacts`,
 * syncing live physical artifacts, `reducedMotion`, and `ringKey` onto `ArtifactsPass`.
 */
export function attachPhysicalArtifactsRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeHooks: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  let takers: PhysicalArtifactsPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastItems: readonly BridgedArtifactRenderItem[] = [];
  let lastReducedMotion = false;
  let attachedPort: MessagePort | null = null;

  const pushToPass = (): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(lastReducedMotion);
        const mismatched =
          lastRingKey !== null && activeRingKey !== null && lastRingKey !== activeRingKey;
        taker.setArtifacts(mismatched ? [] : lastItems);
      } catch (err) {
        safeObsError(err, { kind: 'render.physical_artifacts.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const data = raw as Record<string, unknown>;
    const msgType = ownField(data, 'type');
    if (msgType === 'clear') {
      const rk = ownField(data, 'ringKey');
      if (rk !== undefined && !isValidRingKey(rk)) return;
      if (typeof rk === 'string' && lastRingKey && rk !== lastRingKey) return;
      lastRingKey = null;
      lastItems = [];
      pushToPass();
      return;
    }
    if (msgType === 'setReducedMotion') {
      const reduced = ownField(data, 'reducedMotion');
      if (typeof reduced === 'boolean') {
        lastReducedMotion = reduced;
        pushToPass();
      }
      return;
    }
    if (msgType !== 'setArtifacts') return;
    const rk = ownField(data, 'ringKey');
    if (!isValidRingKey(rk)) return;
    if (activeRingKey !== null && rk !== activeRingKey) return;
    lastRingKey = rk;
    lastItems = sanitizeArtifactRenderItems(ownField(data, 'items'));
    const reduced = ownField(data, 'reducedMotion');
    if (typeof reduced === 'boolean') {
      lastReducedMotion = reduced;
    }
    pushToPass();
  };

  const bindPort = (port: MessagePort): void => {
    if (attachedPort === port) return;
    if (attachedPort) {
      try {
        attachedPort.removeEventListener('message', onPortMessage);
        attachedPort.close?.();
      } catch {
        // Ignore teardown errors.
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
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (isPhysicalArtifactsPortMessage(ev?.data)) {
        bindPort(ev.data.port);
      }
    });
  } catch {
    // Isolate worker-scope registration failures.
  }

  const baseOnInit = safeHooks.onInit;
  const baseOnRing = safeHooks.onRing;
  const baseOnPasses = safeHooks.onPasses;

  return {
    ...safeHooks,
    ...(baseOnInit
      ? {
          onInit: (init) => {
            try {
              baseOnInit(init);
            } catch (err) {
              safeObsError(err, { kind: 'render.physical_artifacts.onInit' });
            }
          },
        }
      : {}),
    onRing(spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      for (const taker of takers) {
        try {
          taker.setRing?.(spec);
        } catch {
          // Isolate ring propagation errors.
        }
      }
      pushToPass();
      try {
        baseOnRing?.(spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.physical_artifacts.onRing' });
      }
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesPhysicalArtifacts) : [];
      for (const taker of takers) {
        try {
          taker.setRing?.(spec);
        } catch {
          // Isolate ring propagation errors.
        }
      }
      pushToPass();
      try {
        baseOnPasses?.(passes, spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.physical_artifacts.onPasses' });
      }
    },
  };
}

export const attachRenderBridge = attachPhysicalArtifactsRenderBridge;

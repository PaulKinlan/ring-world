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

export function createPhysicalArtifactsSender(port: MessagePort): PhysicalArtifactsSender {
  let closed = false;
  const post = (payload: PhysicalArtifactsPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore send errors on closed or torn-down ports.
    }
  };
  return {
    send(key, items, reducedMotion) {
      if (typeof key !== 'string' || key.length === 0) return;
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
      post({ type: 'clear', ...(key ? { ringKey: key } : {}) });
    },
    close() {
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

function isPhysicalArtifactsPortMessage(raw: unknown): raw is PhysicalArtifactsPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Partial<PhysicalArtifactsPortMessage>;
  return (
    Object.hasOwn(candidate, PHYSICAL_ARTIFACTS_PORT_KEY) &&
    candidate.__arcwardPhysicalArtifactsPort === true &&
    Boolean(candidate.port) &&
    typeof (candidate.port as MessagePort).addEventListener === 'function'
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
        obs.error(err, { kind: 'render.physical_artifacts.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data as Partial<PhysicalArtifactsPortPayload> | null | undefined;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    if (raw.type === 'clear') {
      if (typeof raw.ringKey === 'string' && lastRingKey && raw.ringKey !== lastRingKey) return;
      lastRingKey = null;
      lastItems = [];
      pushToPass();
      return;
    }
    if (raw.type === 'setReducedMotion') {
      if (typeof raw.reducedMotion === 'boolean') {
        lastReducedMotion = raw.reducedMotion;
        pushToPass();
      }
      return;
    }
    if (raw.type !== 'setArtifacts') return;
    if (typeof raw.ringKey !== 'string' || raw.ringKey.length === 0) return;
    if (activeRingKey !== null && raw.ringKey !== activeRingKey) return;
    lastRingKey = raw.ringKey;
    lastItems = sanitizeArtifactRenderItems(raw.items);
    if (typeof raw.reducedMotion === 'boolean') {
      lastReducedMotion = raw.reducedMotion;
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

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (isPhysicalArtifactsPortMessage(ev?.data)) {
      bindPort(ev.data.port);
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
      for (const taker of takers) {
        try {
          taker.setRing?.(spec);
        } catch {
          // Isolate ring propagation errors.
        }
      }
      pushToPass();
      baseOnRing?.(spec);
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
      baseOnPasses?.(passes, spec);
    },
  };
}

export const attachRenderBridge = attachPhysicalArtifactsRenderBridge;

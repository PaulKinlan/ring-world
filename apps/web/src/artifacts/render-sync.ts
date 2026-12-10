// Lazy-loaded main-thread render sync for `?flags=physical-artifacts` (#194).
// Passively listens to live `arcward:physical-artifacts` snapshots emitted by `artifacts/boot.ts`
// (and optional `arcward:physical-artifacts-render` overrides) and streams sanitized
// `ArtifactRenderItem[]` + `prefers-reduced-motion` into `ArtifactsPass` via MessagePort.
import type { RingKey, RingPos, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { PHYSICAL_ARTIFACTS_EVENT, type PhysicalArtifactsPanelDetail } from '@arcward/ui';
import type { App } from '../app.ts';
import {
  type BridgedArtifactMaterial,
  type BridgedArtifactRenderItem,
  type BridgedArtifactScale,
  createPhysicalArtifactsSender,
  type PhysicalArtifactsSender,
  sanitizeArtifactRenderItems,
} from './render-bridge.ts';

export const PHYSICAL_ARTIFACTS_RENDER_EVENT = 'arcward:physical-artifacts-render';

export interface PhysicalArtifactsRenderOverrideDetail {
  readonly items?: readonly BridgedArtifactRenderItem[];
  readonly reducedMotion?: boolean;
}

export interface PhysicalArtifactsRenderController {
  refreshNow(): void;
  setArtifacts(items: readonly BridgedArtifactRenderItem[]): void;
  stop(): void;
}

export interface AttachPhysicalArtifactsRenderSyncOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: PhysicalArtifactsSender | null;
  readonly win?: Pick<Window, 'matchMedia' | 'addEventListener' | 'removeEventListener'>;
  readonly doc?: Pick<Document, 'addEventListener' | 'removeEventListener'>;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey {
  if (!spec || typeof spec !== 'object') return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function hashIdSeed(id: string | undefined, fallbackIndex: number): number {
  if (!id) return fallbackIndex + 1;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h & 0xffff) / 65535;
}

function parseChimeMaterialFromLabel(label: string | undefined): BridgedArtifactMaterial {
  if (!label) return 'brass';
  const lower = label.toLowerCase();
  if (lower.includes('glass')) return 'glass';
  if (lower.includes('stone')) return 'stone';
  if (lower.includes('reed')) return 'reed';
  return 'brass';
}

function parseChimeScaleFromLabel(label: string | undefined): BridgedArtifactScale {
  if (!label) return 'pentatonic';
  const lower = label.toLowerCase();
  if (lower.includes('dorian')) return 'dorian';
  if (lower.includes('lydian')) return 'lydian';
  if (lower.includes('harmonic')) return 'harmonic';
  return 'pentatonic';
}

function isFinitePos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const p = pos as Partial<RingPos>;
  return (
    typeof p.ts0 === 'number' &&
    Number.isFinite(p.ts0) &&
    typeof p.s === 'number' &&
    Number.isFinite(p.s) &&
    typeof p.u === 'number' &&
    Number.isFinite(p.u) &&
    typeof p.h === 'number' &&
    Number.isFinite(p.h)
  );
}

/** Converts live `PhysicalArtifactsPanelDetail.artifacts` entries into `ArtifactsPass` render items. */
export function mapUiArtifactsToRenderItems(
  detail: PhysicalArtifactsPanelDetail | null | undefined,
): BridgedArtifactRenderItem[] {
  if (detail?.active !== true || !Array.isArray(detail.artifacts)) return [];
  const out: BridgedArtifactRenderItem[] = [];
  for (let i = 0; i < detail.artifacts.length; i++) {
    const item = detail.artifacts[i];
    if (!item || !isFinitePos(item.pos)) continue;
    const patina =
      typeof item.patina === 'number' && Number.isFinite(item.patina)
        ? Math.min(1, Math.max(0, item.patina))
        : 0;
    if (item.kind === 'bottle') {
      out.push({
        id: item.id,
        kind: 'bottle',
        pos: item.pos,
        material: 'glass',
        state: item.bottleState === 'beached' ? 'beached' : 'drifting',
        patina,
        resonance: 0.35,
        seed: hashIdSeed(item.id, i),
      });
    } else if (item.kind === 'chime') {
      out.push({
        id: item.id,
        kind: 'chime',
        pos: item.pos,
        material: parseChimeMaterialFromLabel(item.label),
        scaleMode: parseChimeScaleFromLabel(item.label),
        patina,
        resonance: item.audible ? 0.92 : 0.28,
        seed: hashIdSeed(item.id, i),
      });
    }
  }
  return sanitizeArtifactRenderItems(out);
}

export function attachPhysicalArtifactsRenderSync(
  app: App,
  opts: AttachPhysicalArtifactsRenderSyncOptions = {},
): PhysicalArtifactsRenderController {
  const win =
    opts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<
          Window,
          'matchMedia' | 'addEventListener' | 'removeEventListener'
        >)
      : undefined);
  const doc =
    opts.doc ??
    (typeof globalThis.document !== 'undefined'
      ? (globalThis.document as Pick<Document, 'addEventListener' | 'removeEventListener'>)
      : undefined);
  const sender: PhysicalArtifactsSender | null =
    opts.renderSender ?? (opts.renderPort ? createPhysicalArtifactsSender(opts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;
  let latestItems: readonly BridgedArtifactRenderItem[] = [];
  const seenEvents = new WeakSet<Event>();

  let mql: MediaQueryList | null = null;
  const onMqlChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev.matches);
    sender?.setReducedMotion(reducedMotion);
  };

  if (typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = Boolean(mql.matches);
      mql.addEventListener?.('change', onMqlChange);
    } catch {
      mql = null;
    }
  }

  const pushState = (): void => {
    if (stopped || !sender) return;
    if (!activeKey && app?.spec) {
      activeKey = safeRingKey(app.spec);
    }
    if (!activeKey) return;
    sender.send(activeKey, latestItems, reducedMotion);
  };

  const onPanelEvent = (ev: Event): void => {
    if (stopped || seenEvents.has(ev)) return;
    seenEvents.add(ev);
    const detail = (ev as CustomEvent<PhysicalArtifactsPanelDetail>)?.detail;
    if (!detail || typeof detail !== 'object') return;
    latestItems = mapUiArtifactsToRenderItems(detail);
    pushState();
  };

  const onRenderOverrideEvent = (ev: Event): void => {
    if (stopped || seenEvents.has(ev)) return;
    seenEvents.add(ev);
    const detail = (ev as CustomEvent<PhysicalArtifactsRenderOverrideDetail>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (Array.isArray(detail.items)) {
      latestItems = sanitizeArtifactRenderItems(detail.items);
    }
    if (typeof detail.reducedMotion === 'boolean') {
      reducedMotion = detail.reducedMotion;
    }
    pushState();
  };

  doc?.addEventListener(PHYSICAL_ARTIFACTS_EVENT, onPanelEvent, { passive: true });
  win?.addEventListener(PHYSICAL_ARTIFACTS_EVENT, onPanelEvent, { passive: true });
  doc?.addEventListener(PHYSICAL_ARTIFACTS_RENDER_EVENT, onRenderOverrideEvent, { passive: true });
  win?.addEventListener(PHYSICAL_ARTIFACTS_RENDER_EVENT, onRenderOverrideEvent, { passive: true });

  const unsubRing = app?.onRingChange?.((next) => {
    if (stopped) return;
    activeKey = safeRingKey(next.spec);
    latestItems = [];
    pushState();
  });

  if (!activeKey && app?.started) {
    void app.started.then((ok) => {
      if (stopped || !ok || !app.spec) return;
      activeKey = safeRingKey(app.spec);
      pushState();
    });
  }

  pushState();

  return {
    refreshNow: pushState,
    setArtifacts(items) {
      if (stopped) return;
      latestItems = sanitizeArtifactRenderItems(items);
      pushState();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      unsubRing?.();
      mql?.removeEventListener?.('change', onMqlChange);
      doc?.removeEventListener(PHYSICAL_ARTIFACTS_EVENT, onPanelEvent);
      win?.removeEventListener(PHYSICAL_ARTIFACTS_EVENT, onPanelEvent);
      doc?.removeEventListener(PHYSICAL_ARTIFACTS_RENDER_EVENT, onRenderOverrideEvent);
      win?.removeEventListener(PHYSICAL_ARTIFACTS_RENDER_EVENT, onRenderOverrideEvent);
      sender?.clear(activeKey || undefined);
      sender?.close();
    },
  };
}

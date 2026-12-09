// Lazy-loaded `?flags=building` modular shelter snap-grid, enclosed-shelter detector,
// SoA render-buffer packer, and per-ring storage bridge (docs/tasks/web-building-flag.md, #1382).
import {
  deltaPosS,
  floorMod,
  fromAbsS,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { type BuildingStore, createBrowserBuildingStore } from './store.ts';
import {
  BUILDING_ACTION_EVENT,
  BUILDING_GRID_M,
  BUILDING_HUD_EVENT,
  BUILDING_MAX_PARTS,
  BUILDING_PART_KIND_ID,
  BUILDING_READY_EVENT,
  BUILDING_RENDER_EVENT,
  BUILDING_STEP_H_M,
  type BuildingActionDetail,
  type BuildingHudDetail,
  type BuildingPartInstanceBuffer,
  type BuildingPartKind,
  type BuildingPartRecord,
  type BuildingStateSnapshot,
  type EnclosedShelterStatus,
} from './types.ts';

const SHELTER_GROUP_RADIUS_M = 14;
const QUARTER_TURN_RAD = Math.PI * 0.5;
const TWO_PI = Math.PI * 2;

export interface BuildingBridgeController {
  readonly panelOpen: boolean;
  getState(): BuildingStateSnapshot;
  placePartAt(kind: BuildingPartKind, rawPos: RingPos, yawRad?: number): boolean;
  packNow(): BuildingPartInstanceBuffer;
  setPanelOpen(open: boolean): void;
  stop(): void;
}

export interface AttachBuildingOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly store?: BuildingStore;
}

/** Guards `Shift+B` against unshifted `KeyB` (cairns/share), modifiers, inputs, dialogs, and `.aw-clean`. */
export function shouldIgnoreBuildingHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== 'KeyB') return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (
    doc.documentElement?.classList?.contains('aw-clean') ||
    doc.querySelector?.('.aw-ui.aw-clean') !== null
  ) {
    return true;
  }
  return false;
}

/** Snaps `(s, u, h)` onto `2.0 m` horizontal / `1.5 m` vertical ring-wrapping grid seamlessly across `s = 0`. */
export function snapBuildingPos(
  pos: RingPos,
  spec: Pick<RingSpec, 'circumferenceM' | 'widthM'>,
  snapEnabled = true,
): RingPos {
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const halfW = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 1e6;
  const rawAbs = pos.ts0 * TILE_BASE_M + pos.s;
  const snappedAbs = snapEnabled ? Math.round(rawAbs / BUILDING_GRID_M) * BUILDING_GRID_M : rawAbs;
  const wrapped = fromAbsS(floorMod(snappedAbs, C), C);
  const rawU = Number.isFinite(pos.u) ? pos.u : 0;
  const snappedU = snapEnabled ? Math.round(rawU / BUILDING_GRID_M) * BUILDING_GRID_M : rawU;
  const clampedU = Math.max(-halfW, Math.min(halfW, snappedU));
  const rawH = Number.isFinite(pos.h) ? pos.h : 0;
  const snappedH = snapEnabled ? Math.round(rawH / BUILDING_STEP_H_M) * BUILDING_STEP_H_M : rawH;
  return { ts0: wrapped.ts0, s: wrapped.s, u: clampedU, h: snappedH };
}

function createInstanceBuffer(): BuildingPartInstanceBuffer {
  return {
    capacity: BUILDING_MAX_PARTS,
    count: 0,
    ts0: new Float64Array(BUILDING_MAX_PARTS),
    s: new Float32Array(BUILDING_MAX_PARTS),
    u: new Float64Array(BUILDING_MAX_PARTS),
    h: new Float32Array(BUILDING_MAX_PARTS),
    yawRad: new Float32Array(BUILDING_MAX_PARTS),
    partKindId: new Uint8Array(BUILDING_MAX_PARTS),
    scaleX: new Float32Array(BUILDING_MAX_PARTS),
    scaleY: new Float32Array(BUILDING_MAX_PARTS),
    scaleZ: new Float32Array(BUILDING_MAX_PARTS),
    enclosed: new Uint8Array(BUILDING_MAX_PARTS),
    patina: new Float32Array(BUILDING_MAX_PARTS),
    seed: new Uint32Array(BUILDING_MAX_PARTS),
  };
}

function hashPartSeed(seq: number, kindId: number, ts0: number, u: number): number {
  let h = (2166136261 ^ seq ^ (kindId * 374761393)) >>> 0;
  h = Math.imul(h ^ (Math.floor(ts0) | 0), 16777619) >>> 0;
  h = Math.imul(h ^ (Math.round(u) | 0), 2246822519) >>> 0;
  return h || 1;
}

function emitEvent(doc: Pick<Document, 'dispatchEvent'>, type: string, detail: unknown): void {
  if (typeof CustomEvent === 'function') {
    doc.dispatchEvent(new CustomEvent(type, { detail }));
  } else {
    doc.dispatchEvent({ type, detail } as unknown as Event);
  }
}

function computeEnclosedShelter(
  parts: readonly BuildingPartRecord[],
  circumferenceM: number,
): EnclosedShelterStatus {
  if (parts.length === 0) {
    return {
      sheltered: false,
      shelterCenter: null,
      radiusM: 0,
      wallCount: 0,
      roofCount: 0,
    };
  }

  let wallCount = 0;
  let roofCount = 0;
  let hasBeacon = false;
  let anchor: RingPos | null = null;

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.kind === 'shelter-beacon') {
      anchor = p.pos;
      hasBeacon = true;
      break;
    }
    if (!anchor && (p.kind === 'stone-wall' || p.kind === 'roof-slate')) {
      anchor = p.pos;
    }
  }
  if (!anchor) anchor = parts[0]?.pos ?? null;
  if (!anchor) {
    return {
      sheltered: false,
      shelterCenter: null,
      radiusM: 0,
      wallCount: 0,
      roofCount: 0,
    };
  }

  let maxR = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    const ds = deltaPosS(anchor, p.pos, circumferenceM);
    const du = p.pos.u - anchor.u;
    const d = Math.hypot(ds, du);
    if (d > SHELTER_GROUP_RADIUS_M) continue;
    if (d > maxR) maxR = d;
    if (p.kind === 'stone-wall') wallCount++;
    if (p.kind === 'roof-slate') roofCount++;
  }

  const sheltered = wallCount >= 3 && roofCount >= 1 && (hasBeacon || wallCount >= 4);
  return {
    sheltered,
    shelterCenter: sheltered ? anchor : null,
    radiusM: Math.round(maxR * 10) / 10,
    wallCount,
    roofCount,
  };
}

/** Attaches the `?flags=building` modular snap-grid bridge cleanly to `app`. */
export function attachBuildingBridge(
  app: App,
  opts: AttachBuildingOptions = {},
): BuildingBridgeController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const store = opts.store ?? createBrowserBuildingStore();

  let stopped = false;
  let panelOpen = false;
  let selectedKind: BuildingPartKind = 'stone-wall';
  let snapEnabled = true;
  let yawRad = 0;
  let currentSpec: RingSpec | undefined = app.spec;
  let currentKey = '';
  let parts: BuildingPartRecord[] = [];
  let shelter: EnclosedShelterStatus = {
    sheltered: false,
    shelterCenter: null,
    radiusM: 0,
    wallCount: 0,
    roofCount: 0,
  };
  let wasSheltered = false;
  const buffer = createInstanceBuffer();
  let lastHud: BuildingHudDetail | null = null;

  function packNow(): BuildingPartInstanceBuffer {
    const count = Math.min(BUILDING_MAX_PARTS, parts.length);
    buffer.count = count;
    const encFlag = shelter.sheltered ? 1 : 0;
    for (let i = 0; i < count; i++) {
      const rec = parts[i];
      if (!rec) continue;
      buffer.ts0[i] = rec.pos.ts0;
      buffer.s[i] = rec.pos.s;
      buffer.u[i] = rec.pos.u;
      buffer.h[i] = rec.pos.h;
      buffer.yawRad[i] = rec.yawRad;
      buffer.partKindId[i] = BUILDING_PART_KIND_ID[rec.kind];
      buffer.scaleX[i] = rec.scaleX;
      buffer.scaleY[i] = rec.scaleY;
      buffer.scaleZ[i] = rec.scaleZ;
      buffer.enclosed[i] = encFlag;
      buffer.patina[i] = rec.patina;
      buffer.seed[i] = rec.seed;
    }
    return buffer;
  }

  function buildState(): BuildingStateSnapshot {
    return {
      active: Boolean(currentSpec),
      ringKey: currentKey,
      count: parts.length,
      enclosedShelter: shelter,
      parts: buffer,
    };
  }

  function buildHudDetail(): BuildingHudDetail {
    return {
      active: Boolean(currentSpec),
      openPanel: panelOpen,
      ringKey: currentKey,
      selectedKind,
      snapEnabled,
      yawRad,
      count: parts.length,
      maxParts: BUILDING_MAX_PARTS,
      enclosedShelter: shelter,
    };
  }

  function recomputeAndPublish(emitRender = true): void {
    const C = currentSpec?.circumferenceM ?? 1;
    shelter = computeEnclosedShelter(parts, C);
    if (shelter.sheltered && !wasSheltered) {
      obs.event('building.shelter.enclosed', {
        walls: shelter.wallCount,
        roofs: shelter.roofCount,
      });
    }
    wasSheltered = shelter.sheltered;
    packNow();

    const hud = buildHudDetail();
    lastHud = hud;
    if (doc) {
      emitEvent(doc, BUILDING_HUD_EVENT, hud);
      if (emitRender) {
        emitEvent(doc, BUILDING_RENDER_EVENT, buildState());
      }
    }
  }

  function loadForRing(spec: RingSpec | undefined): void {
    currentSpec = spec;
    if (!spec) {
      currentKey = '';
      parts = [];
      wasSheltered = false;
      recomputeAndPublish(true);
      return;
    }
    currentKey = ringKey(spec);
    const saved = store.load(currentKey);
    parts = [...saved.parts];
    wasSheltered = false;
    recomputeAndPublish(true);
  }

  function placePartAt(kind: BuildingPartKind, rawPos: RingPos, partYawRad = yawRad): boolean {
    if (stopped || !currentSpec || parts.length >= BUILDING_MAX_PARTS) return false;
    const snapped = snapBuildingPos(rawPos, currentSpec, snapEnabled);
    const seq = parts.length + 1;
    const rec: BuildingPartRecord = {
      id: `bld:${seq}`,
      kind,
      pos: snapped,
      yawRad: ((partYawRad % TWO_PI) + TWO_PI) % TWO_PI,
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
      patina: 0,
      seed: hashPartSeed(seq, BUILDING_PART_KIND_ID[kind], snapped.ts0, snapped.u),
    };
    parts.push(rec);
    store.save({ version: 1, ringKey: currentKey, parts });
    obs.event('building.part.placed', { kind, count: parts.length });
    recomputeAndPublish(true);
    return true;
  }

  function setPanelOpen(open: boolean): void {
    if (stopped) return;
    panelOpen = open;
    recomputeAndPublish(false);
  }

  const onReady = (): void => {
    if (stopped || !doc) return;
    emitEvent(doc, BUILDING_HUD_EVENT, lastHud ?? buildHudDetail());
  };

  const onAction = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<BuildingActionDetail>).detail;
    if (!detail || typeof detail !== 'object') return;
    if (detail.action === 'select-kind') {
      selectedKind = detail.kind;
      recomputeAndPublish(false);
    } else if (detail.action === 'place-part') {
      const view = app.readCurrentView?.() ?? app.readLiveView?.();
      if (view) placePartAt(selectedKind, view.pos, yawRad);
    } else if (detail.action === 'rotate-part') {
      const d = detail.deltaRad ?? QUARTER_TURN_RAD;
      yawRad = (((yawRad + d) % TWO_PI) + TWO_PI) % TWO_PI;
      recomputeAndPublish(false);
    } else if (detail.action === 'toggle-snap') {
      snapEnabled = !snapEnabled;
      recomputeAndPublish(false);
    } else if (detail.action === 'remove-last') {
      if (parts.length > 0) {
        parts.pop();
        store.save({ version: 1, ringKey: currentKey, parts });
        obs.event('building.part.removed', { count: parts.length });
        recomputeAndPublish(true);
      }
    } else if (detail.action === 'clear-ring') {
      parts = [];
      store.save({ version: 1, ringKey: currentKey, parts });
      obs.event('building.ring.cleared', {});
      recomputeAndPublish(true);
    } else if (detail.action === 'close') {
      setPanelOpen(false);
    }
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreBuildingHotkey(ev, doc)) return;
    ev.preventDefault();
    setPanelOpen(!panelOpen);
  };

  doc?.addEventListener(BUILDING_READY_EVENT, onReady as EventListener);
  doc?.addEventListener(BUILDING_ACTION_EVENT, onAction as EventListener);
  win?.addEventListener('keydown', onKeyDown as EventListener);

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    loadForRing(next.spec);
  });

  loadForRing(app.spec);

  return {
    get panelOpen() {
      return panelOpen;
    },
    getState: buildState,
    placePartAt,
    packNow,
    setPanelOpen,
    stop() {
      if (stopped) return;
      stopped = true;
      offRing?.();
      doc?.removeEventListener(BUILDING_READY_EVENT, onReady as EventListener);
      doc?.removeEventListener(BUILDING_ACTION_EVENT, onAction as EventListener);
      win?.removeEventListener('keydown', onKeyDown as EventListener);
      if (doc) {
        emitEvent(doc, BUILDING_HUD_EVENT, {
          active: false,
          ringKey: currentKey,
          selectedKind,
          snapEnabled,
          yawRad,
          count: 0,
          maxParts: BUILDING_MAX_PARTS,
          enclosedShelter: {
            sheltered: false,
            shelterCenter: null,
            radiusM: 0,
            wallCount: 0,
            roofCount: 0,
          },
        });
        emitEvent(doc, BUILDING_RENDER_EVENT, {
          active: false,
          ringKey: currentKey,
          count: 0,
          enclosedShelter: shelter,
          parts: createInstanceBuffer(),
        });
      }
    },
  };
}

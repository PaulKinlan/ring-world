// Lazy ?flags=caves-lighting Web Coordinator (`web-caves-lighting-flag`, #1421, #1312):
// Evaluates `@arcward/worldgen` cave entrances/starwells (`caveEntrancesNear`), surface ground
// elevation (`heightAt`), and live cave SDF skylight attenuation (`caveSampleInto`) at 10 Hz,
// manages guarded `Shift+C` suit-headlamp toggling, and streams render telemetry to
// `CavesLightingPass` over a zero-`@arcward/core` MessagePort bridge.
import { absS, deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  type CaveEntrance,
  type CaveSample,
  caveEntrancesNear,
  caveSampleInto,
  createCaveSample,
  heightAt,
  type RingContext,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  type CavePointLightRenderItem,
  type CaveShaftRenderItem,
  type CavesLightingRenderState,
  type CavesLightingSender,
  createCavesLightingSender,
  type SuitHeadlampRenderState,
} from './render-bridge.ts';

/** Collision-free shortcut toggling the player's suit headlamp (`Shift+C`). */
export const CAVE_HEADLAMP_TOGGLE_CODE = 'KeyC';
/** Default probing cadence when caves-lighting is active (10 Hz). */
export const CAVES_LIGHTING_POLL_MS = 100;
/** Radius around player to gather cave entrances & starwells, metres. */
export const CAVE_ENTRANCE_SCAN_RADIUS_M = 2048;
/** Minimum move before re-running `caveEntrancesNear`, metres. */
export const CAVE_SCAN_HYSTERESIS_M = 120;
/** Maximum shafts passed downstream matching `MAX_CAVE_SHAFTS = 8`. */
export const MAX_CAVE_SHAFTS = 8;
/** Maximum placed point lights matching `MAX_CAVE_POINT_LIGHTS = 4`. */
export const MAX_CAVE_POINT_LIGHTS = 4;

const SURFACE_CACHE_HYSTERESIS_M = 1.0;
const AUTO_LAMP_ENCLOSURE_THRESHOLD = 0.18;
const AUTO_LAMP_DEPTH_M = 2.2;

export interface CavesLightingSnapshot {
  readonly active: boolean;
  readonly surfaceHeightM: number;
  readonly depthBelowM: number;
  readonly enclosure: number;
  readonly skylightFactor: number;
  readonly shafts: readonly CaveShaftRenderItem[];
  readonly pointLights: readonly CavePointLightRenderItem[];
  readonly headlamp: SuitHeadlampRenderState;
  readonly headlampMode: 'auto' | 'on' | 'off';
}

export interface CavesLightingBootHandle {
  stop(): void;
  sampleNow(): CavesLightingSnapshot | null;
  toggleHeadlamp(): boolean;
  placeLampAtPlayer(colorRgb?: readonly [number, number, number]): boolean;
  clearPointLights(): void;
  getSnapshot(): CavesLightingSnapshot;
}

export interface AttachCavesLightingOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly renderPort?: MessagePort | null;
  /** Interval override in ms (`0` disables timer in deterministic unit tests). */
  readonly intervalMs?: number;
  /** Optional test seam overriding terrain surface height lookup. */
  readonly getGroundHeightM?: (spec: RingSpec, pos: RingPos) => number;
  /** Optional test seam overriding cave entrance list. */
  readonly entrancesOverride?: readonly CaveEntrance[] | null;
  /** Optional callback receiving computed `CavesLightingRenderState` payloads. */
  readonly onRenderState?: (state: CavesLightingRenderState | null) => void;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(1, v);
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Guards `Shift+C` so headlamp toggle never clobbers plain `KeyC` crouch, `Shift+F` flag-hub,
 * modifiers (`Ctrl`/`Meta`/`Alt`), repeat, typing inputs, open `<dialog>`, or `.aw-clean`.
 */
export function shouldIgnoreCavesHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== CAVE_HEADLAMP_TOGGLE_CODE) return true;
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

function toShaftItem(ent: CaveEntrance): CaveShaftRenderItem {
  return {
    kind: ent.kind,
    absS: absS(ent.pos),
    u: ent.pos.u,
    surfaceH: ent.topHM,
    floorH: ent.bottomHM,
    radiusM: ent.radiusM,
    intensity: ent.kind === 'starwell' ? 1.15 : 1.0,
  };
}

/**
 * Attaches the lazy `?flags=caves-lighting` cave entrance scanner, SDF skylight probe,
 * `Shift+C` suit-headlamp toggle, and `MessagePort` render bridge to `app`.
 */
export function attachCavesLightingBoot(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachCavesLightingOptions = {},
): CavesLightingBootHandle {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  let activeSpec: RingSpec | undefined = app.spec;

  if (!activeSpec) {
    return {
      stop() {},
      sampleNow: () => null,
      toggleHeadlamp: () => false,
      placeLampAtPlayer: () => false,
      clearPointLights: () => {},
      getSnapshot: () => ({
        active: false,
        surfaceHeightM: 0,
        depthBelowM: 0,
        enclosure: 0,
        skylightFactor: 0,
        shafts: [],
        pointLights: [],
        headlamp: { enabled: false, radiusM: 28, intensity: 1.4, colorRgb: [1, 0.94, 0.85] },
        headlampMode: 'auto',
      }),
    };
  }

  let stopped = false;
  let ctx: RingContext | null = null;
  let lastEntranceScanPos: RingPos | null = null;
  let cachedShafts: readonly CaveShaftRenderItem[] = [];
  let lastGroundPos: RingPos | null = null;
  let cachedGroundH = 0;
  let headlampMode: 'auto' | 'on' | 'off' = 'auto';
  const placedLights: CavePointLightRenderItem[] = [];
  const sampleScratch: CaveSample = createCaveSample();

  const renderSender: CavesLightingSender | null = opts.renderPort
    ? createCavesLightingSender(opts.renderPort)
    : null;

  let lastSnapshot: CavesLightingSnapshot = {
    active: true,
    surfaceHeightM: 0,
    depthBelowM: 0,
    enclosure: 0,
    skylightFactor: 0,
    shafts: [],
    pointLights: [],
    headlamp: {
      enabled: false,
      radiusM: 28,
      intensity: 1.4,
      colorRgb: [1.0, 0.94, 0.85],
      focus: 0.4,
    },
    headlampMode: 'auto',
  };

  const getCtx = (spec: RingSpec): RingContext => {
    if (!ctx || ctx.spec !== spec) ctx = sharedMainRingContext(spec);
    return ctx;
  };

  const readPos = (): RingPos => {
    const live = app.readLiveView?.();
    if (live && isFinitePos(live.pos)) return live.pos;
    const cur = app.readCurrentView?.();
    if (cur && isFinitePos(cur.pos)) return cur.pos;
    return { ts0: 0, s: 0, u: 0, h: 12 };
  };

  const evalGroundH = (spec: RingSpec, pos: RingPos): number => {
    if (opts.getGroundHeightM) return opts.getGroundHeightM(spec, pos);
    if (
      lastGroundPos &&
      Math.abs(deltaPosS(lastGroundPos, pos, spec.circumferenceM)) < SURFACE_CACHE_HYSTERESIS_M &&
      Math.abs(lastGroundPos.u - pos.u) < SURFACE_CACHE_HYSTERESIS_M
    ) {
      return cachedGroundH;
    }
    const h = heightAt(getCtx(spec), pos.ts0, pos.s, pos.u);
    cachedGroundH = Number.isFinite(h) ? h : 0;
    lastGroundPos = { ...pos };
    return cachedGroundH;
  };

  const refreshShafts = (spec: RingSpec, pos: RingPos, force: boolean): void => {
    if (opts.entrancesOverride !== undefined && opts.entrancesOverride !== null) {
      cachedShafts = opts.entrancesOverride.slice(0, MAX_CAVE_SHAFTS).map(toShaftItem);
      return;
    }
    if (
      !force &&
      lastEntranceScanPos &&
      Math.hypot(
        deltaPosS(lastEntranceScanPos, pos, spec.circumferenceM),
        lastEntranceScanPos.u - pos.u,
      ) < CAVE_SCAN_HYSTERESIS_M
    ) {
      return;
    }
    const c = getCtx(spec);
    const nearby = caveEntrancesNear(c, pos, CAVE_ENTRANCE_SCAN_RADIUS_M);
    cachedShafts = nearby.slice(0, MAX_CAVE_SHAFTS).map(toShaftItem);
    lastEntranceScanPos = { ...pos };
  };

  const emitState = (spec: RingSpec, state: CavesLightingRenderState | null): void => {
    opts.onRenderState?.(state);
    if (!renderSender) return;
    const rk = ringKey(spec);
    if (!state) {
      renderSender.clear(rk);
    } else {
      renderSender.send(rk, state);
    }
  };

  const sampleNow = (forceShaftScan = false): CavesLightingSnapshot | null => {
    if (stopped || !activeSpec) return null;
    const spec = activeSpec;
    const pos = readPos();
    const surfaceH = evalGroundH(spec, pos);
    const depthBelowM = Math.max(0, surfaceH - pos.h);

    refreshShafts(spec, pos, forceShaftScan);

    let minFloorH = surfaceH - 600;
    for (const sh of cachedShafts) {
      if (sh.floorH - 1 < minFloorH) minFloorH = sh.floorH - 1;
    }
    const foundationH = Math.min(-64, minFloorH);

    let skylightFactor = 0;
    let rawEnclosure = 0;
    if (depthBelowM > 1.0) {
      const c = getCtx(spec);
      caveSampleInto(c, pos.ts0, pos.s, pos.u, pos.h, surfaceH, foundationH, sampleScratch);
      skylightFactor = clamp01(sampleScratch.skylightFactor);
      const depthFactor = clamp01((depthBelowM - 1.2) / 14);
      const shaftBrightening = 1 - 0.55 * skylightFactor;
      rawEnclosure = clamp01(depthFactor * shaftBrightening);
    }

    const autoEnabled =
      rawEnclosure >= AUTO_LAMP_ENCLOSURE_THRESHOLD || depthBelowM >= AUTO_LAMP_DEPTH_M;
    const lampEnabled = headlampMode === 'on' ? true : headlampMode === 'off' ? false : autoEnabled;

    const headlamp: SuitHeadlampRenderState = {
      enabled: lampEnabled,
      radiusM: 28,
      intensity: 1.4,
      colorRgb: [1.0, 0.94, 0.85],
      focus: 0.4,
    };

    const renderState: CavesLightingRenderState = {
      surfaceHeightM: surfaceH,
      enclosure: rawEnclosure,
      shafts: cachedShafts,
      pointLights: placedLights,
      headlamp,
    };

    lastSnapshot = {
      active: true,
      surfaceHeightM: surfaceH,
      depthBelowM,
      enclosure: rawEnclosure,
      skylightFactor,
      shafts: cachedShafts,
      pointLights: [...placedLights],
      headlamp,
      headlampMode,
    };

    emitState(spec, renderState);
    return lastSnapshot;
  };

  const toggleHeadlamp = (): boolean => {
    if (stopped) return false;
    const nextEnabled = !lastSnapshot.headlamp.enabled;
    headlampMode = nextEnabled ? 'on' : 'off';
    obs.event('caves_lighting.headlamp.toggled', { enabled: nextEnabled, mode: headlampMode });
    sampleNow(false);
    return nextEnabled;
  };

  const placeLampAtPlayer = (
    colorRgb: readonly [number, number, number] = [1.0, 0.72, 0.38],
  ): boolean => {
    if (stopped || !activeSpec) return false;
    const pos = readPos();
    if (placedLights.length >= MAX_CAVE_POINT_LIGHTS) {
      placedLights.shift();
    }
    placedLights.push({
      absS: absS(pos),
      u: pos.u,
      h: pos.h,
      radiusM: 20,
      colorRgb,
      intensity: 1.6,
      phaseRad: placedLights.length * 1.37,
    });
    obs.event('caves_lighting.lamp.placed', { count: placedLights.length });
    sampleNow(false);
    return true;
  };

  const clearPointLights = (): void => {
    if (placedLights.length === 0) return;
    placedLights.length = 0;
    sampleNow(false);
  };

  const onKeyDown = (ev: Event): void => {
    if (stopped || !doc) return;
    const ke = ev as KeyboardEvent;
    if (shouldIgnoreCavesHotkey(ke, doc)) return;
    ke.preventDefault();
    toggleHeadlamp();
  };

  win?.addEventListener('keydown', onKeyDown, true);

  const removeRingChange = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    if (activeSpec) emitState(activeSpec, null);
    activeSpec = next.spec;
    ctx = null;
    lastEntranceScanPos = null;
    lastGroundPos = null;
    cachedShafts = [];
    placedLights.length = 0;
    headlampMode = 'auto';
    sampleNow(true);
  });

  // Initial sample.
  sampleNow(true);

  const intervalMs = opts.intervalMs ?? CAVES_LIGHTING_POLL_MS;
  const timerId =
    intervalMs > 0 && win
      ? win.setInterval(() => {
          sampleNow(false);
        }, intervalMs)
      : undefined;

  return {
    sampleNow: () => sampleNow(false),
    toggleHeadlamp,
    placeLampAtPlayer,
    clearPointLights,
    getSnapshot: () => lastSnapshot,
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (timerId !== undefined && win) {
        win.clearInterval(timerId);
      }
      removeRingChange?.();
      win?.removeEventListener('keydown', onKeyDown, true);
      if (activeSpec) emitState(activeSpec, null);
      renderSender?.close();
    },
  };
}

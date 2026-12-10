// WebMCP v4 pure helpers for the 12th (`arcward_get_world_catalog`) and 13th
// (`arcward_navigate_habitat`) in-browser agent tools (`?flags=webmcp`).
// Zero DOM / WebGPU dependencies; 100% deterministic and Option B even/odd band safe.
import {
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type RingEnds,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { listWorldGenerators, type WorldGenerator } from '@arcward/worldgen';
import type { App } from '../app.ts';
import {
  classifyWebMcpHabitatStrip,
  resolveWebMcpOptionBBands,
  safeWebMcpAbsS,
} from './habitat.ts';
import type {
  WebMcpHabitatClass,
  WebMcpNavigateHabitatResponse,
  WebMcpWorldCatalogActiveWorld,
  WebMcpWorldCatalogGeneratorEntry,
  WebMcpWorldCatalogResponse,
} from './types.ts';

function round1(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function round3(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 1_000) / 1_000 : 0;
}

/** Classifies the active world's habitat geometry class (`Ringworld` / `Island Three` / `Rama`). */
export function resolveWebMcpHabitatClass(spec: Readonly<RingSpec>): WebMcpHabitatClass {
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  if (ends !== 'caps') return 'Ringworld';
  if (spec.ringClass === 'rama' || (spec.radiusM >= 6_000 && spec.gravityG <= 0.8)) {
    return 'Rama';
  }
  return 'Island Three';
}

/**
 * Normalizes Option B cylinder bands (even `6`, odd `3`, and defaulted `oneill-banded-v1` ->
 * `6` alternating `3L+3W` strips). Returns `{ stripCount: 1, landStripCount: 1, windowStripCount: 0 }`
 * on non-banded worlds.
 */
export function normalizeOptionBStrips(spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'>): {
  readonly stripCount: number;
  readonly landStripCount: number;
  readonly windowStripCount: number;
} {
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const rawBands = resolveWebMcpOptionBBands(spec);
  if (ends !== 'caps' || rawBands <= 1) {
    return { stripCount: 1, landStripCount: 1, windowStripCount: 0 };
  }
  const stripCount = rawBands % 2 === 0 ? rawBands : rawBands * 2;
  const half = stripCount / 2;
  return { stripCount, landStripCount: half, windowStripCount: half };
}

function mapGeneratorEntry(gen: WorldGenerator): WebMcpWorldCatalogGeneratorEntry {
  const supportsEnds: readonly RingEnds[] = [...gen.supportsEnds];
  return {
    id: gen.id,
    label: gen.label,
    summary: gen.summary,
    supportsEnds,
    supportsRim: supportsEnds.includes('rim'),
    supportsCaps: supportsEnds.includes('caps'),
    defaultBands: gen.id.includes('banded') ? 6 : 1,
  };
}

/**
 * Builds the 12th WebMCP tool (`arcward_get_world_catalog`) response dynamically from
 * `@arcward/worldgen`'s live registry alongside the active world's habitat & Option B strip state.
 */
export function buildWebMcpDetailedWorldCatalog(
  app: Pick<App, 'spec' | 'address' | 'readLiveView' | 'readCurrentView'> | null | undefined,
): WebMcpWorldCatalogResponse {
  const generators = listWorldGenerators().map(mapGeneratorEntry);
  const spec = app?.spec ?? null;
  let activeWorld: WebMcpWorldCatalogActiveWorld | null = null;

  if (spec) {
    let view: { readonly pos?: RingPos } | null = null;
    try {
      view = app?.readLiveView?.() ?? null;
    } catch {
      view = null;
    }
    if (!view) {
      try {
        view = app?.readCurrentView?.() ?? null;
      } catch {
        view = null;
      }
    }
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
    const bands = resolveWebMcpOptionBBands(spec);
    const strips = normalizeOptionBStrips(spec);
    const { stripStatus, stripIndex } = classifyWebMcpHabitatStrip(spec, pos);
    activeWorld = {
      ring: app?.address?.ring ?? '',
      habitatClass: resolveWebMcpHabitatClass(spec),
      ends,
      bands,
      normalizedStripCount: strips.stripCount,
      landStripCount: strips.landStripCount,
      windowStripCount: strips.windowStripCount,
      generator: spec.generator ?? DEFAULT_WORLD_GENERATOR,
      radiusM: round1(spec.radiusM),
      interiorDiameterM: round1(spec.radiusM * 2),
      widthM: round1(spec.widthM),
      circumferenceM: round1(spec.circumferenceM),
      gravityG: round3(spec.gravityG),
      currentStripStatus: stripStatus,
      currentStripIndex: stripIndex,
    };
  }

  return {
    generatorCount: generators.length,
    generators,
    activeWorld,
  };
}

export interface NavigateHabitatInput {
  readonly s?: number;
  readonly u?: number;
  readonly altitudeM?: number;
  readonly mode?: 'walk' | 'fly';
  readonly avoidWindowStrips?: boolean;
  readonly landStripIndex?: number;
}

export type NavigateHabitatOutcome =
  | { readonly ok: true; readonly result: WebMcpNavigateHabitatResponse }
  | { readonly ok: false; readonly error: string };

function absSToTileAndLocal(
  absS: number,
  circumferenceM: number,
): { readonly ts0: number; readonly s: number } {
  const safeC =
    Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : TILE_BASE_M;
  const wrapped = floorMod(absS, safeC);
  const tilesAround = Math.max(1, Math.round(safeC / TILE_BASE_M));
  const rawTile = Math.floor(wrapped / TILE_BASE_M);
  const ts0 = floorMod(rawTile, tilesAround);
  const s = round2(wrapped - rawTile * TILE_BASE_M);
  return { ts0, s };
}

/**
 * Resolves safe target pose, Option B land-strip snapping, end-cap/rim clamping, and cylinder
 * interior ceiling clamping for the 13th WebMCP tool (`arcward_navigate_habitat`).
 */
export function planWebMcpHabitatNavigation(
  spec: Readonly<RingSpec>,
  currentPos: Readonly<RingPos>,
  input: Readonly<NavigateHabitatInput>,
  sampleGroundH?: (ts0: number, s: number, u: number) => number,
): NavigateHabitatOutcome {
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const isCylinder = ends === 'caps';
  const strips = normalizeOptionBStrips(spec);
  const isBanded = isCylinder && strips.windowStripCount > 0;
  const avoidWindowStrips = input.avoidWindowStrips !== false;
  const circ = spec.circumferenceM;

  let targetAbsS: number;
  if (input.landStripIndex !== undefined) {
    if (
      !Number.isSafeInteger(input.landStripIndex) ||
      input.landStripIndex < 0 ||
      input.landStripIndex >= strips.landStripCount
    ) {
      return {
        ok: false,
        error: `landStripIndex must be an integer in [0, ${strips.landStripCount - 1}] for this habitat.`,
      };
    }
    const stripWidthM = circ / strips.stripCount;
    const targetStripIdx = isBanded ? input.landStripIndex * 2 : 0;
    targetAbsS = floorMod((targetStripIdx + 0.5) * stripWidthM, circ);
  } else if (input.s !== undefined) {
    if (typeof input.s !== 'number' || !Number.isFinite(input.s)) {
      return { ok: false, error: 's must be a finite number.' };
    }
    targetAbsS = floorMod(input.s, circ);
  } else {
    targetAbsS = safeWebMcpAbsS(currentPos, circ);
  }

  if (input.u !== undefined && (typeof input.u !== 'number' || !Number.isFinite(input.u))) {
    return { ok: false, error: 'u must be a finite number.' };
  }
  if (
    input.altitudeM !== undefined &&
    (typeof input.altitudeM !== 'number' || !Number.isFinite(input.altitudeM))
  ) {
    return { ok: false, error: 'altitudeM must be a finite number.' };
  }

  let snappedFromWindow = false;
  if (isBanded && avoidWindowStrips && circ > 0) {
    const stripWidthM = circ / strips.stripCount;
    const rawStripIdx = Math.floor((targetAbsS / circ) * strips.stripCount) % strips.stripCount;
    if (rawStripIdx % 2 === 1) {
      const posInStrip = targetAbsS - rawStripIdx * stripWidthM;
      const goPrev = posInStrip < stripWidthM * 0.5;
      const targetStrip = floorMod(goPrev ? rawStripIdx - 1 : rawStripIdx + 1, strips.stripCount);
      const insetM = stripWidthM * (goPrev ? 0.85 : 0.15);
      targetAbsS = floorMod(targetStrip * stripWidthM + insetM, circ);
      snappedFromWindow = true;
    }
  }

  const marginM = Math.min(200, spec.widthM * 0.1);
  const maxAbsU = Math.max(0, spec.widthM * 0.5 - marginM);
  const safeCurU = Number.isFinite(currentPos.u) ? currentPos.u : 0;
  const safeCurH = Number.isFinite(currentPos.h) ? currentPos.h : 0;
  const requestedU = input.u !== undefined ? input.u : safeCurU;
  const targetU = round2(Math.max(-maxAbsU, Math.min(maxAbsU, requestedU)));
  const clampedU = input.u !== undefined && Math.abs(targetU - input.u) > 0.01;

  const { ts0, s: localS } = absSToTileAndLocal(targetAbsS, circ);
  let rawGround = safeCurH;
  if (sampleGroundH) {
    try {
      rawGround = sampleGroundH(ts0, localS, targetU);
    } catch {
      rawGround = safeCurH;
    }
  }
  const groundH = Number.isFinite(rawGround) ? rawGround : 0;

  const mode: 'walk' | 'fly' =
    input.mode === 'walk' || input.mode === 'fly'
      ? input.mode
      : input.altitudeM !== undefined && input.altitudeM > 5
        ? 'fly'
        : 'walk';

  const maxFlyH = isCylinder ? spec.radiusM * 0.85 : Math.max(50_000, spec.radiusM * 0.25);
  let targetH: number;
  let clampedAltitude = false;
  if (mode === 'walk') {
    const walkFloor = Math.max(0, groundH) + 1.7;
    if (input.altitudeM !== undefined && input.altitudeM > walkFloor + 0.5) {
      clampedAltitude = true;
    }
    targetH = round2(walkFloor);
  } else {
    const desiredH =
      input.altitudeM !== undefined
        ? Math.max(groundH + 2, input.altitudeM)
        : Math.max(safeCurH, groundH + 20);
    if (desiredH > maxFlyH) {
      targetH = round2(maxFlyH);
      clampedAltitude = true;
    } else {
      targetH = round2(desiredH);
    }
  }

  const pos: RingPos = { ts0, s: localS, u: targetU, h: targetH };
  const stripInfo = classifyWebMcpHabitatStrip(spec, pos);
  const landStripIndex =
    stripInfo.stripStatus === 'land'
      ? Math.floor(stripInfo.stripIndex / 2)
      : stripInfo.stripStatus === 'continuous'
        ? 0
        : null;

  return {
    ok: true,
    result: {
      mode,
      pos,
      s: round2(safeWebMcpAbsS(pos, circ)),
      u: targetU,
      h: targetH,
      habitatClass: resolveWebMcpHabitatClass(spec),
      stripStatus: stripInfo.stripStatus,
      stripIndex: stripInfo.stripIndex,
      landStripIndex,
      snappedFromWindow,
      clampedU,
      clampedAltitude,
    },
  };
}

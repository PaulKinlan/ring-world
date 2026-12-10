// O'Neill Cylinder & Open Ring habitat geometry inspector + world generator/preset catalog
// for WebMCP v2 (`?flags=webmcp`). Matches Remote MCP v2 (`#2508`) and `#3109`/`#3112` Option B
// strip-phase conventions (`floor(f * bands) % 2 === 0` -> land, `=== 1` -> window).
import {
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type RingEnds,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { axialMicrogravityState, cylinderRimSpeedMps } from '@arcward/sim';
import { listWorldGenerators, type WorldGenerator } from '@arcward/worldgen';
import type {
  WebMcpActiveWorldSummary,
  WebMcpHabitatInfo,
  WebMcpHabitatStripStatus,
  WebMcpWorldGeneratorInfo,
  WebMcpWorldGeneratorsResponse,
  WebMcpWorldPresetInfo,
} from './types.ts';

const TWO_PI = Math.PI * 2;

function round1(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const r = Math.round(v * 10) / 10;
  return r === 0 ? 0 : r;
}

function round3(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const r = Math.round(v * 1_000) / 1_000;
  return r === 0 ? 0 : r;
}

/** Computes wrapped circumferential coordinate `absS` in `[0, circumferenceM)` safely. */
export function safeWebMcpAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const safeTs0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(safeTs0, tilesPerRing) : 0;
  const wrappedS = floorMod(safeS, circumferenceM);
  const raw = wrappedTs0 * TILE_BASE_M + wrappedS;
  const wrapped = Number.isFinite(raw) ? floorMod(raw, circumferenceM) : 0;
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Resolves O'Neill band count, defaulting `ends: 'caps'` + `generator: 'oneill-banded-v1'`
 * (when `bands` is omitted) to `6` alternating strips (`3L+3W`), while honoring explicit
 * even (`6`), odd (`3`), and Option A (`1`) counts cleanly.
 */
export function resolveWebMcpOptionBBands(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : null;
  const ends: RingEnds = safeSpec?.ends ?? DEFAULT_RING_ENDS;
  if (typeof safeSpec?.bands === 'number' && Number.isFinite(safeSpec.bands)) {
    if (safeSpec.bands < 2) return DEFAULT_RING_BANDS;
    return Math.min(12, Math.floor(safeSpec.bands));
  }
  if (ends === 'caps') {
    const gen =
      typeof safeSpec?.generator === 'string' ? safeSpec.generator.trim().toLowerCase() : '';
    if (gen === 'oneill-banded-v1') return 6;
  }
  return DEFAULT_RING_BANDS;
}

/** Computes exact land-vs-window strip classification matching `ring-spec.ts` & `#3109`/`#3112`. */
export function classifyWebMcpHabitatStrip(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'>,
  pos: Readonly<RingPos>,
): {
  readonly stripStatus: WebMcpHabitatStripStatus;
  readonly stripIndex: number;
  readonly windowPairCount: number;
} {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { stripStatus: 'continuous', stripIndex: 0, windowPairCount: 0 };
  }
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const rawBands = resolveWebMcpOptionBBands(spec);
  if (ends !== 'caps' || rawBands <= 1) {
    return { stripStatus: 'continuous', stripIndex: 0, windowPairCount: 0 };
  }
  const stripCount = rawBands % 2 === 0 ? rawBands : rawBands * 2;
  const windowPairCount = stripCount / 2;
  const absS = safeWebMcpAbsS(pos, spec.circumferenceM);
  const f =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? absS / spec.circumferenceM
      : 0;
  const stripIndex = floorMod(Math.floor(f * stripCount), stripCount);
  return {
    stripStatus: stripIndex % 2 === 0 ? 'land' : 'window',
    stripIndex,
    windowPairCount,
  };
}

/**
 * Summarizes O'Neill Cylinder / Open Ring habitat geometry and local effective gravity `g(h)`
 * at `pos` for `arcward_observe_surroundings` and `arcward_plan_route`.
 */
export function describeWebMcpHabitat(spec: RingSpec, pos: Readonly<RingPos>): WebMcpHabitatInfo {
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const bands = resolveWebMcpOptionBBands(spec);
  const generator = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const isCylinder = ends === 'caps';
  const halfW = spec.widthM * 0.5;
  const safeU = Number.isFinite(pos.u) ? pos.u : 0;
  const nearestEndCapDistM = isCylinder ? Math.max(0, round1(halfW - Math.abs(safeU))) : null;
  const endCapSide: 'port' | 'starboard' | null = isCylinder
    ? safeU >= 0
      ? 'starboard'
      : 'port'
    : null;
  const { stripStatus, stripIndex, windowPairCount } = classifyWebMcpHabitatStrip(spec, pos);
  const micro = axialMicrogravityState(spec, Number.isFinite(pos.h) ? pos.h : 0);

  return {
    ends,
    bands,
    generator,
    isCylinder,
    interiorDiameterM: round1(spec.radiusM * 2),
    widthM: round1(spec.widthM),
    circumferenceM: round1(spec.circumferenceM),
    nearestEndCapDistM,
    endCapSide,
    stripStatus,
    stripIndex,
    windowPairCount,
    effectiveGravityG: round3(micro.effectiveGravityG),
    microgravityZone: micro.zone,
    zeroGFactor: round3(micro.zeroGFactor),
  };
}

function presetSummaryFromSpec(
  id: string,
  label: string,
  spec: RingSpec,
  urlPath: string,
): WebMcpWorldPresetInfo {
  const rimSpeedMps = cylinderRimSpeedMps(spec);
  const rotationPeriodS =
    Number.isFinite(spec.rotationS) && spec.rotationS > 0
      ? spec.rotationS
      : rimSpeedMps > 0
        ? (TWO_PI * spec.radiusM) / rimSpeedMps
        : 0;
  return {
    id,
    label,
    ringClass: spec.ringClass,
    ends: spec.ends ?? DEFAULT_RING_ENDS,
    bands: resolveWebMcpOptionBBands(spec),
    generator: spec.generator ?? DEFAULT_WORLD_GENERATOR,
    radiusM: round1(spec.radiusM),
    interiorDiameterM: round1(spec.radiusM * 2),
    widthM: round1(spec.widthM),
    circumferenceM: round1(spec.circumferenceM),
    gravityG: round3(spec.gravityG),
    rimSpeedMps: round1(rimSpeedMps),
    rotationPeriodS: round1(rotationPeriodS),
    urlPath,
  };
}

function buildCuratedPresets(): readonly WebMcpWorldPresetInfo[] {
  const amber = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
  const islandThree = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
  const islandThreeBanded = ringSpecFromName(
    'island-three-banded',
    cylinderPresets.islandThreeBanded,
  ).spec;
  const rama = ringSpecFromName('rama', cylinderPresets.rama).spec;

  return [
    presetSummaryFromSpec(
      'amber-hollow',
      'Amber Hollow (Open Ringworld)',
      amber,
      '/r/amber-hollow',
    ),
    presetSummaryFromSpec(
      'island-three',
      "Island Three · Continuous (O'Neill Option A)",
      islandThree,
      '/r/island-three?flags=oneill-cylinder&cylinder=island-three',
    ),
    presetSummaryFromSpec(
      'island-three-banded',
      "Island Three · 3+3 Banded (O'Neill Option B)",
      islandThreeBanded,
      '/r/island-three-banded?flags=oneill-cylinder&cylinder=island-three-banded',
    ),
    presetSummaryFromSpec(
      'rama',
      "Rama · High-Volume Cylinder (O'Neill 0.7g)",
      rama,
      '/r/rama?flags=oneill-cylinder&cylinder=rama',
    ),
  ];
}

function describeRegisteredGenerator(gen: WorldGenerator): WebMcpWorldGeneratorInfo {
  return {
    id: gen.id,
    title: gen.label,
    summary: gen.summary,
    supportsCaps: gen.supportsEnds.includes('caps'),
    defaultBands: gen.id.includes('banded') ? 6 : 1,
  };
}

/**
 * Lists live registered `@arcward/worldgen` pluggable generators alongside curated Open Ringworld
 * and O'Neill Cylinder Option A/B presets (parity with Remote MCP `list_world_generators`).
 */
export function buildWebMcpWorldCatalog(
  activeSpec?: RingSpec | null,
): WebMcpWorldGeneratorsResponse {
  const generators = listWorldGenerators().map(describeRegisteredGenerator);
  const presets = buildCuratedPresets();

  let activeWorld: WebMcpActiveWorldSummary | undefined;
  if (activeSpec) {
    activeWorld = {
      ends: activeSpec.ends ?? DEFAULT_RING_ENDS,
      bands: resolveWebMcpOptionBBands(activeSpec),
      generator: activeSpec.generator ?? DEFAULT_WORLD_GENERATOR,
      interiorDiameterM: round1(activeSpec.radiusM * 2),
      widthM: round1(activeSpec.widthM),
      circumferenceM: round1(activeSpec.circumferenceM),
      gravityG: round3(activeSpec.gravityG),
    };
  }

  return {
    generators,
    presets,
    ...(activeWorld ? { activeWorld } : {}),
  };
}

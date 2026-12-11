// Interactive headless-safe WebGPU workbench controller & mount harness for InscriptionPass
// (`?flags=lore-decoder`, #1347): all 4 builder style families (monolith/lattice/terraced/radial),
// undecoded vs decoded alloy inlay, full 24-concept atlas wall, weathering & dusk grazing light,
// s=0 Great-Ring seam wrap, reduced-motion shimmer pause, and DOM/WebGPU mount teardown.
import {
  absS,
  emptyViewState,
  type FrameContext,
  LOOK_PITCH_LIMIT_RAD,
  type Quality,
  type RenderPass,
  type RingSpec,
  TILE_BASE_M,
  type TileKey,
  type ViewState,
  wrapTs,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { createAtmospherePass } from '../atmosphere/pass.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { createSkyPass } from '../sky/pass.ts';
import { type SkyPresetId, skyPresetById, withLightKind } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { generateSyntheticTile } from '../terrain/synthetic.ts';
import { buildFallbackGlyphScript } from './atlas.ts';
import {
  createInscriptionPackScratch,
  generateProceduralInscriptions,
  packVisibleInscriptionsInto,
} from './batch.ts';
import createInscriptionPass, { type InscriptionPass } from './pass.ts';
import {
  BUILDER_STYLE_FAMILIES,
  type BuilderGlyph,
  type BuilderStyleFamily,
  type GlyphStroke,
  INSCRIPTION_INSTANCE_FLOATS,
  INSCRIPTIONS_FLAG,
  type InscriptionPassStats,
  type InscriptionRenderItem,
  LORE_CONCEPT_IDS,
  type LoreConceptId,
  MAX_VISIBLE_INSCRIPTIONS,
  type RingHistoryRenderSpec,
} from './types.ts';

export type InscriptionsWorkbenchPresetId =
  | 'monolith-undecoded'
  | 'monolith-decoded'
  | 'lattice-gallery'
  | 'terraced-slabs'
  | 'radial-all-24'
  | 'seam-wrap-oblique';

export type InscriptionsDecodedMode = 'none' | 'partial' | 'all' | 'custom';
export type InscriptionsLightKind = 'squares' | 'orbital' | 'artificial';

export interface InscriptionsCameraPose {
  ts0: number;
  s: number;
  u: number;
  h: number;
  yaw: number;
  pitch: number;
  fovRad: number;
}

export interface InscriptionsWorkbenchPreset {
  readonly id: InscriptionsWorkbenchPresetId;
  readonly label: string;
  readonly summary: string;
  readonly styleFamily: BuilderStyleFamily;
  readonly decodedMode: InscriptionsDecodedMode;
  readonly decodedConcepts: readonly LoreConceptId[];
  readonly weatheringDefault: number | null;
  readonly lightKind: InscriptionsLightKind;
  readonly timeFrac: number;
  readonly ringPreset: SkyPresetId;
  readonly camera: InscriptionsCameraPose;
}

const PARTIAL_DECODED_CONCEPTS: readonly LoreConceptId[] = [
  'station',
  'spinward',
  'antispin',
  'depth',
  'water',
  'sun',
  'rim',
  'gate',
];

export const INSCRIPTIONS_WORKBENCH_PRESETS: readonly InscriptionsWorkbenchPreset[] = [
  {
    id: 'monolith-undecoded',
    label: 'Monolith Undecoded',
    summary: 'Raw weathered monolith chisel grooves awaiting translation on upright basalt cliff.',
    styleFamily: 'monolith',
    decodedMode: 'none',
    decodedConcepts: [],
    weatheringDefault: 0.25,
    lightKind: 'squares',
    timeFrac: 0.44,
    ringPreset: 'tuned',
    camera: { ts0: 0, s: 12, u: 0, h: 3.2, yaw: 0, pitch: -0.04, fovRad: 1.02 },
  },
  {
    id: 'monolith-decoded',
    label: 'Monolith Decoded Alloy',
    summary: 'Partially decoded monolith glyphs glowing in warm alloy inlay against stone relief.',
    styleFamily: 'monolith',
    decodedMode: 'partial',
    decodedConcepts: PARTIAL_DECODED_CONCEPTS,
    weatheringDefault: 0.18,
    lightKind: 'squares',
    timeFrac: 0.48,
    ringPreset: 'tuned',
    camera: { ts0: 0, s: 12, u: 0, h: 3.2, yaw: 0.08, pitch: -0.02, fovRad: 1.0 },
  },
  {
    id: 'lattice-gallery',
    label: 'Lattice Plaza Gallery',
    summary: 'Multi-plaque orbital plaza combining procedural surround bands with lattice script.',
    styleFamily: 'lattice',
    decodedMode: 'partial',
    decodedConcepts: ['station', 'rim', 'plates', 'sun', 'gate', 'signal', 'breach'],
    weatheringDefault: 0.35,
    lightKind: 'orbital',
    timeFrac: 0.52,
    ringPreset: 'orbital',
    camera: { ts0: 0, s: 8, u: -4, h: 3.6, yaw: 0.28, pitch: -0.08, fovRad: 1.08 },
  },
  {
    id: 'terraced-slabs',
    label: 'Terraced Dusk Ruins',
    summary:
      'Heavy weathering on horizontal floor slabs & terrace retaining walls at grazing dusk.',
    styleFamily: 'terraced',
    decodedMode: 'partial',
    decodedConcepts: ['water', 'sea', 'river', 'foundation', 'fall'],
    weatheringDefault: 0.68,
    lightKind: 'squares',
    timeFrac: 0.72,
    ringPreset: 'tuned',
    camera: { ts0: 0, s: 10, u: 2, h: 5.5, yaw: -0.15, pitch: -0.45, fovRad: 1.05 },
  },
  {
    id: 'radial-all-24',
    label: 'Radial All-24 Lexicon',
    summary: 'Complete 24-concept radial lexicon wall displaying all 6x4 SDF glyph cells decoded.',
    styleFamily: 'radial',
    decodedMode: 'all',
    decodedConcepts: [...LORE_CONCEPT_IDS],
    weatheringDefault: 0.08,
    lightKind: 'orbital',
    timeFrac: 0.5,
    ringPreset: 'tuned',
    camera: { ts0: 0, s: 8, u: 0, h: 3.6, yaw: 0, pitch: -0.02, fovRad: 1.12 },
  },
  {
    id: 'seam-wrap-oblique',
    label: 'Great-Ring s=0 Seam Wrap',
    summary: 'Oblique camera at last tile straddling s=0 seam against Great-Ring circumference.',
    styleFamily: 'monolith',
    decodedMode: 'partial',
    decodedConcepts: ['station', 'depth', 'origin', 'fall'],
    weatheringDefault: 0.2,
    lightKind: 'squares',
    timeFrac: 0.42,
    ringPreset: 'great',
    camera: {
      ts0: Math.round(skyPresetById('great').spec.circumferenceM / TILE_BASE_M) - 1,
      s: 58,
      u: 0,
      h: 2.5,
      yaw: 0.29,
      pitch: -0.03,
      fovRad: 0.98,
    },
  },
];

const PRESET_MAP: Readonly<Record<InscriptionsWorkbenchPresetId, InscriptionsWorkbenchPreset>> =
  Object.fromEntries(INSCRIPTIONS_WORKBENCH_PRESETS.map((p) => [p.id, p])) as Record<
    InscriptionsWorkbenchPresetId,
    InscriptionsWorkbenchPreset
  >;

export function listInscriptionsWorkbenchPresets(): readonly InscriptionsWorkbenchPreset[] {
  return INSCRIPTIONS_WORKBENCH_PRESETS;
}

export function inscriptionsWorkbenchPresetById(
  id: InscriptionsWorkbenchPresetId,
): InscriptionsWorkbenchPreset {
  return PRESET_MAP[id];
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function wrapYaw(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  let r = (rad + Math.PI) % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r - Math.PI;
}

function mixU32(x: number): number {
  let h = x >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Deterministically builds a 24-glyph builder script locked to the requested `BuilderStyleFamily`,
 * reusing the same stroke grammar as `atlas.ts` without modifying core/atlas modules.
 */
export function buildBuilderScriptForStyle(
  seed: bigint,
  styleFamily: BuilderStyleFamily,
): RingHistoryRenderSpec {
  const base = buildFallbackGlyphScript(seed);
  if (base.styleFamily === styleFamily) return base;
  const s32 = Number(BigInt.asUintN(32, seed)) >>> 0;
  const glyphs = {} as Record<LoreConceptId, BuilderGlyph>;

  for (let i = 0; i < LORE_CONCEPT_IDS.length; i++) {
    const concept = LORE_CONCEPT_IDS[i] as LoreConceptId;
    const h0 = mixU32(s32 ^ ((i + 1) * 2654435761) ^ styleFamily.length);
    const h1 = mixU32(h0 + 0x9e3779b9);
    const strokes: GlyphStroke[] = [];

    if (styleFamily === 'monolith') {
      strokes.push({ kind: 'line', x1: 0.5, y1: 0.16, x2: 0.5, y2: 0.84 });
    } else if (styleFamily === 'lattice') {
      strokes.push({ kind: 'line', x1: 0.2, y1: 0.5, x2: 0.8, y2: 0.5 });
      strokes.push({ kind: 'line', x1: 0.32, y1: 0.22, x2: 0.32, y2: 0.78 });
    } else if (styleFamily === 'terraced') {
      strokes.push({ kind: 'line', x1: 0.18, y1: 0.8, x2: 0.82, y2: 0.8 });
      strokes.push({ kind: 'line', x1: 0.26, y1: 0.6, x2: 0.74, y2: 0.6 });
    } else {
      strokes.push({ kind: 'arc', cx: 0.5, cy: 0.5, r: 0.26, startRad: 0.15, endRad: 5.1 });
    }

    // Concept-unique strokes derived deterministically from slot index + seed.
    const a = 0.2 + ((h0 & 0xff) / 255) * 0.6;
    const b = 0.2 + (((h0 >>> 8) & 0xff) / 255) * 0.6;
    const c = 0.2 + ((h1 & 0xff) / 255) * 0.6;
    const d = 0.2 + (((h1 >>> 8) & 0xff) / 255) * 0.6;
    strokes.push({ kind: 'line', x1: a, y1: b, x2: c < 0.5 ? c + 0.22 : c - 0.22, y2: d });
    strokes.push({
      kind: 'dot',
      cx: 0.22 + (((h1 >>> 16) & 0xff) / 255) * 0.56,
      cy: 0.22 + (((h0 >>> 16) & 0xff) / 255) * 0.56,
      r: 0.048,
    });

    glyphs[concept] = { concept, strokes };
  }
  return { styleFamily, glyphs };
}

/** Synthesizes clean preset plaques exercising walls, floor slabs, 24-glyph panels, and seams. */
export function buildInscriptionsForPreset(
  preset: InscriptionsWorkbenchPreset,
  ring: RingSpec,
  weatheringOverride: number | null = preset.weatheringDefault,
): InscriptionRenderItem[] {
  const weather =
    weatheringOverride !== null && Number.isFinite(weatheringOverride)
      ? clamp(weatheringOverride, 0, 1)
      : undefined;
  const applyWeather = (base: number): number => (weather !== undefined ? weather : base);

  if (preset.id === 'radial-all-24') {
    const plaques: InscriptionRenderItem[] = [];
    for (let p = 0; p < 6; p++) {
      const start = p * 4;
      const concepts = LORE_CONCEPT_IDS.slice(start, start + 4);
      const col = p % 3;
      const row = Math.floor(p / 3);
      plaques.push({
        siteId: `wb-all24-${p}`,
        pos: { ts0: 0, s: 18, u: (col - 1) * 4.4, h: 4.8 - row * 2.2 },
        concepts,
        normal: [-1, 0, 0],
        glyphSizeM: 0.85,
        weathering: applyWeather(0.08 + p * 0.04),
        inlayRgb: [0.95, 0.72, 0.28],
      });
    }
    return plaques;
  }

  if (preset.id === 'seam-wrap-oblique') {
    return [
      {
        siteId: 'wb-seam-plaque-0',
        pos: { ts0: 0, s: 4.0, u: 3.0, h: 2.5 },
        concepts: ['station', 'spinward', 'depth', 'origin'],
        normal: [-1, 0, 0],
        glyphSizeM: 0.9,
        weathering: applyWeather(0.18),
        inlayRgb: [0.94, 0.68, 0.26],
      },
      {
        siteId: 'wb-seam-plaque-1',
        pos: { ts0: 0, s: 8.0, u: -2.5, h: 2.8 },
        concepts: ['fall', 'sun', 'rim'],
        normal: [-0.94, 0.34, 0],
        glyphSizeM: 0.82,
        weathering: applyWeather(0.26),
        inlayRgb: [0.82, 0.64, 0.34],
      },
    ];
  }

  if (preset.id === 'terraced-slabs') {
    return [
      {
        siteId: 'wb-floor-slab-0',
        pos: { ts0: 0, s: 14.5, u: 0, h: 0.4 },
        concepts: ['sea', 'water', 'river'],
        normal: [0, 0, 1],
        tangent: [0, 1, 0],
        glyphSizeM: 1.05,
        weathering: applyWeather(0.65),
        inlayRgb: [0.78, 0.58, 0.26],
      },
      {
        siteId: 'wb-retaining-wall-1',
        pos: { ts0: 0, s: 19.0, u: 2.2, h: 2.4 },
        concepts: ['foundation', 'rim', 'vault', 'repair'],
        normal: [-1, 0, 0],
        glyphSizeM: 0.86,
        weathering: applyWeather(0.55),
      },
    ];
  }

  const hero: InscriptionRenderItem[] = [
    {
      siteId: `wb-${preset.id}-hero`,
      pos: { ts0: 0, s: 20, u: 0, h: 3.2 },
      concepts: ['station', 'spinward', 'depth', 'rim'],
      normal: [-1, 0, 0],
      glyphSizeM: 0.96,
      weathering: applyWeather(0.18),
      inlayRgb: [0.92, 0.68, 0.26],
    },
    {
      siteId: `wb-${preset.id}-flank`,
      pos: { ts0: 0, s: 23, u: -4.2, h: 3.0 },
      concepts: ['sun', 'signal', 'gate'],
      normal: [-0.88, 0.47, 0],
      glyphSizeM: 0.82,
      weathering: applyWeather(0.3),
    },
  ];
  if (preset.id === 'lattice-gallery') {
    const proc = generateProceduralInscriptions(ring, { ts0: 0, s: 16, u: 0, h: 3.0 }, 10, 48);
    for (const p of proc) {
      hero.push({
        ...p,
        weathering: applyWeather(p.weathering ?? 0.35),
      });
    }
  }
  return hero;
}

export interface InscriptionPassTarget {
  readonly stats: InscriptionPassStats;
  setRing(ring: RingSpec): void;
  setRingHistory(history: RingHistoryRenderSpec | null): void;
  setInscriptions(items: readonly InscriptionRenderItem[]): void;
  setDecodedConcepts(concepts: Iterable<LoreConceptId | string>): void;
  setReducedMotion(reduced: boolean): void;
}

export interface InscriptionsWorkbenchSnapshot {
  readonly preset: InscriptionsWorkbenchPresetId;
  readonly styleFamily: BuilderStyleFamily;
  readonly decodedMode: InscriptionsDecodedMode;
  readonly decodedConcepts: readonly LoreConceptId[];
  readonly weatheringOverride: number | null;
  readonly itemCount: number;
  readonly visibleCount: number;
  readonly lightKind: InscriptionsLightKind;
  readonly timeFrac: number;
  readonly reducedMotion: boolean;
  readonly quality: Quality;
  readonly simTimeS: number;
  readonly camera: InscriptionsCameraPose;
}

export interface InscriptionsWorkbenchQuery {
  readonly preset?: InscriptionsWorkbenchPresetId;
  readonly styleFamily?: BuilderStyleFamily;
  readonly decodedMode?: 'none' | 'partial' | 'all';
  readonly weathering?: number;
  readonly lightKind?: InscriptionsLightKind;
  readonly timeFrac?: number;
  readonly reducedMotion?: boolean;
  readonly quality?: Quality;
  readonly ringPreset?: SkyPresetId;
  readonly hud?: boolean;
}

const VALID_RING_PRESETS: readonly SkyPresetId[] = ['great', 'orbital', 'tuned', 'small', 'bishop'];

export function parseInscriptionsWorkbenchQuery(search: string): InscriptionsWorkbenchQuery {
  const qs = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  const rawPreset = qs.get('preset');
  const preset =
    rawPreset && rawPreset in PRESET_MAP ? (rawPreset as InscriptionsWorkbenchPresetId) : undefined;
  const rawStyle = qs.get('style');
  const styleFamily = BUILDER_STYLE_FAMILIES.includes(rawStyle as BuilderStyleFamily)
    ? (rawStyle as BuilderStyleFamily)
    : undefined;
  const rawDecoded = qs.get('decoded');
  const decodedMode =
    rawDecoded === 'none' || rawDecoded === 'partial' || rawDecoded === 'all'
      ? rawDecoded
      : undefined;
  const rawWeather = qs.get('weather');
  const weathering =
    rawWeather !== null && rawWeather !== '' && Number.isFinite(Number(rawWeather))
      ? clamp(Number(rawWeather), 0, 1)
      : undefined;
  const rawLight = qs.get('light');
  const lightKind =
    rawLight === 'squares' || rawLight === 'orbital' || rawLight === 'artificial'
      ? rawLight
      : undefined;
  const rawTimeFrac = qs.get('timeFrac');
  const timeFrac =
    rawTimeFrac !== null && rawTimeFrac !== '' && Number.isFinite(Number(rawTimeFrac))
      ? ((Number(rawTimeFrac) % 1) + 1) % 1
      : undefined;
  const rawReduced = qs.get('reducedMotion');
  const reducedMotion =
    rawReduced === '1' || rawReduced === 'true'
      ? true
      : rawReduced === '0' || rawReduced === 'false'
        ? false
        : undefined;
  const rawTier = qs.get('tier') ?? qs.get('quality');
  const quality: Quality | undefined =
    rawTier === 'high' || rawTier === 'hero'
      ? 'high'
      : rawTier === 'low' || rawTier === 'laptop'
        ? 'low'
        : undefined;
  const rawRing = qs.get('ring');
  const ringPreset = VALID_RING_PRESETS.includes(rawRing as SkyPresetId)
    ? (rawRing as SkyPresetId)
    : undefined;
  const rawHud = qs.get('hud');
  const hud = rawHud === '0' ? false : rawHud === '1' ? true : undefined;

  return {
    preset,
    styleFamily,
    decodedMode,
    weathering,
    lightKind,
    timeFrac,
    reducedMotion,
    quality,
    ringPreset,
    hud,
  };
}

export interface InscriptionsWorkbenchControllerOptions {
  readonly ring?: RingSpec;
  readonly preset?: InscriptionsWorkbenchPresetId;
  readonly quality?: Quality;
  readonly reducedMotion?: boolean;
  readonly onChange?: (snapshot: InscriptionsWorkbenchSnapshot) => void;
}

export interface InscriptionsWorkbenchController {
  snapshot(): InscriptionsWorkbenchSnapshot;
  applyPreset(id: InscriptionsWorkbenchPresetId): InscriptionsWorkbenchSnapshot;
  setQuality(quality: Quality): InscriptionsWorkbenchSnapshot;
  setRing(ring: RingSpec): InscriptionsWorkbenchSnapshot;
  setStyleFamily(styleFamily: BuilderStyleFamily): InscriptionsWorkbenchSnapshot;
  setDecodedMode(mode: 'none' | 'partial' | 'all'): InscriptionsWorkbenchSnapshot;
  setDecodedConcepts(concepts: Iterable<LoreConceptId>): InscriptionsWorkbenchSnapshot;
  toggleConcept(concept: LoreConceptId): InscriptionsWorkbenchSnapshot;
  setWeatheringOverride(weathering: number | null): InscriptionsWorkbenchSnapshot;
  setLighting(opts: {
    readonly kind?: InscriptionsLightKind;
    readonly timeFrac?: number;
  }): InscriptionsWorkbenchSnapshot;
  setReducedMotion(reduced: boolean): InscriptionsWorkbenchSnapshot;
  setCamera(partial: Partial<InscriptionsCameraPose>): InscriptionsWorkbenchSnapshot;
  orbitCamera(deltaYawRad: number, deltaPitchRad: number): InscriptionsWorkbenchSnapshot;
  stepView(dtS: number): { readonly viewState: ViewState; readonly visibleCount: number };
  packPreviewInstances(): {
    readonly visibleCount: number;
    readonly instanceData: Float32Array;
    readonly motionScale: number;
    readonly styleFamily: BuilderStyleFamily;
  };
  formatStats(extra?: Partial<{ readonly frames: number }>): string;
  dispose(): void;
}

export function createInscriptionsWorkbenchController(
  pass: InscriptionPassTarget,
  options: InscriptionsWorkbenchControllerOptions = {},
): InscriptionsWorkbenchController {
  let baseRing: RingSpec = options.ring ?? skyPresetById('tuned').spec;
  let activePresetId: InscriptionsWorkbenchPresetId = options.preset ?? 'monolith-decoded';
  let quality: Quality = options.quality ?? 'low';
  let reducedMotion = Boolean(options.reducedMotion);
  let styleFamily: BuilderStyleFamily = PRESET_MAP[activePresetId].styleFamily;
  let decodedMode: InscriptionsDecodedMode = PRESET_MAP[activePresetId].decodedMode;
  let decodedSet = new Set<LoreConceptId>(PRESET_MAP[activePresetId].decodedConcepts);
  let weatheringOverride: number | null = PRESET_MAP[activePresetId].weatheringDefault;
  let lightKind: InscriptionsLightKind = PRESET_MAP[activePresetId].lightKind;
  let timeFrac = PRESET_MAP[activePresetId].timeFrac;
  let camera: InscriptionsCameraPose = { ...PRESET_MAP[activePresetId].camera };
  let simTimeS = 0;
  let disposed = false;

  const packScratch = createInscriptionPackScratch(MAX_VISIBLE_INSCRIPTIONS);
  let items: InscriptionRenderItem[] = [];
  let activeRing: RingSpec = baseRing;

  const countVisible = (): number => {
    return packVisibleInscriptionsInto(
      items,
      { ts0: camera.ts0, s: camera.s, u: camera.u, h: camera.h },
      activeRing.circumferenceM,
      decodedSet,
      packScratch,
      reducedMotion ? 0 : 1,
    );
  };

  const syncPass = (emit = true): InscriptionsWorkbenchSnapshot => {
    const presetSpec = PRESET_MAP[activePresetId];
    activeRing = withLightKind(baseRing, lightKind);
    items = buildInscriptionsForPreset(presetSpec, activeRing, weatheringOverride);
    const history = buildBuilderScriptForStyle(activeRing.seed, styleFamily);
    if (!disposed) {
      pass.setRing(activeRing);
      pass.setRingHistory(history);
      pass.setInscriptions(items);
      pass.setDecodedConcepts(decodedSet);
      pass.setReducedMotion(reducedMotion);
    }
    const visibleCount = countVisible();
    const snap: InscriptionsWorkbenchSnapshot = {
      preset: activePresetId,
      styleFamily,
      decodedMode,
      decodedConcepts: [...decodedSet],
      weatheringOverride,
      itemCount: items.length,
      visibleCount,
      lightKind,
      timeFrac,
      reducedMotion,
      quality,
      simTimeS,
      camera: { ...camera },
    };
    if (emit && !disposed) {
      options.onChange?.(snap);
    }
    return snap;
  };

  const applyPresetInternal = (
    id: InscriptionsWorkbenchPresetId,
    emit: boolean,
  ): InscriptionsWorkbenchSnapshot => {
    const p = PRESET_MAP[id] ?? PRESET_MAP['monolith-decoded'];
    activePresetId = p.id;
    styleFamily = p.styleFamily;
    decodedMode = p.decodedMode;
    decodedSet = new Set<LoreConceptId>(p.decodedConcepts);
    weatheringOverride = p.weatheringDefault;
    lightKind = p.lightKind;
    timeFrac = p.timeFrac;
    if (!options.ring) {
      baseRing = skyPresetById(p.ringPreset).spec;
    }
    camera = { ...p.camera };
    return syncPass(emit);
  };

  applyPresetInternal(activePresetId, false);

  return {
    snapshot() {
      return syncPass(false);
    },
    applyPreset(id) {
      return applyPresetInternal(id, true);
    },
    setQuality(q) {
      quality = q === 'high' ? 'high' : 'low';
      return syncPass(true);
    },
    setRing(ring) {
      baseRing = ring;
      return syncPass(true);
    },
    setStyleFamily(nextStyle) {
      styleFamily = nextStyle;
      return syncPass(true);
    },
    setDecodedMode(mode) {
      decodedMode = mode;
      if (mode === 'none') {
        decodedSet = new Set();
      } else if (mode === 'all') {
        decodedSet = new Set(LORE_CONCEPT_IDS);
      } else {
        decodedSet = new Set(PARTIAL_DECODED_CONCEPTS);
      }
      return syncPass(true);
    },
    setDecodedConcepts(concepts) {
      decodedMode = 'custom';
      decodedSet = new Set(concepts);
      return syncPass(true);
    },
    toggleConcept(concept) {
      decodedMode = 'custom';
      if (decodedSet.has(concept)) decodedSet.delete(concept);
      else decodedSet.add(concept);
      return syncPass(true);
    },
    setWeatheringOverride(weathering) {
      weatheringOverride =
        weathering !== null && Number.isFinite(weathering) ? clamp(weathering, 0, 1) : null;
      return syncPass(true);
    },
    setLighting(opts) {
      if (opts.kind) lightKind = opts.kind;
      if (opts.timeFrac !== undefined && Number.isFinite(opts.timeFrac)) {
        timeFrac = ((opts.timeFrac % 1) + 1) % 1;
      }
      return syncPass(true);
    },
    setReducedMotion(reduced) {
      reducedMotion = Boolean(reduced);
      return syncPass(true);
    },
    setCamera(partial) {
      camera = {
        ts0:
          partial.ts0 !== undefined && Number.isFinite(partial.ts0)
            ? Math.trunc(partial.ts0)
            : camera.ts0,
        s: partial.s !== undefined && Number.isFinite(partial.s) ? partial.s : camera.s,
        u: partial.u !== undefined && Number.isFinite(partial.u) ? partial.u : camera.u,
        h: partial.h !== undefined && Number.isFinite(partial.h) ? partial.h : camera.h,
        yaw: partial.yaw !== undefined ? wrapYaw(partial.yaw) : camera.yaw,
        pitch:
          partial.pitch !== undefined && Number.isFinite(partial.pitch)
            ? clamp(partial.pitch, -LOOK_PITCH_LIMIT_RAD, LOOK_PITCH_LIMIT_RAD)
            : camera.pitch,
        fovRad:
          partial.fovRad !== undefined && Number.isFinite(partial.fovRad)
            ? clamp(partial.fovRad, 0.35, 2.2)
            : camera.fovRad,
      };
      return syncPass(true);
    },
    orbitCamera(deltaYawRad, deltaPitchRad) {
      const dy = Number.isFinite(deltaYawRad) ? deltaYawRad : 0;
      const dp = Number.isFinite(deltaPitchRad) ? deltaPitchRad : 0;
      camera = {
        ...camera,
        yaw: wrapYaw(camera.yaw + dy),
        pitch: clamp(camera.pitch + dp, -LOOK_PITCH_LIMIT_RAD, LOOK_PITCH_LIMIT_RAD),
      };
      return syncPass(true);
    },
    stepView(dtS) {
      const dt = Number.isFinite(dtS) && dtS >= 0 ? Math.min(dtS, 1) : 0;
      if (!reducedMotion) {
        simTimeS += dt;
      }
      const viewState = emptyViewState();
      viewState.ts0 = camera.ts0;
      viewState.s = camera.s;
      viewState.u = camera.u;
      viewState.h = camera.h;
      viewState.prevTs0 = camera.ts0;
      viewState.prevS = camera.s;
      viewState.prevU = camera.u;
      viewState.prevH = camera.h;
      viewState.yaw = camera.yaw;
      viewState.pitch = camera.pitch;
      viewState.fovRad = camera.fovRad;
      viewState.timeS = timeForDayFraction(
        activeRing,
        absS({ ts0: camera.ts0, s: camera.s, u: camera.u, h: camera.h }),
        timeFrac,
      );
      return { viewState, visibleCount: countVisible() };
    },
    packPreviewInstances() {
      const visibleCount = countVisible();
      return {
        visibleCount,
        instanceData: packScratch.instanceData.subarray(
          0,
          visibleCount * INSCRIPTION_INSTANCE_FLOATS,
        ),
        motionScale: reducedMotion ? 0 : 1,
        styleFamily,
      };
    },
    formatStats(extra = {}) {
      const snap = syncPass(false);
      const st = pass.stats;
      const framePart = extra.frames !== undefined ? ` frames=${extra.frames}` : '';
      return [
        `inscriptions · ${snap.preset} · style=${snap.styleFamily} · ${snap.quality}${snap.reducedMotion ? ' · reduced-motion' : ''}`,
        `decoded=${snap.decodedConcepts.length}/${LORE_CONCEPT_IDS.length} (${snap.decodedMode}) weather=${snap.weatheringOverride?.toFixed(2) ?? 'item'} light=${snap.lightKind}@${snap.timeFrac.toFixed(2)}`,
        `items=${snap.itemCount} visible=${snap.visibleCount} drawCalls=${st.lastDrawCalls} bakes=${st.lastAtlasBakes}${framePart}`,
      ].join('\n');
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      pass.setInscriptions([]);
      pass.setRingHistory(null);
      pass.setDecodedConcepts([]);
      pass.setReducedMotion(false);
    },
  };
}

class InscriptionStoneBackdropPass implements RenderPass {
  readonly name = 'inscriptions-wb-backdrop';
  readonly order = 195;
  readonly prepassKind = 'opaque' as const;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;

  async init(device: GPUDevice): Promise<void> {
    this.#device = device;
    const mod = device.createShaderModule({
      label: 'inscriptions-wb.stone',
      code: /* wgsl */ `
        @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
          let x = f32((i << 1u) & 2u) * 2.0 - 1.0;
          let y = f32(i & 2u) * 2.0 - 1.0;
          return vec4<f32>(x, y, 0.08, 1.0);
        }
        @fragment fn fs() -> @location(0) vec4<f32> {
          return vec4<f32>(0.18, 0.17, 0.16, 1.0);
        }
      `,
    });
    this.#pipeline = await device.createRenderPipelineAsync({
      label: 'inscriptions-wb.stone',
      layout: device.createPipelineLayout({ bindGroupLayouts: [] }),
      vertex: { module: mod, entryPoint: 'vs' },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: true,
        depthCompare: 'greater-equal',
      },
    });
  }

  setRing(): void {}

  encode(ctx: FrameContext): void {
    if (!this.#device || !this.#pipeline) return;
    const rp = ctx.encoder.beginRenderPass({
      label: 'inscriptions-wb.stone',
      colorAttachments: [
        {
          view: ctx.colorView,
          clearValue: { r: 0.14, g: 0.13, b: 0.12, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: ctx.depthView,
        depthClearValue: 0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    rp.setPipeline(this.#pipeline);
    rp.draw(3);
    rp.end();
  }

  destroy(): void {
    this.#pipeline = null;
    this.#device = null;
  }
}

export interface MountInscriptionsWorkbenchOptions {
  readonly canvas: HTMLCanvasElement;
  readonly statsEl?: HTMLElement | null;
  readonly controls?: {
    readonly presetSelect?: HTMLSelectElement | null;
    readonly styleSelect?: HTMLSelectElement | null;
    readonly decodedSelect?: HTMLSelectElement | null;
    readonly weatherInput?: HTMLInputElement | null;
    readonly lightSelect?: HTMLSelectElement | null;
    readonly timeFracInput?: HTMLInputElement | null;
    readonly qualitySelect?: HTMLSelectElement | null;
    readonly reducedMotionBtn?: HTMLButtonElement | null;
  };
  readonly querySearch?: string;
}

export interface MountedInscriptionsWorkbench {
  readonly controller: InscriptionsWorkbenchController;
  readonly renderer: Renderer;
  readonly pass: InscriptionPass;
  stepFrames(n: number, dtS?: number): void;
  destroy(): void;
}

function preloadSyntheticTerrain(terrainPass: TerrainPass, ring: RingSpec): void {
  const rk = computeRingKey(ring);
  for (const level of [2, 1, 0]) {
    for (let ts = -1; ts <= 1; ts++) {
      const wrappedTs = wrapTs(ts, level, ring.circumferenceM);
      for (let tu = -1; tu <= 1; tu++) {
        const key: TileKey = { level, ts: wrappedTs, tu };
        terrainPass.preloadTile(generateSyntheticTile(ring, rk, key));
      }
    }
  }
}

export async function mountInscriptionsWorkbench(
  opts: MountInscriptionsWorkbenchOptions,
): Promise<MountedInscriptionsWorkbench> {
  const parsed = parseInscriptionsWorkbenchQuery(
    opts.querySearch ?? (typeof location !== 'undefined' ? location.search : ''),
  );
  const presetSpec = PRESET_MAP[parsed.preset ?? 'monolith-decoded'];
  const baseRing = parsed.ringPreset
    ? skyPresetById(parsed.ringPreset).spec
    : skyPresetById(presetSpec.ringPreset).spec;
  const pass = createInscriptionPass() as InscriptionPass;
  const backdrop = new InscriptionStoneBackdropPass();
  const terrainPass = new TerrainPass({ initialQuality: parsed.quality ?? 'low' });
  const skyPass = createSkyPass();
  const atmoPass = createAtmospherePass();
  const view = new FakeView();

  const controller = createInscriptionsWorkbenchController(pass, {
    ring: baseRing,
    preset: presetSpec.id,
    quality: parsed.quality ?? 'low',
    reducedMotion: parsed.reducedMotion ?? false,
    onChange() {
      if (opts.statsEl) opts.statsEl.textContent = controller.formatStats();
    },
  });

  if (parsed.styleFamily) controller.setStyleFamily(parsed.styleFamily);
  if (parsed.decodedMode) controller.setDecodedMode(parsed.decodedMode);
  if (parsed.weathering !== undefined) controller.setWeatheringOverride(parsed.weathering);
  if (parsed.lightKind || parsed.timeFrac !== undefined) {
    controller.setLighting({ kind: parsed.lightKind, timeFrac: parsed.timeFrac });
  }

  let destroyed = false;
  const initial = controller.snapshot();
  const initialRing = withLightKind(baseRing, initial.lightKind);

  const renderer = new Renderer({
    canvas: opts.canvas,
    view,
    flags: new Set([INSCRIPTIONS_FLAG]),
    passes: [
      { id: 'inscriptions-wb-backdrop', module: { default: () => backdrop } },
      { id: 'terrain', module: { default: () => terrainPass } },
      { id: 'inscriptions', module: { default: () => pass, flag: INSCRIPTIONS_FLAG } },
      { id: 'sky', module: { default: () => skyPass } },
      { id: 'atmosphere', module: { default: () => atmoPass } },
    ],
    quality: initial.quality,
    readable: true,
  });

  const cleanups: Array<() => void> = [];
  const win = typeof window !== 'undefined' ? window : null;

  const syncSize = (): void => {
    if (!win) return;
    const w = Math.max(1, Math.round(win.innerWidth || 1280));
    const h = Math.max(1, Math.round(win.innerHeight || 720));
    if (opts.canvas.width !== w || opts.canvas.height !== h) {
      opts.canvas.width = w;
      opts.canvas.height = h;
      renderer.resize(w, h, 1);
    }
  };
  syncSize();
  if (win) {
    win.addEventListener('resize', syncSize);
    cleanups.push(() => win.removeEventListener('resize', syncSize));
  }

  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  const onPointerDown = (e: PointerEvent) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    controller.orbitCamera(-dx * 0.005, -dy * 0.005);
  };
  const onPointerUp = () => {
    dragging = false;
  };
  if (typeof opts.canvas.addEventListener === 'function') {
    opts.canvas.addEventListener('pointerdown', onPointerDown);
    opts.canvas.addEventListener('pointermove', onPointerMove);
    opts.canvas.addEventListener('pointerup', onPointerUp);
    opts.canvas.addEventListener('pointercancel', onPointerUp);
    cleanups.push(() => {
      opts.canvas.removeEventListener('pointerdown', onPointerDown);
      opts.canvas.removeEventListener('pointermove', onPointerMove);
      opts.canvas.removeEventListener('pointerup', onPointerUp);
      opts.canvas.removeEventListener('pointercancel', onPointerUp);
    });
  }

  const ctrlDom = opts.controls;
  if (ctrlDom?.presetSelect) {
    ctrlDom.presetSelect.value = initial.preset;
    const onChange = () => {
      const next = controller.applyPreset(
        ctrlDom.presetSelect?.value as InscriptionsWorkbenchPresetId,
      );
      if (ctrlDom.styleSelect) ctrlDom.styleSelect.value = next.styleFamily;
      if (ctrlDom.decodedSelect && next.decodedMode !== 'custom') {
        ctrlDom.decodedSelect.value = next.decodedMode;
      }
      if (ctrlDom.weatherInput && next.weatheringOverride !== null) {
        ctrlDom.weatherInput.value = String(next.weatheringOverride);
      }
      if (ctrlDom.lightSelect) ctrlDom.lightSelect.value = next.lightKind;
      if (ctrlDom.timeFracInput) ctrlDom.timeFracInput.value = String(next.timeFrac);
    };
    ctrlDom.presetSelect.addEventListener('change', onChange);
    cleanups.push(() => ctrlDom.presetSelect?.removeEventListener('change', onChange));
  }
  if (ctrlDom?.styleSelect) {
    ctrlDom.styleSelect.value = initial.styleFamily;
    const onChange = () => {
      controller.setStyleFamily(ctrlDom.styleSelect?.value as BuilderStyleFamily);
    };
    ctrlDom.styleSelect.addEventListener('change', onChange);
    cleanups.push(() => ctrlDom.styleSelect?.removeEventListener('change', onChange));
  }
  if (ctrlDom?.decodedSelect) {
    if (initial.decodedMode !== 'custom') ctrlDom.decodedSelect.value = initial.decodedMode;
    const onChange = () => {
      controller.setDecodedMode(ctrlDom.decodedSelect?.value as 'none' | 'partial' | 'all');
    };
    ctrlDom.decodedSelect.addEventListener('change', onChange);
    cleanups.push(() => ctrlDom.decodedSelect?.removeEventListener('change', onChange));
  }
  if (ctrlDom?.weatherInput) {
    ctrlDom.weatherInput.value = String(initial.weatheringOverride ?? 0.25);
    const onInput = () => {
      controller.setWeatheringOverride(Number(ctrlDom.weatherInput?.value));
    };
    ctrlDom.weatherInput.addEventListener('input', onInput);
    cleanups.push(() => ctrlDom.weatherInput?.removeEventListener('input', onInput));
  }
  if (ctrlDom?.lightSelect) {
    ctrlDom.lightSelect.value = initial.lightKind;
    const onChange = () => {
      controller.setLighting({ kind: ctrlDom.lightSelect?.value as InscriptionsLightKind });
    };
    ctrlDom.lightSelect.addEventListener('change', onChange);
    cleanups.push(() => ctrlDom.lightSelect?.removeEventListener('change', onChange));
  }
  if (ctrlDom?.timeFracInput) {
    ctrlDom.timeFracInput.value = String(initial.timeFrac);
    const onInput = () => {
      controller.setLighting({ timeFrac: Number(ctrlDom.timeFracInput?.value) });
    };
    ctrlDom.timeFracInput.addEventListener('input', onInput);
    cleanups.push(() => ctrlDom.timeFracInput?.removeEventListener('input', onInput));
  }
  if (ctrlDom?.qualitySelect) {
    ctrlDom.qualitySelect.value = initial.quality;
    const onChange = () => {
      const q: Quality = ctrlDom.qualitySelect?.value === 'high' ? 'high' : 'low';
      controller.setQuality(q);
      renderer.setQuality(q);
    };
    ctrlDom.qualitySelect.addEventListener('change', onChange);
    cleanups.push(() => ctrlDom.qualitySelect?.removeEventListener('change', onChange));
  }
  if (ctrlDom?.reducedMotionBtn) {
    const syncBtn = (rm: boolean) => {
      if (ctrlDom.reducedMotionBtn) {
        ctrlDom.reducedMotionBtn.textContent = `Reduced motion: ${rm ? 'ON' : 'OFF'}`;
      }
    };
    syncBtn(initial.reducedMotion);
    const onClick = () => {
      const next = controller.setReducedMotion(!controller.snapshot().reducedMotion);
      syncBtn(next.reducedMotion);
    };
    ctrlDom.reducedMotionBtn.addEventListener('click', onClick);
    cleanups.push(() => ctrlDom.reducedMotionBtn?.removeEventListener('click', onClick));
  }

  renderer.setRing(initialRing);
  const stepped = controller.stepView(0);
  view.set(stepped.viewState, true);
  await renderer.start();
  preloadSyntheticTerrain(terrainPass, initialRing);

  let rafId = 0;
  let frameCount = 0;
  const tickFrames = (n: number, dtS = 1 / 60): void => {
    for (let i = 0; i < n; i++) {
      const { viewState } = controller.stepView(dtS);
      view.set(viewState, i === 0);
      renderer.frame();
      frameCount++;
    }
    if (opts.statsEl) {
      opts.statsEl.textContent = controller.formatStats({ frames: frameCount });
    }
  };

  if (typeof requestAnimationFrame === 'function') {
    const loop = () => {
      if (destroyed) return;
      tickFrames(1, 1 / 60);
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    cleanups.push(() => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
    });
  }

  return {
    controller,
    renderer,
    pass,
    stepFrames: tickFrames,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const fn of cleanups) fn();
      controller.dispose();
      renderer.destroy();
    },
  };
}

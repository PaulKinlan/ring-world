// M3/M5 Web Digging Option B Glass-Hull Guard, Salvage-Yield Event Bridge & Capture-Phase
// Escape Guard (#4823, Refs #1329, #331, #2219). Self-contained zero-`@arcward/core`-edit
// adapter pairing with `@arcward/sim` digging (`#3377`), `?flags=survival` (`#3299`), and
// `?flags=building` (`#3334`).
import {
  absS,
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

/** DOM event dispatched on `doc` whenever a player dig op yields salvageable materials. */
export const DIG_SALVAGE_YIELD_EVENT = 'arcward:dig-salvage-yield';

/** Crisp inline 1-line onboarding hint shown inside the Terrain Digging HUD (zero extra floating pills). */
export const DIG_HOW_TO_HINT =
  'Aim at ground & press Q (or Apply) to carve · switch Dig/Fill/Flatten/Smooth · -/+ size · Undo · Esc closes';

const NO_ACTIVE_DOC = {} as Document;

/** Excavation material stratum classification emitted for M5 survival & building consumers. */
export type WebDigStratum = 'soil' | 'calcite' | 'basalt' | 'builder-alloy';

export interface DigSalvageYieldDetail {
  readonly ringKey: string;
  readonly stratum: WebDigStratum;
  readonly depthBelowSurfaceM: number;
  readonly excavatedVolumeM3: number;
  readonly soil: number;
  readonly basalt: number;
  readonly calcite: number;
  readonly builderAlloy: number;
  readonly pos: RingPos;
}

export interface DigGeneratorStrataProfile {
  readonly generatorId: string;
  readonly flavorLabel: string;
  readonly soilDepthM: number;
  readonly midStratum: Exclude<WebDigStratum, 'builder-alloy'>;
  readonly deepBasaltDepthM: number;
  readonly alloyDepthM: number;
  readonly yieldScale: {
    readonly soil: number;
    readonly basalt: number;
    readonly calcite: number;
    readonly builderAlloy: number;
  };
}

const GENERATOR_STRATA_PROFILES: Readonly<
  Record<string, Omit<DigGeneratorStrataProfile, 'generatorId'>>
> = {
  'ring-v1': {
    flavorLabel: 'Loam & Ring Basalt',
    soilDepthM: 2.5,
    midStratum: 'soil',
    deepBasaltDepthM: 6.0,
    alloyDepthM: 18.0,
    yieldScale: { soil: 1.0, basalt: 1.0, calcite: 1.0, builderAlloy: 1.0 },
  },
  'archipelago-v1': {
    flavorLabel: 'Coral Sand & Volcanic Tuff',
    soilDepthM: 2.2,
    midStratum: 'calcite',
    deepBasaltDepthM: 7.0,
    alloyDepthM: 18.0,
    yieldScale: { soil: 0.9, basalt: 1.1, calcite: 1.25, builderAlloy: 1.0 },
  },
  'canyon-rift-v1': {
    flavorLabel: 'Red Sandstone & Rift Basalt',
    soilDepthM: 1.8,
    midStratum: 'basalt',
    deepBasaltDepthM: 5.0,
    alloyDepthM: 18.0,
    yieldScale: { soil: 0.85, basalt: 1.2, calcite: 0.95, builderAlloy: 1.1 },
  },
  'alpine-fjord-v1': {
    flavorLabel: 'Glacial Till & Granite Bedrock',
    soilDepthM: 2.0,
    midStratum: 'basalt',
    deepBasaltDepthM: 5.5,
    alloyDepthM: 18.0,
    yieldScale: { soil: 0.9, basalt: 1.25, calcite: 0.9, builderAlloy: 1.05 },
  },
  'terraced-garden-v1': {
    flavorLabel: 'Rich Terraced Loam',
    soilDepthM: 4.0,
    midStratum: 'soil',
    deepBasaltDepthM: 7.5,
    alloyDepthM: 18.0,
    yieldScale: { soil: 1.35, basalt: 0.85, calcite: 1.0, builderAlloy: 0.95 },
  },
  'volcanic-caldera-v1': {
    flavorLabel: 'Ash Tephra & Caldera Basalt',
    soilDepthM: 1.5,
    midStratum: 'basalt',
    deepBasaltDepthM: 4.5,
    alloyDepthM: 17.5,
    yieldScale: { soil: 0.75, basalt: 1.4, calcite: 0.85, builderAlloy: 1.2 },
  },
  'coral-atoll-v1': {
    flavorLabel: 'Reef Limestone & Calcite',
    soilDepthM: 2.0,
    midStratum: 'calcite',
    deepBasaltDepthM: 8.0,
    alloyDepthM: 18.0,
    yieldScale: { soil: 0.9, basalt: 0.85, calcite: 1.4, builderAlloy: 0.95 },
  },
  'desert-dunes-v1': {
    flavorLabel: 'Aeolian Sand & Sandstone',
    soilDepthM: 3.0,
    midStratum: 'calcite',
    deepBasaltDepthM: 7.5,
    alloyDepthM: 18.0,
    yieldScale: { soil: 1.15, basalt: 0.95, calcite: 1.1, builderAlloy: 1.0 },
  },
  'glacial-icecap-v1': {
    flavorLabel: 'Permafrost & Polar Basalt',
    soilDepthM: 2.2,
    midStratum: 'basalt',
    deepBasaltDepthM: 5.5,
    alloyDepthM: 18.0,
    yieldScale: { soil: 0.8, basalt: 1.2, calcite: 0.95, builderAlloy: 1.1 },
  },
  'fist-of-god-v1': {
    flavorLabel: 'Shocked Impact Breccia',
    soilDepthM: 1.4,
    midStratum: 'basalt',
    deepBasaltDepthM: 4.0,
    alloyDepthM: 16.5,
    yieldScale: { soil: 0.7, basalt: 1.35, calcite: 0.9, builderAlloy: 1.35 },
  },
  'karst-towers-v1': {
    flavorLabel: 'Tower Karst Limestone',
    soilDepthM: 2.5,
    midStratum: 'calcite',
    deepBasaltDepthM: 9.0,
    alloyDepthM: 18.0,
    yieldScale: { soil: 0.95, basalt: 0.9, calcite: 1.35, builderAlloy: 1.0 },
  },
  'braided-delta-v1': {
    flavorLabel: 'Alluvial River Silt',
    soilDepthM: 4.2,
    midStratum: 'soil',
    deepBasaltDepthM: 8.0,
    alloyDepthM: 18.0,
    yieldScale: { soil: 1.35, basalt: 0.85, calcite: 0.95, builderAlloy: 0.95 },
  },
  'mesa-buttes-v1': {
    flavorLabel: 'Caprock Shale & Basalt',
    soilDepthM: 2.0,
    midStratum: 'basalt',
    deepBasaltDepthM: 5.5,
    alloyDepthM: 18.0,
    yieldScale: { soil: 0.85, basalt: 1.25, calcite: 1.05, builderAlloy: 1.05 },
  },
  'basalt-columns-v1': {
    flavorLabel: 'Columnar Flood Basalt',
    soilDepthM: 1.5,
    midStratum: 'basalt',
    deepBasaltDepthM: 4.0,
    alloyDepthM: 17.5,
    yieldScale: { soil: 0.75, basalt: 1.45, calcite: 0.8, builderAlloy: 1.15 },
  },
  'salt-flats-v1': {
    flavorLabel: 'Evaporite Crust & Calcite',
    soilDepthM: 1.8,
    midStratum: 'calcite',
    deepBasaltDepthM: 7.5,
    alloyDepthM: 18.0,
    yieldScale: { soil: 0.85, basalt: 0.9, calcite: 1.45, builderAlloy: 1.05 },
  },
  'cloud-forest-v1': {
    flavorLabel: 'Tepui Humus & Quartzite',
    soilDepthM: 3.6,
    midStratum: 'soil',
    deepBasaltDepthM: 7.0,
    alloyDepthM: 18.0,
    yieldScale: { soil: 1.3, basalt: 1.0, calcite: 0.95, builderAlloy: 1.0 },
  },
  'badlands-hoodoos-v1': {
    flavorLabel: 'Banded Ochre Clay & Basalt',
    soilDepthM: 2.2,
    midStratum: 'basalt',
    deepBasaltDepthM: 5.5,
    alloyDepthM: 18.0,
    yieldScale: { soil: 0.9, basalt: 1.2, calcite: 1.1, builderAlloy: 1.1 },
  },
  'glacial-lagoons-v1': {
    flavorLabel: 'Moraine Gravel & Outwash',
    soilDepthM: 2.6,
    midStratum: 'basalt',
    deepBasaltDepthM: 6.5,
    alloyDepthM: 18.0,
    yieldScale: { soil: 0.95, basalt: 1.15, calcite: 1.0, builderAlloy: 1.0 },
  },
  'sea-stacks-v1': {
    flavorLabel: 'Chalk & Marine Calcite',
    soilDepthM: 2.5,
    midStratum: 'calcite',
    deepBasaltDepthM: 9.0,
    alloyDepthM: 18.0,
    yieldScale: { soil: 0.9, basalt: 0.9, calcite: 1.45, builderAlloy: 1.0 },
  },
  'limestone-cenotes-v1': {
    flavorLabel: 'Karst Limestone Aquifer',
    soilDepthM: 2.5,
    midStratum: 'calcite',
    deepBasaltDepthM: 9.5,
    alloyDepthM: 18.0,
    yieldScale: { soil: 0.95, basalt: 0.85, calcite: 1.45, builderAlloy: 1.05 },
  },
  'mangrove-deltas-v1': {
    flavorLabel: 'Peat Silt & Tidal Clay',
    soilDepthM: 4.5,
    midStratum: 'soil',
    deepBasaltDepthM: 8.5,
    alloyDepthM: 18.0,
    yieldScale: { soil: 1.45, basalt: 0.8, calcite: 1.05, builderAlloy: 0.95 },
  },
  'obsidian-steppes-v1': {
    flavorLabel: 'Obsidian Glass & Basalt',
    soilDepthM: 1.6,
    midStratum: 'basalt',
    deepBasaltDepthM: 4.2,
    alloyDepthM: 17.0,
    yieldScale: { soil: 0.7, basalt: 1.45, calcite: 0.85, builderAlloy: 1.3 },
  },
  'bioluminescent-fjords-v1': {
    flavorLabel: 'Glacial Gneiss & Phosphor Silt',
    soilDepthM: 2.1,
    midStratum: 'basalt',
    deepBasaltDepthM: 5.2,
    alloyDepthM: 18.0,
    yieldScale: { soil: 0.9, basalt: 1.25, calcite: 1.1, builderAlloy: 1.1 },
  },
  'redwood-calderas-v1': {
    flavorLabel: 'Redwood Humus & Caldera Tuff',
    soilDepthM: 4.1,
    midStratum: 'soil',
    deepBasaltDepthM: 7.2,
    alloyDepthM: 17.5,
    yieldScale: { soil: 1.4, basalt: 1.15, calcite: 0.9, builderAlloy: 1.1 },
  },
  'oneill-habitat-v1': {
    flavorLabel: 'Engineered Cylinder Soil',
    soilDepthM: 3.5,
    midStratum: 'soil',
    deepBasaltDepthM: 7.0,
    alloyDepthM: 18.0,
    yieldScale: { soil: 1.25, basalt: 1.0, calcite: 1.0, builderAlloy: 1.1 },
  },
  'topopolis-v1': {
    flavorLabel: 'Engineered Cylinder Soil',
    soilDepthM: 3.5,
    midStratum: 'soil',
    deepBasaltDepthM: 7.0,
    alloyDepthM: 18.0,
    yieldScale: { soil: 1.25, basalt: 1.0, calcite: 1.0, builderAlloy: 1.1 },
  },
  'oneill-banded-v1': {
    flavorLabel: 'Land-Strip Soil (Glass Hull Guarded)',
    soilDepthM: 3.5,
    midStratum: 'soil',
    deepBasaltDepthM: 7.0,
    alloyDepthM: 18.0,
    yieldScale: { soil: 1.25, basalt: 1.0, calcite: 1.0, builderAlloy: 1.15 },
  },
};

/** All 26 curated built-in generator strata profile IDs (future 27+ slugs fall back cleanly). */
export const DIG_STRATA_GENERATORS: readonly string[] = Object.freeze(
  Object.keys(GENERATOR_STRATA_PROFILES),
);

const MAX_GENERATOR_ID_LEN = 128;

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

/** Returns true when `generatorId` has a curated generator-honest excavation strata profile. */
export function hasCuratedWebDigStrataProfile(generatorId?: string): boolean {
  if (generatorId !== undefined && typeof generatorId !== 'string') return false;
  const rawGen = stripControlChars(generatorId ?? DEFAULT_WORLD_GENERATOR)
    .trim()
    .toLowerCase();
  return rawGen.length > 0 && Object.hasOwn(GENERATOR_STRATA_PROFILES, rawGen);
}

/** Resolves generator-honest excavation strata profile for all 26 built-in & future 27+ slugs. */
export function resolveWebDigStrataProfile(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): DigGeneratorStrataProfile {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : null;
  const rawGen = stripControlChars(
    typeof safeSpec?.generator === 'string' ? safeSpec.generator : DEFAULT_WORLD_GENERATOR,
  )
    .trim()
    .slice(0, MAX_GENERATOR_ID_LEN)
    .toLowerCase();
  if (Object.hasOwn(GENERATOR_STRATA_PROFILES, rawGen)) {
    const found = GENERATOR_STRATA_PROFILES[rawGen];
    if (found) return { generatorId: rawGen, ...found };
  }
  return {
    generatorId: rawGen || DEFAULT_WORLD_GENERATOR,
    flavorLabel: 'Loam & Ring Basalt',
    soilDepthM: 2.5,
    midStratum: 'soil',
    deepBasaltDepthM: 6.0,
    alloyDepthM: 18.0,
    yieldScale: { soil: 1.0, basalt: 1.0, calcite: 1.0, builderAlloy: 1.0 },
  };
}

const OPTION_B_WINDOW_MARGIN = 0.04;
const FOUR_THIRDS_PI = (4 / 3) * Math.PI;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function wrapDigAbsS(pos: Readonly<RingPos> | null | undefined, circ: number): number | null {
  if (!pos || typeof pos !== 'object') return null;
  const safeTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : Number.NaN;
  const safeS = Number.isFinite(pos.s) ? pos.s : Number.NaN;
  if (!Number.isFinite(safeTs0) || !Number.isFinite(safeS)) return null;
  const raw = absS(pos);
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : null;
  }
  const tiles = circ / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) return null;
  const candidate = floorMod(floorMod(safeTs0, tiles) * TILE_BASE_M + floorMod(safeS, circ), circ);
  return Number.isFinite(candidate) ? (candidate === 0 ? 0 : candidate) : null;
}

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for even `bands: 6`, odd `bands: 3`,
 * AND defaulted `generator: 'oneill-banded-v1'` with omitted/non-finite `bands` on `ends === 'caps'`),
 * returning `0` on open Ringworlds (`ends !== 'caps'`) and explicit Option A cylinders (`bands < 2`).
 */
export function resolveWebDigOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const isBandedGen =
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1';
  const raw = spec.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return isBandedGen ? 3 : 0;
  }
  if (raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

/**
 * True when an excavation sphere `(pos, brushRadiusM)` intersects an O'Neill Option B
 * transparent window strip (`p >= 0.46` or `p < 0.04` plus angular brush clearance),
 * using overflow-safe multi-tile wrapping. Strictly `false` on open rings & Option A cylinders.
 */
export function isWebDigPosOnOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Readonly<RingPos>,
  brushRadiusM = 0,
  margin = OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || !pos || typeof pos !== 'object') {
    return false;
  }
  const pairs = resolveWebDigOptionBBandPairs(spec);
  const C = spec.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeR = Number.isFinite(brushRadiusM) && brushRadiusM > 0 ? brushRadiusM : 0;
  const safeMargin = Number.isFinite(margin) ? clamp(margin, 0, 0.25) : OPTION_B_WINDOW_MARGIN;
  const padPhase = clamp((safeR / C) * pairs, 0, 0.2);
  const effMargin = safeMargin + padPhase;
  const wrappedAbsS = wrapDigAbsS(pos, C);
  if (wrappedAbsS === null) return false;
  const f = wrappedAbsS / C;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - effMargin || p < effMargin;
}

/** Classifies excavation stratum from depth below local surface and active ring generator. */
export function classifyWebDigStratum(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
  depthBelowSurfaceM: number,
): WebDigStratum {
  const depth = Number.isFinite(depthBelowSurfaceM) ? Math.max(0, depthBelowSurfaceM) : 0;
  const profile = resolveWebDigStrataProfile(spec);
  if (depth >= profile.alloyDepthM) return 'builder-alloy';
  if (depth < profile.soilDepthM) return 'soil';
  if (profile.midStratum === 'calcite') {
    return depth >= profile.deepBasaltDepthM ? 'basalt' : 'calcite';
  }
  if (depth >= profile.deepBasaltDepthM || profile.midStratum === 'basalt') return 'basalt';
  return 'soil';
}

/**
 * Evaluates deterministic M5 salvage/material yields for one applied terrain `dig` op.
 */
export function evaluateWebDigSalvageYield(
  spec: Pick<RingSpec, 'generator' | 'condition'>,
  ringKeyStr: string,
  pos: Readonly<RingPos>,
  surfaceHeightM: number,
  radiusM: number,
  strength: number,
): DigSalvageYieldDetail {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : null;
  const safePos: RingPos = {
    ts0: pos && typeof pos === 'object' && Number.isFinite(pos.ts0) ? pos.ts0 : 0,
    s: pos && typeof pos === 'object' && Number.isFinite(pos.s) ? pos.s : 0,
    u: pos && typeof pos === 'object' && Number.isFinite(pos.u) ? pos.u : 0,
    h: pos && typeof pos === 'object' && Number.isFinite(pos.h) ? pos.h : 0,
  };
  const safeSurf = Number.isFinite(surfaceHeightM) ? surfaceHeightM : safePos.h;
  const depthBelowSurfaceM = Math.max(0, safeSurf - safePos.h);
  const profile = resolveWebDigStrataProfile(safeSpec);
  const stratum = classifyWebDigStratum(safeSpec, depthBelowSurfaceM);
  const safeR = clamp(Number.isFinite(radiusM) ? radiusM : 2, 0.5, 8);
  const safeS = clamp(Number.isFinite(strength) ? strength : 0.75, 0.05, 1);
  const round1 = (v: number) => {
    const r = Math.round(v * 10) / 10;
    return r === 0 ? 0 : r;
  };
  const vol = round1(FOUR_THIRDS_PI * safeR * safeR * safeR * safeS * 0.25);

  const salvageScale =
    safeSpec?.condition === 'failing' ? 1.5 : safeSpec?.condition === 'weathered' ? 1.2 : 0.85;

  let soil = 0;
  let basalt = 0;
  let calcite = 0;
  let builderAlloy = 0;

  switch (stratum) {
    case 'soil':
      soil = round1(vol * 1.1 * profile.yieldScale.soil);
      basalt = round1(vol * 0.15 * profile.yieldScale.basalt);
      break;
    case 'calcite':
      calcite = round1(vol * 0.9 * profile.yieldScale.calcite);
      basalt = round1(vol * 0.55 * profile.yieldScale.basalt);
      builderAlloy = round1(vol * 0.1 * salvageScale * profile.yieldScale.builderAlloy);
      break;
    case 'basalt':
      basalt = round1(vol * 1.25 * profile.yieldScale.basalt);
      calcite = round1(vol * 0.2 * profile.yieldScale.calcite);
      builderAlloy = round1(vol * 0.25 * salvageScale * profile.yieldScale.builderAlloy);
      break;
    case 'builder-alloy':
      basalt = round1(vol * 0.5 * profile.yieldScale.basalt);
      calcite = round1(vol * 0.25 * profile.yieldScale.calcite);
      builderAlloy = round1(vol * 0.9 * salvageScale * profile.yieldScale.builderAlloy);
      break;
  }

  return {
    ringKey: typeof ringKeyStr === 'string' ? ringKeyStr : '',
    stratum,
    depthBelowSurfaceM: round1(depthBelowSurfaceM),
    excavatedVolumeM3: vol,
    soil,
    basalt,
    calcite,
    builderAlloy,
    pos: safePos,
  };
}

/**
 * Capture-phase `Escape` guard for closing the compact Terrain Digging HUD panel.
 * Strictly respects editable targets, IME composition, modifiers, open modals, and `.aw-clean`.
 */
export function shouldCloseDiggingOnEscape(
  e: KeyboardEvent,
  doc: Document | undefined,
  panelOpen: boolean,
): boolean {
  if (!panelOpen || !e || !doc) return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  if (e.key !== 'Escape') return false;

  let pathTarget: EventTarget | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      pathTarget = e.composedPath()[0] ?? undefined;
    } catch {
      pathTarget = undefined;
    }
  }
  if (
    isEditableKeyTarget(pathTarget ?? e.target, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(doc.activeElement, NO_ACTIVE_DOC)
  ) {
    return false;
  }
  if (hasOpenModalDialog(doc)) return false;
  if (
    doc.documentElement?.classList?.contains('aw-clean') ||
    doc.body?.classList?.contains('aw-clean')
  ) {
    return false;
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') !== null ||
        doc.querySelector('.aw-ui.aw-clean') !== null
      ) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

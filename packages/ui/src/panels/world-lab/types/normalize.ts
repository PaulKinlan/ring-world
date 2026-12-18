// World Lab cylinder physics readout and event-detail normalization (split from `activity.ts`, #7094).
import type {
  WorldLabBands,
  WorldLabCylinderPhysics,
  WorldLabDetail,
  WorldLabEnds,
  WorldLabGeneratorCategory,
  WorldLabGeneratorOption,
  WorldLabSelection,
  WorldLabSpecPhysics,
} from './core.ts';
import { parseWorldLabSelectionFromHref, presetById, sanitizeGeneratorId } from './url.ts';

const STANDARD_GRAVITY_MPS2 = 9.80665;

/**
 * Computes cylinder rotational physics (`g_0`, diameter `2R`, rim spin `v_rim`, rotation period
 * `T`, and `0g` axis altitude `R`) from `specPhysics` when it matches the active cylinder or from
 * the selected cylinder preset. Returns `null` for open rings (`ends !== 'caps'`).
 */
export function computeCylinderPhysicsReadout(
  selection: WorldLabSelection,
  specPhysics?: WorldLabSpecPhysics | null,
): WorldLabCylinderPhysics | null {
  if (selection.ends !== 'caps') return null;
  const preset = presetById(selection.preset);
  const presetRadiusM = preset.radiusM ?? 3_200;
  const presetGravityG = preset.gravityG ?? 1.0;

  const useSpec =
    specPhysics != null &&
    specPhysics.ends === 'caps' &&
    Number.isFinite(specPhysics.radiusM) &&
    specPhysics.radiusM > 0 &&
    Number.isFinite(specPhysics.gravityG) &&
    specPhysics.gravityG > 0 &&
    Math.abs(specPhysics.radiusM - presetRadiusM) / presetRadiusM <= 0.15;

  const radiusM = useSpec ? specPhysics.radiusM : presetRadiusM;
  const gravityG = useSpec ? specPhysics.gravityG : presetGravityG;
  const rimSpinMps =
    useSpec &&
    typeof specPhysics.spinMps === 'number' &&
    Number.isFinite(specPhysics.spinMps) &&
    specPhysics.spinMps > 0
      ? specPhysics.spinMps
      : Math.sqrt(gravityG * STANDARD_GRAVITY_MPS2 * radiusM);
  const rotationS =
    useSpec &&
    typeof specPhysics.rotationS === 'number' &&
    Number.isFinite(specPhysics.rotationS) &&
    specPhysics.rotationS > 0
      ? specPhysics.rotationS
      : (2 * Math.PI * radiusM) / rimSpinMps;

  return {
    gravityG,
    radiusM,
    diameterM: radiusM * 2,
    rimSpinMps,
    rotationS,
    zeroGAltitudeM: radiusM,
  };
}

/** Hard upper bound on generator options accepted per World Lab payload. */
export const MAX_WORLD_LAB_GENERATORS = 128;

const MAX_WORLD_LAB_PHYSICS_MAG = 1e9;

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const cleaned = stripControlChars(raw).trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function safeMetric(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(raw, MAX_WORLD_LAB_PHYSICS_MAG);
}

export function formatCylinderPhysicsReadout(physics: WorldLabCylinderPhysics): {
  readonly gravity: string;
  readonly diameter: string;
  readonly rimSpin: string;
  readonly period: string;
  readonly zeroGAltitude: string;
} {
  const gravityG = safeMetric(physics?.gravityG);
  const diameterM = safeMetric(physics?.diameterM);
  const rimSpinMps = safeMetric(physics?.rimSpinMps);
  const rotationS = safeMetric(physics?.rotationS);
  const zeroGAltitudeM = safeMetric(physics?.zeroGAltitudeM);
  const periodMin = rotationS / 60;
  return {
    gravity: `${gravityG.toFixed(2)} g`,
    diameter: `${(diameterM / 1_000).toFixed(1)} km`,
    rimSpin: `${rimSpinMps.toFixed(1)} m/s`,
    period: `${rotationS.toFixed(1)} s (${periodMin.toFixed(2)} min)`,
    zeroGAltitude: `${(zeroGAltitudeM / 1_000).toFixed(2)} km`,
  };
}

function sanitizeSpecPhysics(raw: unknown): WorldLabSpecPhysics | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const radiusM = own(r, 'radiusM');
  const widthM = own(r, 'widthM');
  const gravityG = own(r, 'gravityG');
  if (
    typeof radiusM !== 'number' ||
    !Number.isFinite(radiusM) ||
    radiusM <= 0 ||
    typeof widthM !== 'number' ||
    !Number.isFinite(widthM) ||
    widthM <= 0 ||
    typeof gravityG !== 'number' ||
    !Number.isFinite(gravityG) ||
    gravityG <= 0
  ) {
    return undefined;
  }
  const rawEnds = own(r, 'ends');
  const ends: WorldLabEnds | undefined =
    rawEnds === 'caps' ? 'caps' : rawEnds === 'rim' ? 'rim' : undefined;
  const rawSpin = own(r, 'spinMps');
  const spinMps =
    typeof rawSpin === 'number' && Number.isFinite(rawSpin) && rawSpin > 0 ? rawSpin : undefined;
  const rawRot = own(r, 'rotationS');
  const rotationS =
    typeof rawRot === 'number' && Number.isFinite(rawRot) && rawRot > 0 ? rawRot : undefined;
  return {
    ...(ends ? { ends } : {}),
    radiusM,
    widthM,
    gravityG,
    ...(spinMps !== undefined ? { spinMps } : {}),
    ...(rotationS !== undefined ? { rotationS } : {}),
  };
}

export function normalizeWorldLabDetail(raw: unknown): WorldLabDetail {
  const fallbackSelection: WorldLabSelection = {
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'ring-v1',
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { active: false, currentHref: '/r/amber-hollow', selection: fallbackSelection };
  }
  const obj = raw as Record<string, unknown>;
  const active = own(obj, 'active') === true;
  const rawOpen = own(obj, 'open');
  const open = typeof rawOpen === 'boolean' ? rawOpen : undefined;
  const cleanedHref = cleanText(own(obj, 'currentHref'), 512);
  const currentHref = cleanedHref.length > 0 ? cleanedHref : '/r/amber-hollow';
  const rawSelectionVal = own(obj, 'selection');
  const rawSel =
    rawSelectionVal && typeof rawSelectionVal === 'object' && !Array.isArray(rawSelectionVal)
      ? (rawSelectionVal as Record<string, unknown>)
      : null;
  const parsed = parseWorldLabSelectionFromHref(currentHref);
  const selPreset = rawSel ? own(rawSel, 'preset') : undefined;
  const selEnds = rawSel ? own(rawSel, 'ends') : undefined;
  const selBands = rawSel ? own(rawSel, 'bands') : undefined;
  const selGen = rawSel ? own(rawSel, 'generator') : undefined;
  const selLiving = rawSel ? own(rawSel, 'livingExplore') : undefined;
  const preset = presetById(typeof selPreset === 'string' ? selPreset : parsed.preset).id;
  const ends: WorldLabEnds = selEnds === 'caps' ? 'caps' : selEnds === 'rim' ? 'rim' : parsed.ends;
  const bands: WorldLabBands =
    ends === 'caps' && (selBands === 6 || (selBands === undefined && parsed.bands === 6)) ? 6 : 1;
  const generator = sanitizeGeneratorId(selGen, parsed.generator);
  const livingExplore = typeof selLiving === 'boolean' ? selLiving : true;

  let generators: WorldLabGeneratorOption[] | undefined;
  const rawGenerators = own(obj, 'generators');
  if (Array.isArray(rawGenerators)) {
    const out: WorldLabGeneratorOption[] = [];
    const seen = new Set<string>();
    for (const g of rawGenerators) {
      if (out.length >= MAX_WORLD_LAB_GENERATORS) break;
      if (!g || typeof g !== 'object' || Array.isArray(g)) continue;
      const item = g as Record<string, unknown>;
      const id = sanitizeGeneratorId(own(item, 'id'), '');
      const label = cleanText(own(item, 'label'), 80);
      if (!id || !label || seen.has(id)) continue;
      seen.add(id);
      const rawCat = own(item, 'category');
      const category: WorldLabGeneratorCategory | undefined =
        rawCat === 'Classic' || rawCat === "O'Neill Habitat" || rawCat === 'Biomes'
          ? rawCat
          : undefined;
      const rawRecEnds = own(item, 'recommendedEnds');
      const rawRecBands = own(item, 'recommendedBands');
      out.push({
        id,
        label,
        description: cleanText(own(item, 'description'), 160),
        ...(category ? { category } : {}),
        ...(rawRecEnds === 'caps' || rawRecEnds === 'rim' ? { recommendedEnds: rawRecEnds } : {}),
        ...(rawRecBands === 1 || rawRecBands === 6 ? { recommendedBands: rawRecBands } : {}),
      });
    }
    if (out.length > 0) generators = out;
  }

  const specPhysics = sanitizeSpecPhysics(own(obj, 'specPhysics'));

  return {
    active,
    ...(open !== undefined ? { open } : {}),
    currentHref,
    selection: { preset, ends, bands, generator, livingExplore },
    ...(generators ? { generators } : {}),
    ...(specPhysics ? { specPhysics } : {}),
  };
}

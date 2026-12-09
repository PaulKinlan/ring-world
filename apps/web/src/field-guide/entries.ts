// Pure naturalist & astrophysics field guide catalog, live contextual evaluator,
// auto-discovery milestone checklist persistence, and Alt+Shift+3 hotkey guards.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** LocalStorage key persisting discovered milestones across sessions & tabs. */
export const FIELD_GUIDE_STORAGE_KEY = 'arcward.fieldguide.v1';
/** CustomEvent name emitted on `document` whenever discoveries or open state change. */
export const FIELD_GUIDE_EVENT = 'arcward:field-guide';
/** Weather event emitted by `@arcward/web` weather bridge (`StormSeverity`). */
export const FIELD_GUIDE_WEATHER_EVENT = 'arcward:weather';
/** Standard Earth gravity constant, m/s^2 (docs/design/01-physics-and-scale.md). */
export const FIELD_GUIDE_G0_MPS2 = 9.80665;

export type FieldGuideCategory = 'Habitat' | 'Atmosphere' | 'Astrophysics';

export type FieldGuideEntryId =
  | 'coastal-shelf'
  | 'alpine-ridges'
  | 'high-cruise'
  | 'ringworld-horizon'
  | 'oneill-gravity'
  | 'oneill-mirrors'
  | 'archlight-eclipse'
  | 'living-storm';

export type FieldGuideMilestoneId =
  | 'coastline'
  | 'highland-overlook'
  | 'high-cruise'
  | 'oneill-visit'
  | 'axial-low-g'
  | 'dusk-archlight'
  | 'living-storm';

export interface FieldGuideEntry {
  readonly id: FieldGuideEntryId;
  readonly title: string;
  readonly category: FieldGuideCategory;
  readonly formula: string;
  readonly summary: string;
}

export interface FieldGuideMilestone {
  readonly id: FieldGuideMilestoneId;
  readonly label: string;
  readonly hint: string;
}

export const FIELD_GUIDE_ENTRIES: readonly FieldGuideEntry[] = Object.freeze([
  {
    id: 'coastal-shelf',
    title: 'Coastal Shelf & Bathymetry',
    category: 'Habitat',
    formula: 'Beer-Lambert attenuation · I(d) = I₀ · exp(-k·d)',
    summary:
      'Shallow littoral shelves scatter bright turquoise sunlight off sandy seabeds while deeper basins absorb red wavelengths first, shifting smoothly into deep cobalt.',
  },
  {
    id: 'alpine-ridges',
    title: 'Alpine Ridges & Snow Sastrugi',
    category: 'Habitat',
    formula: 'Lapse cooling · ΔT ≈ -6.5 °C / km',
    summary:
      'Exposed escarpments reveal layered sedimentary bedding and fracture crevices, while prevailing mountain winds sculpt high snowfields into elongated sastrugi ridges.',
  },
  {
    id: 'high-cruise',
    title: 'High-Altitude Horizon Cruise',
    category: 'Atmosphere',
    formula: 'Concave horizon lift · Δh(x) = x² / (2R)',
    summary:
      'Unlike a planet whose surface drops away, a spinning habitat curves upward with distance so distant seas, canopies, and cloud decks rise continuously into the sky.',
  },
  {
    id: 'ringworld-horizon',
    title: 'Ringworld Spinward Horizon',
    category: 'Astrophysics',
    formula: 'v_rim = √(g₀ · R) · T = 2πR / v_rim',
    summary:
      'Centrifugal spin holds oceans, air, and terrain pinned inside the hull while rim walls at ±W/2 contain the atmosphere against vacuum.',
  },
  {
    id: 'oneill-gravity',
    title: "O'Neill Centrifugal Gravity g(h)",
    category: 'Astrophysics',
    formula: 'g(h) = g₀ · clamp(1 - h / R, 0, 1)',
    summary:
      'Climbing inward toward the central rotation axis lowers apparent weight linearly to 0g, extending glider L/D glide ratios and amplifying gentle Coriolis drift.',
  },
  {
    id: 'oneill-mirrors',
    title: "O'Neill 45° Solar Mirrors & Window Strips",
    category: 'Astrophysics',
    formula: 'bands = 6 · 3 × 60° land + 3 × 60° window strips',
    summary:
      'Classic Island Three habitats alternate forested valley strips with panoramic glazed windows fed by external 45° mirrors that modulate day and night.',
  },
  {
    id: 'archlight-eclipse',
    title: 'Shadow-Square Eclipses & Archlight',
    category: 'Atmosphere',
    formula: 'Arch irradiance + twilight Mie scatter',
    summary:
      'When shadow squares transit the central star or twilight deepens, warm scattered light from the sunlit overhead arch illuminates nocturnal coasts and mesospheric veils.',
  },
  {
    id: 'living-storm',
    title: 'Thermal Updrafts & Living Storms',
    category: 'Atmosphere',
    formula: 'Buoyant lift · v_TE = v_h + (v·dv/dt) / g_eff',
    summary:
      'Sun-warmed valleys drive rising helical thermals for unpowered soaring, while converging pressure cells spawn squalls, rain curtains, and distance-delayed thunder.',
  },
]);

export const FIELD_GUIDE_MILESTONES: readonly FieldGuideMilestone[] = Object.freeze([
  { id: 'coastline', label: 'Coastline Explorer', hint: 'Visit a coastal shelf below 15 m AGL' },
  { id: 'highland-overlook', label: 'Highland Overlook', hint: 'Climb above 400 m elevation' },
  { id: 'high-cruise', label: 'High-Altitude Cruise', hint: 'Soar or fly above 900 m AGL' },
  {
    id: 'oneill-visit',
    label: "O'Neill Cylinder Visit",
    hint: "Explore a closed O'Neill cylinder",
  },
  { id: 'axial-low-g', label: 'Axial Low-G Zone', hint: 'Ascend below 0.50 g inside a cylinder' },
  {
    id: 'dusk-archlight',
    label: 'Dusk & Night Archlight',
    hint: 'Witness twilight or night skies',
  },
  { id: 'living-storm', label: 'Living Storm Witness', hint: 'Encounter a watch or warning storm' },
]);

const VALID_MILESTONE_IDS = new Set<string>(FIELD_GUIDE_MILESTONES.map((m) => m.id));

export interface FieldGuideSampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: Readonly<RingPos>;
  readonly groundH?: number;
  readonly daylight?: number;
  readonly stormSeverity?: string;
}

export interface FieldGuideContext {
  readonly ringName: string;
  readonly isCylinder: boolean;
  readonly altitudeM: number;
  readonly aglM: number;
  readonly effectiveGravityG: number;
  readonly stripLabel: string;
  readonly activeEntryIds: readonly FieldGuideEntryId[];
  readonly liveNotes: Readonly<Partial<Record<FieldGuideEntryId, string>>>;
  readonly triggeredMilestones: readonly FieldGuideMilestoneId[];
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(1, v);
}

function safeAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : 0;
  const raw = wrappedTs0 * TILE_BASE_M + (Number.isFinite(pos.s) ? pos.s : 0);
  return Number.isFinite(raw) ? floorMod(raw, circumferenceM) : 0;
}

/** Evaluates live contextual phenomena & discovery triggers from world geometry and explorer pose. */
export function evaluateFieldGuideContext(input: FieldGuideSampleInput): FieldGuideContext {
  const { spec, pos } = input;
  const safeH = Number.isFinite(pos.h) ? pos.h : 0;
  const aglM =
    typeof input.groundH === 'number' && Number.isFinite(input.groundH)
      ? Math.max(0, safeH - input.groundH)
      : Math.max(0, safeH);
  const isCylinder = spec?.ends === 'caps';
  const g0G = spec && Number.isFinite(spec.gravityG) && spec.gravityG >= 0 ? spec.gravityG : 1;
  const radiusM = spec && Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 1;
  const radialFrac = isCylinder ? clamp01(1 - Math.max(0, safeH) / radiusM) : 1;
  const effectiveGravityG = Math.round(g0G * radialFrac * 1_000) / 1_000;
  const bands =
    spec && typeof spec.bands === 'number' && Number.isFinite(spec.bands)
      ? Math.floor(spec.bands)
      : 1;
  const isBanded = isCylinder && bands >= 2;
  const oceanFrac = spec && Number.isFinite(spec.oceanFraction) ? spec.oceanFraction : 0.25;
  const daylight =
    typeof input.daylight === 'number' && Number.isFinite(input.daylight)
      ? clamp01(input.daylight)
      : 0.8;
  const sev = typeof input.stormSeverity === 'string' ? input.stormSeverity.toLowerCase() : 'calm';
  const stormActive = sev === 'watch' || sev === 'warning' || sev === 'gale' || sev === 'storm';

  let stripLabel = 'Continuous Land';
  if (isBanded && spec) {
    const stripCount = bands % 2 === 0 ? bands : bands * 2;
    const f =
      spec.circumferenceM > 0 ? safeAbsS(pos, spec.circumferenceM) / spec.circumferenceM : 0;
    const idx = Math.floor(f * stripCount) % stripCount;
    const pairNum = Math.floor(idx / 2) + 1;
    const pairs = stripCount / 2;
    stripLabel =
      idx % 2 === 0 ? `Land Strip ${pairNum}/${pairs}` : `Window Strip ${pairNum}/${pairs}`;
  }

  const activeEntryIds: FieldGuideEntryId[] = [];
  const liveNotes: Partial<Record<FieldGuideEntryId, string>> = {};
  const triggeredMilestones: FieldGuideMilestoneId[] = [];

  if (oceanFrac > 0.02 && aglM < 15 && safeH <= 25) {
    activeEntryIds.push('coastal-shelf');
    liveNotes['coastal-shelf'] = `Now at ${Math.round(aglM)} m AGL near littoral zone`;
    triggeredMilestones.push('coastline');
  }
  if (safeH > 400) {
    activeEntryIds.push('alpine-ridges');
    liveNotes['alpine-ridges'] = `Current elevation ${Math.round(safeH)} m above datum`;
    triggeredMilestones.push('highland-overlook');
  }
  if (aglM > 900) {
    activeEntryIds.push('high-cruise');
    liveNotes['high-cruise'] = `Cruising at ${Math.round(aglM)} m AGL`;
    triggeredMilestones.push('high-cruise');
  }

  if (isCylinder) {
    activeEntryIds.push('oneill-gravity');
    const diamKm = ((radiusM * 2) / 1_000).toFixed(1);
    liveNotes['oneill-gravity'] =
      `Local g(h) = ${effectiveGravityG.toFixed(2)} g · Interior 2R = ${diamKm} km`;
    triggeredMilestones.push('oneill-visit');
    if (effectiveGravityG < 0.5) {
      triggeredMilestones.push('axial-low-g');
    }
    if (isBanded) {
      activeEntryIds.push('oneill-mirrors');
      liveNotes['oneill-mirrors'] = `Currently over ${stripLabel} (${bands} strips)`;
    }
  } else {
    activeEntryIds.push('ringworld-horizon');
    const vRim = Math.sqrt(g0G * FIELD_GUIDE_G0_MPS2 * radiusM);
    const circKm = spec ? (spec.circumferenceM / 1_000).toFixed(0) : '—';
    liveNotes['ringworld-horizon'] =
      `Rim spin ≈ ${(vRim / 1_000).toFixed(1)} km/s · C = ${circKm} km`;
  }

  if (daylight < 0.35) {
    activeEntryIds.push('archlight-eclipse');
    liveNotes['archlight-eclipse'] = `Low solar daylight (${Math.round(daylight * 100)}%)`;
    triggeredMilestones.push('dusk-archlight');
  }
  if (stormActive) {
    activeEntryIds.push('living-storm');
    liveNotes['living-storm'] = `Active weather advisory: ${sev}`;
    triggeredMilestones.push('living-storm');
  }

  const ringName =
    spec && typeof spec.name === 'string' && spec.name.trim().length > 0 ? spec.name : 'Ringworld';

  return {
    ringName,
    isCylinder,
    altitudeM: Math.round(safeH * 10) / 10,
    aglM: Math.round(aglM * 10) / 10,
    effectiveGravityG,
    stripLabel,
    activeEntryIds,
    liveNotes,
    triggeredMilestones,
  };
}

/** Sanitizes an arbitrary JSON value into a deduplicated set of known milestone IDs. */
export function normalizeDiscoveredMilestones(raw: unknown): FieldGuideMilestoneId[] {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { discovered?: unknown }).discovered)
      ? (raw as { discovered: unknown[] }).discovered
      : [];
  const seen = new Set<FieldGuideMilestoneId>();
  for (const item of arr) {
    if (typeof item === 'string' && VALID_MILESTONE_IDS.has(item)) {
      seen.add(item as FieldGuideMilestoneId);
    }
  }
  return FIELD_GUIDE_MILESTONES.map((m) => m.id).filter((id) => seen.has(id));
}

export function loadDiscoveredMilestones(storage?: StorageLike | null): FieldGuideMilestoneId[] {
  if (!storage || typeof storage.getItem !== 'function') return [];
  try {
    const raw = storage.getItem(FIELD_GUIDE_STORAGE_KEY);
    if (!raw) return [];
    return normalizeDiscoveredMilestones(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveDiscoveredMilestones(
  storage: StorageLike | null | undefined,
  ids: readonly FieldGuideMilestoneId[],
): boolean {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    const clean = normalizeDiscoveredMilestones(ids);
    storage.setItem(FIELD_GUIDE_STORAGE_KEY, JSON.stringify({ v: 1, discovered: clean }));
    return true;
  } catch {
    return false;
  }
}

interface GuardKeyLike {
  readonly code?: string;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  readonly composedPath?: () => readonly unknown[];
}

interface GuardDocLike {
  readonly activeElement?: unknown;
  readonly documentElement?: { readonly classList?: { contains(c: string): boolean } };
  readonly querySelector?: (selector: string) => unknown;
}

function isEditableTarget(el: unknown): boolean {
  if (!el || typeof el !== 'object') return false;
  const node = el as { tagName?: string; isContentEditable?: boolean };
  if (node.isContentEditable) return true;
  const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Guards collision-free `Alt+Shift+3` (`Digit3`) against bare `Digit3` (ring class switch),
 * `Shift+3`, other modifiers, IME, repeat, editable inputs, open modals, and Clean View.
 */
export function shouldToggleFieldGuide(ev: GuardKeyLike, doc?: GuardDocLike | null): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (ev.code !== 'Digit3') return false;

  const target =
    typeof ev.composedPath === 'function' ? (ev.composedPath()[0] ?? ev.target) : ev.target;
  if (isEditableTarget(target) || isEditableTarget(doc?.activeElement)) return false;

  if (doc?.documentElement?.classList?.contains('aw-clean')) return false;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (
        doc.querySelector('dialog[open]') != null ||
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null ||
        doc.querySelector('.aw-ui.aw-clean') != null
      ) {
        return false;
      }
    } catch {
      // Tolerate stub documents.
    }
  }
  return true;
}

// Pure deterministic logic for the Arcward Starship Hangar & Orbital Flight Deck (?flags=starship-hangar, #3112).
// Zero DOM access, zero Math.random(), zero performance.now(), strictly IP-clean Arcward terminology.
import { toSharedAddress, toUntouchedAddress } from '@arcward/address';
import {
  type CraftTier,
  floorMod,
  fromAbsS,
  isCraftTier,
  type RingPos,
  type RingSpec,
  type WorldAddress,
} from '@arcward/core';
import type { FlightOverdriveHudDetail, UiCraftState } from '@arcward/ui';
import { addressPath } from '../base-path.ts';
import {
  isCleanViewActive,
  isEditableKeyTarget,
  type KeyboardEventLike,
  type KeyboardGuardDocumentLike,
} from '../keyboard-guards.ts';
import { sectorOf } from '../world.ts';
import {
  type HangarBookmark,
  type HangarBookmarkCategory,
  type HangarBookmarkFilter,
  type HangarCraftOption,
  type HangarMachRegime,
  type HangarTelemetrySnapshot,
  MIN_MACH_AIR_DENSITY,
  SEA_LEVEL_SOUND_SPEED_MPS,
  STARSHIP_HANGAR_FLAG,
  STARSHIP_HANGAR_HOTKEY_CODE,
} from './types.ts';

const DEG_TO_RAD = Math.PI / 180;
/** Maximum O'Neill Option B land+window strip pairs supported by Starship Hangar bookmarks. */
export const MAX_HANGAR_OPTION_B_PAIRS = 12;
/** Maximum sanitized character length for dynamic ring/bookmark labels. */
export const MAX_HANGAR_LABEL_CHARS = 96;

/** Strips C0/DEL/C1 control characters, collapses whitespace, and caps length for safe display. */
export function sanitizeHangarLabel(raw: unknown, maxLen: number = MAX_HANGAR_LABEL_CHARS): string {
  if (typeof raw !== 'string') return '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
      cleaned += ' ';
    } else {
      cleaned += raw[i];
    }
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim();
  return normalized.length > maxLen ? normalized.slice(0, maxLen).trimEnd() : normalized;
}

/**
 * Resolves the number of alternating O'Neill Option B land+window strip pairs (`0` for open rings
 * or Option A `bands < 2`, `3` for defaulted/non-finite `oneill-banded-v1`, capped at `12`).
 */
export function resolveHangarOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const hasExplicit = typeof spec.bands === 'number' && Number.isFinite(spec.bands);
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  const rawBands = hasExplicit
    ? Math.floor(spec.bands as number)
    : gen === 'oneill-banded-v1'
      ? 6
      : 1;
  if (rawBands < 2) return 0;
  const pairCount = rawBands % 2 === 0 ? rawBands / 2 : rawBands;
  return Math.min(MAX_HANGAR_OPTION_B_PAIRS, Math.max(1, pairCount));
}

/** Ordered Arcward personal craft tiers exposed on the Starship Hangar deck. */
export const HANGAR_CRAFT_OPTIONS: readonly HangarCraftOption[] = Object.freeze([
  {
    tier: 'none',
    label: 'Foot',
    shortLabel: 'Foot',
    role: 'Surface survey & ground traversal',
    speedBand: '0–12 m/s',
    ceilingLabel: 'Ground',
    launchMode: 'walk',
  },
  {
    tier: 'suit',
    label: 'Wing-Suit',
    shortLabel: 'Suit',
    role: 'Thermal ridge soaring & cliff glide',
    speedBand: '12–95 m/s',
    ceilingLabel: '8 km',
    launchMode: 'fly',
  },
  {
    tier: 'flycycle',
    label: 'Flycycle',
    shortLabel: 'Flycycle',
    role: 'Low-altitude canyon & coastal skimming',
    speedBand: '30–320 m/s',
    ceilingLabel: '24 km',
    launchMode: 'fly',
  },
  {
    tier: 'ship',
    label: 'Starship',
    shortLabel: 'Starship',
    role: 'Supersonic atmospheric & orbital flight',
    speedBand: '120–12 km/s',
    ceilingLabel: 'Orbital',
    launchMode: 'fly',
  },
]);

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : Math.min(v, hi);
}

function finiteOr(v: number | undefined, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return v === 0 ? 0 : v;
}

function clampOverdriveTier(tier: number | undefined): 0 | 1 | 2 | 3 {
  if (typeof tier !== 'number' || !Number.isFinite(tier)) return 0;
  if (tier >= 3) return 3;
  if (tier >= 2) return 2;
  if (tier >= 1) return 1;
  return 0;
}

export function craftOptionForTier(tier: CraftTier): HangarCraftOption {
  for (const option of HANGAR_CRAFT_OPTIONS) {
    if (option.tier === tier) return option;
  }
  return HANGAR_CRAFT_OPTIONS[0] as HangarCraftOption;
}

/**
 * Classifies aerodynamic Mach regime from Mach number and relative atmospheric density.
 * Airless vacuum (`airDensity <= 0.02`) always reports `'vacuum'` so acoustic shock cones never
 * activate outside atmosphere.
 */
export function classifyMachRegime(machNumber: number, airDensity: number): HangarMachRegime {
  if (!Number.isFinite(airDensity) || airDensity <= MIN_MACH_AIR_DENSITY) return 'vacuum';
  if (!Number.isFinite(machNumber) || machNumber < 0.8) return 'subsonic';
  if (machNumber < 1.0) return 'transonic';
  if (machNumber < 5.0) return 'mach-cone';
  return 'hypersonic';
}

export interface TelemetryInput {
  readonly selectedTier: CraftTier;
  readonly craft?: UiCraftState | null;
  readonly overdrive?: FlightOverdriveHudDetail | null;
  readonly viewAltM?: number;
  readonly spec?: RingSpec | null;
}

/**
 * Combines live overdrive HUD events, live craft bridge telemetry, and fallback ring/view pose
 * into a bounded, NaN-safe telemetry snapshot for the Starship Hangar card & dialog.
 */
export function computeHangarTelemetry(input: TelemetryInput): HangarTelemetrySnapshot {
  const craft = input.craft ?? null;
  const overdrive = input.overdrive ?? null;
  const specAtmo = finiteOr(input.spec?.atmosphere?.density, 1.0);
  const specG = finiteOr(input.spec?.gravityG, 1.0);

  const tier: CraftTier =
    overdrive?.active && isCraftTier(overdrive.tier)
      ? overdrive.tier
      : craft && isCraftTier(craft.tier)
        ? craft.tier
        : input.selectedTier;

  const mounted = Boolean(
    overdrive?.active || craft?.mounted || tier === 'flycycle' || tier === 'ship',
  );
  const speedMps = Math.max(
    0,
    overdrive?.active ? finiteOr(overdrive.speedMps, 0) : finiteOr(craft?.speedMps, 0),
  );
  const altAglM = craft ? finiteOr(craft.altAglM, 0) : finiteOr(input.viewAltM, 0);
  const airDensity = clamp(craft ? finiteOr(craft.airDensity, specAtmo) : specAtmo, 0, 4);
  const soundSpeedMps =
    airDensity > MIN_MACH_AIR_DENSITY
      ? SEA_LEVEL_SOUND_SPEED_MPS * clamp(0.86 + 0.14 * Math.min(airDensity, 1.5), 0.72, 1.15)
      : 0;

  let machNumber = 0;
  if (airDensity > MIN_MACH_AIR_DENSITY) {
    if (overdrive?.active && Number.isFinite(overdrive.machRatio) && overdrive.machRatio >= 0) {
      machNumber = overdrive.machRatio;
    } else if (soundSpeedMps > 0) {
      machNumber = speedMps / soundSpeedMps;
    }
  }

  const machRegime = classifyMachRegime(machNumber, airDensity);
  const machConeActive =
    airDensity > MIN_MACH_AIR_DENSITY &&
    (machNumber >= 0.92 || (overdrive?.shockPulse ?? 0) > 0.05);

  const boostActive = Boolean(overdrive?.boostEffective || craft?.boostActive);
  let overdriveTier: 0 | 1 | 2 | 3 = 0;
  if (overdrive?.active) {
    overdriveTier = clampOverdriveTier(overdrive.overdriveTier);
  } else if (boostActive) {
    if (machNumber >= 1.5) overdriveTier = 3;
    else if (machNumber >= 0.9) overdriveTier = 2;
    else overdriveTier = 1;
  }

  const energy = clamp(
    overdrive?.active ? finiteOr(overdrive.energy, 1) : finiteOr(craft?.energy, 1),
    0,
    1,
  );
  const heat = clamp(
    overdrive?.active ? finiteOr(overdrive.heat, 0) : boostActive ? 0.35 : 0,
    0,
    1,
  );
  const overheated = Boolean(overdrive?.active && overdrive.overheated);
  const effectiveG = clamp(
    overdrive?.active
      ? finiteOr(overdrive.gLoad, specG)
      : craft
        ? finiteOr(craft.effectiveG, specG)
        : specG,
    0,
    25,
  );

  const source: HangarTelemetrySnapshot['source'] = overdrive?.active
    ? 'live-overdrive'
    : craft
      ? 'live-craft'
      : 'sim-view';

  return {
    tier,
    mounted,
    speedMps,
    soundSpeedMps,
    machNumber,
    machRegime,
    machConeActive,
    overdriveTier,
    boostActive,
    energy,
    heat,
    overheated,
    effectiveG,
    altAglM,
    airDensity,
    source,
  };
}

/** Formats velocity for compact tabular telemetry display. */
export function formatSpeedLabel(speedMps: number): string {
  const s = Math.max(0, finiteOr(speedMps, 0));
  if (s >= 1000) return `${(s / 1000).toFixed(2)} km/s`;
  return `${Math.round(s)} m/s`;
}

/** Formats Mach number and aerodynamic regime cleanly (including vacuum habitats). */
export function formatMachLabel(machNumber: number, regime: HangarMachRegime): string {
  if (regime === 'vacuum') return 'Vacuum';
  const m = Math.max(0, finiteOr(machNumber, 0));
  const tag =
    regime === 'hypersonic'
      ? 'Hyper'
      : regime === 'mach-cone'
        ? 'Cone'
        : regime === 'transonic'
          ? 'Trans'
          : 'Sub';
  return `M ${m.toFixed(2)} · ${tag}`;
}

/** Formats boost-overdrive status pill text. */
export function formatOverdriveLabel(telemetry: HangarTelemetrySnapshot): string {
  if (telemetry.overheated) return 'Thermal Vent';
  if (telemetry.overdriveTier > 0) return `Overdrive T${telemetry.overdriveTier}`;
  if (telemetry.boostActive) return 'Boost Active';
  return `Ready ${Math.round(telemetry.energy * 100)}%`;
}

/** Formats altitude metric concisely. */
export function formatAltitudeLabel(altM: number): string {
  const a = finiteOr(altM, 0);
  if (Math.abs(a) >= 10_000) return `${(a / 1000).toFixed(1)} km`;
  if (Math.abs(a) >= 1000) return `${(a / 1000).toFixed(2)} km`;
  return `${Math.round(a)} m`;
}

interface BookmarkBlueprint {
  readonly id: string;
  readonly title: string;
  readonly category: HangarBookmarkCategory;
  readonly subtitle: string;
  readonly sFrac: number;
  readonly uFrac: number;
  readonly openAltM: number;
  readonly cylAltFrac: number;
  readonly headingDeg: number;
  readonly pitchDeg: number;
  readonly recommendedTier: CraftTier;
}

const BOOKMARK_BLUEPRINTS: readonly BookmarkBlueprint[] = [
  {
    id: 'orbital-gate-zenith',
    title: 'Zenith Orbital Jump Gate',
    category: 'orbital-gate',
    subtitle: 'High-altitude orbital transfer corridor aligned along the spinward arc',
    sFrac: 0.08,
    uFrac: 0.0,
    openAltM: 6_400,
    cylAltFrac: 0.68,
    headingDeg: 0,
    pitchDeg: -14,
    recommendedTier: 'ship',
  },
  {
    id: 'orbital-gate-antipode',
    title: 'Antipode Starport Approach',
    category: 'orbital-gate',
    subtitle: 'Long-range starship descent beacon on the opposite ring meridian',
    sFrac: 0.52,
    uFrac: -0.18,
    openAltM: 3_800,
    cylAltFrac: 0.56,
    headingDeg: 18,
    pitchDeg: -12,
    recommendedTier: 'ship',
  },
  {
    id: 'shade-square-terminator',
    title: 'Shade-Square Eclipse Horizon',
    category: 'shade-square',
    subtitle: 'Twilight terminator corridor swept by the inner shade-square ring',
    sFrac: 0.25,
    uFrac: 0.06,
    openAltM: 1_900,
    cylAltFrac: 0.44,
    headingDeg: 352,
    pitchDeg: -8,
    recommendedTier: 'ship',
  },
  {
    id: 'shade-square-dawn',
    title: 'Dawn-Edge Penumbra Corridor',
    category: 'shade-square',
    subtitle: 'Low-sun scatter lane ideal for Mach-cone ridge runs',
    sFrac: 0.74,
    uFrac: 0.14,
    openAltM: 1_100,
    cylAltFrac: 0.34,
    headingDeg: 12,
    pitchDeg: -6,
    recommendedTier: 'flycycle',
  },
  {
    id: 'rim-spire-spinward',
    title: 'Spinward Rim Spire Overlook',
    category: 'rim-spire',
    subtitle: 'Soaring spire along the northern containment rim wall',
    sFrac: 0.36,
    uFrac: 0.82,
    openAltM: 1_450,
    cylAltFrac: 0.26,
    headingDeg: 195,
    pitchDeg: -10,
    recommendedTier: 'suit',
  },
  {
    id: 'rim-spire-antispin',
    title: 'Southern Rim Wall Cascade',
    category: 'rim-spire',
    subtitle: 'Shear thermal corridor hugging the southern rim escarpment',
    sFrac: 0.86,
    uFrac: -0.82,
    openAltM: 920,
    cylAltFrac: 0.22,
    headingDeg: 15,
    pitchDeg: -8,
    recommendedTier: 'flycycle',
  },
];

/**
 * Resolves a safe circumferential position in `[0, C)` for scenic bookmarks.
 * On Option B banded habitat cylinders (explicit `bands >= 2` or defaulted `oneill-banded-v1`,
 * capped at `12` pairs), clamps waypoints onto the nearest land strip center so bookmarks never
 * place craft inside transparent window strips.
 */
function resolveSafeBookmarkAbsS(spec: RingSpec | null | undefined, sFrac: number): number {
  const C = finiteOr(spec?.circumferenceM, 1_048_576);
  const rawS = floorMod(sFrac * C, C);
  const pairCount = resolveHangarOptionBBandPairs(spec);
  if (pairCount <= 0) return rawS;
  const stripCount = pairCount * 2;
  const stripLen = C / stripCount;
  const stripIdx = floorMod(Math.floor(rawS / stripLen), stripCount);
  if (stripIdx % 2 === 0) return rawS;
  // Odd strip is a window strip: move into the preceding even land strip at 50% width.
  const landIdx = floorMod(stripIdx - 1, stripCount);
  return floorMod((landIdx + 0.5) * stripLen, C);
}

function mergeFlagsWithHangar(existing: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const f of existing ?? []) {
    if (typeof f === 'string' && f.length > 0 && !seen.has(f)) {
      seen.add(f);
      out.push(f);
    }
  }
  if (!seen.has(STARSHIP_HANGAR_FLAG)) {
    out.push(STARSHIP_HANGAR_FLAG);
  }
  return out;
}

/**
 * Deterministically builds orbital jump gate, shade-square, and rim-spire scenic teleport
 * bookmarks with canonical `/r/...` (untouched) and `/w/...` (shared) Arcward URLs.
 */
export function buildHangarBookmarks(
  spec: RingSpec | null | undefined,
  baseAddress?: WorldAddress | null,
  extraFlags?: readonly string[],
): readonly HangarBookmark[] {
  const C = finiteOr(spec?.circumferenceM, 1_048_576);
  const halfW = finiteOr(spec?.widthM, 32_000) * 0.5;
  const radiusM = finiteOr(spec?.radiusM, C / (Math.PI * 2));
  const isCylinder = spec?.ends === 'caps';
  const ringName =
    sanitizeHangarLabel(baseAddress?.ring) || sanitizeHangarLabel(spec?.name) || 'arcward-prime';
  const mergedFlags = mergeFlagsWithHangar(extraFlags ?? baseAddress?.flags);

  return BOOKMARK_BLUEPRINTS.map((bp) => {
    const absSM = resolveSafeBookmarkAbsS(spec, bp.sFrac);
    const uM = clamp(bp.uFrac * halfW * 0.92, -halfW * 0.9, halfW * 0.9);
    const altitudeM = isCylinder
      ? Math.round(clamp(radiusM * bp.cylAltFrac, 120, Math.max(180, radiusM * 0.72)))
      : bp.openAltM;
    const pos: RingPos = fromAbsS(absSM, C, uM, altitudeM);

    let sec: ReturnType<typeof sectorOf> | null = null;
    if (spec) {
      try {
        sec = sectorOf(spec, pos);
      } catch {
        sec = null;
      }
    }
    const addr: WorldAddress = {
      ring: ringName,
      shared: false,
      ...(sec ? { sector: sec.sector, x: sec.x, y: sec.y } : {}),
      alt: altitudeM,
      look: [bp.headingDeg, bp.pitchDeg],
      ...(baseAddress?.gen !== undefined ? { gen: baseAddress.gen } : {}),
      overrides: baseAddress?.overrides ?? {},
      flags: mergedFlags,
    };

    const untouchedUrl = addressPath(toUntouchedAddress(addr));
    const sharedUrl = addressPath(toSharedAddress(addr));

    return {
      id: bp.id,
      title: bp.title,
      category: bp.category,
      subtitle: bp.subtitle,
      altitudeM,
      headingDeg: bp.headingDeg,
      pitchDeg: bp.pitchDeg,
      recommendedTier: bp.recommendedTier,
      pos,
      untouchedUrl,
      sharedUrl,
    };
  });
}

/** Converts bookmark heading/pitch degrees into sim `[yawRad, pitchRad]`. */
export function bookmarkLookRad(bookmark: HangarBookmark): [number, number] {
  return [bookmark.headingDeg * DEG_TO_RAD, bookmark.pitchDeg * DEG_TO_RAD];
}

/** Filters scenic bookmarks by category and case-insensitive substring query. */
export function filterHangarBookmarks(
  bookmarks: readonly HangarBookmark[],
  filter: HangarBookmarkFilter,
  searchQuery: string,
): readonly HangarBookmark[] {
  const q = searchQuery.trim().toLowerCase();
  return bookmarks.filter((bm) => {
    if (filter !== 'all' && bm.category !== filter) return false;
    if (!q) return true;
    return (
      bm.title.toLowerCase().includes(q) ||
      bm.subtitle.toLowerCase().includes(q) ||
      bm.category.toLowerCase().includes(q)
    );
  });
}

/** Human-readable category badge label. */
export function bookmarkCategoryLabel(category: HangarBookmarkCategory): string {
  switch (category) {
    case 'orbital-gate':
      return 'Orbital Gate';
    case 'shade-square':
      return 'Shade Square';
    case 'rim-spire':
      return 'Rim Spire';
  }
}

/** True when Clean View is active on `html.aw-clean`, `body.aw-clean`, or `.aw-ui.aw-clean`. */
export function isHangarCleanViewActive(doc?: KeyboardGuardDocumentLike | null): boolean {
  if (!doc || typeof doc !== 'object') return false;
  try {
    const body = (doc as { body?: { classList?: { contains(c: string): boolean } } }).body;
    if (body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore body classList errors on minimal stubs.
  }
  return isCleanViewActive(doc);
}

/**
 * Checks whether a foreign modal dialog (distinct from `ownDialog`) is currently open.
 */
export function hasForeignModalDialog(
  doc: KeyboardGuardDocumentLike | null | undefined,
  ownDialog?: Element | null,
): boolean {
  if (!doc || typeof doc !== 'object') return false;
  const fullDoc = doc as Document;
  if (typeof fullDoc.querySelectorAll === 'function') {
    try {
      const openDialogs = Array.from(fullDoc.querySelectorAll('dialog[open]'));
      for (const dlg of openDialogs) {
        if (dlg !== ownDialog) return true;
      }
      const ariaModals = Array.from(fullDoc.querySelectorAll('[aria-modal="true"]:not([hidden])'));
      for (const modal of ariaModals) {
        if (modal !== ownDialog) return true;
      }
      return false;
    } catch {
      // Fall through to querySelector.
    }
  }
  if (typeof doc.querySelector === 'function') {
    try {
      const dlg = doc.querySelector('dialog[open]');
      if (dlg && dlg !== ownDialog) return true;
    } catch {
      // Ignore querySelector failures on stubs.
    }
    try {
      const ariaModal = doc.querySelector('[aria-modal="true"]:not([hidden])');
      if (ariaModal && ariaModal !== ownDialog) return true;
    } catch {
      // Ignore querySelector failures on stubs.
    }
  }
  return false;
}

/**
 * Collision-free `Alt+Shift+;` (`Semicolon`) hotkey guard: rejects bare `Semicolon`, wrong modifiers,
 * key repeats, IME (`isComposing` / `keyCode === 229`), editable inputs / Shadow DOM targets,
 * Clean View (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`), and foreign modal dialogs.
 */
export function shouldToggleStarshipHangarHotkey(
  ev: KeyboardEventLike | null | undefined,
  doc?: KeyboardGuardDocumentLike | null,
  ownDialog?: Element | null,
): boolean {
  if (!ev || typeof ev !== 'object') return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (ev.code !== STARSHIP_HANGAR_HOTKEY_CODE) return false;
  if (isEditableKeyTarget(ev, doc)) return false;
  if (isHangarCleanViewActive(doc)) return false;
  if (hasForeignModalDialog(doc, ownDialog)) return false;
  return true;
}

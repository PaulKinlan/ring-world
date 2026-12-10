// Pure zero-DOM M2/M6 Ringworld Flight envelope sanitizer, O'Neill <= 0.85 R ceiling & Option B
// 3L+3W Land-Strip descent advisor, and 24-generator flight readiness catalog (#331, #2219, #1411).
import { DEFAULT_WORLD_GENERATOR, type RingSpec } from '@arcward/core';

/** Passive DOM CustomEvent dispatched by `?flags=craft` (`#3410`) with live flight-envelope telemetry. */
export const RINGWORLD_FLIGHT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';

/** Strict closed O'Neill cylinder interior flight ceiling fraction (`<= 0.85 * R`). */
export const RINGWORLD_FLIGHT_ONEILL_CEILING_FRAC = 0.85;

export type RingworldFlightCraftRegime =
  | 'surface-aero'
  | 'stratosphere-blend'
  | 'exosphere-rcs'
  | 'orbital-handoff'
  | 'oneill-axial-lowg';

export interface RingworldFlightEnvelopeSnapshot {
  readonly regime: RingworldFlightCraftRegime;
  readonly altitudeM: number;
  readonly aeroAuthority: number;
  readonly rcsAuthority: number;
  readonly localGravityG: number;
  readonly orbitalHandoffReady: boolean;
  readonly isOneillCylinder: boolean;
  readonly ceilingExceeded: boolean;
  readonly overOptionBWindow: boolean;
  readonly landingSafe: boolean;
  readonly landingWarning: string | null;
}

export type RingworldFlightBadgeState = 'idle' | 'aero' | 'rcs' | 'handoff' | 'warn';

export interface RingworldFlightHabitatStatus {
  readonly isOneillCylinder: boolean;
  readonly bandPairs: number;
  readonly layoutLabel: string;
  readonly maxInteriorAltitudeM: number | null;
  readonly ceilingClamped: boolean;
  readonly overOptionBWindow: boolean;
  readonly orbitalHandoffReady: boolean;
  readonly badgeState: RingworldFlightBadgeState;
  readonly badgeLabel: string;
  readonly metaLabel: string;
  readonly advisoryLabel: string;
}

export interface RingworldFlightGeneratorReadiness {
  readonly generatorId: string;
  readonly title: string;
  readonly recommendedMode: string;
  readonly recommendedAglM: number;
  readonly advisory: string;
}

interface GeneratorFlightProfile {
  readonly title: string;
  readonly recommendedMode: string;
  readonly baseAglM: number;
  readonly advisory: string;
}

const GENERATOR_FLIGHT_PROFILES: Readonly<Record<string, GeneratorFlightProfile>> = {
  'ring-v1': {
    title: 'Ringworld Highlands & Bays',
    recommendedMode: 'Scenic Cruise',
    baseAglM: 220,
    advisory: 'Open sky to 50 km M6 Orbital Handoff; ride ridge thermals spinward.',
  },
  'archipelago-v1': {
    title: 'Archipelago Atolls',
    recommendedMode: 'Low Skim',
    baseAglM: 140,
    advisory: 'Skim turquoise shoals and volcanic cones; clear horizon to orbital rim.',
  },
  'canyon-rift-v1': {
    title: 'Canyon Rift Gorges',
    recommendedMode: 'Scenic Cruise',
    baseAglM: 240,
    advisory: 'Keep contour AGL enabled across sheer sandstone walls and mesas.',
  },
  'alpine-fjord-v1': {
    title: 'Alpine Fjords & Cirques',
    recommendedMode: 'Scenic Cruise',
    baseAglM: 260,
    advisory: 'High alpine ridges reward contour clearance above hanging glaciers.',
  },
  'terraced-garden-v1': {
    title: 'Terraced Garden Canals',
    recommendedMode: 'Low Skim',
    baseAglM: 150,
    advisory: 'Gentle axial canal glides ideal for low-speed scenic sightseeing.',
  },
  'volcanic-caldera-v1': {
    title: 'Volcanic Calderas',
    recommendedMode: 'Scenic Cruise',
    baseAglM: 240,
    advisory: 'Strong geothermal updrafts over crater rims boost soar climbs.',
  },
  'coral-atoll-v1': {
    title: 'Coral Atoll Barrier',
    recommendedMode: 'Low Skim',
    baseAglM: 120,
    advisory: 'Flat ocean horizon with low-altitude reef passes and clear climbs.',
  },
  'desert-dunes-v1': {
    title: 'Desert Ergs & Oases',
    recommendedMode: 'Horizon Cruise',
    baseAglM: 180,
    advisory: 'Wide thermal basins support fast high-speed cruises across dune seas.',
  },
  'glacial-icecap-v1': {
    title: 'Glacial Icecap & Nunataks',
    recommendedMode: 'Scenic Cruise',
    baseAglM: 220,
    advisory: 'Clear polar air offers crisp arch-horizon views and smooth high climbs.',
  },
  'fist-of-god-v1': {
    title: 'Fist-of-God Impact Spire',
    recommendedMode: 'Horizon Cruise',
    baseAglM: 320,
    advisory: 'Steep central spire rises sharply; bank wide or climb high on approach.',
  },
  'karst-towers-v1': {
    title: 'Karst Limestone Spires',
    recommendedMode: 'Scenic Cruise',
    baseAglM: 210,
    advisory: 'Dense vertical tower clusters; enable forward cliff avoidance.',
  },
  'braided-delta-v1': {
    title: 'Braided River Deltas',
    recommendedMode: 'Low Skim',
    baseAglM: 140,
    advisory: 'Broad alluvial floodplains suited for low-altitude water skimming.',
  },
  'mesa-buttes-v1': {
    title: 'Red-Rock Mesas & Buttes',
    recommendedMode: 'Scenic Cruise',
    baseAglM: 210,
    advisory: 'Flat tableland caps create crisp ridge lift along canyon rims.',
  },
  'basalt-columns-v1': {
    title: 'Basalt Columns & Sea Cliffs',
    recommendedMode: 'Low Skim',
    baseAglM: 170,
    advisory: 'Dramatic coastal headland cliffs; track shoreline contour at 170 m.',
  },
  'salt-flats-v1': {
    title: 'Salar Salt Flats Mirage',
    recommendedMode: 'Horizon Cruise',
    baseAglM: 120,
    advisory: 'Mirror-flat brine flats ideal for supersonic Mach cone runs.',
  },
  'cloud-forest-v1': {
    title: 'Tepui Cloud Forests',
    recommendedMode: 'Scenic Cruise',
    baseAglM: 240,
    advisory: 'Towering tabletop tepuis with misty waterfall plunges below.',
  },
  'badlands-hoodoos-v1': {
    title: 'Painted Badlands & Hoodoos',
    recommendedMode: 'Scenic Cruise',
    baseAglM: 190,
    advisory: 'Fluted arroyo ridges reward steady mid-altitude contour following.',
  },
  'glacial-lagoons-v1': {
    title: 'Iceberg Glacial Lagoons',
    recommendedMode: 'Scenic Cruise',
    baseAglM: 190,
    advisory: 'Sweep calving glacier walls and braided outwash lagoons.',
  },
  'sea-stacks-v1': {
    title: 'Chalk Sea-Stacks & Arches',
    recommendedMode: 'Low Skim',
    baseAglM: 150,
    advisory: 'Weave past chalk pillars and coastal surf shelves along the shoreline.',
  },
  'limestone-cenotes-v1': {
    title: 'Limestone Cenotes & Sinkholes',
    recommendedMode: 'Scenic Cruise',
    baseAglM: 170,
    advisory: 'Scan emerald karst sinkholes from 170 m before descending to land.',
  },
  'mangrove-deltas-v1': {
    title: 'Mangrove Estuary Deltas',
    recommendedMode: 'Low Skim',
    baseAglM: 130,
    advisory: 'Low tidal canopy channels; maintain clear AGL over tangled root flats.',
  },
  'obsidian-steppes-v1': {
    title: 'Obsidian Steppes & Rifts',
    recommendedMode: 'Horizon Cruise',
    baseAglM: 210,
    advisory: 'Dark volcanic plateaus and fissure canyons suited for high-speed sweep.',
  },
  'bioluminescent-fjords-v1': {
    title: 'Bioluminescent Fjords',
    recommendedMode: 'Low Skim',
    baseAglM: 160,
    advisory: 'Steep glowing fjord walls and nocturnal coves reward low-speed shoreline glides.',
  },
  'redwood-calderas-v1': {
    title: 'Redwood Calderas',
    recommendedMode: 'Scenic Cruise',
    baseAglM: 240,
    advisory:
      'Towering coastal redwoods ring sunken volcanic calderas; clear canopy ridges at 240 m.',
  },
  'oneill-habitat-v1': {
    title: "O'Neill Continuous Cylinder",
    recommendedMode: 'Axis Cruise',
    baseAglM: 180,
    advisory: 'Closed cylinder interior — keep altitude <= 0.85 R and watch end-cap turns.',
  },
  'topopolis-v1': {
    title: "O'Neill Continuous Cylinder",
    recommendedMode: 'Axis Cruise',
    baseAglM: 180,
    advisory: 'Closed cylinder interior — keep altitude <= 0.85 R and watch end-cap turns.',
  },
  'oneill-banded-v1': {
    title: "O'Neill Option B Cylinder (3L+3W)",
    recommendedMode: 'Land-Strip Corridor',
    baseAglM: 180,
    advisory: 'Descend only onto solid Land Strips (avoid glass window bays); cap <= 0.85 R.',
  },
};

/** All 26 curated world-generator flight readiness IDs (future 27+ generators fall back gracefully). */
export const RINGWORLD_FLIGHT_READY_GENERATORS: readonly string[] = Object.freeze(
  Object.keys(GENERATOR_FLIGHT_PROFILES),
);

/** Maximum sanitized character length for passive flight-envelope advisory/warning text. */
export const MAX_RINGWORLD_FLIGHT_WARNING_CHARS = 180;

/** Prototype-safe check for whether `id` has a curated Ringworld Flight generator readiness profile. */
export function hasCuratedRingworldFlightGenerator(id: unknown): boolean {
  if (typeof id !== 'string') return false;
  const clean = id.trim().toLowerCase();
  return clean.length > 0 && Object.hasOwn(GENERATOR_FLIGHT_PROFILES, clean);
}

/** Strips C0/DEL/C1 control characters, collapses whitespace, and caps length for safe display. */
export function sanitizeRingworldFlightText(
  raw: unknown,
  maxLen: number = MAX_RINGWORLD_FLIGHT_WARNING_CHARS,
): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
      out += ' ';
    } else {
      out += raw[i];
    }
  }
  const clean = out.replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? clean.slice(0, maxLen).trimEnd() : clean;
}

const VALID_REGIMES = new Set<RingworldFlightCraftRegime>([
  'surface-aero',
  'stratosphere-blend',
  'exosphere-rcs',
  'orbital-handoff',
  'oneill-axial-lowg',
]);

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Normalizes O'Neill Option B cylinder band pairs so even (`bands: 6`), odd (`bands: 3`), and
 * defaulted/non-finite `bands` on `ends === 'caps'` + `oneill-banded-v1` resolve identically to
 * `3` pairs (`3L+3W`, capped at 12), while explicit Option A (`bands < 2`) & open rings return `0`.
 */
export function resolveRingworldFlightBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/** Computes the strict `<= 0.85 * R` closed-cylinder altitude ceiling, or `null` on open rings. */
export function resolveRingworldFlightCeilingM(
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
): number | null {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    spec.ends !== 'caps' ||
    !Number.isFinite(spec.radiusM) ||
    spec.radiusM <= 0
  ) {
    return null;
  }
  const scaled = spec.radiusM * RINGWORLD_FLIGHT_ONEILL_CEILING_FRAC;
  if (!Number.isFinite(scaled)) return null;
  return Math.max(10, Math.floor(scaled));
}

/** Validates an incoming `arcward:craft-flight-envelope` event detail (`#3410`) into a safe snapshot. */
export function sanitizeRingworldFlightEnvelope(
  detail: unknown,
): RingworldFlightEnvelopeSnapshot | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const d = detail as Record<string, unknown>;
  const own = (key: string): unknown => (Object.hasOwn(d, key) ? d[key] : undefined);
  const regime = own('regime');
  if (typeof regime !== 'string' || !VALID_REGIMES.has(regime as RingworldFlightCraftRegime)) {
    return null;
  }
  const rawAlt = own('altitudeM');
  const altitudeM = typeof rawAlt === 'number' && Number.isFinite(rawAlt) ? Math.max(0, rawAlt) : 0;
  const rawAero = own('aeroAuthority');
  const aeroAuthority =
    typeof rawAero === 'number' && Number.isFinite(rawAero) ? clamp(rawAero, 0, 1) : 0;
  const rawRcs = own('rcsAuthority');
  const rcsAuthority =
    typeof rawRcs === 'number' && Number.isFinite(rawRcs)
      ? clamp(rawRcs, 0, 1)
      : clamp(1 - aeroAuthority, 0, 1);
  const rawGrav = own('localGravityG');
  const localGravityG =
    typeof rawGrav === 'number' && Number.isFinite(rawGrav) ? clamp(rawGrav, 0, 5) : 1;
  const cleanWarning = sanitizeRingworldFlightText(own('landingWarning'));
  const landingWarning = cleanWarning.length > 0 ? cleanWarning : null;

  return {
    regime: regime as RingworldFlightCraftRegime,
    altitudeM,
    aeroAuthority,
    rcsAuthority,
    localGravityG,
    orbitalHandoffReady: Boolean(own('orbitalHandoffReady')),
    isOneillCylinder: Boolean(own('isOneillCylinder')),
    ceilingExceeded: Boolean(own('ceilingExceeded')),
    overOptionBWindow: Boolean(own('overOptionBWindow')),
    landingSafe: own('landingSafe') !== false,
    landingWarning,
  };
}

/** Human-readable label for a live `#3410` craft flight-envelope regime. */
export function formatRingworldFlightRegime(regime: RingworldFlightCraftRegime): string {
  switch (regime) {
    case 'surface-aero':
      return 'Surface Aero';
    case 'stratosphere-blend':
      return 'Aero/RCS Blend';
    case 'exosphere-rcs':
      return 'Exosphere RCS';
    case 'orbital-handoff':
      return 'Orbital Handoff';
    case 'oneill-axial-lowg':
      return 'Axial Low-G';
  }
}

/**
 * Resolves curated flight-readiness guidance for all 26 live `@arcward/worldgen` generators
 * (prototype-safe `Object.hasOwn` lookup, future-proof fallback, and strict `<= 0.85 * R` cylinder clamping).
 */
export function resolveRingworldFlightGeneratorReadiness(
  spec: Pick<RingSpec, 'generator' | 'ends' | 'bands' | 'radiusM'> | null | undefined,
): RingworldFlightGeneratorReadiness {
  const rawGen =
    sanitizeRingworldFlightText(spec?.generator ?? DEFAULT_WORLD_GENERATOR, 64).toLowerCase() ||
    DEFAULT_WORLD_GENERATOR;
  const profile = Object.hasOwn(GENERATOR_FLIGHT_PROFILES, rawGen)
    ? GENERATOR_FLIGHT_PROFILES[rawGen]
    : undefined;
  const bandPairs = resolveRingworldFlightBandPairs(spec);
  const ceilingM = resolveRingworldFlightCeilingM(spec);
  const fallbackTitle = rawGen
    .replace(/-v\d+$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

  const baseAglM = profile?.baseAglM ?? 180;
  const recommendedAglM = ceilingM !== null ? Math.min(baseAglM, ceilingM) : baseAglM;

  if (bandPairs > 0) {
    return {
      generatorId: rawGen,
      title: profile?.title ?? fallbackTitle,
      recommendedMode: 'Land-Strip Corridor',
      recommendedAglM,
      advisory: `O'Neill Option B (${bandPairs}L+${bandPairs}W): descend onto solid Land Strips only; cap <= ${ceilingM?.toLocaleString('en-US') ?? '0.85 R'} m.`,
    };
  }

  if (spec?.ends === 'caps') {
    return {
      generatorId: rawGen,
      title: profile?.title ?? fallbackTitle,
      recommendedMode: profile?.recommendedMode ?? 'Axis Cruise',
      recommendedAglM,
      advisory: `Closed O'Neill cylinder: keep flight <= ${ceilingM?.toLocaleString('en-US') ?? '0.85 R'} m (0.85 R interior cap).`,
    };
  }

  return {
    generatorId: rawGen,
    title: profile?.title ?? fallbackTitle,
    recommendedMode: profile?.recommendedMode ?? 'Scenic Cruise',
    recommendedAglM,
    advisory:
      profile?.advisory ??
      'Open-sky ring corridor — clear atmospheric ascent to M6 Orbital Handoff (50 km).',
  };
}

/**
 * Synthesizes combined live craft flight-envelope status, O'Neill `<= 0.85 * R` interior ceiling
 * guard, and Option B `3L+3W` Land-Strip descent advisory for the Flight Tools drawer.
 */
export function resolveRingworldFlightHabitatStatus(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'radiusM' | 'generator'> | null | undefined,
  envelope: RingworldFlightEnvelopeSnapshot | null,
): RingworldFlightHabitatStatus {
  const isOneillCylinder = spec?.ends === 'caps' || Boolean(envelope?.isOneillCylinder);
  const bandPairs = resolveRingworldFlightBandPairs(spec);
  const maxInteriorAltitudeM = resolveRingworldFlightCeilingM(spec);
  const layoutLabel =
    bandPairs > 0
      ? `Option B · ${bandPairs}L+${bandPairs}W`
      : isOneillCylinder
        ? "O'Neill Cylinder"
        : 'Open Ring';

  const ceilingClamped = Boolean(
    envelope?.ceilingExceeded ||
      (isOneillCylinder &&
        maxInteriorAltitudeM !== null &&
        envelope !== null &&
        envelope.altitudeM > maxInteriorAltitudeM),
  );
  const overOptionBWindow = Boolean(envelope?.overOptionBWindow);
  const orbitalHandoffReady = !isOneillCylinder && Boolean(envelope?.orbitalHandoffReady);

  if (!envelope) {
    const readiness = resolveRingworldFlightGeneratorReadiness(spec);
    return {
      isOneillCylinder,
      bandPairs,
      layoutLabel,
      maxInteriorAltitudeM,
      ceilingClamped: false,
      overOptionBWindow: false,
      orbitalHandoffReady: false,
      badgeState: 'idle',
      badgeLabel: `${readiness.recommendedMode} · +${readiness.recommendedAglM} m`,
      metaLabel:
        maxInteriorAltitudeM !== null
          ? `${layoutLabel} · Cap <= ${maxInteriorAltitudeM.toLocaleString('en-US')} m`
          : `${layoutLabel} · ${readiness.title}`,
      advisoryLabel: readiness.advisory,
    };
  }

  const aeroPct = Math.round(envelope.aeroAuthority * 100);
  const rcsPct = Math.round(envelope.rcsAuthority * 100);
  const metaLabel = `Aero ${aeroPct}% · RCS ${rcsPct}% · ${envelope.localGravityG.toFixed(2)} g · Alt ${Math.round(envelope.altitudeM).toLocaleString('en-US')} m`;

  if (ceilingClamped || overOptionBWindow) {
    const advisoryLabel =
      envelope.landingWarning ??
      (ceilingClamped
        ? `Above O'Neill 0.85 R interior flight ceiling (${maxInteriorAltitudeM?.toLocaleString('en-US') ?? '0.85 R'} m) — descend inside corridor.`
        : `Over O'Neill Option B (${bandPairs > 0 ? `${bandPairs}L+${bandPairs}W` : '3L+3W'}) glass window bay — steer laterally onto a solid Land Strip before touchdown.`);
    return {
      isOneillCylinder,
      bandPairs,
      layoutLabel,
      maxInteriorAltitudeM,
      ceilingClamped,
      overOptionBWindow,
      orbitalHandoffReady: false,
      badgeState: 'warn',
      badgeLabel: ceilingClamped ? 'Ceiling 0.85 R' : 'Glass Bay Guard',
      metaLabel,
      advisoryLabel,
    };
  }

  if (orbitalHandoffReady) {
    return {
      isOneillCylinder: false,
      bandPairs: 0,
      layoutLabel,
      maxInteriorAltitudeM: null,
      ceilingClamped: false,
      overOptionBWindow: false,
      orbitalHandoffReady: true,
      badgeState: 'handoff',
      badgeLabel: 'Orbital Handoff',
      metaLabel,
      advisoryLabel: 'M6 Orbital Handoff armed — clear rim atmosphere for System Space transition.',
    };
  }

  const badgeState: RingworldFlightBadgeState =
    envelope.regime === 'exosphere-rcs' || envelope.regime === 'stratosphere-blend'
      ? 'rcs'
      : 'aero';
  const advisoryLabel =
    bandPairs > 0
      ? `Inside habitable Land Strip (${bandPairs}L+${bandPairs}W) · interior ceiling <= ${maxInteriorAltitudeM?.toLocaleString('en-US') ?? '0.85 R'} m.`
      : isOneillCylinder
        ? `Closed cylinder interior · ceiling clamped <= ${maxInteriorAltitudeM?.toLocaleString('en-US') ?? '0.85 R'} m (0.85 R).`
        : `${formatRingworldFlightRegime(envelope.regime)} active · clear open-ring ascent to 50 km M6 Handoff.`;

  return {
    isOneillCylinder,
    bandPairs,
    layoutLabel,
    maxInteriorAltitudeM,
    ceilingClamped: false,
    overOptionBWindow: false,
    orbitalHandoffReady: false,
    badgeState,
    badgeLabel: formatRingworldFlightRegime(envelope.regime),
    metaLabel,
    advisoryLabel,
  };
}

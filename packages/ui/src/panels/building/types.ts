// Public UI event and plain-data contracts for the dormant Wave M4-C Modular Building HUD
// (`docs/tasks/ui-building.md`, #1383, `?flags=building`, paired with `sim-building` #1370).
// Layer 6 `@arcward/ui`: strictly plain data with zero `@arcward/sim` imports.

export const BUILDING_FLAG = 'building';
export const BUILDING_HUD_EVENT = 'arcward:building';
export const BUILDING_READY_EVENT = 'arcward:building-ready';
export const BUILDING_ACTION_EVENT = 'arcward:building-action';

export const BUILDING_GRID_M = 2.0;
export const BUILDING_STEP_H_M = 1.5;
export const BUILDING_MAX_PARTS = 512;
export const MAX_BUILDING_TEXT_LEN = 128;

export const BUILDING_PART_KINDS = [
  'timber-beam',
  'stone-wall',
  'roof-slate',
  'alloy-strut',
  'shelter-beacon',
  'floor',
  'stair',
  'door-frame',
  'window-wall',
  'arch',
  'post',
  'fence',
  'railing',
  'bridge-deck',
  'lamp',
  'roof-ridge',
  'ramp',
  'column',
  'platform',
  'canopy',
] as const;

export type BuildingPartKind = (typeof BUILDING_PART_KINDS)[number];

export interface BuildingPartMeta {
  readonly kind: BuildingPartKind;
  readonly label: string;
  readonly glyph: string;
  readonly role: string;
}

export const BUILDING_PART_META: Readonly<Record<BuildingPartKind, BuildingPartMeta>> = {
  'timber-beam': {
    kind: 'timber-beam',
    label: 'Timber Beam',
    glyph: 'Beam',
    role: 'Span & frame',
  },
  'stone-wall': {
    kind: 'stone-wall',
    label: 'Stone Wall',
    glyph: 'Wall',
    role: 'Shelter wall',
  },
  'roof-slate': {
    kind: 'roof-slate',
    label: 'Roof Slate',
    glyph: 'Roof',
    role: 'Overhead seal',
  },
  'alloy-strut': {
    kind: 'alloy-strut',
    label: 'Alloy Strut',
    glyph: 'Strut',
    role: 'Builders’ truss',
  },
  'shelter-beacon': {
    kind: 'shelter-beacon',
    label: 'Shelter Beacon',
    glyph: 'Beacon',
    role: 'Respawn anchor',
  },
  floor: { kind: 'floor', label: 'Floor', glyph: 'Floor', role: 'Planked surface' },
  stair: { kind: 'stair', label: 'Stair', glyph: 'Stair', role: 'Half-storey rise' },
  'door-frame': { kind: 'door-frame', label: 'Door Frame', glyph: 'Door', role: 'Open threshold' },
  'window-wall': {
    kind: 'window-wall',
    label: 'Window Wall',
    glyph: 'Window',
    role: 'Framed opening',
  },
  arch: { kind: 'arch', label: 'Arch', glyph: 'Arch', role: 'Vaulted entry' },
  post: { kind: 'post', label: 'Post', glyph: 'Post', role: 'Frame upright' },
  fence: { kind: 'fence', label: 'Fence', glyph: 'Fence', role: 'Boundary' },
  railing: { kind: 'railing', label: 'Railing', glyph: 'Rail', role: 'Edge guard' },
  'bridge-deck': {
    kind: 'bridge-deck',
    label: 'Bridge Deck',
    glyph: 'Deck',
    role: 'Crossing span',
  },
  lamp: { kind: 'lamp', label: 'Lamp', glyph: 'Lamp', role: 'Wayfinding' },
  'roof-ridge': { kind: 'roof-ridge', label: 'Roof Ridge', glyph: 'Ridge', role: 'Roof seam' },
  ramp: { kind: 'ramp', label: 'Ramp', glyph: 'Ramp', role: 'Sloping access' },
  column: { kind: 'column', label: 'Column', glyph: 'Column', role: 'Fluted pier' },
  platform: { kind: 'platform', label: 'Platform', glyph: 'Stage', role: 'Raised landing' },
  canopy: { kind: 'canopy', label: 'Canopy', glyph: 'Shade', role: 'Sun shade' },
};

export interface BuildingEnclosedSummary {
  readonly sheltered: boolean;
  readonly wallCount: number;
  readonly roofCount: number;
  readonly radiusM: number;
}

export interface BuildingHudDetail {
  readonly active: boolean;
  readonly visible?: boolean;
  readonly selectedPart: BuildingPartKind;
  readonly selectedMat?: number;
  readonly yawDeg: number;
  readonly snapEnabled: boolean;
  readonly count: number;
  readonly maxParts: number;
  readonly validPlacement: boolean;
  readonly placementReason: string;
  readonly enclosedShelter: BuildingEnclosedSummary;
  readonly unlockedKinds?: readonly BuildingPartKind[];
  readonly statusMessage?: string;
}

export type BuildingActionDetail =
  | { readonly action: 'select-part'; readonly partKind: BuildingPartKind; readonly mat?: number }
  | { readonly action: 'rotate-step'; readonly deltaDeg: number }
  | { readonly action: 'toggle-snap'; readonly snapEnabled: boolean }
  | {
      readonly action: 'place-part';
      readonly partKind: BuildingPartKind;
      readonly mat?: number;
      readonly yawDeg: number;
      readonly snapEnabled: boolean;
    }
  | { readonly action: 'remove-nearest' };

const VALID_KINDS = new Set<string>(BUILDING_PART_KINDS);

/** Normalize snapped yaw angle into `[0, 360)` degrees. */
export function normalizeBuildingYawDeg(deg: number): number {
  if (typeof deg !== 'number' || !Number.isFinite(deg)) return 0;
  const wrapped = ((Math.round(deg) % 360) + 360) % 360;
  return wrapped === 0 ? 0 : wrapped;
}

function finiteNonNeg(raw: unknown, fallback = 0): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  const clamped = Math.max(0, raw);
  return clamped === 0 ? 0 : clamped;
}

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  const r = obj as Record<string, unknown>;
  return Object.hasOwn(r, key) ? r[key] : undefined;
}

function sanitizeBuildingText(raw: unknown, maxLen = MAX_BUILDING_TEXT_LEN): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  const trimmed = out.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeBuildingHudDetail(raw: unknown): BuildingHudDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawMat = own(raw, 'selectedMat');
  const rawPart = own(raw, 'selectedPart');
  const selectedPart: BuildingPartKind =
    typeof rawPart === 'string' && VALID_KINDS.has(rawPart)
      ? (rawPart as BuildingPartKind)
      : 'stone-wall';
  const rawEnc = own(raw, 'enclosedShelter');
  const encRaw = rawEnc && typeof rawEnc === 'object' && !Array.isArray(rawEnc) ? rawEnc : {};
  const rawUnlocked = own(raw, 'unlockedKinds');
  const unlockedRaw = Array.isArray(rawUnlocked) ? rawUnlocked : undefined;
  const unlockedKinds = unlockedRaw?.filter(
    (k): k is BuildingPartKind => typeof k === 'string' && VALID_KINDS.has(k),
  );
  const rawVisible = own(raw, 'visible');
  const rawYaw = own(raw, 'yawDeg');
  return {
    active: Boolean(own(raw, 'active')),
    visible: typeof rawVisible === 'boolean' ? rawVisible : true,
    selectedPart,
    selectedMat: rawMat === 1 || rawMat === 2 ? rawMat : 0,
    yawDeg: normalizeBuildingYawDeg(typeof rawYaw === 'number' ? rawYaw : 0),
    snapEnabled: own(raw, 'snapEnabled') !== false,
    count: Math.round(finiteNonNeg(own(raw, 'count'), 0)),
    maxParts: Math.max(1, Math.round(finiteNonNeg(own(raw, 'maxParts'), BUILDING_MAX_PARTS))),
    validPlacement: Boolean(own(raw, 'validPlacement')),
    placementReason: sanitizeBuildingText(own(raw, 'placementReason')) ?? 'Ready on snap grid',
    enclosedShelter: {
      sheltered: Boolean(own(encRaw, 'sheltered')),
      wallCount: Math.round(finiteNonNeg(own(encRaw, 'wallCount'), 0)),
      roofCount: Math.round(finiteNonNeg(own(encRaw, 'roofCount'), 0)),
      radiusM: finiteNonNeg(own(encRaw, 'radiusM'), 0),
    },
    unlockedKinds,
    statusMessage: sanitizeBuildingText(own(raw, 'statusMessage')),
  };
}

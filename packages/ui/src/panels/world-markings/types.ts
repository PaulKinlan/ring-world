/** DOM event dispatched on `document` by `?flags=world-markings` to update the Stamp & Stencil Kit panel. */
export const WORLD_MARKINGS_EVENT = 'arcward:world-markings';

/** DOM event dispatched on `document` by the Stamp & Stencil Kit panel when the player invokes an action. */
export const WORLD_MARKINGS_ACTION_EVENT = 'arcward:world-markings-action';

export const UI_MARKING_MIN_RADIUS_M = 0.2;
export const UI_MARKING_MAX_RADIUS_M = 1.5;
export const UI_MARKING_DEFAULT_RADIUS_M = 0.55;
export const UI_MARKING_ROLL_PRESETS = [-45, 0, 45] as const;

export type UiMarkingRollDeg = (typeof UI_MARKING_ROLL_PRESETS)[number];
export type UiMarkingStampGroup = 'explorer' | 'glyph';

/** Closed 16-motif Stamp & Stencil Kit vocabulary (indices 0..15, mirrors `@arcward/sim`, zero free text). */
export const UI_MARKING_STAMP_IDS = [
  'handprint',
  'arrow',
  'water-tally',
  'camp-tally',
  'danger-tally',
  'arch-motif',
  'eclipse-motif',
  'flora-silhouette',
  'glyph-water',
  'glyph-station',
  'glyph-passage',
  'glyph-plates',
  'glyph-foundation',
  'glyph-shelter',
  'glyph-danger',
  'glyph-star',
] as const;

export type UiMarkingStampId = (typeof UI_MARKING_STAMP_IDS)[number];

/** Closed 6-pigment natural mineral palette (mirrors `@arcward/sim`). */
export const UI_MARKING_PIGMENT_IDS = [
  'ochre',
  'chalk',
  'charcoal',
  'copper-oxide',
  'iron-red',
  'spore-ink',
] as const;

export type UiMarkingPigmentId = (typeof UI_MARKING_PIGMENT_IDS)[number];

export interface UiMarkingStampMeta {
  readonly id: UiMarkingStampId;
  readonly atlasIndex: number;
  readonly group: UiMarkingStampGroup;
  readonly label: string;
  readonly description: string;
}

export interface UiMarkingPigmentMeta {
  readonly id: UiMarkingPigmentId;
  readonly label: string;
  readonly finishLabel: string;
  readonly description: string;
  readonly swatchHex: string;
  readonly emissive: boolean;
}

export const UI_MARKING_STAMPS: readonly UiMarkingStampMeta[] = Object.freeze([
  {
    id: 'handprint',
    atlasIndex: 0,
    group: 'explorer',
    label: 'Handprint',
    description: 'Explorer mark: mineral handprint',
  },
  {
    id: 'arrow',
    atlasIndex: 1,
    group: 'explorer',
    label: 'Arrow',
    description: 'Explorer mark: directional trail arrow',
  },
  {
    id: 'water-tally',
    atlasIndex: 2,
    group: 'explorer',
    label: 'Water Tally',
    description: 'Explorer mark: fresh water tally',
  },
  {
    id: 'camp-tally',
    atlasIndex: 3,
    group: 'explorer',
    label: 'Camp Tally',
    description: 'Explorer mark: shelter and camp tally',
  },
  {
    id: 'danger-tally',
    atlasIndex: 4,
    group: 'explorer',
    label: 'Danger Tally',
    description: 'Explorer mark: steep hazard warning tally',
  },
  {
    id: 'arch-motif',
    atlasIndex: 5,
    group: 'explorer',
    label: 'Ring Arch',
    description: 'Explorer mark: overhead ring arch motif',
  },
  {
    id: 'eclipse-motif',
    atlasIndex: 6,
    group: 'explorer',
    label: 'Eclipse',
    description: 'Explorer mark: shadow-plate eclipse motif',
  },
  {
    id: 'flora-silhouette',
    atlasIndex: 7,
    group: 'explorer',
    label: 'Flora',
    description: 'Explorer mark: native frond silhouette',
  },
  {
    id: 'glyph-water',
    atlasIndex: 8,
    group: 'glyph',
    label: 'Water',
    description: "Builders' script glyph: water and conduit",
  },
  {
    id: 'glyph-station',
    atlasIndex: 9,
    group: 'glyph',
    label: 'Station',
    description: "Builders' script glyph: transit station",
  },
  {
    id: 'glyph-passage',
    atlasIndex: 10,
    group: 'glyph',
    label: 'Passage',
    description: "Builders' script glyph: underground passage",
  },
  {
    id: 'glyph-plates',
    atlasIndex: 11,
    group: 'glyph',
    label: 'Plates',
    description: "Builders' script glyph: shadow plates",
  },
  {
    id: 'glyph-foundation',
    atlasIndex: 12,
    group: 'glyph',
    label: 'Foundation',
    description: "Builders' script glyph: foundation slab",
  },
  {
    id: 'glyph-shelter',
    atlasIndex: 13,
    group: 'glyph',
    label: 'Shelter',
    description: "Builders' script glyph: sealed shelter",
  },
  {
    id: 'glyph-danger',
    atlasIndex: 14,
    group: 'glyph',
    label: 'Hazard',
    description: "Builders' script glyph: structural hazard",
  },
  {
    id: 'glyph-star',
    atlasIndex: 15,
    group: 'glyph',
    label: 'Star',
    description: "Builders' script glyph: central star",
  },
]);

export const UI_MARKING_PIGMENTS: readonly UiMarkingPigmentMeta[] = Object.freeze([
  {
    id: 'ochre',
    label: 'Ochre',
    finishLabel: 'Matte earth',
    description: 'Ochre — warm iron-oxide earth pigment, matte finish',
    swatchHex: '#c87e3c',
    emissive: false,
  },
  {
    id: 'chalk',
    label: 'Chalk',
    finishLabel: 'Matte pale',
    description: 'Chalk — pale calcium carbonate pigment, matte finish',
    swatchHex: '#e6e2d6',
    emissive: false,
  },
  {
    id: 'charcoal',
    label: 'Charcoal',
    finishLabel: 'Deep matte',
    description: 'Charcoal — deep carbon soot pigment, matte finish',
    swatchHex: '#2f3540',
    emissive: false,
  },
  {
    id: 'copper-oxide',
    label: 'Copper Oxide',
    finishLabel: 'Patina',
    description: 'Copper Oxide — verdigris mineral patina pigment',
    swatchHex: '#4ea898',
    emissive: false,
  },
  {
    id: 'iron-red',
    label: 'Iron Red',
    finishLabel: 'Matte rust',
    description: 'Iron Red — hematite rust-red mineral pigment, matte finish',
    swatchHex: '#b84a39',
    emissive: false,
  },
  {
    id: 'spore-ink',
    label: 'Spore Ink',
    finishLabel: 'Cave glow',
    description: 'Spore Ink — bioluminescent cave mineral ink that glows faintly in dark caves',
    swatchHex: '#67e8b8',
    emissive: true,
  },
]);

const STAMP_MAP: ReadonlyMap<UiMarkingStampId, UiMarkingStampMeta> = new Map(
  UI_MARKING_STAMPS.map((s) => [s.id, s]),
);

const PIGMENT_MAP: ReadonlyMap<UiMarkingPigmentId, UiMarkingPigmentMeta> = new Map(
  UI_MARKING_PIGMENTS.map((p) => [p.id, p]),
);

/** Returns true iff `raw` is a closed Stamp & Stencil Kit motif ID (immune to prototype keys). */
export function isValidUiMarkingStampId(raw: unknown): raw is UiMarkingStampId {
  return typeof raw === 'string' && STAMP_MAP.has(raw as UiMarkingStampId);
}

/** Returns true iff `raw` is a closed mineral pigment ID (immune to prototype keys). */
export function isValidUiMarkingPigmentId(raw: unknown): raw is UiMarkingPigmentId {
  return typeof raw === 'string' && PIGMENT_MAP.has(raw as UiMarkingPigmentId);
}

export function uiMarkingStampMeta(id: UiMarkingStampId): UiMarkingStampMeta {
  return STAMP_MAP.get(id) ?? (UI_MARKING_STAMPS[0] as UiMarkingStampMeta);
}

export function uiMarkingPigmentMeta(id: UiMarkingPigmentId): UiMarkingPigmentMeta {
  return PIGMENT_MAP.get(id) ?? (UI_MARKING_PIGMENTS[0] as UiMarkingPigmentMeta);
}

/** Clamps a marking radius to `[0.2, 1.5] m` quantized to `0.05 m`, falling back to `0.55 m`. */
export function clampUiMarkingRadiusM(raw: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return UI_MARKING_DEFAULT_RADIUS_M;
  const clamped = Math.min(UI_MARKING_MAX_RADIUS_M, Math.max(UI_MARKING_MIN_RADIUS_M, raw));
  const quantized = Math.round(clamped * 20) / 20;
  return quantized === 0 ? 0 : quantized;
}

/** Normalises any rotation input to one of the closed `-45 | 0 | 45` presets. */
export function normalizeUiMarkingRollDeg(raw: number): UiMarkingRollDeg {
  if (raw === -45 || raw === 45) return raw;
  return 0;
}

/** Formats a readable non-color-only selection summary for the Stamp & Stencil Kit. */
export function formatUiMarkingSummary(
  stampId: UiMarkingStampId,
  pigment: UiMarkingPigmentId,
  radiusM: number,
  rollDeg: UiMarkingRollDeg,
): string {
  const stamp = uiMarkingStampMeta(stampId);
  const pig = uiMarkingPigmentMeta(pigment);
  const r = clampUiMarkingRadiusM(radiusM).toFixed(2);
  const angle = rollDeg > 0 ? `+${rollDeg}°` : `${rollDeg}°`;
  return `${stamp.label} · ${pig.label} (${pig.finishLabel}) · ${r} m · ${angle}`;
}

export interface WorldMarkingsCounts {
  readonly ringCount: number;
  readonly maxRing: number;
  readonly cellCount: number;
  readonly maxCell: number;
  readonly nearbyCount?: number;
}

export interface WorldMarkingsStatusMessage {
  readonly kind: 'info' | 'error';
  readonly text: string;
  readonly nonce?: number;
}

export interface WorldMarkingsPanelDetail {
  readonly active: boolean;
  /** Incrementing nonce requesting the Stamp & Stencil `<dialog>` to toggle open/closed (e.g. `KeyX`). */
  readonly toggleDialogNonce?: number;
  /** Incrementing nonce requesting the Stamp & Stencil `<dialog>` to open. */
  readonly openDialogNonce?: number;
  readonly counts?: WorldMarkingsCounts;
  readonly canEraseNearest?: boolean;
  readonly nearestLabel?: string | null;
  readonly statusMessage?: WorldMarkingsStatusMessage | null;
}

export type WorldMarkingsActionDetail =
  | {
      readonly type: 'ready';
    }
  | {
      readonly type: 'stamp';
      readonly stampId: UiMarkingStampId;
      readonly pigment: UiMarkingPigmentId;
      readonly radiusM: number;
      readonly rollDeg: UiMarkingRollDeg;
    }
  | {
      readonly type: 'eraseNearest';
    };

/** Hard upper bound on sanitized single-line text fields in world-markings payloads. */
export const MAX_WORLD_MARKINGS_TEXT_LEN = 160;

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

function cleanText(raw: string, maxLen = MAX_WORLD_MARKINGS_TEXT_LEN): string {
  const cleaned = stripControlChars(raw).trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function finiteIntNonNeg(raw: unknown, fallback = 0): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  const clamped = Math.max(0, Math.round(raw));
  return clamped === 0 ? 0 : clamped;
}

export function normalizeWorldMarkingsDetail(raw: unknown): WorldMarkingsPanelDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;

  let counts: WorldMarkingsCounts | undefined;
  const rawCounts = own(d, 'counts');
  if (rawCounts && typeof rawCounts === 'object' && !Array.isArray(rawCounts)) {
    const c = rawCounts as Record<string, unknown>;
    const rawNearby = own(c, 'nearbyCount');
    counts = {
      ringCount: finiteIntNonNeg(own(c, 'ringCount'), 0),
      maxRing: Math.max(1, finiteIntNonNeg(own(c, 'maxRing'), 256)),
      cellCount: finiteIntNonNeg(own(c, 'cellCount'), 0),
      maxCell: Math.max(1, finiteIntNonNeg(own(c, 'maxCell'), 32)),
      nearbyCount: rawNearby !== undefined ? finiteIntNonNeg(rawNearby, 0) : undefined,
    };
  }

  let statusMessage: WorldMarkingsStatusMessage | null | undefined;
  const rawStatus = own(d, 'statusMessage');
  if (rawStatus !== undefined) {
    if (rawStatus === null) {
      statusMessage = null;
    } else if (typeof rawStatus === 'object' && !Array.isArray(rawStatus)) {
      const s = rawStatus as Record<string, unknown>;
      const rawText = own(s, 'text');
      if (typeof rawText === 'string') {
        const rawNonce = own(s, 'nonce');
        statusMessage = {
          kind: own(s, 'kind') === 'error' ? 'error' : 'info',
          text: cleanText(rawText),
          nonce:
            typeof rawNonce === 'number' && Number.isFinite(rawNonce)
              ? rawNonce === 0
                ? 0
                : rawNonce
              : undefined,
        };
      }
    }
  }

  const rawToggle = own(d, 'toggleDialogNonce');
  const toggleDialogNonce =
    typeof rawToggle === 'number' && Number.isFinite(rawToggle)
      ? rawToggle === 0
        ? 0
        : rawToggle
      : undefined;
  const rawOpen = own(d, 'openDialogNonce');
  const openDialogNonce =
    typeof rawOpen === 'number' && Number.isFinite(rawOpen)
      ? rawOpen === 0
        ? 0
        : rawOpen
      : undefined;

  const rawCanErase = own(d, 'canEraseNearest');
  const rawNearest = own(d, 'nearestLabel');
  let nearestLabel: string | null | undefined;
  if (rawNearest === null) {
    nearestLabel = null;
  } else if (typeof rawNearest === 'string') {
    const cleaned = cleanText(rawNearest);
    nearestLabel = cleaned.length > 0 ? cleaned : null;
  }

  return {
    active: Boolean(own(d, 'active')),
    toggleDialogNonce,
    openDialogNonce,
    counts,
    canEraseNearest: typeof rawCanErase === 'boolean' ? rawCanErase : undefined,
    nearestLabel,
    statusMessage,
  };
}

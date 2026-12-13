// Phase-3 shared-world digging & building client types, 32 m volume chunk math,
// client-side validation (matching `apps/collector/src/shared-edits/validate.ts`),
// and collision-free `Alt+Shift+X` hotkey guards (`?flags=shared-edits`).
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';

/** Feature flag enabling Phase-3 shared-world digging/building sync (`?flags=shared-edits`). */
export const SHARED_EDITS_FLAG = 'shared-edits';

/** Collector HTTP route prefix for shared-world endpoints. */
export const SHARED_EDITS_ENDPOINT_PREFIX = '/_/w/';

/** Volume chunk edge in metres (`64 x 64` chunks per Level-5 `2,048 m` region). */
export const SHARED_EDIT_CHUNK_EDGE_M = 32;

/** Exact Level-5 terrain tile edge (`2,048 m`). */
export const SHARED_EDIT_REGION_EDGE_M = 2048;

/** Inclusive magnitude limit for chunk/region coordinates matching collector `WORLD_MAX_REGION_COORD`. */
export const SHARED_EDIT_MAX_REGION_COORD = 1_000_000_000;

const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function normZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function isSafeBoundedCoord(n: unknown): n is number {
  return (
    typeof n === 'number' &&
    Number.isSafeInteger(n) &&
    n >= -SHARED_EDIT_MAX_REGION_COORD &&
    n <= SHARED_EDIT_MAX_REGION_COORD
  );
}

/** Allowed dig brush radius bounds in metres (`[0.2, 3.0] m`, matching collector validator). */
export const SHARED_EDIT_MIN_DIG_RADIUS_M = 0.2;
export const SHARED_EDIT_MAX_DIG_RADIUS_M = 3.0;

/** Minimum clearance radius around spawn anchors and landmarks (`35 m`). */
export const SHARED_EDIT_PROTECTED_ZONE_M = 35.0;

/** CustomEvent dispatched on `document` whenever shared-edits status changes. */
export const SHARED_EDITS_STATUS_EVENT = 'arcward:shared-edits-status';

/** CustomEvent listened on `document` allowing digging/building tools to submit shared ops. */
export const SHARED_EDITS_OP_EVENT = 'arcward:shared-edits-op';

/** CustomEvent dispatched on `document` whenever optimistic/confirmed/rolled-back deltas change. */
export const SHARED_EDITS_DELTA_EVENT = 'arcward:shared-edits-delta';

/** Passive CustomEvent emitted by `/w/` shared-world sync carrying region-handoff & rollback telemetry. */
export const SHARED_WORLD_SYNC_EVENT_NAME = 'arcward:shared-world-sync';

/** Collision-free hotkey (`Alt+Shift+X`) toggling the Shared World Edits drawer. */
export const SHARED_EDITS_TOGGLE_KEY = 'KeyX';

export const SHARED_EDIT_KINDS = ['dig', 'build'] as const;
export type SharedEditKind = (typeof SHARED_EDIT_KINDS)[number];

export const DIG_EDIT_ACTIONS = ['carve', 'fill', 'flatten'] as const;
export type DigEditAction = (typeof DIG_EDIT_ACTIONS)[number];

export const BUILD_EDIT_ACTIONS = ['place', 'remove'] as const;
export type BuildEditAction = (typeof BUILD_EDIT_ACTIONS)[number];

export type SharedEditAction = DigEditAction | BuildEditAction;
export type SharedEditAuthorKind = 'human' | 'agent';
export type SharedEditActivityFilter = 'all' | 'agent' | 'human';
export type SharedEditCategoryFilter = 'all' | 'pins' | 'notes' | 'routes';
export type SharedEditCategory = Exclude<SharedEditCategoryFilter, 'all'>;

export interface SharedEditAttribution {
  readonly kind: SharedEditAuthorKind;
  readonly badgeLabel: 'AI Agent' | 'Explorer';
  readonly displayAuthor: string;
}

export interface SharedEditHabitatGuardSpec {
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
  readonly generator?: string;
  readonly circumferenceM: number;
}

export interface SharedWorldSyncFeedback {
  readonly active: boolean;
  readonly sharedMode: boolean;
  readonly ringKey: string;
  readonly region: { readonly rs: number; readonly ru: number } | null;
  readonly activeRegions: number;
  readonly handoffCount: number;
  readonly retryCount: number;
  readonly rejectedCount: number;
  readonly evictedCount: number;
  readonly online: boolean;
  readonly lastError: string | null;
}

export interface OptionBStripCheck {
  readonly onWindow: boolean;
  readonly stripIndex: number;
  readonly pairCount: number;
}

export const BUILD_PART_KINDS = [
  'floor',
  'wall',
  'roof',
  'ramp',
  'pillar',
  'stair',
  'doorway',
  'window',
  'foundation',
  'beacon-mount',
] as const;
export type BuildPartKind = (typeof BUILD_PART_KINDS)[number];

export const BUILD_MATERIALS = ['stone', 'timber', 'basalt', 'glass', 'alloy'] as const;
export type BuildMaterial = (typeof BUILD_MATERIALS)[number];

// Like the collector, accept smooth only as input; D1 stores flatten + targetHM.
const DIG_ACTION_SET = new Set<string>([...DIG_EDIT_ACTIONS, 'smooth']);
const BUILD_ACTION_SET = new Set<string>(BUILD_EDIT_ACTIONS);
const BUILD_PART_SET = new Set<string>(BUILD_PART_KINDS);
const BUILD_MATERIAL_SET = new Set<string>(BUILD_MATERIALS);
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const AGENT_ID_RE = /^agent:[a-z0-9][a-z0-9_-]{0,23}:[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;

export interface SharedEditChunkCoord {
  readonly chunkX: number;
  readonly chunkY: number;
  readonly chunkZ: number;
}

export interface DigEditPayload {
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly strength: number;
  readonly targetHM?: number;
}

export interface BuildPlaceEditPayload {
  readonly pos: RingPos;
  readonly partKind: BuildPartKind;
  readonly material: BuildMaterial;
  readonly yawDeg: number;
}

export type SharedEditPayload = DigEditPayload | BuildPlaceEditPayload | Record<string, never>;

export interface SharedEditOpInput {
  readonly kind: SharedEditKind;
  readonly action: SharedEditAction | 'smooth';
  readonly entityId: string;
  readonly clientOpId?: string;
  readonly authorId?: string;
  readonly authorKind?: SharedEditAuthorKind;
  readonly simTimeS?: number;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly chunk?: SharedEditChunkCoord;
  readonly rs?: number;
  readonly ru?: number;
}

export interface CanonicalSharedEditOp {
  readonly chunk: SharedEditChunkCoord;
  readonly rs: number;
  readonly ru: number;
  readonly kind: SharedEditKind;
  readonly action: SharedEditAction;
  readonly entityId: string;
  readonly clientOpId: string;
  readonly authorId: string;
  readonly authorKind: SharedEditAuthorKind;
  readonly simTimeS: number;
  readonly payload: SharedEditPayload;
}

export interface SharedEditOverlayEntry extends CanonicalSharedEditOp {
  readonly state: 'pending' | 'confirmed';
  readonly seq: number | null;
  readonly createdAt: number;
}

export type SharedEditDeltaReason =
  | 'optimistic'
  | 'confirmed'
  | 'remote'
  | 'rollback'
  | 'filter'
  | 'reset';

export interface SharedEditDeltaEventDetail {
  readonly reason: SharedEditDeltaReason;
  readonly ringKey: string;
  readonly op?: SharedEditOverlayEntry | null;
  readonly code?: string;
  readonly status?: number;
  readonly message?: string;
  readonly activeCount: number;
}

export interface SharedEditsStatus {
  readonly active: boolean;
  readonly sharedMode: boolean;
  readonly ringKey: string;
  readonly authorId: string;
  readonly activeChunk: SharedEditChunkCoord | null;
  readonly hideAgents: boolean;
  readonly pendingCount: number;
  readonly syncedCount: number;
  readonly rolledBackCount: number;
  readonly online: boolean;
  readonly lastNotice: string | null;
}

export type SharedEditValidationResult =
  | { readonly ok: true; readonly value: CanonicalSharedEditOp }
  | { readonly ok: false; readonly error: string };

/** True iff `pathname` addresses a canonical `/w/<ring>` shared world (never `/r/`). */
export function isSharedWorldPathname(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string') return false;
  return pathname === '/w' || pathname.startsWith('/w/');
}

/**
 * Classifies an edit author into `AI Agent` (`agent:` prefix or `authorKind === 'agent'`)
 * versus `Explorer` (human), producing a clean display label.
 */
export function classifySharedEditAuthor(
  authorId: string | null | undefined,
  authorKind?: SharedEditAuthorKind,
): SharedEditAttribution {
  const clean = typeof authorId === 'string' ? authorId.trim() : '';
  const isAgent = authorKind === 'agent' || clean.toLowerCase().startsWith('agent:');
  if (isAgent) {
    const parts = clean.split(':').filter(Boolean);
    const displayAuthor =
      parts.length >= 3 ? `${parts[1]}/${parts.slice(2).join(':')}` : clean || 'agent';
    return { kind: 'agent', badgeLabel: 'AI Agent', displayAuthor };
  }
  return { kind: 'human', badgeLabel: 'Explorer', displayAuthor: clean || 'explorer' };
}

const NOTE_ENTITY_RE = /(?:^|[-_:.])(note|sign|log|plaque|memo|journal)(?:$|[-_:.0-9])/i;
const ROUTE_ENTITY_RE = /(?:^|[-_:.])(route|path|trail|road|bridge|circuit|way)(?:$|[-_:.0-9])/i;
const PIN_ENTITY_RE = /(?:^|[-_:.])(pin|beacon|cairn|marker|landmark)(?:$|[-_:.0-9])/i;

/** Classifies a shared edit into a user-facing category (`pins` | `notes` | `routes`). */
export function classifySharedEditCategory(
  entry: Pick<SharedEditOverlayEntry, 'kind' | 'action' | 'entityId' | 'payload'>,
): SharedEditCategory {
  const eid = typeof entry.entityId === 'string' ? entry.entityId : '';
  if (NOTE_ENTITY_RE.test(eid)) return 'notes';
  if (ROUTE_ENTITY_RE.test(eid)) return 'routes';
  if (PIN_ENTITY_RE.test(eid)) return 'pins';
  if (entry.kind === 'dig') return 'routes';
  const payloadObj = isRecord(entry.payload) ? entry.payload : null;
  const partKind = payloadObj ? String(own(payloadObj, 'partKind') ?? '') : '';
  if (partKind === 'beacon-mount' || partKind === 'pillar') return 'pins';
  if (
    partKind === 'ramp' ||
    partKind === 'stair' ||
    partKind === 'floor' ||
    partKind === 'foundation'
  ) {
    return 'routes';
  }
  return 'notes';
}

/**
 * Filters & sorts shared-edit entries newest-first by author kind (`all` | `agent` | `human`),
 * optional category (`all` | `pins` | `notes` | `routes`), and optional case-insensitive search query.
 */
export function filterSharedEditEntries(
  entries: readonly SharedEditOverlayEntry[],
  filter: SharedEditActivityFilter,
  category: SharedEditCategoryFilter = 'all',
  rawQuery = '',
): SharedEditOverlayEntry[] {
  if (!Array.isArray(entries)) return [];
  const q = typeof rawQuery === 'string' ? rawQuery.trim().toLowerCase() : '';
  const filtered = entries.filter((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const attr = classifySharedEditAuthor(entry.authorId, entry.authorKind);
    if (filter !== 'all' && attr.kind !== filter) return false;
    const cat = classifySharedEditCategory(entry);
    if (category !== 'all' && cat !== category) return false;
    if (!q) return true;
    const payloadObj = isRecord(entry.payload) ? entry.payload : null;
    const partKind = payloadObj ? String(own(payloadObj, 'partKind') ?? '') : '';
    const material = payloadObj ? String(own(payloadObj, 'material') ?? '') : '';
    const haystack =
      `${entry.entityId} ${entry.kind} ${entry.action} ${entry.authorId} ${attr.displayAuthor} ${attr.badgeLabel} ${cat} ${partKind} ${material}`.toLowerCase();
    return haystack.includes(q);
  });
  filtered.sort((a, b) => {
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
    return (b.seq ?? -1) - (a.seq ?? -1);
  });
  return filtered;
}

/** Builds a clean shareable Markdown/plain summary of shared edits, counts, categories & active filters. */
export function buildSharedEditsSummaryText(
  status: SharedEditsStatus,
  entries: readonly SharedEditOverlayEntry[],
  opts: {
    readonly authorFilter?: SharedEditActivityFilter;
    readonly categoryFilter?: SharedEditCategoryFilter;
    readonly query?: string;
  } = {},
): string {
  const safeOpts = isRecord(opts) ? opts : {};
  const safeEntries = Array.isArray(entries) ? entries : [];
  const authorFilter =
    safeOpts.authorFilter === 'agent' || safeOpts.authorFilter === 'human'
      ? safeOpts.authorFilter
      : 'all';
  const categoryFilter =
    safeOpts.categoryFilter === 'pins' ||
    safeOpts.categoryFilter === 'notes' ||
    safeOpts.categoryFilter === 'routes'
      ? safeOpts.categoryFilter
      : 'all';
  const query = typeof safeOpts.query === 'string' ? safeOpts.query.trim() : '';
  const visible = filterSharedEditEntries(safeEntries, authorFilter, categoryFilter, query);
  let pins = 0;
  let notes = 0;
  let routes = 0;
  for (const op of safeEntries) {
    if (!op || typeof op !== 'object') continue;
    const cat = classifySharedEditCategory(op);
    if (cat === 'pins') pins += 1;
    else if (cat === 'routes') routes += 1;
    else notes += 1;
  }
  const ring = status?.ringKey || 'ring-unknown';
  const mode = status?.sharedMode
    ? `Shared /w/ (${status.online ? 'online' : 'offline'})`
    : 'Local /r/';
  const lines: string[] = [
    `# Arcward Shared Edits Summary — ${ring}`,
    `Mode: ${mode} | Pending: ${status?.pendingCount ?? 0} | Synced: ${status?.syncedCount ?? 0} | Rolled back: ${status?.rolledBackCount ?? 0}`,
    `Categories: ${pins} Pins · ${notes} Notes · ${routes} Routes | Showing: ${visible.length}/${safeEntries.length} (author=${authorFilter}, category=${categoryFilter}${query ? `, q="${query}"` : ''})`,
  ];
  if (visible.length === 0) {
    lines.push('Edits: (none matching current filters)');
  } else {
    lines.push('Edits:');
    for (const op of visible.slice(0, 12)) {
      const attr = classifySharedEditAuthor(op.authorId, op.authorKind);
      const cat = classifySharedEditCategory(op);
      lines.push(
        `- [${attr.badgeLabel}] [${cat}] ${op.kind}:${op.action} ${op.entityId} — ${attr.displayAuthor} (${op.state})`,
      );
    }
  }
  return lines.join('\n');
}

/**
 * Resolves total alternating Land + Window strip count for O'Neill Option B cylinders,
 * handling even (`bands: 6` -> 6 strips = 3L+3W), odd (`bands: 3` -> 6 strips = 3L+3W),
 * and defaulted `generator: 'oneill-banded-v1'` (when `bands` is omitted -> 6 strips = 3L+3W).
 * Returns `0` for Open Rings and Option A continuous cylinders.
 */
export function resolveOptionBStripCount(
  spec: Pick<SharedEditHabitatGuardSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    const pairs = n % 2 === 0 ? Math.min(12, n / 2) : Math.min(12, n);
    return pairs * 2;
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 6 : 0;
}

function nonNegInt(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return 0;
  return Math.floor(raw);
}

/**
 * Safely parses passive `arcward:shared-world-sync` event details into a normalized
 * region-handoff & rollback snapshot. Returns `null` for malformed payloads.
 */
export function parseSharedWorldSyncFeedback(detail: unknown): SharedWorldSyncFeedback | null {
  if (!isRecord(detail)) return null;
  const hasKnownField =
    Object.hasOwn(detail, 'handoffCount') ||
    Object.hasOwn(detail, 'rejectedCount') ||
    Object.hasOwn(detail, 'evictedCount') ||
    Object.hasOwn(detail, 'retryCount') ||
    Object.hasOwn(detail, 'activeRegions') ||
    Object.hasOwn(detail, 'region') ||
    Object.hasOwn(detail, 'sharedMode') ||
    Object.hasOwn(detail, 'ringKey');
  if (!hasKnownField) return null;

  let region: { readonly rs: number; readonly ru: number } | null = null;
  const rawRegion = own(detail, 'region');
  if (isRecord(rawRegion)) {
    const rawRs = own(rawRegion, 'rs');
    const rawRu = own(rawRegion, 'ru');
    if (isSafeBoundedCoord(rawRs) && isSafeBoundedCoord(rawRu)) {
      region = { rs: normZero(rawRs), ru: normZero(rawRu) };
    }
  }

  const rawLastError = own(detail, 'lastError');
  const lastError =
    typeof rawLastError === 'string' && rawLastError.trim().length > 0 ? rawLastError.trim() : null;

  const rawActiveRegions = own(detail, 'activeRegions');
  const activeRegions = Array.isArray(rawActiveRegions)
    ? rawActiveRegions.length
    : nonNegInt(rawActiveRegions);

  const rawRingKey = own(detail, 'ringKey');
  return {
    active: own(detail, 'active') !== false,
    sharedMode: Boolean(own(detail, 'sharedMode')),
    ringKey: typeof rawRingKey === 'string' ? rawRingKey.trim().toLowerCase() : '',
    region,
    activeRegions,
    handoffCount: nonNegInt(own(detail, 'handoffCount')),
    retryCount: nonNegInt(own(detail, 'retryCount')),
    rejectedCount: nonNegInt(own(detail, 'rejectedCount')),
    evictedCount: nonNegInt(own(detail, 'evictedCount')),
    online: own(detail, 'online') !== false,
    lastError,
  };
}

/** Formats a compact 1-line region-handoff & rollback status string for the drawer. */
export function formatSharedWorldSyncLine(fb: SharedWorldSyncFeedback): string {
  if (!fb.sharedMode) {
    return 'Region sync: Local /r/ (network silent)';
  }
  const regionTag = fb.region ? `Region (${fb.region.rs}, ${fb.region.ru})` : 'Region pending';
  const handoffTag = `${fb.handoffCount} ${fb.handoffCount === 1 ? 'handoff' : 'handoffs'}`;
  // Queue evictions increment both `evictedCount` and `rejectedCount` on the shared-world client.
  const rollbacks = Math.max(fb.rejectedCount, fb.evictedCount);
  const rollbackTag = `${rollbacks} ${rollbacks === 1 ? 'rollback' : 'rollbacks'}`;
  const parts = [regionTag, `${fb.activeRegions} active`, handoffTag];
  if (fb.retryCount > 0) {
    parts.push(`${fb.retryCount} ${fb.retryCount === 1 ? 'retry' : 'retries'}`);
  }
  parts.push(rollbackTag);
  if (!fb.online) parts.push('offline');
  if (fb.lastError) parts.push(fb.lastError);
  return parts.join(' · ');
}

/** Overflow-safe absolute longitudinal metres wrapped into `[0, circumferenceM)`. */
export function wrapSharedEditAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    typeof circumferenceM !== 'number' ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  if (Math.abs(ts0) <= 1e13 && Math.abs(s) <= 1e15) {
    const direct = ts0 * TILE_BASE_M + s;
    if (Number.isFinite(direct)) {
      const w = floorMod(direct, circumferenceM);
      return w >= circumferenceM ? 0 : normZero(w);
    }
  }
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const baseMod =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 && Number.isInteger(tilesPerRing)
      ? floorMod(floorMod(ts0, tilesPerRing) * TILE_BASE_M, circumferenceM)
      : floorMod(floorMod(ts0, circumferenceM) * TILE_BASE_M, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const combined = baseMod + sMod;
  if (!Number.isFinite(combined)) return 0;
  const wrapped = floorMod(combined, circumferenceM);
  return wrapped >= circumferenceM ? 0 : normZero(wrapped);
}

/**
 * Checks whether a world coordinate `pos` falls on an O'Neill Option B glass window strip
 * (`ends === 'caps' && bands >= 2`) using exact wrap-safe `s = 0 / C` math.
 */
export function isPosOnOneillWindowStrip(
  pos: Readonly<RingPos>,
  spec: SharedEditHabitatGuardSpec | null | undefined,
): OptionBStripCheck {
  const stripCount = resolveOptionBStripCount(spec);
  const circ = spec?.circumferenceM ?? 0;
  if (stripCount <= 0 || !Number.isFinite(circ) || circ <= 0) {
    return { onWindow: false, stripIndex: 0, pairCount: 0 };
  }
  const wrappedS = wrapSharedEditAbsS(pos, circ);
  const stripIdx = floorMod(Math.floor((wrappedS / circ) * stripCount), stripCount);
  const pairCount = stripCount / 2;
  const stripIndex = Math.floor(stripIdx / 2) + 1;
  return {
    onWindow: stripIdx % 2 === 1,
    stripIndex,
    pairCount,
  };
}

/** Stable string key for a 32 m volume chunk coordinate. */
export function chunkKey(coord: Readonly<SharedEditChunkCoord>): string {
  return `${coord.chunkX}:${coord.chunkY}:${coord.chunkZ}`;
}

/**
 * Computes canonical 32 m volume chunk & Level-5 2,048 m region coordinates for `pos`,
 * matching `apps/collector/src/shared-edits/validate.ts` bit-for-bit across `s = 0 / C`.
 */
export function chunkAndRegionForPos(
  pos: Readonly<RingPos>,
  circumferenceM: number,
): { chunk: SharedEditChunkCoord; rs: number; ru: number } {
  const absS = wrapSharedEditAbsS(pos, circumferenceM);
  const safeH =
    pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    typeof pos.h === 'number' &&
    Number.isFinite(pos.h)
      ? pos.h
      : 0;
  const safeU =
    pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    typeof pos.u === 'number' &&
    Number.isFinite(pos.u)
      ? pos.u
      : 0;
  const chunksAround =
    typeof circumferenceM === 'number' && Number.isFinite(circumferenceM) && circumferenceM > 0
      ? Math.max(1, Math.round(circumferenceM / SHARED_EDIT_CHUNK_EDGE_M))
      : 1;
  const regionsAround =
    typeof circumferenceM === 'number' && Number.isFinite(circumferenceM) && circumferenceM > 0
      ? Math.max(1, Math.round(circumferenceM / SHARED_EDIT_REGION_EDGE_M))
      : 1;
  const chunkX = floorMod(Math.floor(absS / SHARED_EDIT_CHUNK_EDGE_M), chunksAround);
  const chunkY = Math.floor(safeH / SHARED_EDIT_CHUNK_EDGE_M);
  const chunkZ = Math.floor(safeU / SHARED_EDIT_CHUNK_EDGE_M);
  const rs = floorMod(Math.floor(absS / SHARED_EDIT_REGION_EDGE_M), regionsAround);
  const ru = Math.floor(safeU / SHARED_EDIT_REGION_EDGE_M);
  return {
    chunk: {
      chunkX: chunkX === 0 ? 0 : chunkX,
      chunkY: chunkY === 0 ? 0 : chunkY,
      chunkZ: chunkZ === 0 ? 0 : chunkZ,
    },
    rs: rs === 0 ? 0 : rs,
    ru: ru === 0 ? 0 : ru,
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseRingPos(raw: unknown): RingPos | null {
  if (!isRecord(raw)) return null;
  const ts0 = own(raw, 'ts0');
  const s = own(raw, 's');
  const u = own(raw, 'u');
  const h = own(raw, 'h');
  if (
    typeof ts0 !== 'number' ||
    !Number.isSafeInteger(ts0) ||
    ts0 < INT32_MIN ||
    ts0 > INT32_MAX ||
    typeof s !== 'number' ||
    !Number.isFinite(s) ||
    Math.abs(s) > 1e6 ||
    typeof u !== 'number' ||
    !Number.isFinite(u) ||
    Math.abs(u) > 1e10 ||
    typeof h !== 'number' ||
    !Number.isFinite(h) ||
    Math.abs(h) > 1e7
  ) {
    return null;
  }
  return { ts0: normZero(ts0), s: normZero(s), u: normZero(u), h: normZero(h) };
}

/**
 * Validates and canonicalizes a Phase-3 dig/build op client-side before optimistic apply
 * or network transmission (enforcing dig radius `[0.2, 3.0] m`, closed build catalogs,
 * `int32`/`WORLD_MAX_REGION_COORD` coordinate bounds, and `agent:` anti-spoofing).
 */
export function validateClientSharedEditOp(
  raw: SharedEditOpInput,
  circumferenceM: number,
  defaults: {
    readonly authorId: string;
    readonly clientOpId: string;
    readonly simTimeS: number;
    readonly fallbackChunk?: SharedEditChunkCoord | null;
    readonly fallbackRs?: number;
    readonly fallbackRu?: number;
  },
): SharedEditValidationResult {
  if (!isRecord(raw)) return { ok: false, error: 'op must be an object' };
  const kind = own(raw, 'kind');
  if (kind !== 'dig' && kind !== 'build') {
    return { ok: false, error: 'kind must be "dig" or "build"' };
  }
  const action = own(raw, 'action');
  if (kind === 'dig') {
    if (typeof action !== 'string' || !DIG_ACTION_SET.has(action)) {
      return { ok: false, error: 'dig action must be carve, fill, flatten, or smooth' };
    }
  } else if (typeof action !== 'string' || !BUILD_ACTION_SET.has(action)) {
    return { ok: false, error: 'build action must be place or remove' };
  }

  const rawAuthorKind = own(raw, 'authorKind');
  const authorKind: SharedEditAuthorKind = rawAuthorKind === 'agent' ? 'agent' : 'human';
  const rawAuthorId = own(raw, 'authorId');
  const authorId = (typeof rawAuthorId === 'string' ? rawAuthorId : defaults.authorId).trim();
  if (!ID_RE.test(authorId)) return { ok: false, error: 'invalid authorId' };
  if (authorKind === 'agent') {
    if (!AGENT_ID_RE.test(authorId)) {
      return { ok: false, error: 'agent authorId must match agent:<provider>:<slug>' };
    }
  } else if (authorId.toLowerCase().startsWith('agent:')) {
    return { ok: false, error: 'human authorId cannot use reserved agent: prefix' };
  }

  const rawEntityId = own(raw, 'entityId');
  const entityId = typeof rawEntityId === 'string' ? rawEntityId.trim() : '';
  if (!ID_RE.test(entityId)) return { ok: false, error: 'invalid entityId' };

  const rawClientOpId = own(raw, 'clientOpId');
  const clientOpId = (
    typeof rawClientOpId === 'string' ? rawClientOpId : defaults.clientOpId
  ).trim();
  if (!ID_RE.test(clientOpId)) return { ok: false, error: 'invalid clientOpId' };

  const rawSimTimeS = own(raw, 'simTimeS');
  const simTimeS =
    typeof rawSimTimeS === 'number' && Number.isFinite(rawSimTimeS) && rawSimTimeS >= 0
      ? normZero(rawSimTimeS)
      : defaults.simTimeS;

  const rawPayload = own(raw, 'payload');
  if (!isRecord(rawPayload)) return { ok: false, error: 'payload must be an object' };

  let payload: SharedEditPayload;
  let posForChunk: RingPos | null = null;

  if (kind === 'dig') {
    const pos = parseRingPos(own(rawPayload, 'pos'));
    if (!pos) return { ok: false, error: 'dig payload.pos must be a valid RingPos' };
    const radiusM = own(rawPayload, 'radiusM');
    if (
      typeof radiusM !== 'number' ||
      !Number.isFinite(radiusM) ||
      radiusM < SHARED_EDIT_MIN_DIG_RADIUS_M ||
      radiusM > SHARED_EDIT_MAX_DIG_RADIUS_M
    ) {
      return {
        ok: false,
        error: `dig radius must be between ${SHARED_EDIT_MIN_DIG_RADIUS_M} and ${SHARED_EDIT_MAX_DIG_RADIUS_M} m`,
      };
    }
    const strengthRaw = own(rawPayload, 'strength') ?? 1.0;
    if (
      typeof strengthRaw !== 'number' ||
      !Number.isFinite(strengthRaw) ||
      strengthRaw < 0.05 ||
      strengthRaw > 1.0
    ) {
      return { ok: false, error: 'dig strength must be within [0.05, 1.0]' };
    }
    const rawTargetHM = own(rawPayload, 'targetHM');
    const targetHM = rawTargetHM === undefined && action === 'smooth' ? pos.h : rawTargetHM;
    if (
      targetHM !== undefined &&
      (typeof targetHM !== 'number' || !Number.isFinite(targetHM) || Math.abs(targetHM) > 1e7)
    ) {
      return { ok: false, error: 'dig targetHM must be a finite number within ±1e7 m' };
    }
    payload = {
      pos,
      radiusM: Math.round(radiusM * 1_000) / 1_000,
      strength: Math.round(strengthRaw * 1_000) / 1_000,
      ...(targetHM !== undefined
        ? { targetHM: normZero(Math.round(targetHM * 1_000) / 1_000) }
        : {}),
    };
    posForChunk = pos;
  } else if (action === 'place') {
    const pos = parseRingPos(own(rawPayload, 'pos'));
    if (!pos) return { ok: false, error: 'build place payload.pos must be a valid RingPos' };
    const partKind = own(rawPayload, 'partKind');
    if (typeof partKind !== 'string' || !BUILD_PART_SET.has(partKind)) {
      return { ok: false, error: 'invalid build partKind' };
    }
    const material = own(rawPayload, 'material');
    if (typeof material !== 'string' || !BUILD_MATERIAL_SET.has(material)) {
      return { ok: false, error: 'invalid build material' };
    }
    const yawDeg = own(rawPayload, 'yawDeg') ?? 0;
    if (typeof yawDeg !== 'number' || !Number.isFinite(yawDeg) || yawDeg < -360 || yawDeg > 360) {
      return { ok: false, error: 'build yawDeg must be finite within [-360, 360]' };
    }
    payload = {
      pos,
      partKind: partKind as BuildPartKind,
      material: material as BuildMaterial,
      yawDeg: Math.round(yawDeg * 10) / 10,
    };
    posForChunk = pos;
  } else {
    payload = {};
  }

  let chunk: SharedEditChunkCoord;
  let rs: number;
  let ru: number;
  const rawChunk = own(raw, 'chunk');
  const rawRs = own(raw, 'rs');
  const rawRu = own(raw, 'ru');
  if (posForChunk && Number.isFinite(circumferenceM) && circumferenceM > 0) {
    const derived = chunkAndRegionForPos(posForChunk, circumferenceM);
    if (
      !isSafeBoundedCoord(derived.chunk.chunkX) ||
      !isSafeBoundedCoord(derived.chunk.chunkY) ||
      !isSafeBoundedCoord(derived.chunk.chunkZ) ||
      !isSafeBoundedCoord(derived.rs) ||
      !isSafeBoundedCoord(derived.ru)
    ) {
      return { ok: false, error: 'pos resolves outside valid chunk or region integer bounds' };
    }
    chunk = derived.chunk;
    rs = derived.rs;
    ru = derived.ru;
  } else if (
    isRecord(rawChunk) &&
    isSafeBoundedCoord(own(rawChunk, 'chunkX')) &&
    isSafeBoundedCoord(own(rawChunk, 'chunkY')) &&
    isSafeBoundedCoord(own(rawChunk, 'chunkZ')) &&
    isSafeBoundedCoord(rawRs) &&
    isSafeBoundedCoord(rawRu)
  ) {
    chunk = {
      chunkX: normZero(own(rawChunk, 'chunkX') as number),
      chunkY: normZero(own(rawChunk, 'chunkY') as number),
      chunkZ: normZero(own(rawChunk, 'chunkZ') as number),
    };
    rs = normZero(rawRs);
    ru = normZero(rawRu);
  } else if (rawChunk !== undefined || rawRs !== undefined || rawRu !== undefined) {
    return {
      ok: false,
      error: 'chunkX, chunkY, chunkZ, rs, ru must be within valid integer bounds',
    };
  } else if (defaults.fallbackChunk) {
    chunk = defaults.fallbackChunk;
    rs = defaults.fallbackRs ?? 0;
    ru = defaults.fallbackRu ?? 0;
  } else {
    chunk = { chunkX: 0, chunkY: 0, chunkZ: 0 };
    rs = 0;
    ru = 0;
  }

  return {
    ok: true,
    value: {
      chunk,
      rs,
      ru,
      kind,
      action: (action === 'smooth' ? 'flatten' : action) as SharedEditAction,
      entityId,
      clientOpId,
      authorId,
      authorKind,
      simTimeS,
      payload,
    },
  };
}

interface KeyLikeEvent {
  readonly code?: string;
  readonly key?: string;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  composedPath?: () => unknown[];
}

interface DocGuardLike {
  readonly querySelector?: (selectors: string) => unknown;
  readonly documentElement?: {
    readonly classList?: { contains?: (token: string) => boolean };
  } | null;
  readonly body?: unknown;
  readonly activeElement?: unknown;
}

function isEditableNode(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as {
    nodeType?: unknown;
    parentElement?: unknown;
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  if (el.nodeType === 3 && el.parentElement && typeof el.parentElement === 'object') {
    return isEditableNode(el.parentElement);
  }
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.getAttribute === 'function') {
    try {
      const role = el.getAttribute('role');
      if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
      const ce = el.getAttribute('contenteditable');
      if (ce !== null && ce !== 'false') return true;
    } catch {
      return false;
    }
  }
  return false;
}

function isSharedEditsEditableTarget(ev: KeyLikeEvent, doc?: DocGuardLike | null): boolean {
  if (isEditableNode(ev.target)) return true;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      for (let i = 0; i < path.length; i++) {
        if (isEditableNode(path[i])) return true;
      }
    } catch {
      // Ignore synthetic event path failures.
    }
  }
  if (doc) {
    try {
      if (isEditableNode(doc.activeElement)) return true;
    } catch {
      // Ignore inaccessible activeElement in synthetic documents.
    }
  }
  return false;
}

/** True when Clean View is active via `html.aw-clean`, `body.aw-clean`, or `.aw-ui.aw-clean`. */
export function isSharedEditsCleanViewActive(doc?: DocGuardLike | null): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors on minimal stubs.
  }
  try {
    const bodyClassList = (
      doc.body as { readonly classList?: { contains?: (token: string) => boolean } } | null
    )?.classList;
    if (bodyClassList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore body.classList errors on minimal stubs.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null || doc.querySelector('.aw-clean') != null) {
        return true;
      }
    } catch {
      // Ignore querySelector errors on minimal stubs.
    }
  }
  return false;
}

function hasSharedEditsOpenModal(doc?: DocGuardLike | null): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') != null;
  } catch {
    return false;
  }
}

/**
 * Guards collision-free `Alt+Shift+X` toggle against bare `KeyX` (`world-markings`),
 * Ctrl/Meta combos, IME composition, key repeat, editable controls (including Shadow DOM
 * and `doc.activeElement`), open modal dialogs (native & ARIA), and Clean View.
 */
export function shouldToggleSharedEditsHud(ev: KeyLikeEvent, doc?: DocGuardLike | null): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) {
    return false;
  }
  if (ev.code !== SHARED_EDITS_TOGGLE_KEY) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (isSharedEditsEditableTarget(ev, doc)) return false;
  if (isSharedEditsCleanViewActive(doc)) return false;
  if (hasSharedEditsOpenModal(doc)) return false;
  return true;
}

/**
 * Guards capture-phase `Escape` closing the Shared World Edits drawer so it never steals
 * `Escape` from open native/ARIA modals, IME composition, key repeat, modified combos,
 * editable controls, or Clean View.
 */
export function shouldHandleSharedEditsEscape(
  ev: KeyLikeEvent,
  doc?: DocGuardLike | null,
): boolean {
  if (ev?.code !== 'Escape' && ev?.key !== 'Escape') return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.altKey || ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (isSharedEditsEditableTarget(ev, doc)) return false;
  if (isSharedEditsCleanViewActive(doc)) return false;
  if (hasSharedEditsOpenModal(doc)) return false;
  return true;
}

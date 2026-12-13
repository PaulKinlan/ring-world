// Phase-3 authoritative validator for shared-world digging and building operations
// (`docs/design/37-mcp-webmcp-and-shared-worlds.md`).
// Enforces dig radius <= 3 m, 35 m protected landmark/spawn zones (wrap-safe across s = 0 / C),
// closed building part/material catalogs (zero free text), and mandatory `agent:` anti-spoofing.
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import type { Check } from '../lib/validate.ts';
import {
  parseAuthorId,
  WORLD_MAX_REGION_COORD,
  WORLD_REGION_EDGE_M,
  type WorldAuthorKind,
} from '../routes/world-validate.ts';

/** Volume chunk edge in metres (`64 x 64` chunks per Level-5 `2,048 m` region). */
export const SHARED_EDIT_CHUNK_EDGE_M = 32;

/** Maximum allowed dig/terrain-sculpt brush radius in metres (`<= 3 m`). */
export const SHARED_EDIT_MAX_DIG_RADIUS_M = 3.0;
export const SHARED_EDIT_MIN_DIG_RADIUS_M = 0.2;

/** Minimum clearance radius around spawn anchors and worldgen landmarks (`35 m`). */
export const SHARED_EDIT_PROTECTED_ZONE_M = 35.0;

/** Maximum request payload size for one shared-edit op (`16 KiB`). */
export const SHARED_EDIT_MAX_OP_BYTES = 16_384;

/** Active op count per chunk triggering snapshot compaction metadata (`> 256` ops/chunk). */
export const SHARED_EDIT_COMPACTION_THRESHOLD = 256;

/** Per-author hourly op quotas: guests/humans get 256 ops/hr, AI agents get 128 ops/hr. */
export const SHARED_EDIT_HOURLY_LIMIT_HUMAN = 256;
export const SHARED_EDIT_HOURLY_LIMIT_AGENT = 128;

export const SHARED_EDIT_KINDS = ['dig', 'build'] as const;
export type SharedEditKind = (typeof SHARED_EDIT_KINDS)[number];

/** Frozen MCP `submit_shared_edit` dig enum preserving the verified `tools/list` SHA-256 catalog. */
export const MCP_DIG_EDIT_ACTIONS = ['carve', 'fill', 'flatten'] as const;

export const DIG_EDIT_ACTIONS = ['carve', 'fill', 'flatten', 'smooth'] as const;
export type DigEditAction = (typeof DIG_EDIT_ACTIONS)[number];

export const BUILD_EDIT_ACTIONS = ['place', 'remove'] as const;
export type BuildEditAction = (typeof BUILD_EDIT_ACTIONS)[number];

export type SharedEditAction = DigEditAction | BuildEditAction;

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

const DIG_ACTION_SET = new Set<string>(DIG_EDIT_ACTIONS);
const BUILD_ACTION_SET = new Set<string>(BUILD_EDIT_ACTIONS);
const BUILD_PART_SET = new Set<string>(BUILD_PART_KINDS);
const BUILD_MATERIAL_SET = new Set<string>(BUILD_MATERIALS);
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const AGENT_ID_RE =
  /^agent:(?:p_[0-9a-f]{32}|[a-z0-9][a-z0-9_-]{0,23}):[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;

export interface SharedEditChunkCoord {
  readonly chunkX: number;
  readonly chunkY: number;
  readonly chunkZ: number;
}

export interface ProtectedZoneAnchor {
  readonly id: string;
  readonly kind: 'spawn' | 'landmark';
  readonly pos: Readonly<RingPos>;
  /** Optional custom radius override (defaults to `SHARED_EDIT_PROTECTED_ZONE_M = 35 m`). */
  readonly radiusM?: number;
}

export interface ValidatedDigPayload {
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly strength: number;
  readonly targetHM?: number;
}

export interface ValidatedBuildPlacePayload {
  readonly pos: RingPos;
  readonly partKind: BuildPartKind;
  readonly material: BuildMaterial;
  readonly yawDeg: number;
}

export type ValidatedSharedEditPayload =
  | ValidatedDigPayload
  | ValidatedBuildPlacePayload
  | Record<string, never>;

export interface ValidatedSharedEditOp {
  readonly chunk: SharedEditChunkCoord;
  readonly rs: number;
  readonly ru: number;
  readonly kind: SharedEditKind;
  readonly action: SharedEditAction;
  readonly entityId: string;
  readonly clientOpId: string;
  readonly authorId: string;
  readonly authorKind: WorldAuthorKind;
  readonly simTimeS: number;
  readonly payload: ValidatedSharedEditPayload;
  readonly posForProtection: RingPos | null;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;

function normZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function parseRingPos(raw: unknown): RingPos | null {
  if (!isObj(raw)) return null;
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
  return {
    ts0: normZero(ts0),
    s: normZero(s),
    u: normZero(u),
    h: normZero(h),
  };
}

function parseCoordInt(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) return null;
  if (raw < -WORLD_MAX_REGION_COORD || raw > WORLD_MAX_REGION_COORD) return null;
  return raw;
}

/** Computes canonical 32 m chunk & Level-5 2,048 m region coordinates for a finite `RingPos`. */
export function chunkAndRegionForPos(
  pos: Readonly<RingPos>,
  circumferenceM: number,
): { chunk: SharedEditChunkCoord; rs: number; ru: number } {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : 0;
  const rawS = wrappedTs0 * TILE_BASE_M + pos.s;
  const absS =
    Number.isFinite(rawS) && Number.isFinite(circumferenceM) && circumferenceM > 0
      ? floorMod(rawS, circumferenceM)
      : 0;
  const chunksAround =
    Number.isFinite(circumferenceM) && circumferenceM > 0
      ? Math.max(1, Math.round(circumferenceM / SHARED_EDIT_CHUNK_EDGE_M))
      : 1;
  const regionsAround =
    Number.isFinite(circumferenceM) && circumferenceM > 0
      ? Math.max(1, Math.round(circumferenceM / WORLD_REGION_EDGE_M))
      : 1;
  const chunkX = normZero(floorMod(Math.floor(absS / SHARED_EDIT_CHUNK_EDGE_M), chunksAround));
  const chunkY = normZero(Math.floor(pos.h / SHARED_EDIT_CHUNK_EDGE_M));
  const chunkZ = normZero(Math.floor(pos.u / SHARED_EDIT_CHUNK_EDGE_M));
  const rs = normZero(floorMod(Math.floor(absS / WORLD_REGION_EDGE_M), regionsAround));
  const ru = normZero(Math.floor(pos.u / WORLD_REGION_EDGE_M));
  return { chunk: { chunkX, chunkY, chunkZ }, rs, ru };
}

/**
 * Checks whether `pos` violates any protected 35 m spawn/landmark zone using wrap-safe
 * `deltaPosS` across `s = 0 / C`. Returns the first violated anchor, or `null` if clear.
 */
export function checkProtectedZones(
  pos: Readonly<RingPos>,
  circumferenceM: number,
  zones: readonly ProtectedZoneAnchor[],
): ProtectedZoneAnchor | null {
  if (!zones || zones.length === 0) return null;
  const C = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 262_144;
  for (const zone of zones) {
    if (!zone?.pos) continue;
    const minRadius =
      typeof zone.radiusM === 'number' && Number.isFinite(zone.radiusM) && zone.radiusM > 0
        ? Math.max(SHARED_EDIT_PROTECTED_ZONE_M, zone.radiusM)
        : SHARED_EDIT_PROTECTED_ZONE_M;
    const ds = deltaPosS(zone.pos, pos, C);
    const du = pos.u - zone.pos.u;
    const dist2D = Math.hypot(ds, du);
    if (Number.isFinite(dist2D) && dist2D < minRadius) {
      return zone;
    }
  }
  return null;
}

/** Validates and canonicalizes one incoming Phase-3 shared-world digging or building op. */
export function checkSharedEditOpInput(
  raw: unknown,
  circumferenceM?: number,
): Check<ValidatedSharedEditOp> {
  if (!isObj(raw)) return { ok: false, error: 'op must be a JSON object' };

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

  const authorKind = own(raw, 'authorKind');
  if (authorKind !== 'human' && authorKind !== 'agent') {
    return { ok: false, error: 'authorKind must be "human" or "agent"' };
  }
  const authorId = parseAuthorId(own(raw, 'authorId'));
  if (!authorId) return { ok: false, error: 'invalid authorId' };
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
  const clientOpId = typeof rawClientOpId === 'string' ? rawClientOpId.trim() : '';
  if (!ID_RE.test(clientOpId)) return { ok: false, error: 'invalid clientOpId' };

  const simTimeS = own(raw, 'simTimeS');
  if (typeof simTimeS !== 'number' || !Number.isFinite(simTimeS) || simTimeS < 0) {
    return { ok: false, error: 'simTimeS must be a finite non-negative number' };
  }

  const rawPayload = own(raw, 'payload');
  if (!isObj(rawPayload)) return { ok: false, error: 'payload must be an object' };

  let payload: ValidatedSharedEditPayload;
  let posForProtection: RingPos | null = null;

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
        error: `dig payload.radiusM must be between ${SHARED_EDIT_MIN_DIG_RADIUS_M} and ${SHARED_EDIT_MAX_DIG_RADIUS_M} m`,
      };
    }
    const rawStrength = own(rawPayload, 'strength');
    const strengthRaw = rawStrength === undefined ? 1.0 : rawStrength;
    if (
      typeof strengthRaw !== 'number' ||
      !Number.isFinite(strengthRaw) ||
      strengthRaw < 0.05 ||
      strengthRaw > 1.0
    ) {
      return { ok: false, error: 'dig payload.strength must be within [0.05, 1.0]' };
    }
    const rawTargetHM = own(rawPayload, 'targetHM');
    let targetHM: number | undefined;
    if (rawTargetHM !== undefined) {
      if (
        typeof rawTargetHM !== 'number' ||
        !Number.isFinite(rawTargetHM) ||
        Math.abs(rawTargetHM) > 1e7
      ) {
        return { ok: false, error: 'dig payload.targetHM must be a finite number' };
      }
      targetHM = normZero(Math.round(rawTargetHM * 1_000) / 1_000);
    } else if (action === 'smooth') {
      targetHM = normZero(Math.round(pos.h * 1_000) / 1_000);
    }
    payload = {
      pos,
      radiusM: Math.round(radiusM * 1_000) / 1_000,
      strength: Math.round(strengthRaw * 1_000) / 1_000,
      ...(targetHM !== undefined ? { targetHM } : {}),
    };
    posForProtection = pos;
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
    const rawYaw = own(rawPayload, 'yawDeg');
    const yawDeg = rawYaw === undefined ? 0 : rawYaw;
    if (typeof yawDeg !== 'number' || !Number.isFinite(yawDeg) || yawDeg < -360 || yawDeg > 360) {
      return { ok: false, error: 'build yawDeg must be finite within [-360, 360]' };
    }
    payload = {
      pos,
      partKind: partKind as BuildPartKind,
      material: material as BuildMaterial,
      yawDeg: normZero(Math.round(yawDeg * 10) / 10),
    };
    posForProtection = pos;
  } else {
    // build remove -> canonical empty payload (zero free text).
    payload = {};
  }

  let chunk: SharedEditChunkCoord;
  let rs: number;
  let ru: number;
  if (posForProtection && typeof circumferenceM === 'number' && circumferenceM > 0) {
    const derived = chunkAndRegionForPos(posForProtection, circumferenceM);
    if (
      parseCoordInt(derived.chunk.chunkX) === null ||
      parseCoordInt(derived.chunk.chunkY) === null ||
      parseCoordInt(derived.chunk.chunkZ) === null ||
      parseCoordInt(derived.rs) === null ||
      parseCoordInt(derived.ru) === null
    ) {
      return { ok: false, error: 'pos resolves outside valid chunk or region integer bounds' };
    }
    chunk = derived.chunk;
    rs = derived.rs;
    ru = derived.ru;
  } else {
    const chunkX = parseCoordInt(own(raw, 'chunkX'));
    const chunkY = parseCoordInt(own(raw, 'chunkY'));
    const chunkZ = parseCoordInt(own(raw, 'chunkZ'));
    const parsedRs = parseCoordInt(own(raw, 'rs'));
    const parsedRu = parseCoordInt(own(raw, 'ru'));
    if (
      chunkX === null ||
      chunkY === null ||
      chunkZ === null ||
      parsedRs === null ||
      parsedRu === null
    ) {
      return { ok: false, error: 'chunkX, chunkY, chunkZ, rs, ru must be valid safe integers' };
    }
    chunk = { chunkX, chunkY, chunkZ };
    rs = parsedRs;
    ru = parsedRu;
  }

  return {
    ok: true,
    value: {
      chunk,
      rs,
      ru,
      kind,
      action: action as SharedEditAction,
      entityId,
      clientOpId,
      authorId,
      authorKind,
      simTimeS,
      payload,
      posForProtection,
    },
  };
}

// Headless MCP -> `RegionShardDO` 3D Presence Bridge (`docs/design/37-mcp-webmcp-and-shared-worlds.md`).
// Validates headless external AI agent poses (`agent:<provider>:<slug>`, `form: 'explorer'|'flycycle'|'ship'`),
// converts canonical `RingPos` coordinates into seam-free Level-5 `(rs, ru, sRegionM, uRegionM, h)`,
// and provides a typed RPC helper for posting into `RegionShardDO` (`POST /internal/agent-pose`).
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import type { Check } from '../lib/validate.ts';
import {
  POSE_EMOTES,
  POSE_MODES,
  type PoseEmote,
  type PoseMode,
  PRESENCE_REGION_EDGE_M,
  validateTrustedAgentAuthor,
} from './types.ts';

/** Idle TTL (15 seconds) before a silent headless MCP agent is swept with `peer_left`. */
export const HEADLESS_AGENT_TTL_MS = 15_000;

/** Strict 10 Hz per-agent rate limit (`100 ms` minimum interval between pushes). */
export const HEADLESS_AGENT_MAX_HZ = 10;
export const HEADLESS_AGENT_MIN_INTERVAL_MS = 1_000 / HEADLESS_AGENT_MAX_HZ;

/** Max JSON request size accepted by `POST /internal/agent-pose` & `/internal/agent-leave`. */
export const HEADLESS_AGENT_MAX_BODY_BYTES = 4_096;

/** Internal DO paths exposed by `RegionShardDO` for headless MCP presence bridging. */
export const INTERNAL_AGENT_POSE_PATH = '/internal/agent-pose';
export const INTERNAL_AGENT_LEAVE_PATH = '/internal/agent-leave';

export const HEADLESS_AGENT_FORMS = ['explorer', 'flycycle', 'ship'] as const;
export type HeadlessAgentForm = (typeof HEADLESS_AGENT_FORMS)[number];

const FORM_SET = new Set<string>(HEADLESS_AGENT_FORMS);
const MODE_SET = new Set<string>(POSE_MODES);
const EMOTE_SET = new Set<string>(POSE_EMOTES);

const DEFAULT_CIRCUMFERENCE_M = 262_144;

export interface HeadlessAgentPoseInput {
  readonly authorId: string;
  readonly form: HeadlessAgentForm;
  readonly pos: Readonly<RingPos>;
  readonly yawRad: number;
  readonly pitchRad: number;
  readonly velS?: number;
  readonly velU?: number;
  readonly velH?: number;
  readonly mode?: PoseMode;
  readonly emote?: PoseEmote;
  readonly simTick?: number;
  readonly circumferenceM?: number;
}

export interface ValidatedHeadlessAgentPose {
  readonly authorId: string;
  readonly form: HeadlessAgentForm;
  readonly mode: PoseMode;
  readonly emote: PoseEmote;
  readonly simTick: number | null;
  readonly rs: number;
  readonly ru: number;
  readonly sRegionM: number;
  readonly uRegionM: number;
  readonly h: number;
  readonly yawRad: number;
  readonly pitchRad: number;
  readonly velS: number;
  readonly velU: number;
  readonly velH: number;
}

export type PushAgentPoseResult =
  | {
      readonly ok: true;
      readonly entityId: number;
      readonly authorId: string;
      readonly form: HeadlessAgentForm;
      readonly mode: PoseMode;
      readonly rs: number;
      readonly ru: number;
      readonly broadcastedTo: number;
      readonly clamped: boolean;
      readonly expiresAtMs: number;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 429 | 503;
      readonly code: 'invalid_input' | 'rate_limited' | 'shard_full';
      readonly error: string;
      readonly retryAfterMs?: number;
    };

export interface RegionShardFetchStub {
  fetch(request: Request): Promise<Response>;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function wrapYawRad(rad: number): number {
  const twoPi = Math.PI * 2;
  let w = floorMod(rad + Math.PI, twoPi) - Math.PI;
  if (Object.is(w, -0)) w = 0;
  return w;
}

function clampPitchRad(rad: number): number {
  const halfPi = Math.PI * 0.5;
  const clamped = Math.max(-halfPi, Math.min(halfPi, rad));
  return Object.is(clamped, -0) ? 0 : clamped;
}

/** Maps a headless agent visual `form` to its canonical 44-byte `PoseMode`. */
export function poseModeForAgentForm(form: HeadlessAgentForm, override?: PoseMode): PoseMode {
  if (override && MODE_SET.has(override)) return override;
  switch (form) {
    case 'flycycle':
      return 'flycycle';
    case 'ship':
      return 'ship';
    default:
      return 'walk';
  }
}

/** Converts canonical `RingPos` into wrap-safe Level-5 (`2,048 m`) shard & region coordinates. */
export function ringPosToShardRegion(
  pos: Readonly<RingPos>,
  circumferenceM = DEFAULT_CIRCUMFERENCE_M,
): { rs: number; ru: number; sRegionM: number; uRegionM: number } {
  const safeC =
    Number.isFinite(circumferenceM) && circumferenceM > 0
      ? circumferenceM
      : DEFAULT_CIRCUMFERENCE_M;
  const tilesPerRing = safeC / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : 0;
  const absS = floorMod(wrappedTs0 * TILE_BASE_M + pos.s, safeC);
  const regionsAround = Math.max(1, Math.round(safeC / PRESENCE_REGION_EDGE_M));
  const rs = floorMod(Math.floor(absS / PRESENCE_REGION_EDGE_M), regionsAround);
  const ru = Math.floor(pos.u / PRESENCE_REGION_EDGE_M);
  const sRegionM = floorMod(absS, PRESENCE_REGION_EDGE_M);
  const uRegionM = floorMod(pos.u, PRESENCE_REGION_EDGE_M);
  return {
    rs: Object.is(rs, -0) ? 0 : rs,
    ru: Object.is(ru, -0) ? 0 : ru,
    sRegionM: Object.is(sRegionM, -0) ? 0 : sRegionM,
    uRegionM: Object.is(uRegionM, -0) ? 0 : uRegionM,
  };
}

const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;
const FLOAT32_MAX = 3.4e38;

function isSignedInt32(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= INT32_MIN && v <= INT32_MAX;
}

function isFiniteF32(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= FLOAT32_MAX;
}

/**
 * Validates and canonicalizes an incoming headless MCP agent pose payload.
 * Enforces mandatory `agent:<provider>:<slug>` identity anti-spoofing and finite kinematics.
 */
export function validateHeadlessAgentPoseInput(raw: unknown): Check<ValidatedHeadlessAgentPose> {
  if (!isObj(raw)) return { ok: false, error: 'agent pose must be a JSON object' };

  // Explicitly reject actorKind spoofing if caller attempts to pass 'human'.
  const rawActorKind = own(raw, 'actorKind');
  if (rawActorKind !== undefined && rawActorKind !== 'agent') {
    return { ok: false, error: 'headless agent pose requires actorKind "agent"' };
  }
  const author = validateTrustedAgentAuthor(own(raw, 'authorId'));
  if (!author) {
    return {
      ok: false,
      error: 'authorId must match agent:<provider>:<slug> or agent:p_<32 hex>:<slot>',
    };
  }

  const form = own(raw, 'form');
  if (typeof form !== 'string' || !FORM_SET.has(form)) {
    return { ok: false, error: 'form must be "explorer", "flycycle", or "ship"' };
  }

  let modeOverride: PoseMode | undefined;
  const rawMode = own(raw, 'mode');
  if (rawMode !== undefined) {
    if (typeof rawMode !== 'string' || !MODE_SET.has(rawMode)) {
      return { ok: false, error: 'invalid pose mode' };
    }
    modeOverride = rawMode as PoseMode;
  }

  let emote: PoseEmote = 'none';
  const rawEmote = own(raw, 'emote');
  if (rawEmote !== undefined) {
    if (typeof rawEmote !== 'string' || !EMOTE_SET.has(rawEmote)) {
      return { ok: false, error: 'invalid pose emote' };
    }
    emote = rawEmote as PoseEmote;
  }

  let simTick: number | null = null;
  const rawSimTick = own(raw, 'simTick');
  if (rawSimTick !== undefined) {
    if (
      typeof rawSimTick !== 'number' ||
      !Number.isSafeInteger(rawSimTick) ||
      rawSimTick < 0 ||
      rawSimTick > 0xffffffff
    ) {
      return { ok: false, error: 'simTick must be an unsigned 32-bit integer' };
    }
    simTick = rawSimTick;
  }

  const rawPos = own(raw, 'pos');
  if (!isObj(rawPos)) return { ok: false, error: 'pos must be an object' };
  const ts0 = own(rawPos, 'ts0');
  const s = own(rawPos, 's');
  const u = own(rawPos, 'u');
  const h = own(rawPos, 'h');
  if (
    typeof ts0 !== 'number' ||
    !isSignedInt32(ts0) ||
    !isFiniteF32(s) ||
    !isFiniteF32(u) ||
    !isFiniteF32(h)
  ) {
    return {
      ok: false,
      error: 'pos must contain signed int32 ts0 and finite float32-range s, u, h',
    };
  }
  if (h < -20_000 || h > 500_000) {
    return { ok: false, error: 'pos.h out of valid range [-20000, 500000]' };
  }

  const yawRad = own(raw, 'yawRad');
  const pitchRad = own(raw, 'pitchRad');
  if (typeof yawRad !== 'number' || !Number.isFinite(yawRad)) {
    return { ok: false, error: 'yawRad must be a finite number' };
  }
  if (typeof pitchRad !== 'number' || !Number.isFinite(pitchRad)) {
    return { ok: false, error: 'pitchRad must be a finite number' };
  }

  const rawVelS = own(raw, 'velS');
  const rawVelU = own(raw, 'velU');
  const rawVelH = own(raw, 'velH');
  const velS = rawVelS === undefined ? 0 : rawVelS;
  const velU = rawVelU === undefined ? 0 : rawVelU;
  const velH = rawVelH === undefined ? 0 : rawVelH;
  if (
    typeof velS !== 'number' ||
    !Number.isFinite(velS) ||
    typeof velU !== 'number' ||
    !Number.isFinite(velU) ||
    typeof velH !== 'number' ||
    !Number.isFinite(velH)
  ) {
    return { ok: false, error: 'velS, velU, velH must be finite numbers' };
  }

  let circumferenceM = DEFAULT_CIRCUMFERENCE_M;
  const rawCircumference = own(raw, 'circumferenceM');
  if (rawCircumference !== undefined) {
    if (
      typeof rawCircumference !== 'number' ||
      !Number.isFinite(rawCircumference) ||
      rawCircumference < 1 ||
      rawCircumference > FLOAT32_MAX ||
      Math.round(rawCircumference / PRESENCE_REGION_EDGE_M) > INT32_MAX
    ) {
      return {
        ok: false,
        error: 'circumferenceM must be a finite number in [1, 2048 * INT32_MAX]',
      };
    }
    circumferenceM = rawCircumference;
  }

  const region = ringPosToShardRegion({ ts0, s, u, h }, circumferenceM);
  if (
    !isSignedInt32(region.rs) ||
    !isSignedInt32(region.ru) ||
    !isFiniteF32(region.sRegionM) ||
    !isFiniteF32(region.uRegionM)
  ) {
    return {
      ok: false,
      error: 'pos resolves outside valid signed 32-bit region index or float32 coordinate bounds',
    };
  }
  return {
    ok: true,
    value: {
      authorId: author.authorId,
      form: form as HeadlessAgentForm,
      mode: poseModeForAgentForm(form as HeadlessAgentForm, modeOverride),
      emote,
      simTick,
      rs: region.rs,
      ru: region.ru,
      sRegionM: region.sRegionM,
      uRegionM: region.uRegionM,
      h: Object.is(h, -0) ? 0 : h,
      yawRad: wrapYawRad(yawRad),
      pitchRad: clampPitchRad(pitchRad),
      velS: Object.is(velS, -0) ? 0 : velS,
      velU: Object.is(velU, -0) ? 0 : velU,
      velH: Object.is(velH, -0) ? 0 : velH,
    },
  };
}

/**
 * Typed RPC helper for headless MCP servers to publish a validated agent pose to a
 * `RegionShardDO` stub over `POST /internal/agent-pose`.
 */
export async function pushAgentPoseToShard(
  shard: RegionShardFetchStub,
  input: HeadlessAgentPoseInput,
): Promise<PushAgentPoseResult> {
  const res = await shard.fetch(
    new Request(`https://region-shard.internal${INTERNAL_AGENT_POSE_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
  );
  return (await res.json()) as PushAgentPoseResult;
}

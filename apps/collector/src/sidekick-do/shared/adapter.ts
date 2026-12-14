// Adapter binding verified #4859 owner, active server lease, seam-safe Level-5 shard coords,
// and canonical 3-segment agent:<ownerId>:<slot> authorship for SidekickDO -> RegionShardDO ops.
import { normalisePos, type RingPos } from '@arcward/core';
import type { VolumeBrushOp } from '@arcward/worldgen';
import { ringPosToShardRegion } from '../../presence-do/agent-bridge.ts';
import { validateTrustedAgentAuthor } from '../../presence-do/types.ts';
import { parseRingKey } from '../../routes/world-validate.ts';
import {
  chunkAndRegionForPos,
  type DigEditAction,
  SHARED_EDIT_MAX_DIG_RADIUS_M,
  SHARED_EDIT_MIN_DIG_RADIUS_M,
} from '../../shared-edits/validate.ts';
import {
  resolveSidekickIdentity,
  type SidekickRecordedOp,
  validateSidekickOwnerId,
} from '../types.ts';
import type {
  SidekickSharedBrushMeta,
  SidekickSharedEditEnvelope,
  SidekickSharedEditRejectionCode,
  SidekickSharedLeaseContext,
} from './types.ts';

const DEFAULT_CIRCUMFERENCE_M = 262_144;
const ID_SAFE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const SANITIZE_SEGMENT_RE = /[^a-zA-Z0-9._:-]/g;

type AuthorityResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly ringKey: string;
        readonly circumferenceM: number;
        readonly ownerId: string;
        readonly slot: string;
        readonly authorId: string;
        readonly leaseVersion: number;
      };
    }
  | {
      readonly ok: false;
      readonly status: 400 | 403 | 409;
      readonly code: SidekickSharedEditRejectionCode;
      readonly error: string;
    };

function fnv1aHex(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function clampFinite(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function isFiniteRingPos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object') return false;
  const p = pos as RingPos;
  return (
    Number.isSafeInteger(p.ts0) &&
    Number.isFinite(p.s) &&
    Number.isFinite(p.u) &&
    Number.isFinite(p.h)
  );
}

/**
 * Derives canonical 3-segment server-delegated agent author ID (`agent:<ownerId>:<slot>`)
 * accepted by both `RegionShardDO` presence anti-spoofing and Phase-3 `shared-edits` D1 stores.
 */
export function deriveSidekickAgentAuthorId(
  ownerId: string,
  sidekickSlot: string | number,
): string | null {
  const identity = resolveSidekickIdentity(ownerId, sidekickSlot);
  if (!identity) return null;
  const candidate = `agent:${identity.ownerId}:${identity.slot}`;
  const valid = validateTrustedAgentAuthor(candidate);
  return valid ? valid.authorId : null;
}

/**
 * Validates that a sidekick handoff lease is strictly eligible for `/w/` shared-world writes:
 * rejects private `/r/` worlds, owner mismatches, and non-server or stale leases.
 */
export function validateSharedLeaseAuthority(ctx: SidekickSharedLeaseContext): AuthorityResult {
  if (!ctx || typeof ctx !== 'object') {
    return { ok: false, status: 400, code: 'invalid_input', error: 'lease context required' };
  }
  if (ctx.worldScope !== 'shared') {
    return {
      ok: false,
      status: 403,
      code: 'private_world_forbidden',
      error: 'private /r/ worlds must never enter shared-edit bridge',
    };
  }
  const ringKey = parseRingKey(ctx.ringKey);
  if (!ringKey) {
    return { ok: false, status: 400, code: 'invalid_input', error: 'invalid ringKey' };
  }

  const ownerId = validateSidekickOwnerId(ctx.ownerId);
  const expectedOwnerId = validateSidekickOwnerId(ctx.expectedOwnerId);
  const leaseOwnerId = validateSidekickOwnerId(ctx.lease?.ownerId);
  if (
    !ownerId ||
    !expectedOwnerId ||
    !leaseOwnerId ||
    ownerId !== expectedOwnerId ||
    ownerId !== leaseOwnerId
  ) {
    return {
      ok: false,
      status: 403,
      code: 'forbidden_owner',
      error: 'sidekick shared edit owner mismatch',
    };
  }

  if (
    !Number.isSafeInteger(ctx.expectedLeaseVersion) ||
    ctx.expectedLeaseVersion < 1 ||
    ctx.lease.holder !== 'server' ||
    ctx.lease.version !== ctx.expectedLeaseVersion
  ) {
    return {
      ok: false,
      status: 409,
      code: 'stale_lease',
      error: 'stale or non-server sidekick lease cannot write shared edits',
    };
  }

  const identity = resolveSidekickIdentity(ownerId, ctx.sidekick);
  const authorId = deriveSidekickAgentAuthorId(ownerId, ctx.sidekick);
  if (!identity || !authorId) {
    return {
      ok: false,
      status: 403,
      code: 'forbidden_owner',
      error: 'invalid delegated sidekick agent identity',
    };
  }

  const circumferenceM =
    typeof ctx.circumferenceM === 'number' &&
    Number.isFinite(ctx.circumferenceM) &&
    ctx.circumferenceM > 0
      ? ctx.circumferenceM
      : DEFAULT_CIRCUMFERENCE_M;

  return {
    ok: true,
    value: {
      ringKey,
      circumferenceM,
      ownerId,
      slot: identity.slot,
      authorId,
      leaseVersion: ctx.lease.version,
    },
  };
}

/** Builds a bounded deterministic `clientOpId` (`<= 64` chars) stable across idempotent retries. */
export function buildSidekickSharedEditClientOpId(
  taskId: string,
  commandId: string,
  seq: number,
): string {
  const cleanTask = taskId.replace(SANITIZE_SEGMENT_RE, '-').slice(0, 18) || 'task';
  const cleanCmd = commandId.replace(SANITIZE_SEGMENT_RE, '-').slice(0, 16) || 'cmd';
  const direct = `sk-${cleanTask}-${cleanCmd}-${seq}`;
  if (direct.length <= 64 && ID_SAFE_RE.test(direct)) return direct;
  return `sk-${fnv1aHex(`${taskId}:${commandId}`)}-${seq}`.slice(0, 64);
}

function mapBrushToSharedAction(op: VolumeBrushOp): {
  readonly action: DigEditAction;
  readonly targetHM?: number;
} {
  switch (op.kind) {
    case 'dig':
      return { action: 'carve' };
    case 'fill':
      return { action: 'fill' };
    case 'flatten':
      return { action: 'flatten', targetHM: op.targetHM };
    case 'smooth':
      return { action: 'flatten', targetHM: op.centre.h };
  }
}

/**
 * Adapts one deterministic `SidekickRecordedOp` into an authorized `SidekickSharedEditEnvelope`
 * with wrap-safe Level-5 `(rs, ru)` and 32 m chunk coordinates plus preserved `targetHM` metadata.
 */
export function adaptRecordedOpToSharedEdit(
  ctx: SidekickSharedLeaseContext,
  rec: SidekickRecordedOp,
):
  | { readonly ok: true; readonly value: SidekickSharedEditEnvelope }
  | {
      readonly ok: false;
      readonly status: 400 | 403 | 409;
      readonly code: SidekickSharedEditRejectionCode;
      readonly error: string;
    } {
  const auth = validateSharedLeaseAuthority(ctx);
  if (!auth.ok) return auth;

  if (!rec || typeof rec !== 'object' || rec.authorKind !== 'agent') {
    return { ok: false, status: 403, code: 'forbidden_owner', error: 'op must be agent-authored' };
  }
  if (!Number.isSafeInteger(rec.seq) || rec.seq < 1) {
    return { ok: false, status: 400, code: 'invalid_input', error: 'op seq must be >= 1' };
  }
  const taskId = typeof rec.taskId === 'string' ? rec.taskId.trim() : '';
  const commandId = typeof rec.commandId === 'string' ? rec.commandId.trim() : '';
  if (!taskId || !commandId) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_input',
      error: 'taskId and commandId are required for sidekick shared ops',
    };
  }
  if (!rec.op || !isFiniteRingPos(rec.op.centre)) {
    return { ok: false, status: 400, code: 'invalid_input', error: 'invalid brush centre pos' };
  }

  const normCentre = normalisePos(rec.op.centre, auth.value.circumferenceM);
  const shard = ringPosToShardRegion(normCentre, auth.value.circumferenceM);
  const { chunk } = chunkAndRegionForPos(normCentre, auth.value.circumferenceM);
  const mapped = mapBrushToSharedAction(rec.op);
  const radiusM =
    Math.round(
      clampFinite(rec.op.radiusM, SHARED_EDIT_MIN_DIG_RADIUS_M, SHARED_EDIT_MAX_DIG_RADIUS_M, 1.5) *
        1_000,
    ) / 1_000;
  const strength = Math.round(clampFinite(rec.op.strength, 0.05, 1.0, 0.75) * 1_000) / 1_000;
  const simTimeS =
    typeof ctx.simTimeS === 'number' && Number.isFinite(ctx.simTimeS) && ctx.simTimeS >= 0
      ? ctx.simTimeS
      : Math.max(0, rec.tick * 0.5);

  const entityId = `sidekick-${auth.value.slot}-${rec.seq}`;
  const clientOpId = buildSidekickSharedEditClientOpId(taskId, commandId, rec.seq);
  const sidekickMeta: SidekickSharedBrushMeta = {
    originalBrushKind: rec.op.kind,
    ...(mapped.targetHM !== undefined && Number.isFinite(mapped.targetHM)
      ? { targetHM: mapped.targetHM }
      : {}),
    taskId,
    commandId,
    opSeq: rec.seq,
  };

  return {
    ok: true,
    value: {
      worldScope: 'shared',
      ringKey: auth.value.ringKey,
      circumferenceM: auth.value.circumferenceM,
      ownerId: auth.value.ownerId,
      leaseVersion: auth.value.leaseVersion,
      kind: 'dig',
      action: mapped.action,
      entityId: ID_SAFE_RE.test(entityId) ? entityId : `sk-${rec.seq}`,
      clientOpId,
      authorId: auth.value.authorId,
      authorKind: 'agent',
      simTimeS,
      rs: shard.rs,
      ru: shard.ru,
      chunkX: chunk.chunkX,
      chunkY: chunk.chunkY,
      chunkZ: chunk.chunkZ,
      payload: {
        pos: normCentre,
        radiusM,
        strength,
      },
      sidekickMeta,
    },
  };
}

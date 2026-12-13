// RegionShardDO shared-edit boundary, rate-limiting (4 burst + 0.1/s & 128/hr agent),
// hideAgents-aware broadcast, stop-on-refusal SidekickDO submission, and admin rollback (#4880).
import { readLimited, TooLarge } from '../../lib/body.ts';
import { RateLimiter } from '../../lib/rate-limit.ts';
import {
  type HeadlessAgentPoseInput,
  pushAgentPoseToShard,
  type RegionShardFetchStub,
} from '../../presence-do/agent-bridge.ts';
import {
  isValidAttachment,
  noStoreJson,
  noStoreMethodNotAllowed,
  safeSend,
} from '../../presence-do/shard-helpers.ts';
import {
  type DoStateLike,
  regionShardDoId,
  validateTrustedAgentAuthor,
} from '../../presence-do/types.ts';
import { DEFAULT_SPAWN_PROTECTED_ZONE } from '../../routes/shared-edits.ts';
import { parseRingKey } from '../../routes/world-validate.ts';
import {
  compactChunkSnapshot,
  HourlyEditRateLimiter,
  rollbackSharedEditsByAuthor,
  submitSharedEditOp,
} from '../../shared-edits/store.ts';
import {
  checkProtectedZones,
  checkSharedEditOpInput,
  type ProtectedZoneAnchor,
  SHARED_EDIT_MAX_OP_BYTES,
} from '../../shared-edits/validate.ts';
import type { SidekickRecordedOp } from '../types.ts';
import { adaptRecordedOpToSharedEdit, validateSharedLeaseAuthority } from './adapter.ts';
import {
  INTERNAL_AGENT_EDIT_PATH,
  SHARED_EDIT_BURST_LIMIT,
  SHARED_EDIT_HOURLY_AGENT_LIMIT,
  SHARED_EDIT_REFILL_PER_S,
  type SidekickSharedBrushMeta,
  type SidekickSharedEditBroadcastEvent,
  type SidekickSharedEditDispatchResult,
  type SidekickSharedJobStepResult,
  type SidekickSharedLeaseContext,
} from './types.ts';

export interface SidekickSharedEndpointOptions {
  readonly db: D1Database;
  readonly state?: Pick<DoStateLike, 'getWebSockets'>;
  readonly protectedZones?: readonly ProtectedZoneAnchor[];
  readonly burstLimiter?: RateLimiter;
  readonly hourlyLimiter?: HourlyEditRateLimiter;
  readonly identityBinding?: RateLimit;
  readonly compactionThreshold?: number;
  readonly now?: () => number;
}

const own = (obj: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(obj, key) ? obj[key] : undefined;

function broadcastAcceptedEdit(
  state: Pick<DoStateLike, 'getWebSockets'> | undefined,
  event: SidekickSharedEditBroadcastEvent,
): number {
  if (!state) return 0;
  const serialized = JSON.stringify(event);
  let sent = 0;
  for (const ws of state.getWebSockets()) {
    let hideAgents = false;
    try {
      const att = ws.deserializeAttachment();
      if (isValidAttachment(att) && att.hideAgents) hideAgents = true;
    } catch {
      continue;
    }
    // Human sovereignty: hideAgents viewers receive zero agent edit broadcasts.
    if (hideAgents) continue;
    if (safeSend(ws, serialized)) sent += 1;
  }
  return sent;
}

function parseMeta(raw: unknown): SidekickSharedBrushMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const m = raw as Record<string, unknown>;
  const orig = own(m, 'originalBrushKind');
  if (orig !== 'dig' && orig !== 'fill' && orig !== 'flatten' && orig !== 'smooth') {
    return undefined;
  }
  const taskId = own(m, 'taskId');
  const commandId = own(m, 'commandId');
  const opSeq = own(m, 'opSeq');
  const targetHM = own(m, 'targetHM');
  if (typeof taskId !== 'string' || typeof commandId !== 'string' || !Number.isSafeInteger(opSeq)) {
    return undefined;
  }
  return {
    originalBrushKind: orig,
    taskId,
    commandId,
    opSeq: opSeq as number,
    ...(typeof targetHM === 'number' && Number.isFinite(targetHM) ? { targetHM } : {}),
  };
}

/**
 * Creates the authorized shard-boundary handler that validates `/w/` scope, enforces
 * Design 37 §4 agent rate limits (`4 burst + 0.1/s` and `128 ops/hr`), checks `35 m`
 * protected zones, persists idempotently via `submitSharedEditOp`, compacts >256 chunks,
 * and broadcasts newly accepted sequences once to non-`hideAgents` shard viewers.
 */
export function createSidekickSharedShardEndpoint(opts: SidekickSharedEndpointOptions) {
  const burstLimiter =
    opts.burstLimiter ?? new RateLimiter(SHARED_EDIT_BURST_LIMIT, SHARED_EDIT_REFILL_PER_S);
  const hourlyLimiter =
    opts.hourlyLimiter ?? new HourlyEditRateLimiter(256, SHARED_EDIT_HOURLY_AGENT_LIMIT);
  const protectedZones = opts.protectedZones ?? [DEFAULT_SPAWN_PROTECTED_ZONE];
  const readNow = opts.now ?? (() => Date.now());

  async function applyAuthorizedEdit(raw: unknown): Promise<SidekickSharedEditDispatchResult> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, status: 400, code: 'invalid_input', error: 'body must be an object' };
    }
    const obj = raw as Record<string, unknown>;
    const scope = own(obj, 'worldScope');
    if (scope !== 'shared') {
      return {
        ok: false,
        status: 403,
        code: 'private_world_forbidden',
        error: 'shared edit endpoint rejects non-shared worldScope',
      };
    }
    const leaseVersion = own(obj, 'leaseVersion');
    if (
      typeof leaseVersion !== 'number' ||
      !Number.isSafeInteger(leaseVersion) ||
      leaseVersion < 1
    ) {
      return {
        ok: false,
        status: 409,
        code: 'stale_lease',
        error: 'valid server leaseVersion >= 1 required',
      };
    }

    const ringKey = parseRingKey(own(obj, 'ringKey'));
    if (!ringKey) {
      return { ok: false, status: 400, code: 'invalid_input', error: 'invalid ringKey' };
    }

    const trustedAuthor = validateTrustedAgentAuthor(own(obj, 'authorId'));
    if (!trustedAuthor || own(obj, 'authorKind') !== 'agent') {
      return {
        ok: false,
        status: 403,
        code: 'forbidden_owner',
        error: 'trusted delegated agent authorId required',
      };
    }

    const rawC = own(obj, 'circumferenceM');
    const circumferenceM =
      typeof rawC === 'number' && Number.isFinite(rawC) && rawC > 0 ? rawC : 262_144;

    const checkedInput = checkSharedEditOpInput(obj, circumferenceM);
    if (!checkedInput.ok) {
      return { ok: false, status: 400, code: 'invalid_input', error: checkedInput.error };
    }
    const opInput = checkedInput.value;

    // 1. Check 35 m protected zones before consuming burst or hourly quota.
    if (opInput.posForProtection && protectedZones.length > 0) {
      const violated = checkProtectedZones(
        opInput.posForProtection,
        circumferenceM,
        protectedZones,
      );
      if (violated) {
        return {
          ok: false,
          status: 403,
          code: 'protected_zone',
          error: `edit blocked inside 35 m protected ${violated.kind} zone (${violated.id})`,
        };
      }
    }

    // 2. Peek D1 idempotency before taking a burst rate token so retries never hit spurious 429s.
    const existingRow = await opts.db
      .prepare('SELECT seq FROM shared_edit_ops WHERE ring_key = ?1 AND client_op_id = ?2')
      .bind(ringKey, opInput.clientOpId)
      .first<{ seq: number }>();

    const nowMs = readNow();
    if (!existingRow && !burstLimiter.take(opInput.authorId, nowMs)) {
      return {
        ok: false,
        status: 429,
        code: 'rate_limited',
        error: 'agent shared-edit burst rate exceeded (4 burst + 0.1/s)',
        retryAfterMs: Math.ceil(1_000 / SHARED_EDIT_REFILL_PER_S),
      };
    }

    const res = await submitSharedEditOp(opts.db, ringKey, obj, {
      circumferenceM,
      protectedZones,
      limiter: hourlyLimiter,
      ...(opts.identityBinding ? { identityBinding: opts.identityBinding } : {}),
      ...(opts.compactionThreshold !== undefined
        ? { compactionThreshold: opts.compactionThreshold }
        : {}),
      now: () => nowMs,
    });

    if (!res.ok) {
      return { ok: false, status: res.status, code: res.code, error: res.error };
    }

    if (res.needsCompaction && !res.duplicate) {
      await compactChunkSnapshot(opts.db, ringKey, res.op.chunk, { now: () => nowMs });
    }

    const sidekickMeta = parseMeta(own(obj, 'sidekickMeta'));
    const broadcastedTo = res.duplicate
      ? 0
      : broadcastAcceptedEdit(opts.state, {
          type: 'shared_edit_accepted',
          ringKey,
          seq: res.seq,
          op: res.op,
          ...(sidekickMeta ? { sidekickMeta } : {}),
        });

    return {
      ok: true,
      status: res.duplicate ? 200 : 201,
      duplicate: res.duplicate,
      seq: res.seq,
      chunk: res.op.chunk,
      rs: res.op.rs,
      ru: res.op.ru,
      chunkOpCount: res.chunkOpCount,
      needsCompaction: res.needsCompaction,
      broadcastedTo,
      op: res.op,
    };
  }

  async function handleFetch(request: Request): Promise<Response> {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid url' }, 400);
    }
    if (url.pathname !== INTERNAL_AGENT_EDIT_PATH) {
      return noStoreJson({ ok: false, code: 'invalid_input', error: 'not found' }, 404);
    }
    if (request.method !== 'POST') return noStoreMethodNotAllowed('POST');

    const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
    if (ct !== 'application/json') {
      return noStoreJson(
        { ok: false, code: 'invalid_input', error: 'unsupported content type' },
        415,
      );
    }
    let bodyText: string;
    try {
      bodyText = await readLimited(request, SHARED_EDIT_MAX_OP_BYTES);
    } catch (err) {
      const tooBig = err instanceof TooLarge;
      return noStoreJson(
        { ok: false, code: 'invalid_input', error: tooBig ? 'body too large' : 'invalid body' },
        tooBig ? 413 : 400,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return noStoreJson({ ok: false, code: 'invalid_input', error: 'body is not JSON' }, 400);
    }
    const result = await applyAuthorizedEdit(parsed);
    return noStoreJson(result, result.status);
  }

  return { applyAuthorizedEdit, handleFetch };
}

export interface SubmitSidekickSharedJobOptions {
  readonly ctx: SidekickSharedLeaseContext;
  readonly ops: readonly SidekickRecordedOp[];
  readonly resolveShard: (
    shardId: string,
    coords: { readonly rs: number; readonly ru: number },
  ) => RegionShardFetchStub;
  readonly publishPresencePose?: HeadlessAgentPoseInput;
  readonly maxRetries?: number;
}

/**
 * Dispatches server-side `SidekickDO` ops across Level-5 `RegionShardDO` boundaries
 * via `POST /internal/agent-edit`, stopping the job cleanly on the first authoritative refusal.
 */
export async function submitSidekickSharedJobOps(
  opts: SubmitSidekickSharedJobOptions,
): Promise<SidekickSharedJobStepResult> {
  const auth = validateSharedLeaseAuthority(opts.ctx);
  if (!auth.ok) {
    return {
      ok: false,
      submittedOps: [],
      acceptedSeqs: [],
      duplicateSeqs: [],
      stopped: true,
      stopReason: 'revoked',
      reason: `${auth.code}: ${auth.error}`,
      lastResult: null,
    };
  }

  const retries = Math.max(0, Math.min(4, Math.floor(opts.maxRetries ?? 2)));
  const submittedOps: SidekickRecordedOp[] = [];
  const acceptedSeqs: number[] = [];
  const duplicateSeqs: number[] = [];
  let lastResult: SidekickSharedEditDispatchResult | null = null;

  if (opts.publishPresencePose) {
    const poseStub = opts.resolveShard(
      regionShardDoId(auth.value.ringKey, 0, 0, auth.value.circumferenceM),
      { rs: 0, ru: 0 },
    );
    await pushAgentPoseToShard(poseStub, {
      ...opts.publishPresencePose,
      authorId: auth.value.authorId,
      circumferenceM: auth.value.circumferenceM,
    }).catch(() => undefined);
  }

  for (const rec of opts.ops) {
    const adapted = adaptRecordedOpToSharedEdit(opts.ctx, rec);
    if (!adapted.ok) {
      return {
        ok: false,
        submittedOps,
        acceptedSeqs,
        duplicateSeqs,
        stopped: true,
        stopReason:
          adapted.code === 'private_world_forbidden' ||
          adapted.code === 'stale_lease' ||
          adapted.code === 'forbidden_owner'
            ? 'revoked'
            : 'blocked',
        reason: `${adapted.code}: ${adapted.error}`,
        lastResult,
      };
    }

    const env = adapted.value;
    const shardId = regionShardDoId(env.ringKey, env.rs, env.ru, env.circumferenceM);
    const stub = opts.resolveShard(shardId, { rs: env.rs, ru: env.ru });
    let result: SidekickSharedEditDispatchResult | null = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await stub.fetch(
          new Request(`https://region-shard.internal${INTERNAL_AGENT_EDIT_PATH}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(env),
          }),
        );
        if (res.status >= 500 && attempt < retries) continue;
        result = (await res.json()) as SidekickSharedEditDispatchResult;
        break;
      } catch (err) {
        if (attempt >= retries) {
          result = {
            ok: false,
            status: 500,
            code: 'shard_error',
            error: err instanceof Error ? err.message : 'shard RPC failed',
          };
        }
      }
    }

    lastResult = result;
    if (!result?.ok) {
      const code = result?.code ?? 'shard_error';
      const errMsg = result?.error ?? 'shared edit refused';
      const stopReason =
        code === 'forbidden_owner' || code === 'stale_lease' || code === 'private_world_forbidden'
          ? 'revoked'
          : 'blocked';
      return {
        ok: false,
        submittedOps,
        acceptedSeqs,
        duplicateSeqs,
        stopped: true,
        stopReason,
        reason: `${code}: ${errMsg}`,
        lastResult,
      };
    }

    submittedOps.push(rec);
    if (result.duplicate) duplicateSeqs.push(result.seq);
    else acceptedSeqs.push(result.seq);
  }

  return {
    ok: true,
    submittedOps,
    acceptedSeqs,
    duplicateSeqs,
    stopped: false,
    stopReason: 'none',
    reason: null,
    lastResult,
  };
}

/** Moderator-only rollback wrapper: hides every shared edit authored by a sidekick agent. */
export async function rollbackSidekickAuthorEdits(
  db: D1Database,
  authorId: string,
  ringKey: string | undefined,
  opts: { readonly isAdmin: boolean },
): Promise<
  | { readonly ok: true; readonly hiddenCount: number; readonly invalidatedChunks: number }
  | { readonly ok: false; readonly status: 403; readonly code: 'forbidden'; readonly error: string }
> {
  if (opts.isAdmin !== true) {
    return {
      ok: false,
      status: 403,
      code: 'forbidden',
      error: 'shared edit author rollback is strictly moderator-only',
    };
  }
  const res = await rollbackSharedEditsByAuthor(db, authorId, ringKey);
  return { ok: true, hiddenCount: res.hiddenCount, invalidatedChunks: res.invalidatedChunks };
}

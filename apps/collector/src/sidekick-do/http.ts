// Shared HTTP JSON, method-guard, response formatters, and bounded body parsing for SidekickDO.
import type { SidekickEvent } from '@arcward/core';
import { readLimited, TooLarge } from '../lib/body.ts';
import {
  SIDEKICK_DO_MAX_SNAPSHOT_BYTES,
  type SIDEKICK_DO_VERSION,
  type SidekickDoMetricsSnapshot,
  type SidekickLease,
  type SidekickRecordedOp,
  type SidekickResolvedRefsMap,
  type SidekickStopReason,
  type SidekickWorldScope,
} from './types.ts';

export interface ActiveCursorState {
  readonly taskId: string;
  readonly stepIndex: number;
  readonly targetHM: number | null;
  readonly targetPos: {
    readonly ts0: number;
    readonly s: number;
    readonly u: number;
    readonly h: number;
  };
}

export interface PersistedSidekickDoRecord {
  readonly v: typeof SIDEKICK_DO_VERSION;
  readonly doId: string;
  readonly ownerId: string;
  readonly sidekickId: string;
  readonly lease: SidekickLease;
  readonly active: boolean;
  readonly worldScope: SidekickWorldScope;
  readonly startedAtMs: number;
  readonly lastActivityAtMs: number;
  readonly retentionExpiresAtMs: number | null;
  readonly stopReason: SidekickStopReason;
  readonly snapshotWire: Record<string, unknown> | null;
  readonly areaEditsBase64: string;
  readonly resolvedRefs: SidekickResolvedRefsMap;
  readonly tick: number;
  readonly nextSeq: number;
  readonly cursor: ActiveCursorState | null;
  readonly ops: readonly SidekickRecordedOp[];
  readonly events: readonly SidekickEvent[];
  readonly metrics: SidekickDoMetricsSnapshot;
}

export function noStoreJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export function methodNotAllowed(allow: string): Response {
  return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), {
    status: 405,
    headers: {
      Allow: allow,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function readJsonObjectBody(
  request: Request,
): Promise<
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly response: Response }
> {
  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') {
    return {
      ok: false,
      response: noStoreJson({ ok: false, error: 'unsupported_content_type' }, 415),
    };
  }
  let raw: string;
  try {
    raw = await readLimited(request, SIDEKICK_DO_MAX_SNAPSHOT_BYTES);
  } catch (err) {
    if (err instanceof TooLarge) {
      return { ok: false, response: noStoreJson({ ok: false, error: 'payload_too_large' }, 413) };
    }
    return { ok: false, response: noStoreJson({ ok: false, error: 'invalid_body' }, 400) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, response: noStoreJson({ ok: false, error: 'invalid_json' }, 400) };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      response: noStoreJson({ ok: false, error: 'expected_json_object' }, 400),
    };
  }
  return { ok: true, data: parsed as Record<string, unknown> };
}

export function formatStatusResponse(
  rec: PersistedSidekickDoRecord | null,
  ownerId: string,
): Response {
  if (!rec) return noStoreJson({ ok: true, empty: true, ownerId, active: false, metrics: null });
  const wire = rec.snapshotWire;
  const state =
    wire && typeof wire.state === 'object' ? (wire.state as Record<string, unknown>) : null;
  const queue = state && Array.isArray(state.queue) ? state.queue : [];
  return noStoreJson({
    ok: true,
    doId: rec.doId,
    lease: rec.lease,
    active: rec.active,
    worldScope: rec.worldScope,
    stopReason: rec.stopReason,
    pendingTasks: queue.length,
    completedOps: rec.ops.length,
    eventCount: rec.events.length,
    status: state?.status ?? 'idle',
    metrics: rec.metrics,
    retentionExpiresAtMs: rec.retentionExpiresAtMs,
  });
}

export function formatTakeBackResponse(
  updated: PersistedSidekickDoRecord,
  nextLease: SidekickLease,
  nextStop: SidekickStopReason,
): Response {
  const wire = updated.snapshotWire;
  const state = wire && typeof wire.state === 'object' ? wire.state : null;
  const specRaw =
    wire && typeof wire.spec === 'object' ? (wire.spec as Record<string, unknown>) : null;
  return noStoreJson({
    ok: true,
    doId: updated.doId,
    lease: nextLease,
    stopReason: nextStop,
    specSeed: typeof specRaw?.seed === 'string' ? specRaw.seed : null,
    state,
    ops: updated.ops,
    events: updated.events,
    finalAreaEditsBase64: updated.areaEditsBase64,
    metrics: updated.metrics,
  });
}

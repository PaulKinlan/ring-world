// Verified shared-edit author ownership helpers (#5571):
// - Validates server-acknowledged and same-origin viewer author IDs while strictly rejecting
//   cookie strings or HMAC signature fragments (`<id>.<sigHex>`).
// - Reconciles optimistic/pending overlay entries when transitioning from a local placeholder
//   author (`explorer-local`) to a server-verified identity without reassigning another
//   verified player's confirmed edits.
import type { SharedEditAuthorKind, SharedEditOverlayEntry } from './types.ts';

export const DEFAULT_LOCAL_AUTHOR_ID = 'explorer-local';

const AUTHOR_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const AGENT_AUTHOR_ID_RE =
  /^agent:(?:p_[0-9a-f]{32}|[a-z0-9][a-z0-9_-]{0,23}):[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;
const SIGNATURE_SUFFIX_RE = /\.[0-9a-f]{16,}$/i;

export interface PendingQueueItem {
  readonly ringKey: string;
  entry: SharedEditOverlayEntry;
  attempts: number;
  nextAttemptMs: number;
}

interface WriteAckMeta {
  readonly seq: number | null;
  readonly authorId: string | null;
  readonly authorKind: SharedEditAuthorKind | null;
}

interface SyncViewerAuthor {
  readonly present: boolean;
  readonly authorId: string | null;
}

export function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export function normalizeOrigin(raw: string | undefined): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim().replace(/\/+$/, '');
    if (!trimmed || trimmed === 'null') return '';
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
    } catch {
      // Reject non-http(s) origin strings.
    }
    return '';
  }
  return readRuntimePageOrigin();
}

function readRuntimePageOrigin(): string {
  try {
    const o = globalThis.location?.origin;
    if (typeof o === 'string' && o !== 'null') {
      const parsed = new URL(o);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
    }
  } catch {
    return '';
  }
  return '';
}

/**
 * True when `targetOrigin` is same-origin with the active browser/worker location
 * (or when running without a browser location, such as Node unit tests).
 */
export function isTrustedSameOrigin(targetOrigin: string, pageOrigin?: string): boolean {
  const activeOrigin = pageOrigin !== undefined ? pageOrigin : readRuntimePageOrigin();
  if (!activeOrigin || !targetOrigin) return true;
  return targetOrigin === activeOrigin;
}

/**
 * Validates a server-reported author ID (`p_<32hex>`, `agent:...`, or safe ID).
 * Explicitly rejects cookie strings (`=`, `;`, whitespace) and `<id>.<hexSignature>` tokens
 * so signed cookie secrets can never enter client state or overlay entries.
 */
function parseVerifiedAuthorId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[=;\s]/.test(trimmed)) return null;
  if (SIGNATURE_SUFFIX_RE.test(trimmed)) return null;
  if (!AUTHOR_ID_RE.test(trimmed)) return null;
  if (trimmed.toLowerCase().startsWith('agent:') && !AGENT_AUTHOR_ID_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Returns the author id that may go on the wire, or `undefined` for the local placeholder
 * (`explorer-local`) and any unverified string. The collector attributes shared writes to the
 * server-issued identity (#4859), so callers omit the field when this returns `undefined`
 * rather than sending the placeholder every player shares (#5902). Local overlay entries keep
 * the placeholder so `reconcileAuthorOwnership` can still migrate them to the verified id.
 */
export function wireAuthorId(authorId: unknown): string | undefined {
  if (typeof authorId === 'string' && authorId.trim() === DEFAULT_LOCAL_AUTHOR_ID) return undefined;
  return parseVerifiedAuthorId(authorId) ?? undefined;
}

function parseVerifiedAuthorKind(
  raw: unknown,
  authorId: string | null,
): SharedEditAuthorKind | null {
  if (raw !== 'human' && raw !== 'agent') return null;
  if (authorId) {
    const isAgentId = authorId.toLowerCase().startsWith('agent:');
    if (raw === 'agent' && !isAgentId) return null;
    if (raw === 'human' && isAgentId) return null;
  }
  return raw;
}

/** Extracts `seq` and verified `authorId`/`authorKind` from a `POST /_/w/:ringKey/edits` ack body. */
function extractWriteAckMeta(json: unknown): WriteAckMeta {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return { seq: null, authorId: null, authorKind: null };
  }
  const rec = json as Record<string, unknown>;
  const rawOp = ownProp(rec, 'op');
  const opRec =
    rawOp && typeof rawOp === 'object' && !Array.isArray(rawOp)
      ? (rawOp as Record<string, unknown>)
      : null;

  const rawSeq = ownProp(rec, 'seq') ?? (opRec ? ownProp(opRec, 'seq') : undefined);
  const seq = typeof rawSeq === 'number' && Number.isSafeInteger(rawSeq) ? rawSeq : null;

  const rawAuthorId = (opRec ? ownProp(opRec, 'authorId') : undefined) ?? ownProp(rec, 'authorId');
  const authorId = parseVerifiedAuthorId(rawAuthorId);

  const rawAuthorKind =
    (opRec ? ownProp(opRec, 'authorKind') : undefined) ?? ownProp(rec, 'authorKind');
  const authorKind = parseVerifiedAuthorKind(rawAuthorKind, authorId);

  return { seq, authorId, authorKind };
}

/**
 * Extracts verified same-origin viewer ownership from `GET /_/w/:ringKey/edits/:x/:y/:z`.
 * Distinguishes omitted field (`present: false`) from explicit anonymous `null` (`present: true, authorId: null`).
 */
function extractSyncViewerAuthor(dataObj: Record<string, unknown>): SyncViewerAuthor {
  for (const key of ['viewerAuthorId', 'ownerAuthorId', 'viewerId'] as const) {
    if (!Object.hasOwn(dataObj, key)) continue;
    const raw = dataObj[key];
    if (raw === null || raw === '') return { present: true, authorId: null };
    return { present: true, authorId: parseVerifiedAuthorId(raw) };
  }
  return { present: false, authorId: null };
}

/**
 * Reconciles client author ownership from a `GET /_/w/:ringKey/edits/:x/:y/:z` response body
 * when `viewerAuthorId` (or `ownerAuthorId`/`viewerId`) is present on a trusted same-origin pull.
 */
export function applySyncViewerAuthor(
  dataObj: Record<string, unknown>,
  trustedSameOrigin: boolean,
  ownership: AuthorOwnershipState,
  pendingQueue: PendingQueueItem[],
  optimistic: Map<string, SharedEditOverlayEntry>,
  confirmedMap: Map<string, SharedEditOverlayEntry>,
): boolean {
  if (!trustedSameOrigin) return false;
  const viewer = extractSyncViewerAuthor(dataObj);
  if (!viewer.present) return false;
  return reconcileAuthorOwnership(
    ownership,
    viewer.authorId,
    pendingQueue,
    optimistic,
    confirmedMap,
  );
}

export interface AuthorOwnershipState {
  readonly initialAuthorId: string;
  authorId: string;
  serverAuthorReconciled: boolean;
}

/**
 * Rewrites queued/optimistic (and optionally unverified local confirmed) entries from an
 * unverified placeholder author to the server-verified `toAuthorId`.
 */
function rewritePlaceholderAuthorEntries(
  pendingQueue: PendingQueueItem[],
  optimistic: Map<string, SharedEditOverlayEntry>,
  confirmed: Map<string, SharedEditOverlayEntry>,
  fromAuthorId: string,
  toAuthorId: string,
  rewriteConfirmed: boolean,
): void {
  if (!fromAuthorId || !toAuthorId || fromAuthorId === toAuthorId) return;
  for (const item of pendingQueue) {
    if (item.entry.authorId !== fromAuthorId) continue;
    const updated: SharedEditOverlayEntry = { ...item.entry, authorId: toAuthorId };
    item.entry = updated;
    if (optimistic.has(updated.clientOpId)) {
      optimistic.set(updated.clientOpId, updated);
    }
  }
  for (const [id, op] of optimistic.entries()) {
    if (op.authorId === fromAuthorId) {
      optimistic.set(id, { ...op, authorId: toAuthorId });
    }
  }
  if (!rewriteConfirmed) return;
  for (const [id, op] of confirmed.entries()) {
    if (op.authorId === fromAuthorId) {
      confirmed.set(id, { ...op, authorId: toAuthorId });
    }
  }
}

/**
 * Reconciles client author ownership from a server-verified write ack or same-origin viewer lookup.
 * Returns `true` when `state.authorId` changed and status listeners should be notified.
 */
function reconcileAuthorOwnership(
  state: AuthorOwnershipState,
  verifiedAuthorId: string | null,
  pendingQueue: PendingQueueItem[],
  optimistic: Map<string, SharedEditOverlayEntry>,
  confirmed: Map<string, SharedEditOverlayEntry>,
  priorLocalAuthor?: string,
): boolean {
  if (verifiedAuthorId === null) {
    if (!state.serverAuthorReconciled) return false;
    const changed = state.authorId !== state.initialAuthorId;
    state.authorId = state.initialAuthorId;
    state.serverAuthorReconciled = false;
    return changed;
  }
  const prevAuthor = state.authorId;
  const wasReconciled = state.serverAuthorReconciled;
  state.authorId = verifiedAuthorId;
  state.serverAuthorReconciled = true;
  if (!wasReconciled) {
    rewritePlaceholderAuthorEntries(
      pendingQueue,
      optimistic,
      confirmed,
      prevAuthor,
      verifiedAuthorId,
      true,
    );
    if (priorLocalAuthor && priorLocalAuthor !== prevAuthor) {
      rewritePlaceholderAuthorEntries(
        pendingQueue,
        optimistic,
        confirmed,
        priorLocalAuthor,
        verifiedAuthorId,
        true,
      );
    }
  } else if (prevAuthor !== verifiedAuthorId) {
    rewritePlaceholderAuthorEntries(
      pendingQueue,
      optimistic,
      confirmed,
      state.initialAuthorId,
      verifiedAuthorId,
      false,
    );
  }
  return prevAuthor !== verifiedAuthorId;
}

/** Applies a worker-reported `authorId` update to main-thread ownership state. */
export function syncAuthorOwnershipFromWorker(
  state: AuthorOwnershipState,
  rawAuthorId: string,
): void {
  if (rawAuthorId === state.initialAuthorId) {
    state.authorId = state.initialAuthorId;
    state.serverAuthorReconciled = false;
    return;
  }
  const verified = parseVerifiedAuthorId(rawAuthorId);
  if (!verified) return;
  state.authorId = verified;
  state.serverAuthorReconciled = true;
}

/**
 * Builds a confirmed overlay entry from a write ack, adopting verified server `authorId`/`authorKind`
 * and reconciling local placeholder ownership on trusted same-origin responses.
 */
export function applyVerifiedWriteAck(
  entry: SharedEditOverlayEntry,
  rawAckJson: unknown,
  trustedSameOrigin: boolean,
  ownership: AuthorOwnershipState,
  pendingQueue: PendingQueueItem[],
  optimistic: Map<string, SharedEditOverlayEntry>,
  confirmedMap: Map<string, SharedEditOverlayEntry>,
): {
  readonly confirmed: SharedEditOverlayEntry;
  readonly seq: number | null;
  readonly authorChanged: boolean;
} {
  const ack = extractWriteAckMeta(rawAckJson);
  const verifiedAuthor = trustedSameOrigin ? ack.authorId : null;
  const verifiedKind = verifiedAuthor ? ack.authorKind : null;
  const confirmed: SharedEditOverlayEntry = {
    ...entry,
    ...(verifiedAuthor ? { authorId: verifiedAuthor, verifiedAuthorId: verifiedAuthor } : {}),
    ...(verifiedKind ? { authorKind: verifiedKind } : {}),
    state: 'confirmed',
    seq: ack.seq,
  };
  confirmedMap.set(confirmed.clientOpId, confirmed);
  const authorChanged = verifiedAuthor
    ? reconcileAuthorOwnership(
        ownership,
        verifiedAuthor,
        pendingQueue,
        optimistic,
        confirmedMap,
        entry.authorId,
      )
    : false;
  return { confirmed, seq: ack.seq, authorChanged };
}

/**
 * Reconciles main-thread `#optimistic`, `#confirmed`, and `#pendingQueue` against worker-reported
 * `activeOps` so confirmed or rolled-back ops are pruned and pending ops reflect reconciled authors.
 */
export function syncOverlayAndQueueFromWorker(
  ops: readonly SharedEditOverlayEntry[],
  optimistic: Map<string, SharedEditOverlayEntry>,
  confirmed: Map<string, SharedEditOverlayEntry>,
  pendingQueue: PendingQueueItem[],
  ringKey: string,
  nowMs: number,
): void {
  optimistic.clear();
  confirmed.clear();
  for (const op of ops) {
    if (op.state === 'pending') {
      optimistic.set(op.clientOpId, op);
    } else {
      confirmed.set(op.clientOpId, op);
    }
  }
  const existingMeta = new Map<string, PendingQueueItem>();
  for (const item of pendingQueue) {
    existingMeta.set(item.entry.clientOpId, item);
  }
  pendingQueue.length = 0;
  for (const op of optimistic.values()) {
    const prev = existingMeta.get(op.clientOpId);
    pendingQueue.push({
      ringKey: prev?.ringKey ?? ringKey,
      entry: op,
      attempts: prev?.attempts ?? 0,
      nextAttemptMs: prev?.nextAttemptMs ?? nowMs,
    });
  }
}

/** Cancels queued pending edits by `authorId` (returns cancelled count). */
export function cancelPendingAuthorOps(
  pendingQueue: PendingQueueItem[],
  optimistic: Map<string, SharedEditOverlayEntry>,
  authorId: string,
): number {
  let cancelled = 0;
  for (let i = pendingQueue.length - 1; i >= 0; i--) {
    const item = pendingQueue[i];
    if (item && item.entry.authorId === authorId) {
      pendingQueue.splice(i, 1);
      optimistic.delete(item.entry.clientOpId);
      cancelled += 1;
    }
  }
  return cancelled;
}

interface AuthorRollbackOutcome {
  readonly removedLocal: number;
  readonly code: 'author_rollback' | 'rollback_forbidden' | 'rollback_unavailable';
  readonly notice: string;
  readonly clearCursors: boolean;
}

/**
 * Finalizes an author rollback without dropping `#confirmed` entries on `/w/` when the server
 * rejects or is unavailable (`403 forbidden` on public routes keeps server history intact).
 */
export function finalizeAuthorRollback(params: {
  readonly target: string;
  readonly sharedMode: boolean;
  readonly serverSynced: boolean;
  readonly status: number;
  readonly cancelledPending: number;
  readonly confirmed: Map<string, SharedEditOverlayEntry>;
}): AuthorRollbackOutcome {
  const { target, sharedMode, serverSynced, status, cancelledPending, confirmed } = params;
  if (sharedMode && !serverSynced) {
    const why = status === 403 ? 'Public rollback is admin-only' : 'Rollback unavailable';
    const notice =
      cancelledPending > 0
        ? `Cancelled ${cancelledPending} pending edit(s); ${why.toLowerCase()}, confirmed edits stay on server.`
        : `${why}; confirmed edits stay on server.`;
    return {
      removedLocal: cancelledPending,
      code: status === 403 ? 'rollback_forbidden' : 'rollback_unavailable',
      notice,
      clearCursors: false,
    };
  }
  let removedConfirmed = 0;
  for (const [k, op] of Array.from(confirmed.entries())) {
    if (op.authorId === target) {
      confirmed.delete(k);
      removedConfirmed += 1;
    }
  }
  const removedLocal = cancelledPending + removedConfirmed;
  const notice =
    removedLocal > 0
      ? `Rolled back ${removedLocal} edit${removedLocal === 1 ? '' : 's'} by ${target}.`
      : `No local edits to roll back for ${target}.`;
  return { removedLocal, code: 'author_rollback', notice, clearCursors: true };
}

/** Parses an integer `Retry-After` HTTP header capped to `[baseBackoffMs, maxBackoffMs]`. */
export function parseRetryAfterMs(
  res: Response,
  baseBackoffMs: number,
  maxBackoffMs = 30_000,
): number | null {
  try {
    const raw = res.headers?.get?.('Retry-After')?.trim();
    if (!raw || !/^\d+$/.test(raw)) return null;
    const secs = Number(raw);
    if (!Number.isFinite(secs) || secs <= 0) return null;
    return Math.min(maxBackoffMs, Math.max(baseBackoffMs, secs * 1_000));
  } catch {
    return null;
  }
}

/** Formats a player-facing rejection notice for server 403/409 write rejections. */
export function formatRejectNotice(status: number, code: string, fallback: string): string {
  if (status === 403 && code === 'protected_zone') {
    return 'Rolled back: protected 35 m spawn or landmark zone.';
  }
  if (status === 403 && code === 'forbidden_owner') {
    return 'Rolled back: you can only remove your own structures.';
  }
  if (status === 409) {
    return 'Rolled back: conflicting edit ID on server.';
  }
  return `Rolled back (${status}): ${fallback}`;
}

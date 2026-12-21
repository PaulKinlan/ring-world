// Pure helper functions for `RegionShardDO` (extracted to keep `region-shard-do.ts` below its LOC cap).
import { json, methodNotAllowed } from '../lib/body.ts';
import type { HeadlessAgentForm } from './agent-bridge.ts';
import { encodePosePacket, type PosePacket } from './codec.ts';
import {
  type DoWebSocketLike,
  type PresenceActorKind,
  validatePresenceAuthor,
  validateTrustedAgentAuthor,
} from './types.ts';

/** Serializable per-WebSocket session state persisted across DO hibernation. */
export interface ShardSocketAttachment {
  readonly entityId: number;
  readonly authorId: string;
  readonly actorKind: PresenceActorKind;
  readOnly: boolean;
  hideAgents: boolean;
}

export interface VirtualAgentSession {
  readonly entityId: number;
  readonly authorId: string;
  form: HeadlessAgentForm;
  pose: PosePacket;
  lastPoseAtMs: number;
  expiresAtMs: number;
  simTick: number;
}

const UTF8_ENCODER = new TextEncoder();

export function noStoreJson(body: unknown, status = 200): Response {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('X-Content-Type-Options', 'nosniff');
  return res;
}

export function noStoreMethodNotAllowed(allow: string): Response {
  const res = methodNotAllowed(allow);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('X-Content-Type-Options', 'nosniff');
  return res;
}

export function parseBoolParam(raw: string | null): boolean {
  const v = (raw ?? '').trim().toLowerCase();
  return v === '1' || v === 'true';
}

export function utf8ByteLength(str: string): number {
  return UTF8_ENCODER.encode(str).byteLength;
}

export function isValidEntityId(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= 0xffff;
}

export function shardSocketPair() {
  const PairCtor = (globalThis as unknown as { WebSocketPair?: new () => Record<number, unknown> })
    .WebSocketPair;
  if (typeof PairCtor !== 'function') return null;
  const pair = new PairCtor();
  return { client: pair[0], server: pair[1] as DoWebSocketLike };
}

/** Query-only identities are presence-only. The Worker overwrites all three headers. */
export function shardUpgrade(request: Request, url: URL) {
  const author = socketAuthor(request, url);
  if (!author) return null;
  return {
    ...author,
    authenticatedShard:
      request.headers.get('x-arcward-author-id') === author.authorId &&
      request.headers.get('x-arcward-actor-kind') === 'human'
        ? request.headers.get('x-arcward-shard')
        : null,
    hideAgents: parseBoolParam(url.searchParams.get('hideAgents')),
    readOnly: parseBoolParam(url.searchParams.get('readOnly') ?? url.searchParams.get('ro')),
  };
}

/** Only the Worker-supplied header pair can carry a delegated agent into a DO. */
export function socketAuthor(request: Request, url: URL) {
  const id = request.headers.get('x-arcward-author-id');
  const kind = request.headers.get('x-arcward-actor-kind');
  return validatePresenceAuthor(
    id ?? url.searchParams.get('authorId'),
    kind ?? url.searchParams.get('actorKind') ?? 'human',
    {
      allowServerMintedAgent: id !== null && kind === 'agent',
    },
  );
}

export function isValidAttachment(raw: unknown): raw is ShardSocketAttachment {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const a = raw as Record<string, unknown>;
  if (
    !isValidEntityId(a.entityId) ||
    typeof a.readOnly !== 'boolean' ||
    typeof a.hideAgents !== 'boolean'
  ) {
    return false;
  }
  const author = validatePresenceAuthor(a.authorId, a.actorKind, { allowServerMintedAgent: true });
  return author !== null && author.authorId === a.authorId;
}

export function safeSend(ws: DoWebSocketLike, payload: string | Uint8Array): boolean {
  try {
    ws.send(payload);
    return true;
  } catch {
    // Isolate closed/broken socket send errors.
    return false;
  }
}

export function safeClose(ws: DoWebSocketLike, code: number, reason: string): void {
  const safeCode = code === 1000 || (code >= 1008 && code <= 4999) ? code : 1008;
  try {
    ws.close(safeCode, reason);
  } catch {
    // Isolate already-closed or broken socket close errors.
  }
}

export function isValidPersistedVirtualAgent(raw: unknown): raw is VirtualAgentSession {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  if (!isValidEntityId(r.entityId)) return false;
  const validAuthor = validateTrustedAgentAuthor(r.authorId);
  if (!validAuthor || validAuthor.authorId !== r.authorId) return false;
  if (r.form !== 'explorer' && r.form !== 'flycycle' && r.form !== 'ship') return false;
  if (typeof r.lastPoseAtMs !== 'number' || !Number.isFinite(r.lastPoseAtMs)) return false;
  if (typeof r.expiresAtMs !== 'number' || !Number.isFinite(r.expiresAtMs)) return false;
  if (
    typeof r.simTick !== 'number' ||
    !Number.isSafeInteger(r.simTick) ||
    r.simTick < 0 ||
    r.simTick > 0xffffffff
  ) {
    return false;
  }
  if (typeof r.pose !== 'object' || r.pose === null || Array.isArray(r.pose)) return false;
  const p = r.pose as PosePacket;
  if (p.actorKind !== 'agent' || p.entityId !== r.entityId) return false;
  try {
    encodePosePacket(p);
  } catch {
    return false;
  }
  return true;
}

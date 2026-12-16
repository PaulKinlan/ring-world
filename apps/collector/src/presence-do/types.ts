// Multiplayer Phase-2 Durable Object shard contracts (`docs/design/37-mcp-webmcp-and-shared-worlds.md`).
// Pure structural interfaces compatible with Cloudflare Workers Hibernation API, Miniflare, and Node tests.
import { floorMod } from '@arcward/core';
import { WORLD_REGION_EDGE_M } from '../routes/world-validate.ts';

/** Canonical Level-5 terrain tile edge (`2,048 m`), dividing `CIRC_QUANTUM_M = 262,144` cleanly (128 exact). */
export const PRESENCE_REGION_EDGE_M = WORLD_REGION_EDGE_M;

/** Coarse presence heartbeat TTL in `RingPresenceDO` (180 seconds). */
export const PRESENCE_HEARTBEAT_TTL_MS = 180_000;

/** Maximum concurrent actors stored in one `RegionShardDO` shard. */
export const MAX_SHARD_ACTORS = 256;

/** Maximum text control message byte length accepted by `RegionShardDO`. */
export const MAX_SHARD_TEXT_BYTES = 4_096;

/** Per-actor pose/ping sliding 1-second rate thresholds (`<= 20/s` ok, `21..40/s` warn, `> 40/s` kick). */
export const SHARD_RATE_WARN_PER_SEC = 20;
export const SHARD_RATE_KICK_PER_SEC = 40;

export const PRESENCE_VISIBILITIES = ['stealth', 'public', 'rally'] as const;
export type PresenceVisibility = (typeof PRESENCE_VISIBILITIES)[number];

export const PRESENCE_ACTIVITIES = [
  'exploring',
  'gliding',
  'flying',
  'sailing',
  'building',
  'surveying',
  'idle',
] as const;
export type PresenceActivity = (typeof PRESENCE_ACTIVITIES)[number];

export const PRESENCE_ACTOR_KINDS = ['human', 'agent'] as const;
export type PresenceActorKind = (typeof PRESENCE_ACTOR_KINDS)[number];

export const POSE_MODES = ['walk', 'glide', 'flycycle', 'ship', 'swim', 'fly'] as const;
export type PoseMode = (typeof POSE_MODES)[number];

export const POSE_EMOTES = ['none', 'wave', 'ping', 'survey', 'rally'] as const;
export type PoseEmote = (typeof POSE_EMOTES)[number];

/** Minimal structural Durable Object storage interface (works across workerd and unit tests). */
export interface DoStorageLike {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T = unknown>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  setAlarm?(scheduledTime: number | Date): Promise<void>;
}

/** Minimal structural Hibernating WebSocket interface matching Cloudflare `WebSocket`. */
export interface DoWebSocketLike {
  send(message: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

/** Minimal structural Durable Object state (`ctx`) matching Cloudflare `DurableObjectState`. */
export interface DoStateLike {
  readonly storage?: DoStorageLike;
  acceptWebSocket(ws: DoWebSocketLike, tags?: string[]): void;
  getWebSockets(tag?: string): DoWebSocketLike[];
}

export interface ExactRallyPos {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
}

export interface RingPresenceHeartbeat {
  readonly authorId: string;
  readonly actorKind: PresenceActorKind;
  readonly visibility: PresenceVisibility;
  readonly sectorKey: string;
  readonly activity: PresenceActivity;
  readonly exactPos?: ExactRallyPos;
  readonly updatedAtMs: number;
}

export interface SectorConstellation {
  readonly sectorKey: string;
  readonly humanCount: number;
  readonly agentCount: number;
  readonly primaryActivity: PresenceActivity;
  readonly rallyPoints: readonly {
    readonly authorId: string;
    readonly actorKind: PresenceActorKind;
    readonly activity: PresenceActivity;
    readonly pos: ExactRallyPos;
  }[];
}

export interface RingConstellationsResponse {
  readonly ringKey: string;
  readonly totalHumans: number;
  readonly totalAgents: number;
  readonly visibleClusters: number;
  readonly hideAgents: boolean;
  readonly sectors: readonly SectorConstellation[];
}

/** Computes canonical `RingPresenceDO` ID (`v1:<ringKey>:presence`). */
export function ringPresenceDoId(ringKey: string): string {
  return `v1:${ringKey.trim().toLowerCase()}:presence`;
}

/** Computes seam-free Level-5 (`2,048 m`) `RegionShardDO` ID (`v1:<ringKey>:<wrappedRs>:<ru>`). */
export function regionShardDoId(
  ringKey: string,
  rs: number,
  ru: number,
  circumferenceM: number,
): string {
  const safeKey = ringKey.trim().toLowerCase();
  const safeRs = Number.isSafeInteger(rs) ? rs : 0;
  const safeRu = Number.isSafeInteger(ru) ? ru : 0;
  const regionsAround =
    Number.isFinite(circumferenceM) && circumferenceM > 0
      ? Math.max(1, Math.round(circumferenceM / PRESENCE_REGION_EDGE_M))
      : 0;
  const wrappedRs = regionsAround > 0 ? floorMod(safeRs, regionsAround) : safeRs;
  return `v1:${safeKey}:${wrappedRs}:${safeRu}`;
}

const AUTHOR_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const AGENT_ID_RE = /^agent:[a-z0-9][a-z0-9_-]{0,23}:[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;
const SERVER_MINTED_AGENT_ID_RE = /^agent:p_[0-9a-f]{32}:[1-9][0-9]{0,5}$/;
const SECTOR_KEY_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/;

export interface ValidatePresenceAuthorOptions {
  /**
   * Permits server-minted delegated agent owner IDs (`agent:p_<32 lowercase hex>:<slot>`).
   * Enable only for trusted worker-to-DO identities and their persisted records/attachments.
   */
  readonly allowServerMintedAgent?: boolean;
}

/** Validates author identity + mandatory `agent:` prefix discipline (zero spoofing). */
export function validatePresenceAuthor(
  rawAuthorId: unknown,
  rawActorKind: unknown,
  opts?: ValidatePresenceAuthorOptions,
): { authorId: string; actorKind: PresenceActorKind } | null {
  if (typeof rawAuthorId !== 'string') return null;
  const authorId = rawAuthorId.trim();
  if (!AUTHOR_ID_RE.test(authorId)) return null;
  if (rawActorKind !== 'human' && rawActorKind !== 'agent') return null;
  const actorKind: PresenceActorKind = rawActorKind;
  if (actorKind === 'agent') {
    const allowed =
      AGENT_ID_RE.test(authorId) ||
      (opts?.allowServerMintedAgent === true && SERVER_MINTED_AGENT_ID_RE.test(authorId));
    if (!allowed) return null;
  } else if (authorId.toLowerCase().startsWith('agent:')) {
    // Reject human ops attempting to spoof the reserved agent: namespace.
    return null;
  }
  return { authorId, actorKind };
}

/**
 * Validates an agent author ID on trusted internal server-to-DO bridge paths,
 * permitting both `agent:<provider>:<slug>` and server-minted `agent:p_<32 lowercase hex>:<slot>`.
 */
export function validateTrustedAgentAuthor(
  rawAuthorId: unknown,
): { authorId: string; actorKind: 'agent' } | null {
  const checked = validatePresenceAuthor(rawAuthorId, 'agent', { allowServerMintedAgent: true });
  return checked && checked.actorKind === 'agent'
    ? { authorId: checked.authorId, actorKind: 'agent' }
    : null;
}

export function parseSectorKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return SECTOR_KEY_RE.test(trimmed) ? trimmed : null;
}

export function isPresenceVisibility(raw: unknown): raw is PresenceVisibility {
  return raw === 'stealth' || raw === 'public' || raw === 'rally';
}

export function isPresenceActivity(raw: unknown): raw is PresenceActivity {
  return (
    raw === 'exploring' ||
    raw === 'gliding' ||
    raw === 'flying' ||
    raw === 'sailing' ||
    raw === 'building' ||
    raw === 'surveying' ||
    raw === 'idle'
  );
}

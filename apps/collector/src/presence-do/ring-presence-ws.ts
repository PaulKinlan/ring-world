// Pure WebSocket & constellation helpers for `RingPresenceDO` (`GET /ws` + HTTP endpoints).
// Matches `apps/web/src/live-presence/client.ts` wire protocol (`hello`, `heartbeat`, `ping`,
// `visibility`, `set_hide_agents` <-> `hello_ack`, `heartbeat_ack`, `pong`, `summary`).
import {
  type DoWebSocketLike,
  type ExactRallyPos,
  isPresenceActivity,
  isPresenceVisibility,
  MAX_SHARD_TEXT_BYTES,
  type PresenceActivity,
  type PresenceActorKind,
  type PresenceVisibility,
  parseSectorKey,
  type RingConstellationsResponse,
  type RingPresenceHeartbeat,
  type SectorConstellation,
  validatePresenceAuthor,
} from './types.ts';

const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;

function normZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

export function parseExactRallyPos(raw: unknown): ExactRallyPos | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const ts0 = own(p, 'ts0');
  const s = own(p, 's');
  const u = own(p, 'u');
  const h = own(p, 'h');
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
    h < -20_000 ||
    h > 500_000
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

export function sanitizeStoredHeartbeat(raw: unknown): RingPresenceHeartbeat | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const author = validatePresenceAuthor(r.authorId, r.actorKind, { allowServerMintedAgent: true });
  if (!author) return null;
  const sectorKey = parseSectorKey(r.sectorKey);
  if (!sectorKey) return null;
  if (!isPresenceVisibility(r.visibility)) return null;
  if (!isPresenceActivity(r.activity)) return null;
  if (typeof r.updatedAtMs !== 'number' || !Number.isFinite(r.updatedAtMs)) return null;
  const exactPos =
    r.visibility === 'rally' && r.exactPos !== undefined
      ? (parseExactRallyPos(r.exactPos) ?? undefined)
      : undefined;
  return {
    authorId: author.authorId,
    actorKind: author.actorKind,
    visibility: r.visibility,
    sectorKey,
    activity: r.activity,
    ...(exactPos ? { exactPos } : {}),
    updatedAtMs: r.updatedAtMs,
  };
}

export function buildConstellationsSnapshot(
  ringKey: string,
  heartbeats: Iterable<RingPresenceHeartbeat>,
  hideAgents: boolean,
): RingConstellationsResponse {
  let totalHumans = 0;
  let totalAgents = 0;

  interface SectorAccum {
    humanCount: number;
    agentCount: number;
    activityCounts: Map<PresenceActivity, number>;
    rallyPoints: SectorConstellation['rallyPoints'][number][];
  }
  const sectors = new Map<string, SectorAccum>();

  for (const hb of heartbeats) {
    if (hb.actorKind === 'agent') {
      totalAgents += 1;
      if (hideAgents) continue;
    } else {
      totalHumans += 1;
    }
    // Privacy default: 'stealth' actors are never disclosed in sector constellations.
    if (hb.visibility === 'stealth') continue;

    let acc = sectors.get(hb.sectorKey);
    if (!acc) {
      acc = { humanCount: 0, agentCount: 0, activityCounts: new Map(), rallyPoints: [] };
      sectors.set(hb.sectorKey, acc);
    }
    if (hb.actorKind === 'agent') acc.agentCount += 1;
    else acc.humanCount += 1;
    acc.activityCounts.set(hb.activity, (acc.activityCounts.get(hb.activity) ?? 0) + 1);
    if (hb.visibility === 'rally' && hb.exactPos) {
      acc.rallyPoints.push({
        // Preserve the wire shape without exposing a stable identity across reads.
        authorId: `rally:${crypto.randomUUID()}`,
        actorKind: hb.actorKind,
        activity: hb.activity,
        pos: hb.exactPos,
      });
    }
  }

  const sectorList: SectorConstellation[] = [];
  for (const [sectorKey, acc] of sectors.entries()) {
    let primaryActivity: PresenceActivity = 'exploring';
    let bestCount = -1;
    for (const [act, count] of acc.activityCounts.entries()) {
      if (count > bestCount || (count === bestCount && act < primaryActivity)) {
        primaryActivity = act;
        bestCount = count;
      }
    }
    sectorList.push({
      sectorKey,
      humanCount: acc.humanCount,
      agentCount: acc.agentCount,
      primaryActivity,
      rallyPoints: acc.rallyPoints,
    });
  }
  sectorList.sort(
    (a, b) =>
      b.humanCount + b.agentCount - (a.humanCount + a.agentCount) ||
      a.sectorKey.localeCompare(b.sectorKey),
  );

  return {
    ringKey,
    totalHumans,
    totalAgents: hideAgents ? 0 : totalAgents,
    visibleClusters: sectorList.length,
    hideAgents,
    sectors: sectorList,
  };
}

/** Serializable per-WebSocket session state persisted across `RingPresenceDO` hibernation. */
export interface RingPresenceSocketAttachment {
  readonly authorId: string;
  readonly actorKind: PresenceActorKind;
  visibility: PresenceVisibility;
  hideAgents: boolean;
}

const UTF8_ENCODER = new TextEncoder();

const MODE_TO_ACTIVITY: Readonly<Record<string, PresenceActivity>> = {
  walk: 'exploring',
  glide: 'gliding',
  fly: 'flying',
  flycycle: 'flying',
  ship: 'flying',
  swim: 'sailing',
};

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export function isValidPresenceAttachment(raw: unknown): raw is RingPresenceSocketAttachment {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const a = raw as Record<string, unknown>;
  if (typeof a.hideAgents !== 'boolean') return false;
  if (a.visibility !== 'stealth' && a.visibility !== 'public' && a.visibility !== 'rally') {
    return false;
  }
  const author = validatePresenceAuthor(a.authorId, a.actorKind, { allowServerMintedAgent: true });
  return author !== null && author.authorId === a.authorId;
}

/** Normalizes both closed `PresenceActivity` values and client `PresenceMoveMode` values. */
function normalizeWsActivity(raw: unknown): PresenceActivity {
  if (isPresenceActivity(raw)) return raw;
  if (typeof raw === 'string' && Object.hasOwn(MODE_TO_ACTIVITY, raw)) {
    return MODE_TO_ACTIVITY[raw] as PresenceActivity;
  }
  return 'exploring';
}

/** Derives a valid sector key from explicit `sectorKey` or `(rs, ru)` coordinates (stealth -> `'stealth'`). */
function deriveWsSectorKey(
  visibility: PresenceVisibility,
  rawSectorKey: unknown,
  rawRs: unknown,
  rawRu: unknown,
): string {
  if (visibility === 'stealth') return 'stealth';
  const explicit = parseSectorKey(rawSectorKey);
  if (explicit) return explicit;
  if (
    typeof rawRs === 'number' &&
    Number.isSafeInteger(rawRs) &&
    Math.abs(rawRs) <= 1_000_000_000 &&
    typeof rawRu === 'number' &&
    Number.isSafeInteger(rawRu) &&
    Math.abs(rawRu) <= 1_000_000_000
  ) {
    const derived = parseSectorKey(`r${rawRs}:${rawRu}`);
    if (derived) return derived;
  }
  return 'sector:0';
}

export function acquireWsPair(
  createSocketPair?: () => { client: unknown; server: DoWebSocketLike },
): { client: unknown; server: DoWebSocketLike } | null {
  if (createSocketPair) return createSocketPair();
  const PairCtor = (globalThis as unknown as { WebSocketPair?: new () => Record<number, unknown> })
    .WebSocketPair;
  if (typeof PairCtor !== 'function') return null;
  const pair = new PairCtor();
  return { client: pair[0], server: pair[1] as DoWebSocketLike };
}

export function safePresenceSend(ws: DoWebSocketLike, payload: string): boolean {
  try {
    ws.send(payload);
    return true;
  } catch {
    return false;
  }
}

export function safePresenceClose(ws: DoWebSocketLike, code: number, reason: string): void {
  const safeCode = code === 1000 || (code >= 1008 && code <= 4999) ? code : 1008;
  try {
    ws.close(safeCode, reason);
  } catch {
    // Isolate close errors on broken sockets.
  }
}

type ParsedPresenceWsControl =
  | { readonly ok: false; readonly code: 'frame_too_large' | 'invalid_json' | 'invalid_control' }
  | { readonly ok: true; readonly type: 'ping'; readonly ts: number | null }
  | {
      readonly ok: true;
      readonly type: 'hello';
      readonly visibility: 'stealth' | 'public';
      readonly hideAgents: boolean | null;
    }
  | {
      readonly ok: true;
      readonly type: 'heartbeat';
      readonly visibility: 'stealth' | 'public';
      readonly activity: PresenceActivity;
      readonly sectorKey: string;
      readonly ts: number | null;
    }
  | { readonly ok: true; readonly type: 'visibility'; readonly visibility: 'stealth' | 'public' }
  | { readonly ok: true; readonly type: 'set_hide_agents'; readonly hideAgents: boolean };

export function parsePresenceWsControl(raw: unknown): ParsedPresenceWsControl {
  if (typeof raw !== 'string') return { ok: false, code: 'invalid_control' };
  if (
    raw.length > MAX_SHARD_TEXT_BYTES ||
    UTF8_ENCODER.encode(raw).byteLength > MAX_SHARD_TEXT_BYTES
  ) {
    return { ok: false, code: 'frame_too_large' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'invalid_json' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, code: 'invalid_control' };
  }
  const msg = parsed as Record<string, unknown>;
  const msgType = own(msg, 'type');

  if (msgType === 'ping') {
    const rawTs = own(msg, 'ts');
    return {
      ok: true,
      type: 'ping',
      ts: typeof rawTs === 'number' && Number.isFinite(rawTs) ? rawTs : null,
    };
  }
  if (msgType === 'hello') {
    const rawVis = own(msg, 'visibility');
    const visibility: 'stealth' | 'public' = rawVis === 'public' ? 'public' : 'stealth';
    const rawHide = own(msg, 'hideAgents');
    return {
      ok: true,
      type: 'hello',
      visibility,
      hideAgents: typeof rawHide === 'boolean' ? rawHide : null,
    };
  }
  if (msgType === 'heartbeat') {
    const rawVis = own(msg, 'visibility');
    if (rawVis !== undefined && rawVis !== 'stealth' && rawVis !== 'public') {
      return { ok: false, code: 'invalid_control' };
    }
    const visibility: 'stealth' | 'public' = rawVis === 'public' ? 'public' : 'stealth';
    const rawTs = own(msg, 'ts');
    return {
      ok: true,
      type: 'heartbeat',
      visibility,
      activity: normalizeWsActivity(own(msg, 'activity')),
      sectorKey: deriveWsSectorKey(
        visibility,
        own(msg, 'sectorKey'),
        own(msg, 'rs'),
        own(msg, 'ru'),
      ),
      ts: typeof rawTs === 'number' && Number.isFinite(rawTs) ? rawTs : null,
    };
  }
  if (msgType === 'visibility') {
    const rawVis = own(msg, 'visibility');
    if (rawVis !== 'stealth' && rawVis !== 'public') {
      return { ok: false, code: 'invalid_control' };
    }
    return { ok: true, type: 'visibility', visibility: rawVis };
  }
  if (msgType === 'set_hide_agents') {
    const rawHide = own(msg, 'hideAgents');
    if (typeof rawHide !== 'boolean') return { ok: false, code: 'invalid_control' };
    return { ok: true, type: 'set_hide_agents', hideAgents: rawHide };
  }
  return { ok: false, code: 'invalid_control' };
}

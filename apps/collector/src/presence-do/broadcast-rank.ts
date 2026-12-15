// Zero-allocation, bit-exact MP3 interest-rank evaluator and shard fan-out for `RegionShardDO` (#6647).
// Replaces per-recipient O(N log N) sorting + Map allocation with O(1) cadence short-circuits
// and early-exit linear rank counting over flat SoA coordinate arrays.
import {
  MP3_TIER1_INTERVAL_MS,
  MP3_TIER1_MAX_RANK,
  MP3_TIER2_INTERVAL_MS,
  MP3_TIER2_MAX_RANK,
  MP3_TIER3_INTERVAL_MS,
  type PosePacket,
} from './codec.ts';
import { type ShardSocketAttachment, safeSend, type VirtualAgentSession } from './shard-helpers.ts';
import { type DoWebSocketLike, MAX_SHARD_ACTORS } from './types.ts';

/** Relative squared-distance safety band (~45 ULPs) before falling back to exact `Math.hypot`. */
const DIST_SQ_REL_TOL = 1e-14;
const TIER1_LIMIT = MP3_TIER1_MAX_RANK;
const TIER2_LIMIT = MP3_TIER2_MAX_RANK;
const TIER1_MS = MP3_TIER1_INTERVAL_MS;
const TIER2_MS = MP3_TIER2_INTERVAL_MS;
const TIER3_MS = MP3_TIER3_INTERVAL_MS;

export interface BroadcastActorStateLike {
  pose: PosePacket | null;
  readonly lastSentBySender: Map<number, number>;
}

/** Reusable per-shard flat scratch buffers for `#broadcastPose` (re-entrancy guarded). */
export interface BroadcastScratch {
  inUse: boolean;
  peerCount: number;
  peerWs: (DoWebSocketLike | undefined)[];
  peerAtt: (ShardSocketAttachment | undefined)[];
  peerState: (BroadcastActorStateLike | undefined)[];
  peerPose: (PosePacket | null)[];
  humanCount: number;
  humanId: Int32Array;
  humanS: Float64Array;
  humanU: Float64Array;
  humanH: Float64Array;
  agentCount: number;
  agentId: Int32Array;
  agentS: Float64Array;
  agentU: Float64Array;
  agentH: Float64Array;
}

export function createBroadcastScratch(initialCapacity = MAX_SHARD_ACTORS): BroadcastScratch {
  const cap = Math.max(16, initialCapacity | 0);
  return {
    inUse: false,
    peerCount: 0,
    peerWs: new Array<DoWebSocketLike | undefined>(cap),
    peerAtt: new Array<ShardSocketAttachment | undefined>(cap),
    peerState: new Array<BroadcastActorStateLike | undefined>(cap),
    peerPose: new Array<PosePacket | null>(cap),
    humanCount: 0,
    humanId: new Int32Array(cap),
    humanS: new Float64Array(cap),
    humanU: new Float64Array(cap),
    humanH: new Float64Array(cap),
    agentCount: 0,
    agentId: new Int32Array(cap),
    agentS: new Float64Array(cap),
    agentU: new Float64Array(cap),
    agentH: new Float64Array(cap),
  };
}

function growInt32(src: Int32Array, minCap: number): Int32Array {
  let nextCap = src.length;
  while (nextCap < minCap) nextCap *= 2;
  const dst = new Int32Array(nextCap);
  dst.set(src);
  return dst;
}

function growFloat64(src: Float64Array, minCap: number): Float64Array {
  let nextCap = src.length;
  while (nextCap < minCap) nextCap *= 2;
  const dst = new Float64Array(nextCap);
  dst.set(src);
  return dst;
}

export function pushPosedHuman(
  scratch: BroadcastScratch,
  entityId: number,
  sRegionM: number,
  uRegionM: number,
  h: number,
): void {
  const idx = scratch.humanCount;
  if (idx >= scratch.humanId.length) {
    const minCap = idx + 1;
    scratch.humanId = growInt32(scratch.humanId, minCap);
    scratch.humanS = growFloat64(scratch.humanS, minCap);
    scratch.humanU = growFloat64(scratch.humanU, minCap);
    scratch.humanH = growFloat64(scratch.humanH, minCap);
  }
  scratch.humanId[idx] = entityId;
  scratch.humanS[idx] = sRegionM;
  scratch.humanU[idx] = uRegionM;
  scratch.humanH[idx] = h;
  scratch.humanCount = idx + 1;
}

export function pushPosedAgent(
  scratch: BroadcastScratch,
  entityId: number,
  sRegionM: number,
  uRegionM: number,
  h: number,
): void {
  const idx = scratch.agentCount;
  if (idx >= scratch.agentId.length) {
    const minCap = idx + 1;
    scratch.agentId = growInt32(scratch.agentId, minCap);
    scratch.agentS = growFloat64(scratch.agentS, minCap);
    scratch.agentU = growFloat64(scratch.agentU, minCap);
    scratch.agentH = growFloat64(scratch.agentH, minCap);
  }
  scratch.agentId[idx] = entityId;
  scratch.agentS[idx] = sRegionM;
  scratch.agentU[idx] = uRegionM;
  scratch.agentH[idx] = h;
  scratch.agentCount = idx + 1;
}

export function clearBroadcastPeerRefs(scratch: BroadcastScratch): void {
  const n = scratch.peerCount;
  const peerWs = scratch.peerWs;
  const peerAtt = scratch.peerAtt;
  const peerState = scratch.peerState;
  const peerPose = scratch.peerPose;
  for (let i = 0; i < n; i++) {
    peerWs[i] = undefined;
    peerAtt[i] = undefined;
    peerState[i] = undefined;
    peerPose[i] = null;
  }
  scratch.peerCount = 0;
  scratch.humanCount = 0;
  scratch.agentCount = 0;
}

function safeDist(d: number): number {
  return Number.isFinite(d) ? d : Number.POSITIVE_INFINITY;
}

/**
 * Returns `true` iff `senderId`'s 0-based MP3 rank relative to `recipientId` is strictly
 * less than `rankLimit` under exact `(safeDist(distM) ASC, entityId ASC)` ordering.
 */
export function isSenderWithinRankLimit(
  scratch: BroadcastScratch,
  recipientId: number,
  recipientPose: PosePacket | null,
  recipientIsAgent: boolean,
  hideAgents: boolean,
  senderId: number,
  senderS: number,
  senderU: number,
  senderH: number,
  rankLimit: number,
): boolean {
  const humanCount = scratch.humanCount;
  const agentCount = hideAgents ? 0 : scratch.agentCount;
  const recipientInPool = recipientPose !== null && !(hideAgents && recipientIsAgent);
  const eligibleCount = humanCount + agentCount - (recipientInPool ? 1 : 0);
  if (eligibleCount <= rankLimit) return true;

  const humanId = scratch.humanId;
  const agentId = scratch.agentId;

  if (recipientPose === null) {
    // When recipient has no pose yet, every candidate has `distM = 0`, so order is purely `entityId ASC`.
    let better = 0;
    for (let i = 0; i < humanCount; i++) {
      const oId = humanId[i] as number;
      if (oId !== recipientId && oId < senderId) {
        better += 1;
        if (better >= rankLimit) return false;
      }
    }
    for (let i = 0; i < agentCount; i++) {
      const oId = agentId[i] as number;
      if (oId !== recipientId && oId < senderId) {
        better += 1;
        if (better >= rankLimit) return false;
      }
    }
    return true;
  }

  const rS = recipientPose.sRegionM;
  const rU = recipientPose.uRegionM;
  const rH = recipientPose.h;
  const sds = senderS - rS;
  const sdu = senderU - rU;
  const sdh = senderH - rH;
  const senderDistSq = sds * sds + sdu * sdu + sdh * sdh;
  let senderDist = -1;
  let better = 0;

  const humanS = scratch.humanS;
  const humanU = scratch.humanU;
  const humanH = scratch.humanH;
  for (let i = 0; i < humanCount; i++) {
    const oId = humanId[i] as number;
    if (oId === recipientId || oId === senderId) continue;
    const ds = (humanS[i] as number) - rS;
    const du = (humanU[i] as number) - rU;
    const dh = (humanH[i] as number) - rH;
    const dSq = ds * ds + du * du + dh * dh;
    const diff = dSq - senderDistSq;
    const tol = DIST_SQ_REL_TOL * (dSq + senderDistSq);
    if (diff < -tol) {
      better += 1;
      if (better >= rankLimit) return false;
    } else if (!(diff > tol)) {
      if (senderDist < 0) senderDist = safeDist(Math.hypot(sds, sdu, sdh));
      const oDist = safeDist(Math.hypot(ds, du, dh));
      if (oDist < senderDist || (oDist === senderDist && oId < senderId)) {
        better += 1;
        if (better >= rankLimit) return false;
      }
    }
  }

  if (agentCount > 0) {
    const agentS = scratch.agentS;
    const agentU = scratch.agentU;
    const agentH = scratch.agentH;
    for (let i = 0; i < agentCount; i++) {
      const oId = agentId[i] as number;
      if (oId === recipientId || oId === senderId) continue;
      const ds = (agentS[i] as number) - rS;
      const du = (agentU[i] as number) - rU;
      const dh = (agentH[i] as number) - rH;
      const dSq = ds * ds + du * du + dh * dh;
      const diff = dSq - senderDistSq;
      const tol = DIST_SQ_REL_TOL * (dSq + senderDistSq);
      if (diff < -tol) {
        better += 1;
        if (better >= rankLimit) return false;
      } else if (!(diff > tol)) {
        if (senderDist < 0) senderDist = safeDist(Math.hypot(sds, sdu, sdh));
        const oDist = safeDist(Math.hypot(ds, du, dh));
        if (oDist < senderDist || (oDist === senderDist && oId < senderId)) {
          better += 1;
          if (better >= rankLimit) return false;
        }
      }
    }
  }

  return true;
}

/**
 * Decides whether a pose from `sender` is eligible to send to `recipient` at `nowMs`,
 * returning a bit-exact match to `selectInterestTiers(candidates, hideAgents)` +
 * `lastSent === undefined || nowMs - lastSent >= selection.minIntervalMs`.
 */
export function shouldDeliverByMp3Cadence(
  scratch: BroadcastScratch,
  recipientId: number,
  recipientPose: PosePacket | null,
  recipientIsAgent: boolean,
  hideAgents: boolean,
  senderId: number,
  senderS: number,
  senderU: number,
  senderH: number,
  lastSentMs: number | undefined,
  nowMs: number,
): boolean {
  if (lastSentMs === undefined) return true;
  const elapsedMs = nowMs - lastSentMs;
  if (elapsedMs < TIER1_MS) return false;
  if (elapsedMs >= TIER3_MS) return true;
  const rankLimit = elapsedMs < TIER2_MS ? TIER1_LIMIT : TIER2_LIMIT;
  return isSenderWithinRankLimit(
    scratch,
    recipientId,
    recipientPose,
    recipientIsAgent,
    hideAgents,
    senderId,
    senderS,
    senderU,
    senderH,
    rankLimit,
  );
}

/**
 * Fans out one encoded 44-byte pose frame across all connected WebSockets in a shard using
 * O(1) MP3 cadence short-circuits and early-exit linear rank counting (zero per-recipient allocations).
 */
export function broadcastPoseToShard(
  primaryScratch: BroadcastScratch,
  sockets: readonly DoWebSocketLike[],
  readAttachment: (ws: DoWebSocketLike) => ShardSocketAttachment | null,
  actors: ReadonlyMap<number, BroadcastActorStateLike>,
  getOrCreateActorState: (entityId: number) => BroadcastActorStateLike,
  virtualAgents: ReadonlyMap<string, VirtualAgentSession>,
  senderAtt: Pick<ShardSocketAttachment, 'entityId' | 'actorKind'>,
  encoded: Uint8Array,
  nowMs: number,
): number {
  const scratch = primaryScratch.inUse
    ? createBroadcastScratch(Math.max(sockets.length, 16))
    : primaryScratch;
  scratch.inUse = true;

  try {
    const senderId = senderAtt.entityId;
    const senderIsAgent = senderAtt.actorKind === 'agent';
    let senderFound = false;
    let senderS = 0;
    let senderU = 0;
    let senderH = 0;
    let peerCount = 0;

    const peerWs = scratch.peerWs;
    const peerAtt = scratch.peerAtt;
    const peerState = scratch.peerState;
    const peerPose = scratch.peerPose;

    for (let i = 0; i < sockets.length; i++) {
      const ws = sockets[i] as DoWebSocketLike;
      const att = readAttachment(ws);
      if (!att) continue;
      const st = actors.get(att.entityId);
      const pose = st?.pose ?? null;
      peerWs[peerCount] = ws;
      peerAtt[peerCount] = att;
      peerState[peerCount] = st;
      peerPose[peerCount] = pose;
      peerCount += 1;
      if (pose !== null) {
        if (att.actorKind === 'agent') {
          pushPosedAgent(scratch, att.entityId, pose.sRegionM, pose.uRegionM, pose.h);
        } else {
          pushPosedHuman(scratch, att.entityId, pose.sRegionM, pose.uRegionM, pose.h);
        }
        if (att.entityId === senderId) {
          senderFound = true;
          senderS = pose.sRegionM;
          senderU = pose.uRegionM;
          senderH = pose.h;
        }
      }
    }
    scratch.peerCount = peerCount;

    if (virtualAgents.size > 0) {
      for (const virtualAgent of virtualAgents.values()) {
        const pose = virtualAgent.pose;
        pushPosedAgent(scratch, virtualAgent.entityId, pose.sRegionM, pose.uRegionM, pose.h);
        if (virtualAgent.entityId === senderId) {
          senderFound = true;
          senderS = pose.sRegionM;
          senderU = pose.uRegionM;
          senderH = pose.h;
        }
      }
    }

    if (!senderFound) return 0;

    let delivered = 0;
    for (let i = 0; i < peerCount; i++) {
      const recipientAtt = peerAtt[i] as ShardSocketAttachment;
      const recipientId = recipientAtt.entityId;
      if (recipientId === senderId) continue;
      // Human sovereignty: hideAgents clients receive zero 'agent' pose packets.
      if (recipientAtt.hideAgents && senderIsAgent) continue;

      const recipState = peerState[i] ?? getOrCreateActorState(recipientId);
      const lastSent = recipState.lastSentBySender.get(senderId);
      if (
        !shouldDeliverByMp3Cadence(
          scratch,
          recipientId,
          peerPose[i] ?? null,
          recipientAtt.actorKind === 'agent',
          recipientAtt.hideAgents,
          senderId,
          senderS,
          senderU,
          senderH,
          lastSent,
          nowMs,
        )
      ) {
        continue;
      }
      if (safeSend(peerWs[i] as DoWebSocketLike, encoded)) {
        recipState.lastSentBySender.set(senderId, nowMs);
        delivered += 1;
      }
    }
    return delivered;
  } finally {
    clearBroadcastPeerRefs(scratch);
    scratch.inUse = false;
  }
}

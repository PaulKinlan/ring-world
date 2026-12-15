// Exhaustive differential parity & regression tests for `RegionShardDO` MP3 broadcast rank fast path (#6647).
import { describe, expect, it } from 'vitest';
import {
  clearBroadcastPeerRefs,
  createBroadcastScratch,
  isSenderWithinRankLimit,
  pushPosedAgent,
  pushPosedHuman,
  shouldDeliverByMp3Cadence,
} from './broadcast-rank.ts';
import {
  encodePosePacket,
  type InterestPeerCandidate,
  POSE_PACKET_VERSION,
  type PosePacket,
  selectInterestTiers,
} from './codec.ts';
import { RegionShardDO } from './region-shard-do.ts';
import type { DoStateLike, DoStorageLike, DoWebSocketLike, PresenceActorKind } from './types.ts';

function makePose(overrides: Partial<PosePacket> = {}): PosePacket {
  return {
    version: POSE_PACKET_VERSION,
    actorKind: 'human',
    mode: 'glide',
    emote: 'none',
    entityId: 1,
    simTick: 1,
    sRegionM: 512,
    uRegionM: 512,
    h: 120,
    yawRad: 0,
    pitchRad: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    rs: 0,
    ru: 0,
    ...overrides,
  };
}

class TestSocket implements DoWebSocketLike {
  attachment: unknown = null;
  closed = false;
  closeCode: number | null = null;
  sent: (string | Uint8Array)[] = [];
  failSerialize = false;
  onSend?: (msg: string | Uint8Array) => void;
  deserializeCalls = 0;

  send(message: string | ArrayBuffer | ArrayBufferView): void {
    const out =
      typeof message === 'string'
        ? message
        : message instanceof Uint8Array
          ? new Uint8Array(message)
          : ArrayBuffer.isView(message)
            ? new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
            : new Uint8Array(message);
    this.sent.push(out);
    this.onSend?.(out);
  }

  close(code?: number): void {
    this.closed = true;
    this.closeCode = code ?? 1000;
  }

  serializeAttachment(value: unknown): void {
    if (this.failSerialize) throw new Error('serialize failed');
    this.attachment = structuredClone(value);
  }

  deserializeAttachment(): unknown {
    this.deserializeCalls += 1;
    return structuredClone(this.attachment);
  }
}

function createTestDoState(): DoStateLike & { readonly sockets: Set<TestSocket> } {
  const kv = new Map<string, unknown>();
  const storage: DoStorageLike = {
    async get<T = unknown>(key: string) {
      return kv.get(key) as T | undefined;
    },
    async put(key: string, value: unknown) {
      kv.set(key, value);
    },
    async delete(key: string) {
      return kv.delete(key);
    },
    async setAlarm() {},
  };
  const sockets = new Set<TestSocket>();
  return {
    storage,
    sockets,
    acceptWebSocket(ws: DoWebSocketLike) {
      sockets.add(ws as TestSocket);
    },
    getWebSockets() {
      return [...sockets].filter((s) => !s.closed);
    },
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe('RegionShardDO MP3 broadcast-rank differential parity (#6647)', () => {
  it('matches reference selectInterestTiers bit-for-bit across random swarms, exact ties, near-ties, hideAgents, null recipient pose, and non-finite coords', () => {
    const rng = mulberry32(0x6647_beef);
    const elapsedCases: readonly (number | undefined)[] = [
      undefined,
      -5,
      0,
      99,
      100,
      499,
      500,
      1_999,
      2_000,
      5_000,
    ];
    const nowMs = 50_000;

    interface SyntheticPeer {
      entityId: number;
      actorKind: PresenceActorKind;
      pose: PosePacket | null;
    }

    const scenarios: readonly { name: string; peers: SyntheticPeer[] }[] = [
      // 1. Small & exact boundary sizes (1, 2, 16, 17, 32, 33, 64)
      ...[2, 16, 17, 32, 33, 64].map((n) => ({
        name: `random-${n}`,
        peers: Array.from({ length: n }, (_, i) => ({
          entityId: ((i * 37 + 13) % 500) + 1,
          actorKind: (i % 4 === 0 ? 'agent' : 'human') as PresenceActorKind,
          pose:
            i === 1 && n >= 16
              ? null
              : makePose({
                  entityId: ((i * 37 + 13) % 500) + 1,
                  sRegionM: rng() * 2048,
                  uRegionM: rng() * 2048,
                  h: rng() * 400 - 50,
                }),
        })),
      })),
      // 2. Exact equal-distance ring (forces entityId tie-breaking across all tiers)
      {
        name: 'exact-ties-48',
        peers: [
          {
            entityId: 100,
            actorKind: 'human',
            pose: makePose({ entityId: 100, sRegionM: 1000, uRegionM: 1000, h: 100 }),
          },
          ...Array.from({ length: 47 }, (_, i) => ({
            entityId: 500 - i * 3,
            actorKind: (i % 3 === 0 ? 'agent' : 'human') as PresenceActorKind,
            pose: makePose({
              entityId: 500 - i * 3,
              sRegionM: 1000 + (i % 2 === 0 ? 50 : -50),
              uRegionM: 1000 + (i % 4 < 2 ? 50 : -50),
              h: 100,
            }),
          })),
        ],
      },
      // 3. Sub-ULP / 1e-15 near-ties + float64 dSq overflow (>1e160) exercising exact Math.hypot fallback
      {
        name: 'near-ties-and-overflow-40',
        peers: [
          {
            entityId: 1,
            actorKind: 'human',
            pose: makePose({ entityId: 1, sRegionM: 0, uRegionM: 0, h: 0 }),
          },
          ...Array.from({ length: 39 }, (_, i) => {
            const huge = i >= 34;
            const s = huge ? 1e160 * (1 + (i - 34) * 1e-15) : 100 + i * 1e-13;
            return {
              entityId: i + 2,
              actorKind: (i % 5 === 0 ? 'agent' : 'human') as PresenceActorKind,
              pose: makePose({
                entityId: i + 2,
                sRegionM: i === 38 ? Number.NaN : s,
                uRegionM: huge ? 1e160 : 100,
                h: 0,
              }),
            };
          }),
        ],
      },
    ];

    const scratch = createBroadcastScratch(16); // small initial cap to also verify dynamic growth
    let checks = 0;

    for (const sc of scenarios) {
      // Ensure unique entityIds within scenario
      const seenIds = new Set<number>();
      for (const p of sc.peers) {
        while (seenIds.has(p.entityId)) p.entityId += 1;
        seenIds.add(p.entityId);
      }

      clearBroadcastPeerRefs(scratch);
      for (const p of sc.peers) {
        if (!p.pose) continue;
        if (p.actorKind === 'agent') {
          pushPosedAgent(scratch, p.entityId, p.pose.sRegionM, p.pose.uRegionM, p.pose.h);
        } else {
          pushPosedHuman(scratch, p.entityId, p.pose.sRegionM, p.pose.uRegionM, p.pose.h);
        }
      }

      const recipientIndices = [0, 1, Math.min(2, sc.peers.length - 1), sc.peers.length - 1];
      for (const rIdx of new Set(recipientIndices)) {
        const recipient = sc.peers[rIdx];
        if (!recipient) continue;
        for (const hideAgents of [false, true]) {
          // Reference candidates via selectInterestTiers
          const refCandidates: InterestPeerCandidate[] = [];
          for (const other of sc.peers) {
            if (other.entityId === recipient.entityId || !other.pose) continue;
            const distM = recipient.pose
              ? Math.hypot(
                  other.pose.sRegionM - recipient.pose.sRegionM,
                  other.pose.uRegionM - recipient.pose.uRegionM,
                  other.pose.h - recipient.pose.h,
                )
              : 0;
            refCandidates.push({
              entityId: other.entityId,
              actorKind: other.actorKind,
              distM,
            });
          }
          const refTiers = selectInterestTiers(refCandidates, hideAgents);

          for (const sender of sc.peers) {
            if (sender.entityId === recipient.entityId || !sender.pose) continue;
            if (hideAgents && sender.actorKind === 'agent') continue;
            const refSel = refTiers.get(sender.entityId);
            expect(refSel, `${sc.name} ref missing sender ${sender.entityId}`).toBeDefined();

            for (const elapsed of elapsedCases) {
              const lastSent = elapsed === undefined ? undefined : nowMs - elapsed;
              const expected =
                lastSent === undefined || nowMs - lastSent >= (refSel?.minIntervalMs ?? 0);
              const actual = shouldDeliverByMp3Cadence(
                scratch,
                recipient.entityId,
                recipient.pose,
                recipient.actorKind === 'agent',
                hideAgents,
                sender.entityId,
                sender.pose.sRegionM,
                sender.pose.uRegionM,
                sender.pose.h,
                lastSent,
                nowMs,
              );
              expect(
                actual,
                `${sc.name} r=${recipient.entityId} s=${sender.entityId} hide=${hideAgents} elapsed=${elapsed}`,
              ).toBe(expected);
              checks += 1;
            }
          }
        }
      }
    }

    expect(checks).toBeGreaterThan(15_000);
    // Verify dynamic growth past initial 16 capacity worked cleanly
    expect(scratch.humanId.length).toBeGreaterThanOrEqual(48);
  });

  it('handles dynamic growth beyond MAX_SHARD_ACTORS (300 posed peers) accurately', () => {
    const scratch = createBroadcastScratch(16);
    const senderId = 17;
    for (let i = 1; i <= 300; i++) {
      // Distance equals entityId exactly along S axis
      pushPosedHuman(scratch, i, i, 0, 0);
    }
    const recipPose = makePose({ entityId: 999, sRegionM: 0, uRegionM: 0, h: 0 });
    // Entity 17 is 0-based rank 16 (entities 1..16 are strictly closer) -> NOT < 16, YES < 32
    expect(
      isSenderWithinRankLimit(scratch, 999, recipPose, false, false, senderId, 17, 0, 0, 16),
    ).toBe(false);
    expect(
      isSenderWithinRankLimit(scratch, 999, recipPose, false, false, senderId, 17, 0, 0, 32),
    ).toBe(true);
    // Entity 16 is 0-based rank 15 -> YES < 16
    expect(isSenderWithinRankLimit(scratch, 999, recipPose, false, false, 16, 16, 0, 0, 16)).toBe(
      true,
    );
  });

  it('caches attachments hibernation-safely, protects cache on failed serializeAttachment, handles re-entrant send, and compacts rate window past 64 messages', () => {
    let clock = 10_000;
    const state = createTestDoState();
    const shard = new RegionShardDO(state, { now: () => clock });

    const wsA = new TestSocket();
    const wsB = new TestSocket();
    const wsAgent = new TestSocket();
    shard.attachSocket(wsA, { authorId: 'guest:a', actorKind: 'human', hideAgents: false });
    shard.attachSocket(wsB, { authorId: 'guest:b', actorKind: 'human', hideAgents: false });
    shard.attachSocket(wsAgent, {
      authorId: 'agent:test:bot',
      actorKind: 'agent',
      hideAgents: false,
    });

    // Attachment cache avoids repeated deserializeAttachment() calls across 50 poses
    const beforeDeser = wsA.deserializeCalls + wsB.deserializeCalls + wsAgent.deserializeCalls;
    for (let i = 0; i < 50; i++) {
      clock += 120;
      shard.webSocketMessage(
        wsA,
        encodePosePacket(makePose({ simTick: i + 1, sRegionM: 500 + i * 0.5 })),
      );
    }
    expect(wsA.deserializeCalls + wsB.deserializeCalls + wsAgent.deserializeCalls).toBe(
      beforeDeser,
    );

    // Failed serializeAttachment must NOT mutate cached hideAgents state
    wsB.failSerialize = true;
    clock += 120;
    shard.webSocketMessage(wsB, JSON.stringify({ type: 'set_hide_agents', hideAgents: true }));
    wsB.failSerialize = false;
    const sentBeforeAgent = wsB.sent.length;
    clock += 120;
    shard.webSocketMessage(
      wsAgent,
      encodePosePacket(makePose({ actorKind: 'agent', simTick: 100 })),
    );
    expect(wsB.sent.length).toBe(sentBeforeAgent + 1);

    // Re-entrant ws.send() triggering nested webSocketMessage() must not corrupt scratch
    let reentered = false;
    wsB.onSend = () => {
      if (reentered) return;
      reentered = true;
      clock += 120;
      shard.webSocketMessage(wsB, encodePosePacket(makePose({ simTick: 200, sRegionM: 520 })));
    };
    const wsASentBefore = wsA.sent.length;
    clock += 120;
    shard.webSocketMessage(wsA, encodePosePacket(makePose({ simTick: 201, sRegionM: 525 })));
    wsB.onSend = undefined;
    expect(reentered).toBe(true);
    expect(wsA.sent.length).toBeGreaterThan(wsASentBefore);

    // Sliding rate window past compaction (>64 messages at 10 Hz stay ok, then 21 in <1s warns)
    for (let i = 0; i < 75; i++) {
      clock += 110;
      shard.webSocketMessage(wsA, JSON.stringify({ type: 'ping', ts: i }));
    }
    const lastPong = wsA.sent.at(-1);
    expect(typeof lastPong === 'string' && JSON.parse(lastPong).type === 'pong').toBe(true);

    // Burst 21 messages within 200 ms -> warn on 21st!
    clock += 2_000;
    for (let i = 0; i < 21; i++) {
      clock += 5;
      shard.webSocketMessage(wsA, JSON.stringify({ type: 'ping', ts: i }));
    }
    const warnMsg = wsA.sent.at(-1);
    expect(typeof warnMsg === 'string' && JSON.parse(warnMsg).code === 'rate_limit').toBe(true);

    // Hibernation wake: fresh RegionShardDO instance lazily hydrates attachments once from sockets
    const woken = new RegionShardDO(state, { now: () => clock });
    const wokenDeserBefore = wsA.deserializeCalls;
    clock += 2_000;
    woken.webSocketMessage(wsA, encodePosePacket(makePose({ simTick: 999, sRegionM: 530 })));
    expect(wsA.deserializeCalls).toBe(wokenDeserBefore + 1);
    clock += 120;
    woken.webSocketMessage(wsA, encodePosePacket(makePose({ simTick: 1000, sRegionM: 531 })));
    expect(wsA.deserializeCalls).toBe(wokenDeserBefore + 1);
  });
});

import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../lib/rate-limit.ts';
import {
  clampPoseVelocityEnvelope,
  decodePosePacket,
  encodePosePacket,
  POSE_PACKET_BYTES,
  POSE_PACKET_VERSION,
  type PosePacket,
  selectInterestTiers,
} from './codec.ts';
import { RegionShardDO } from './region-shard-do.ts';
import { RingPresenceDO } from './ring-presence-do.ts';
import {
  type DoStateLike,
  type DoStorageLike,
  type DoWebSocketLike,
  PRESENCE_HEARTBEAT_TTL_MS,
  regionShardDoId,
  ringPresenceDoId,
  SHARD_RATE_KICK_PER_SEC,
  SHARD_RATE_WARN_PER_SEC,
} from './types.ts';

function createMemoryStorage(): DoStorageLike & { nextAlarm: number | null } {
  const kv = new Map<string, unknown>();
  return {
    nextAlarm: null,
    async get<T = unknown>(key: string) {
      return kv.get(key) as T | undefined;
    },
    async put(key: string, value: unknown) {
      kv.set(key, structuredClone(value));
    },
    async delete(key: string) {
      return kv.delete(key);
    },
    async setAlarm(time: number | Date) {
      this.nextAlarm = typeof time === 'number' ? time : time.getTime();
    },
  };
}

class FakeWebSocket implements DoWebSocketLike {
  attachment: unknown = null;
  readonly sentText: string[] = [];
  readonly sentBinary: Uint8Array[] = [];
  closed = false;
  closeCode: number | undefined;
  closeReason: string | undefined;

  send(message: string | ArrayBuffer | ArrayBufferView): void {
    if (typeof message === 'string') {
      this.sentText.push(message);
    } else if (message instanceof ArrayBuffer) {
      this.sentBinary.push(new Uint8Array(message.slice(0)));
    } else {
      this.sentBinary.push(
        new Uint8Array(
          message.buffer.slice(message.byteOffset, message.byteOffset + message.byteLength),
        ),
      );
    }
  }

  close(code?: number, reason?: string): void {
    this.closed = true;
    this.closeCode = code;
    this.closeReason = reason;
  }

  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }

  deserializeAttachment(): unknown {
    return structuredClone(this.attachment);
  }
}

function createFakeDoState(): DoStateLike & {
  readonly storage: ReturnType<typeof createMemoryStorage>;
  readonly sockets: Set<FakeWebSocket>;
  removeSocket(ws: FakeWebSocket): void;
} {
  const storage = createMemoryStorage();
  const sockets = new Set<FakeWebSocket>();
  return {
    storage,
    sockets,
    acceptWebSocket(ws: DoWebSocketLike) {
      sockets.add(ws as FakeWebSocket);
    },
    getWebSockets() {
      return [...sockets].filter((s) => !s.closed);
    },
    removeSocket(ws: FakeWebSocket) {
      sockets.delete(ws);
    },
  };
}

function makePose(overrides: Partial<PosePacket> = {}): PosePacket {
  return {
    version: POSE_PACKET_VERSION,
    actorKind: 'human',
    mode: 'walk',
    emote: 'none',
    entityId: 1,
    simTick: 100,
    sRegionM: 500,
    uRegionM: 500,
    h: 120,
    yawRad: 0.5,
    pitchRad: -0.1,
    vx: 4.5,
    vy: -1.25,
    vz: 0,
    rs: 2,
    ru: -1,
    ...overrides,
  };
}

describe('Phase-2 DO addressing, 44-byte binary pose codec, velocity clamp & MP3 tiers', () => {
  it('computes seam-free Level-5 DO IDs across s = 0 / C and round-trips exact 44-byte poses', () => {
    expect(ringPresenceDoId('Amber-Hollow')).toBe('v1:amber-hollow:presence');
    // 262,144 / 2,048 = 128 exact regions around the ring -> rs=-1 wraps to 127, rs=128 wraps to 0.
    expect(regionShardDoId('amber-hollow', -1, 3, 262_144)).toBe('v1:amber-hollow:127:3');
    expect(regionShardDoId('amber-hollow', 128, -2, 262_144)).toBe('v1:amber-hollow:0:-2');

    const pkt = makePose({ actorKind: 'agent', mode: 'flycycle', emote: 'rally', entityId: 42 });
    const bytes = encodePosePacket(pkt);
    expect(bytes.byteLength).toBe(POSE_PACKET_BYTES);
    const decoded = decodePosePacket(bytes);
    expect(decoded).not.toBeNull();
    expect(decoded?.actorKind).toBe('agent');
    expect(decoded?.mode).toBe('flycycle');
    expect(decoded?.emote).toBe('rally');
    expect(decoded?.entityId).toBe(42);
    expect(decoded?.sRegionM).toBeCloseTo(500, 4);
    expect(decoded?.uRegionM).toBeCloseTo(500, 3);
    expect(decoded?.h).toBeCloseTo(120, 3);
    expect(decoded?.rs).toBe(2);
    expect(decoded?.ru).toBe(-1);

    // Rejects wrong length, bad version, and NaN payloads.
    expect(decodePosePacket(new Uint8Array(43))).toBeNull();
    const badVer = bytes.slice();
    badVer[0] = (badVer[0] ?? 0) | 0xf0;
    expect(decodePosePacket(badVer)).toBeNull();
    const nanBytes = bytes.slice();
    new DataView(nanBytes.buffer).setFloat64(8, Number.NaN, true);
    expect(decodePosePacket(nanBytes)).toBeNull();
  });

  it('clamps impossible teleport spikes via velocity envelope and selects exact MP3 tiers', () => {
    const prev = makePose({ mode: 'walk', sRegionM: 100, uRegionM: 100, h: 10 });
    const teleportAttempt = makePose({ mode: 'walk', sRegionM: 900, uRegionM: 100, h: 10 });
    const res = clampPoseVelocityEnvelope(prev, teleportAttempt, 0.1);
    expect(res.clamped).toBe(true);
    // Max step for walk @ 0.1s = 20 * 0.1 * 1.5 + 12 = 15 m -> 100 + 15 = 115 m.
    expect(res.packet.sRegionM).toBeCloseTo(115, 2);

    const peers = Array.from({ length: 40 }, (_, i) => ({
      entityId: i + 1,
      actorKind: (i % 5 === 0 ? 'agent' : 'human') as 'human' | 'agent',
      distM: (i + 1) * 10,
    }));
    const allTiers = selectInterestTiers(peers, false);
    expect(allTiers.get(1)?.tierHz).toBe(10);
    expect(allTiers.get(16)?.tierHz).toBe(10);
    expect(allTiers.get(17)?.tierHz).toBe(2);
    expect(allTiers.get(32)?.tierHz).toBe(2);
    expect(allTiers.get(33)?.tierHz).toBe(0.5);
    expect(allTiers.get(40)?.tierHz).toBe(0.5);

    const humanOnly = selectInterestTiers(peers, true);
    expect(humanOnly.has(1)).toBe(false); // i=0 was agent
    expect(humanOnly.size).toBe(32);
  });
});

describe('RingPresenceDO coarse heartbeats, privacy, TTL expiry & hideAgents', () => {
  it('defaults to stealth, strips exactPos unless rally, rejects agent spoofing, honors hideAgents, and expires at 180s', async () => {
    let clock = 1_000_000;
    const state = createFakeDoState();
    const presence = new RingPresenceDO(state, {
      ringKey: 'amber-hollow',
      now: () => clock,
      limiter: new RateLimiter(20, 10),
    });

    const postHb = (body: Record<string, unknown>) =>
      presence.fetch(
        new Request('https://do.internal/heartbeat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );

    // Reject human attempting to spoof `agent:` prefix.
    const spoof = await postHb({
      authorId: 'agent:claude:spoof',
      actorKind: 'human',
      sectorKey: 'tavu-mirel',
      activity: 'exploring',
    });
    expect(spoof.status).toBe(400);

    // 1. Default visibility -> 'stealth' (even if exactPos is sent, it must be stripped & hidden from sectors).
    const stealthRes = await postHb({
      authorId: 'guest:stealth-1',
      actorKind: 'human',
      sectorKey: 'tavu-mirel',
      activity: 'exploring',
      exactPos: { ts0: 0, s: 10, u: 5, h: 100 },
    });
    expect(stealthRes.status).toBe(200);
    expect(await stealthRes.json()).toMatchObject({ visibility: 'stealth', exactPosStored: false });

    // 2. Public human -> visible in sector constellation, exactPos stripped.
    const pubRes = await postHb({
      authorId: 'guest:pub-1',
      actorKind: 'human',
      visibility: 'public',
      sectorKey: 'tavu-mirel',
      activity: 'gliding',
      exactPos: { ts0: 0, s: 10, u: 5, h: 100 },
    });
    expect(pubRes.status).toBe(200);
    expect(await pubRes.json()).toMatchObject({ visibility: 'public', exactPosStored: false });

    // 3. Rally AI agent -> visible with exactPos when hideAgents=0, filtered when hideAgents=1.
    const agentRes = await postHb({
      authorId: 'agent:mcp:scout-7',
      actorKind: 'agent',
      visibility: 'rally',
      sectorKey: 'tavu-mirel',
      activity: 'surveying',
      exactPos: { ts0: 1, s: 25, u: -10, h: 140 },
    });
    expect(agentRes.status).toBe(200);
    expect(await agentRes.json()).toMatchObject({ visibility: 'rally', exactPosStored: true });
    expect(state.storage.nextAlarm).toBe(clock + PRESENCE_HEARTBEAT_TTL_MS);

    // GET /constellations (showing agents): 2 total humans (incl stealth), 1 agent, 1 sector with 1 rally point.
    const cAllRes = await presence.fetch(new Request('https://do.internal/constellations'));
    const cAll = (await cAllRes.json()) as {
      totalHumans: number;
      totalAgents: number;
      sectors: { humanCount: number; agentCount: number; rallyPoints: { authorId: string }[] }[];
    };
    expect(cAll.totalHumans).toBe(2);
    expect(cAll.totalAgents).toBe(1);
    expect(cAll.sectors).toHaveLength(1);
    expect(cAll.sectors[0]?.humanCount).toBe(1);
    expect(cAll.sectors[0]?.agentCount).toBe(1);
    expect(cAll.sectors[0]?.rallyPoints).toHaveLength(1);
    expect(JSON.stringify(cAll)).not.toContain('agent:mcp:scout-7');

    // GET /constellations?hideAgents=1: agent count & rally points completely hidden.
    const cHumanRes = await presence.fetch(
      new Request('https://do.internal/constellations?hideAgents=1'),
    );
    const cHuman = (await cHumanRes.json()) as {
      totalHumans: number;
      totalAgents: number;
      sectors: { humanCount: number; agentCount: number; rallyPoints: unknown[] }[];
    };
    expect(cHuman.totalHumans).toBe(2);
    expect(cHuman.totalAgents).toBe(0);
    expect(cHuman.sectors[0]?.agentCount).toBe(0);
    expect(cHuman.sectors[0]?.rallyPoints).toHaveLength(0);

    // Advance past 180s TTL and fire alarm() -> all entries expire cleanly!
    clock += PRESENCE_HEARTBEAT_TTL_MS + 1;
    await presence.alarm();
    const cAfter = await presence.getConstellations(false);
    expect(cAfter.totalHumans).toBe(0);
    expect(cAfter.totalAgents).toBe(0);
    expect(cAfter.sectors).toHaveLength(0);
  });
});

describe('RegionShardDO Hibernation WebSockets, hideAgents, MP3 cadence & rate kicks', () => {
  it('broadcasts 44-byte poses with actorKind anti-spoof, hideAgents filter, readOnly guard, and hibernation restore', () => {
    let clock = 50_000;
    const state = createFakeDoState();
    const shard = new RegionShardDO(state, { now: () => clock });

    const humanWs = new FakeWebSocket();
    const humanHideWs = new FakeWebSocket();
    const agentWs = new FakeWebSocket();
    const roWs = new FakeWebSocket();

    const h1 = shard.attachSocket(humanWs, {
      authorId: 'guest:alice',
      actorKind: 'human',
      hideAgents: false,
    });
    const h2 = shard.attachSocket(humanHideWs, {
      authorId: 'guest:bob',
      actorKind: 'human',
      hideAgents: true,
    });
    const a1 = shard.attachSocket(agentWs, {
      authorId: 'agent:mcp:rover-1',
      actorKind: 'agent',
    });
    shard.attachSocket(roWs, {
      authorId: 'guest:neighbor',
      actorKind: 'human',
      readOnly: true,
    });
    expect(h1 && h2 && a1).toBeTruthy();
    expect(shard.getStatus()).toEqual({
      connected: 4,
      humans: 3,
      agents: 1,
      readOnlySubscribers: 1,
    });

    // Read-only neighbor subscriber cannot publish pose frames.
    shard.webSocketMessage(roWs, encodePosePacket(makePose({ entityId: 99 })));
    expect(roWs.sentText.some((m) => m.includes('"read_only"'))).toBe(true);
    expect(humanWs.sentBinary).toHaveLength(0);

    // Agent tries to spoof actorKind='human' & entityId=999 in raw binary -> shard stamps authoritative agent + entityId!
    const spoofedAgentPose = encodePosePacket(
      makePose({ actorKind: 'human', entityId: 999, sRegionM: 300, uRegionM: 300 }),
    );
    shard.webSocketMessage(agentWs, spoofedAgentPose);

    // humanWs (hideAgents=false) & roWs receive the authoritative stamped agent packet; humanHideWs receives ZERO!
    expect(humanWs.sentBinary).toHaveLength(1);
    expect(roWs.sentBinary).toHaveLength(1);
    expect(humanHideWs.sentBinary).toHaveLength(0);
    expect(agentWs.sentBinary).toHaveLength(0); // never echoed back to sender
    const received = decodePosePacket(humanWs.sentBinary[0] as Uint8Array);
    expect(received?.actorKind).toBe('agent');
    expect(received?.entityId).toBe(a1?.entityId);

    // Simulate DO Hibernation wake: construct a brand-new RegionShardDO over the same DoStateLike!
    const wokeShard = new RegionShardDO(state, { now: () => clock });
    expect(wokeShard.getStatus().connected).toBe(4);
    // Toggle hideAgents off on humanHideWs via JSON control message -> now receives agent poses!
    wokeShard.webSocketMessage(
      humanHideWs,
      JSON.stringify({ type: 'set_hide_agents', hideAgents: false }),
    );
    expect(humanHideWs.sentText.some((m) => m.includes('"hide_agents_ack"'))).toBe(true);

    clock += 150;
    wokeShard.webSocketMessage(
      agentWs,
      encodePosePacket(makePose({ sRegionM: 305, uRegionM: 300 })),
    );
    expect(humanHideWs.sentBinary).toHaveLength(1);

    // Clean disconnect notifies remaining peers with peer_left.
    agentWs.close(1000, 'bye');
    wokeShard.webSocketClose(agentWs);
    expect(humanWs.sentText.some((m) => m.includes(`"peer_left","entityId":${a1?.entityId}`))).toBe(
      true,
    );
  });

  it('enforces MP3 3-tier broadcast cadence across 36 peers and warns above 20/s / kicks above 40/s', () => {
    let clock = 100_000;
    const state = createFakeDoState();
    const shard = new RegionShardDO(state, { now: () => clock });

    const viewerWs = new FakeWebSocket();
    shard.attachSocket(viewerWs, { authorId: 'guest:viewer', actorKind: 'human' });
    shard.webSocketMessage(
      viewerWs,
      encodePosePacket(makePose({ sRegionM: 0, uRegionM: 0, h: 0 })),
    );

    // Attach 35 peers at increasing distances (10 m .. 350 m).
    const peerSockets: FakeWebSocket[] = [];
    for (let i = 1; i <= 35; i++) {
      const ws = new FakeWebSocket();
      shard.attachSocket(ws, { authorId: `guest:p${i}`, actorKind: 'human' });
      shard.webSocketMessage(
        ws,
        encodePosePacket(makePose({ sRegionM: i * 10, uRegionM: 0, h: 0 })),
      );
      peerSockets.push(ws);
    }

    // Clear initial frames on viewer, then advance 200 ms:
    //   - Peer #1 (nearest, Tier 1: 10 Hz / 100 ms) SHOULD deliver at +200 ms.
    //   - Peer #20 (rank 19, Tier 2: 2 Hz / 500 ms) MUST be throttled at +200 ms, delivered at +600 ms.
    //   - Peer #35 (rank 34, Tier 3: 0.5 Hz / 2000 ms) MUST be throttled at +600 ms, delivered at +2100 ms.
    viewerWs.sentBinary.length = 0;
    clock += 200;
    shard.webSocketMessage(
      peerSockets[0] as FakeWebSocket,
      encodePosePacket(makePose({ sRegionM: 11, uRegionM: 0, h: 0 })),
    );
    shard.webSocketMessage(
      peerSockets[19] as FakeWebSocket,
      encodePosePacket(makePose({ sRegionM: 201, uRegionM: 0, h: 0 })),
    );
    shard.webSocketMessage(
      peerSockets[34] as FakeWebSocket,
      encodePosePacket(makePose({ sRegionM: 351, uRegionM: 0, h: 0 })),
    );
    expect(viewerWs.sentBinary).toHaveLength(1);

    clock += 400; // total +600 ms -> Tier 2 unlocks, Tier 3 still gated
    shard.webSocketMessage(
      peerSockets[19] as FakeWebSocket,
      encodePosePacket(makePose({ sRegionM: 202, uRegionM: 0, h: 0 })),
    );
    shard.webSocketMessage(
      peerSockets[34] as FakeWebSocket,
      encodePosePacket(makePose({ sRegionM: 352, uRegionM: 0, h: 0 })),
    );
    expect(viewerWs.sentBinary).toHaveLength(2);

    clock += 1_500; // total +2100 ms -> Tier 3 unlocks
    shard.webSocketMessage(
      peerSockets[34] as FakeWebSocket,
      encodePosePacket(makePose({ sRegionM: 353, uRegionM: 0, h: 0 })),
    );
    expect(viewerWs.sentBinary).toHaveLength(3);

    // Rate-limit test: 1..20 ok, 21..40 warn, 41st kicks with WebSocket 1008.
    const spamWs = new FakeWebSocket();
    shard.attachSocket(spamWs, { authorId: 'guest:spammer', actorKind: 'human' });
    clock += 5_000;
    for (let i = 1; i <= SHARD_RATE_WARN_PER_SEC; i++) {
      shard.webSocketMessage(spamWs, JSON.stringify({ type: 'ping', ts: i }));
    }
    expect(spamWs.sentText.filter((m) => m.includes('"pong"'))).toHaveLength(
      SHARD_RATE_WARN_PER_SEC,
    );
    expect(spamWs.closed).toBe(false);

    // 21st triggers warn frame without closing.
    shard.webSocketMessage(spamWs, JSON.stringify({ type: 'ping', ts: 21 }));
    expect(spamWs.sentText.some((m) => m.includes('"rate_limit"'))).toBe(true);
    expect(spamWs.closed).toBe(false);

    // Push past 40/s -> kicked cleanly with 1008 Policy Violation!
    for (let i = 22; i <= SHARD_RATE_KICK_PER_SEC + 1; i++) {
      shard.webSocketMessage(spamWs, JSON.stringify({ type: 'ping', ts: i }));
    }
    expect(spamWs.closed).toBe(true);
    expect(spamWs.closeCode).toBe(1008);
  });

  it('handles /status, velocity_clamped warnings, invalid upgrade rejection, and RingPresenceDO DELETE /heartbeat', async () => {
    let clock = 200_000;
    const shardState = createFakeDoState();
    const shard = new RegionShardDO(shardState, { now: () => clock });

    const nonUpgrade = await shard.fetch(new Request('https://do.internal/'));
    expect(nonUpgrade.status).toBe(426);

    const statusBefore = await shard.fetch(new Request('https://do.internal/status'));
    expect(statusBefore.status).toBe(200);
    expect(await statusBefore.json()).toEqual({
      connected: 0,
      humans: 0,
      agents: 0,
      readOnlySubscribers: 0,
    });

    const runnerWs = new FakeWebSocket();
    const observerWs = new FakeWebSocket();
    shard.attachSocket(runnerWs, { authorId: 'guest:runner', actorKind: 'human' });
    shard.attachSocket(observerWs, { authorId: 'guest:observer', actorKind: 'human' });

    shard.webSocketMessage(
      runnerWs,
      encodePosePacket(makePose({ mode: 'walk', sRegionM: 100, uRegionM: 100, h: 10 })),
    );
    clock += 100;
    // Attempt 900 m instant jump in walk mode -> velocity_clamped warning emitted and broadcast clamped!
    shard.webSocketMessage(
      runnerWs,
      encodePosePacket(makePose({ mode: 'walk', sRegionM: 1000, uRegionM: 100, h: 10 })),
    );
    expect(runnerWs.sentText.some((m) => m.includes('"velocity_clamped"'))).toBe(true);
    const clampedPkt = decodePosePacket(observerWs.sentBinary[1] as Uint8Array);
    expect(clampedPkt?.sRegionM).toBeLessThan(120);

    // RingPresenceDO DELETE /heartbeat cleanly removes a signed-off explorer.
    const presState = createFakeDoState();
    const presence = new RingPresenceDO(presState, {
      ringKey: 'amber-hollow',
      now: () => clock,
      limiter: new RateLimiter(10, 10),
    });
    await presence.fetch(
      new Request('https://do.internal/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authorId: 'guest:leaving',
          actorKind: 'human',
          visibility: 'public',
          sectorKey: 'tavu-mirel',
          activity: 'exploring',
        }),
      }),
    );
    expect((await presence.getConstellations()).totalHumans).toBe(1);
    const delRes = await presence.fetch(
      new Request('https://do.internal/heartbeat?authorId=guest:leaving', { method: 'DELETE' }),
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true, removed: true });
    expect((await presence.getConstellations()).totalHumans).toBe(0);
  });
});

describe('Presence DO & Codec hardening (malformed frames, UTF-8 byte caps, bounds, alarms & headers)', () => {
  it('hardens decodePosePacket/encodePosePacket/clampPoseVelocityEnvelope against non-buffers, offset DataViews, invalid actorKind, and prototype keys', () => {
    const pkt = makePose({ actorKind: 'human', mode: 'glide', entityId: 7 });
    const bytes = encodePosePacket(pkt);

    // Offset DataView inside a larger ArrayBuffer decodes cleanly.
    const padded = new Uint8Array(64);
    padded.set(bytes, 8);
    const dv = new DataView(padded.buffer, 8, POSE_PACKET_BYTES);
    expect(decodePosePacket(dv)?.entityId).toBe(7);

    // Truncated, oversized, null, undefined, and non-buffer objects return null (never throw).
    expect(decodePosePacket(new Uint8Array(POSE_PACKET_BYTES + 1))).toBeNull();
    expect(decodePosePacket(new Uint8Array(0))).toBeNull();
    expect(decodePosePacket(null)).toBeNull();
    expect(decodePosePacket(undefined)).toBeNull();
    expect(decodePosePacket({ byteLength: 44 })).toBeNull();

    // Invalid actorKind throws RangeError instead of silently encoding 'human'.
    expect(() => encodePosePacket({ ...pkt, actorKind: 'spoof' as unknown as 'human' })).toThrow(
      RangeError,
    );

    // Prototype-key mode in clampPoseVelocityEnvelope never produces NaN coordinates.
    const prev = makePose({ sRegionM: 100, uRegionM: 100, h: 10 });
    const protoNext = makePose({
      mode: 'constructor' as unknown as PosePacket['mode'],
      sRegionM: 900,
      uRegionM: 100,
      h: 10,
    });
    const clamped = clampPoseVelocityEnvelope(prev, protoNext, 0.1);
    expect(clamped.clamped).toBe(true);
    expect(Number.isFinite(clamped.packet.sRegionM)).toBe(true);
    expect(clamped.packet.sRegionM).toBeCloseTo(115, 2);
  });

  it('enforces UTF-8 byte caps, warns on invalid/prototype JSON controls, isolates broken sockets, and honors boolean query params + headers', async () => {
    let clock = 500_000;
    const state = createFakeDoState();
    const shard = new RegionShardDO(state, { now: () => clock });

    const senderWs = new FakeWebSocket();
    const goodViewerWs = new FakeWebSocket();
    const brokenViewerWs = new FakeWebSocket();
    brokenViewerWs.send = () => {
      throw new Error('broken pipe');
    };

    shard.attachSocket(senderWs, { authorId: 'guest:sender', actorKind: 'human' });
    shard.attachSocket(goodViewerWs, { authorId: 'guest:viewer', actorKind: 'human' });
    shard.attachSocket(brokenViewerWs, { authorId: 'guest:broken', actorKind: 'human' });

    // Multibyte UTF-8 text (>4096 bytes despite <=4096 UTF-16 code units) rejected with frame_too_large!
    const multiBytePayload = JSON.stringify({ type: 'ping', pad: '€'.repeat(1_500) });
    expect(multiBytePayload.length).toBeLessThan(4_096);
    expect(new TextEncoder().encode(multiBytePayload).byteLength).toBeGreaterThan(4_096);
    shard.webSocketMessage(senderWs, multiBytePayload);
    expect(senderWs.sentText.at(-1)).toContain('"frame_too_large"');

    // Invalid JSON control shapes (array, primitive, prototype type, non-boolean hideAgents) emit invalid_control.
    for (const badCtrl of [
      '[]',
      'null',
      '42',
      JSON.stringify({ type: 'constructor' }),
      JSON.stringify({ type: '__proto__' }),
      JSON.stringify({ type: 'set_hide_agents', hideAgents: 'yes' }),
    ]) {
      shard.webSocketMessage(senderWs, badCtrl);
      expect(senderWs.sentText.at(-1)).toContain('"invalid_control"');
    }

    // Corrupted / non-buffer binary payload warns invalid_pose instead of throwing.
    shard.webSocketMessage(senderWs, { invalid: true });
    expect(senderWs.sentText.at(-1)).toContain('"invalid_pose"');

    // Broken recipient socket never throws or inflates broadcast counts.
    clock += 1_500;
    const pushed = shard.pushAgentPose({
      authorId: 'agent:gemini:probe-1',
      form: 'explorer',
      pos: { ts0: 0, s: 100, u: 100, h: 12 },
      yawRad: 0,
      pitchRad: 0,
    });
    expect(pushed.ok).toBe(true);
    if (pushed.ok) {
      // senderWs + goodViewerWs receive the frame; brokenViewerWs throws and is NOT counted!
      expect(pushed.broadcastedTo).toBe(2);
    }

    // Corrupted attachment (spoofed agent without agent: prefix) is cleanly closed with 1008.
    const spoofedWs = new FakeWebSocket();
    spoofedWs.attachment = {
      entityId: 99,
      authorId: 'not-an-agent',
      actorKind: 'agent',
      readOnly: false,
      hideAgents: false,
    };
    shard.webSocketMessage(spoofedWs, JSON.stringify({ type: 'ping' }));
    expect(spoofedWs.closed).toBe(true);
    expect(spoofedWs.closeCode).toBe(1008);

    // /status, /internal/agent-leave 415, and 405 responses carry Cache-Control: no-store & nosniff.
    const statusRes = await shard.fetch(new Request('https://do.internal/status'));
    expect(statusRes.headers.get('Cache-Control')).toBe('no-store');
    expect(statusRes.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const badCtLeave = await shard.fetch(
      new Request('https://do.internal/internal/agent-leave', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ authorId: 'agent:gemini:probe-1' }),
      }),
    );
    expect(badCtLeave.status).toBe(415);
    expect(badCtLeave.headers.get('Cache-Control')).toBe('no-store');
    expect(badCtLeave.headers.get('X-Content-Type-Options')).toBe('nosniff');

    // WebSocket upgrade accepts hideAgents=true & readOnly=true consistently with HTTP routes.
    const capturedServer = new FakeWebSocket();
    const shardUpgrade = new RegionShardDO(createFakeDoState(), {
      now: () => clock,
      createSocketPair: () => ({ client: {}, server: capturedServer }),
    });
    try {
      await shardUpgrade.fetch(
        new Request(
          'https://do.internal/?authorId=guest:bool-check&actorKind=human&hideAgents=true&readOnly=true',
          { headers: { Upgrade: 'websocket' } },
        ),
      );
    } catch {
      // Node's global Response rejects status 101 outside workerd; attachment was already serialized.
    }
    expect(capturedServer.attachment).toMatchObject({
      authorId: 'guest:bool-check',
      hideAgents: true,
      readOnly: true,
    });
  });

  it('hardens RingPresenceDO exactPos bounds, Content-Type 415, DELETE validation + alarm cleanup, hideAgents=true, and storage hydration', async () => {
    const clock = 700_000;
    let alarmDeletes = 0;
    const baseState = createFakeDoState();
    const state = {
      ...baseState,
      storage: {
        ...baseState.storage,
        async deleteAlarm() {
          baseState.storage.nextAlarm = null;
          alarmDeletes += 1;
        },
      },
    };
    const presence = new RingPresenceDO(state, {
      ringKey: 'amber-hollow',
      now: () => clock,
      limiter: new RateLimiter(20, 10),
    });

    // Missing/wrong Content-Type rejected with 415 + no-store + nosniff.
    const badCt = await presence.fetch(
      new Request('https://do.internal/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: '{}',
      }),
    );
    expect(badCt.status).toBe(415);
    expect(badCt.headers.get('Cache-Control')).toBe('no-store');
    expect(badCt.headers.get('X-Content-Type-Options')).toBe('nosniff');

    // Out-of-bounds exactPos (1e300, int32-overflow ts0, impossible elevation) rejected with 400.
    for (const badPos of [
      { ts0: 0x80000000, s: 0, u: 0, h: 10 },
      { ts0: 0, s: 1e300, u: 0, h: 10 },
      { ts0: 0, s: 0, u: -1e300, h: 10 },
      { ts0: 0, s: 0, u: 0, h: 600_000 },
      { ts0: 0, s: 0, u: 0, h: -25_000 },
    ]) {
      const res = await presence.fetch(
        new Request('https://do.internal/heartbeat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            authorId: 'guest:rally-bad',
            actorKind: 'human',
            visibility: 'rally',
            sectorKey: 'tavu-mirel',
            activity: 'exploring',
            exactPos: badPos,
          }),
        }),
      );
      expect(res.status).toBe(400);
    }

    // Valid agent rally heartbeat + GET /constellations?hideAgents=true hides agents & sets nosniff.
    const okAgent = await presence.fetch(
      new Request('https://do.internal/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authorId: 'agent:gemini:rally-1',
          actorKind: 'agent',
          visibility: 'rally',
          sectorKey: 'tavu-mirel',
          activity: 'surveying',
          exactPos: { ts0: -0, s: -0, u: -0, h: 100 },
        }),
      }),
    );
    expect(okAgent.status).toBe(200);
    expect(okAgent.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const hiddenRes = await presence.fetch(
      new Request('https://do.internal/constellations?hideAgents=true'),
    );
    expect(hiddenRes.status).toBe(200);
    expect(hiddenRes.headers.get('Cache-Control')).toBe('no-store');
    expect(hiddenRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(((await hiddenRes.json()) as { totalAgents: number }).totalAgents).toBe(0);

    // DELETE /heartbeat rejects malformed authorId (400) and clears alarm when last heartbeat removed!
    const badDel = await presence.fetch(
      new Request('https://do.internal/heartbeat?authorId=__proto__', { method: 'DELETE' }),
    );
    expect(badDel.status).toBe(400);

    const okDel = await presence.fetch(
      new Request('https://do.internal/heartbeat?authorId=agent:gemini:rally-1', {
        method: 'DELETE',
      }),
    );
    expect(okDel.status).toBe(200);
    expect(alarmDeletes).toBe(1);

    // Storage hydration drops corrupted/NaN-timestamp records and strips leaked exactPos on stealth records.
    await state.storage.put('v1:heartbeats', [
      {
        authorId: 'guest:nan-ghost',
        actorKind: 'human',
        visibility: 'public',
        sectorKey: 'tavu-mirel',
        activity: 'exploring',
        updatedAtMs: Number.NaN,
      },
      {
        authorId: 'guest:stealth-leak',
        actorKind: 'human',
        visibility: 'stealth',
        sectorKey: 'tavu-mirel',
        activity: 'exploring',
        exactPos: { ts0: 1, s: 2, u: 3, h: 4 },
        updatedAtMs: clock,
      },
    ]);
    const reloaded = new RingPresenceDO(state, { ringKey: 'amber-hollow', now: () => clock });
    const afterReload = await reloaded.getConstellations(false);
    expect(afterReload.totalHumans).toBe(1);
    expect(afterReload.sectors).toHaveLength(0);

    // Invalid Request URLs return 400 JSON cleanly, and NaN byteOffset is rejected in encodePosePacket.
    const badUrlRes = await reloaded.fetch({
      url: 'not a url',
      method: 'GET',
      headers: new Headers(),
    } as unknown as Request);
    expect(badUrlRes.status).toBe(400);
    expect(() =>
      encodePosePacket(
        {
          version: 1,
          actorKind: 'human',
          mode: 'walk',
          emote: 'none',
          entityId: 1,
          simTick: 1,
          sRegionM: 10,
          uRegionM: 10,
          h: 0,
          yawRad: 0,
          pitchRad: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          rs: 0,
          ru: 0,
        },
        new Uint8Array(64),
        Number.NaN,
      ),
    ).toThrow(RangeError);

    // Transient storage.get error in RingPresenceDO does not poison #loaded permanently.
    let failFirst = true;
    const flakyState = createFakeDoState();
    await flakyState.storage.put('v1:heartbeats', [
      {
        authorId: 'guest:recover',
        actorKind: 'human',
        visibility: 'public',
        sectorKey: 'tavu-mirel',
        activity: 'exploring',
        updatedAtMs: clock,
      },
    ]);
    const origGet = flakyState.storage.get.bind(flakyState.storage);
    flakyState.storage.get = async <T>(key: string): Promise<T | undefined> => {
      if (failFirst) {
        failFirst = false;
        throw new Error('transient storage blip');
      }
      return origGet<T>(key);
    };
    const flakyPresence = new RingPresenceDO(flakyState, {
      ringKey: 'amber-hollow',
      now: () => clock,
    });
    await expect(flakyPresence.getConstellations(false)).rejects.toThrow(/transient/);
    const recovered = await flakyPresence.getConstellations(false);
    expect(recovered.totalHumans).toBe(1);
  });

  it('rejects server-minted agent owner names on RingPresenceDO heartbeats/WS and RegionShardDO WS upgrades (#5570)', async () => {
    const serverMinted = 'agent:p_0123456789abcdef0123456789abcdef:1';
    const presState = createFakeDoState();
    const presence = new RingPresenceDO(presState, {
      ringKey: 'amber-hollow',
      now: () => 1_000_000,
      limiter: new RateLimiter(20, 10),
    });

    for (const actorKind of ['human', 'agent'] as const) {
      const hbRes = await presence.fetch(
        new Request('https://do.internal/heartbeat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            authorId: serverMinted,
            actorKind,
            visibility: 'public',
            sectorKey: 'tavu-mirel',
            activity: 'exploring',
          }),
        }),
      );
      expect(hbRes.status, `RingPresenceDO POST /heartbeat ${actorKind}`).toBe(400);

      const wsRes = await presence.fetch(
        new Request(
          `https://do.internal/ws?authorId=${encodeURIComponent(serverMinted)}&actorKind=${actorKind}`,
          { headers: { Upgrade: 'websocket' } },
        ),
      );
      expect(wsRes.status, `RingPresenceDO GET /ws ${actorKind}`).toBe(400);
    }

    const shard = new RegionShardDO(createFakeDoState(), { now: () => 1_000_000 });
    for (const actorKind of ['human', 'agent'] as const) {
      const wsRes = await shard.fetch(
        new Request(
          `https://do.internal/ws?authorId=${encodeURIComponent(serverMinted)}&actorKind=${actorKind}`,
          { headers: { Upgrade: 'websocket' } },
        ),
      );
      expect(wsRes.status, `RegionShardDO GET /ws ${actorKind}`).toBe(400);
    }
  });
});

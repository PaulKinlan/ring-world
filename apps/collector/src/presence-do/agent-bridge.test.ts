import { describe, expect, it } from 'vitest';
import {
  HEADLESS_AGENT_MIN_INTERVAL_MS,
  HEADLESS_AGENT_TTL_MS,
  INTERNAL_AGENT_LEAVE_PATH,
  INTERNAL_AGENT_POSE_PATH,
  pushAgentPoseToShard,
  ringPosToShardRegion,
  validateHeadlessAgentPoseInput,
} from './agent-bridge.ts';
import { decodePosePacket, POSE_PACKET_BYTES, POSE_PACKET_VERSION } from './codec.ts';
import { RegionShardDO } from './region-shard-do.ts';
import type { DoStateLike, DoStorageLike, DoWebSocketLike } from './types.ts';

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

  close(): void {
    this.closed = true;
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
} {
  const storage = createMemoryStorage();
  const sockets = new Set<FakeWebSocket>();
  return {
    storage,
    acceptWebSocket(ws: DoWebSocketLike) {
      sockets.add(ws as FakeWebSocket);
    },
    getWebSockets() {
      return [...sockets].filter((s) => !s.closed);
    },
  };
}

describe('Headless MCP -> RegionShardDO 3D Presence Bridge validation', () => {
  it('validates agent:<provider>:<slug>, maps forms to PoseMode, and computes wrap-safe Level-5 region coords', () => {
    const okExplorer = validateHeadlessAgentPoseInput({
      authorId: 'agent:gemini:scout-1',
      form: 'explorer',
      pos: { ts0: 0, s: 120.5, u: 45.25, h: 14.5 },
      yawRad: 1.2,
      pitchRad: -0.25,
      velS: 4.5,
      velU: -1.25,
      velH: 0,
    });
    expect(okExplorer.ok).toBe(true);
    if (okExplorer.ok) {
      expect(okExplorer.value.mode).toBe('walk');
      expect(okExplorer.value.rs).toBe(0);
      expect(okExplorer.value.ru).toBe(0);
      expect(okExplorer.value.sRegionM).toBeCloseTo(120.5, 4);
      expect(okExplorer.value.uRegionM).toBeCloseTo(45.25, 4);
    }

    const okFlycycle = validateHeadlessAgentPoseInput({
      authorId: 'agent:claude:rider-2',
      form: 'flycycle',
      pos: { ts0: 4096, s: 10, u: -10, h: 250 },
      yawRad: 0,
      pitchRad: 0,
      circumferenceM: 262_144,
    });
    expect(okFlycycle.ok).toBe(true);
    if (okFlycycle.ok) {
      expect(okFlycycle.value.mode).toBe('flycycle');
      expect(okFlycycle.value.rs).toBe(0);
      expect(okFlycycle.value.ru).toBe(-1);
      expect(okFlycycle.value.uRegionM).toBeCloseTo(2038, 4);
    }

    const okShip = validateHeadlessAgentPoseInput({
      authorId: 'agent:codex:helm-9',
      form: 'ship',
      pos: { ts0: 32, s: 0, u: 0, h: 5 },
      yawRad: 0,
      pitchRad: 0,
    });
    expect(okShip.ok).toBe(true);
    if (okShip.ok) {
      expect(okShip.value.mode).toBe('ship');
      expect(okShip.value.rs).toBe(1);
    }

    // Wrap-safe ring coordinate equivalence across s = 0 and s = C
    expect(ringPosToShardRegion({ ts0: 4096, s: 5, u: 0, h: 0 }, 262_144)).toEqual(
      ringPosToShardRegion({ ts0: 0, s: 5, u: 0, h: 0 }, 262_144),
    );
  });

  it('rejects human spoofing, invalid agent IDs, invalid forms, and non-finite kinematics', () => {
    expect(
      validateHeadlessAgentPoseInput({
        authorId: 'human-explorer',
        form: 'explorer',
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        yawRad: 0,
        pitchRad: 0,
      }).ok,
    ).toBe(false);

    expect(
      validateHeadlessAgentPoseInput({
        authorId: 'agent:gemini:scout-1',
        actorKind: 'human',
        form: 'explorer',
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        yawRad: 0,
        pitchRad: 0,
      }).ok,
    ).toBe(false);

    expect(
      validateHeadlessAgentPoseInput({
        authorId: 'agent:gemini:scout-1',
        form: 'teleport-mech',
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        yawRad: 0,
        pitchRad: 0,
      }).ok,
    ).toBe(false);

    expect(
      validateHeadlessAgentPoseInput({
        authorId: 'agent:gemini:scout-1',
        form: 'explorer',
        pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
        yawRad: 0,
        pitchRad: 0,
      }).ok,
    ).toBe(false);
  });
});

describe('RegionShardDO Headless MCP 3D Presence Bridge runtime', () => {
  it('broadcasts exact 44-byte binary pose packets to human WS viewers and enforces 10 Hz rate limiting', async () => {
    let nowMs = 1_700_000_000_000;
    const state = createFakeDoState();
    const shard = new RegionShardDO(state, { now: () => nowMs });

    const humanViewer = new FakeWebSocket();
    const hiddenViewer = new FakeWebSocket();
    const humanAtt = shard.attachSocket(humanViewer, {
      authorId: 'explorer-ada',
      actorKind: 'human',
      hideAgents: false,
    });
    shard.attachSocket(hiddenViewer, {
      authorId: 'explorer-quiet',
      actorKind: 'human',
      hideAgents: true,
    });
    expect(humanAtt?.entityId).toBe(1);

    // Push headless agent pose via typed RPC helper (POST /internal/agent-pose)
    const first = await pushAgentPoseToShard(shard, {
      authorId: 'agent:gemini:scout-1',
      form: 'flycycle',
      pos: { ts0: 2, s: 32, u: 48, h: 64 },
      yawRad: 0.75,
      pitchRad: -0.1,
      velS: 18.5,
      velU: 2.25,
      velH: 0.5,
      emote: 'survey',
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.entityId).toBeGreaterThan(2); // Does not collide with WS entityIds 1 & 2
    expect(first.mode).toBe('flycycle');
    expect(first.broadcastedTo).toBe(1);
    expect(first.expiresAtMs).toBe(nowMs + HEADLESS_AGENT_TTL_MS);
    expect(state.storage.nextAlarm).toBe(nowMs + HEADLESS_AGENT_TTL_MS);

    // Human viewer received exact 44-byte binary pose packet; hideAgents viewer received 0
    expect(hiddenViewer.sentBinary).toHaveLength(0);
    expect(humanViewer.sentBinary).toHaveLength(1);
    const frame = humanViewer.sentBinary[0];
    expect(frame?.byteLength).toBe(POSE_PACKET_BYTES);
    const decoded = decodePosePacket(frame as Uint8Array);
    expect(decoded).not.toBeNull();
    expect(decoded?.version).toBe(POSE_PACKET_VERSION);
    expect(decoded?.actorKind).toBe('agent');
    expect(decoded?.entityId).toBe(first.entityId);
    expect(decoded?.mode).toBe('flycycle');
    expect(decoded?.emote).toBe('survey');
    expect(decoded?.sRegionM).toBeCloseTo(160, 2);
    expect(decoded?.uRegionM).toBeCloseTo(48, 2);
    expect(decoded?.h).toBeCloseTo(64, 2);
    expect(decoded?.vx).toBeCloseTo(18.5, 1);

    // Strict 10 Hz rate limit rejects push after 50 ms (< 100 ms)
    nowMs += 50;
    const tooFast = await pushAgentPoseToShard(shard, {
      authorId: 'agent:gemini:scout-1',
      form: 'flycycle',
      pos: { ts0: 2, s: 33, u: 48, h: 64 },
      yawRad: 0.75,
      pitchRad: -0.1,
    });
    expect(tooFast.ok).toBe(false);
    if (!tooFast.ok) {
      expect(tooFast.status).toBe(429);
      expect(tooFast.code).toBe('rate_limited');
      expect(tooFast.retryAfterMs).toBe(50);
    }
    expect(humanViewer.sentBinary).toHaveLength(1);

    // Push at exact 100 ms interval succeeds and reuses same stable entityId
    nowMs += HEADLESS_AGENT_MIN_INTERVAL_MS - 50;
    const second = await pushAgentPoseToShard(shard, {
      authorId: 'agent:gemini:scout-1',
      form: 'flycycle',
      pos: { ts0: 2, s: 34, u: 48, h: 64 },
      yawRad: 0.8,
      pitchRad: -0.1,
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.entityId).toBe(first.entityId);
      expect(second.broadcastedTo).toBe(1);
    }
    expect(humanViewer.sentBinary).toHaveLength(2);
  });

  it('suppresses agent frames and emits immediate peer_left when viewer toggles set_hide_agents: true', async () => {
    let nowMs = 1_700_000_000_000;
    const state = createFakeDoState();
    const shard = new RegionShardDO(state, { now: () => nowMs });

    const humanViewer = new FakeWebSocket();
    shard.attachSocket(humanViewer, {
      authorId: 'explorer-ada',
      actorKind: 'human',
      hideAgents: false,
    });

    const pushed = await pushAgentPoseToShard(shard, {
      authorId: 'agent:claude:walker-1',
      form: 'explorer',
      pos: { ts0: 0, s: 100, u: 100, h: 12 },
      yawRad: 0,
      pitchRad: 0,
    });
    expect(pushed.ok).toBe(true);
    if (!pushed.ok) return;
    expect(humanViewer.sentBinary).toHaveLength(1);

    // Toggle hideAgents ON -> immediate hide_agents_ack + peer_left for the virtual agent
    humanViewer.sentText.length = 0;
    shard.webSocketMessage(
      humanViewer,
      JSON.stringify({ type: 'set_hide_agents', hideAgents: true }),
    );
    const msgs = humanViewer.sentText.map(
      (s) => JSON.parse(s) as { type: string; entityId?: number },
    );
    expect(msgs).toContainEqual({ type: 'hide_agents_ack', hideAgents: true });
    expect(msgs).toContainEqual({ type: 'peer_left', entityId: pushed.entityId });

    // Subsequent agent pose is completely suppressed
    nowMs += 200;
    const suppressed = await pushAgentPoseToShard(shard, {
      authorId: 'agent:claude:walker-1',
      form: 'explorer',
      pos: { ts0: 0, s: 102, u: 100, h: 12 },
      yawRad: 0,
      pitchRad: 0,
    });
    expect(suppressed.ok).toBe(true);
    if (suppressed.ok) expect(suppressed.broadcastedTo).toBe(0);
    expect(humanViewer.sentBinary).toHaveLength(1);

    // Toggle hideAgents back OFF -> next pose delivers immediately
    nowMs += 200;
    shard.webSocketMessage(
      humanViewer,
      JSON.stringify({ type: 'set_hide_agents', hideAgents: false }),
    );
    const resumed = await pushAgentPoseToShard(shard, {
      authorId: 'agent:claude:walker-1',
      form: 'explorer',
      pos: { ts0: 0, s: 104, u: 100, h: 12 },
      yawRad: 0,
      pitchRad: 0,
    });
    expect(resumed.ok).toBe(true);
    if (resumed.ok) expect(resumed.broadcastedTo).toBe(1);
    expect(humanViewer.sentBinary).toHaveLength(2);
  });

  it('sweeps idle virtual agents cleanly after 15 s TTL via alarm() and supports explicit /internal/agent-leave', async () => {
    let nowMs = 1_700_000_000_000;
    const state = createFakeDoState();
    const shard = new RegionShardDO(state, { now: () => nowMs });

    const visibleHuman = new FakeWebSocket();
    const hiddenHuman = new FakeWebSocket();
    shard.attachSocket(visibleHuman, {
      authorId: 'explorer-ada',
      actorKind: 'human',
      hideAgents: false,
    });
    shard.attachSocket(hiddenHuman, {
      authorId: 'explorer-quiet',
      actorKind: 'human',
      hideAgents: true,
    });

    const a1 = await pushAgentPoseToShard(shard, {
      authorId: 'agent:gemini:idle-1',
      form: 'explorer',
      pos: { ts0: 0, s: 50, u: 50, h: 10 },
      yawRad: 0,
      pitchRad: 0,
    });
    const a2 = await pushAgentPoseToShard(shard, {
      authorId: 'agent:claude:leave-2',
      form: 'ship',
      pos: { ts0: 0, s: 80, u: 50, h: 10 },
      yawRad: 0,
      pitchRad: 0,
    });
    expect(a1.ok && a2.ok).toBe(true);
    if (!a1.ok || !a2.ok) return;
    expect(shard.getVirtualAgentCount()).toBe(2);
    expect(shard.getStatus().agents).toBe(2);

    // Explicit POST /internal/agent-leave removes a2 immediately and emits peer_left
    visibleHuman.sentText.length = 0;
    hiddenHuman.sentText.length = 0;
    const leaveRes = await shard.fetch(
      new Request(`https://region-shard.internal${INTERNAL_AGENT_LEAVE_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ authorId: 'agent:claude:leave-2' }),
      }),
    );
    expect(leaveRes.status).toBe(200);
    expect(await leaveRes.json()).toMatchObject({ ok: true, removed: true });
    expect(visibleHuman.sentText.map((s) => JSON.parse(s))).toContainEqual({
      type: 'peer_left',
      entityId: a2.entityId,
    });
    expect(hiddenHuman.sentText).toHaveLength(0);
    expect(shard.getVirtualAgentCount()).toBe(1);

    // Just before 15 s TTL (14,999 ms): alarm() leaves a1 active
    visibleHuman.sentText.length = 0;
    nowMs += HEADLESS_AGENT_TTL_MS - 1;
    await shard.alarm();
    expect(shard.getVirtualAgentCount()).toBe(1);
    expect(visibleHuman.sentText).toHaveLength(0);

    // At exact 15 s TTL (15,000 ms): alarm() sweeps a1 and emits peer_left
    nowMs += 1;
    await shard.alarm();
    expect(shard.getVirtualAgentCount()).toBe(0);
    expect(shard.getStatus().agents).toBe(0);
    expect(visibleHuman.sentText.map((s) => JSON.parse(s))).toContainEqual({
      type: 'peer_left',
      entityId: a1.entityId,
    });
    expect(hiddenHuman.sentText).toHaveLength(0);
  });

  it('clamps implausible headless teleport jumps and validates HTTP method/content-type/size', async () => {
    let nowMs = 1_700_000_000_000;
    const state = createFakeDoState();
    const shard = new RegionShardDO(state, { now: () => nowMs });
    const viewer = new FakeWebSocket();
    shard.attachSocket(viewer, { authorId: 'explorer-ada', actorKind: 'human' });

    await pushAgentPoseToShard(shard, {
      authorId: 'agent:gemini:walker',
      form: 'explorer',
      pos: { ts0: 0, s: 100, u: 100, h: 10 },
      yawRad: 0,
      pitchRad: 0,
    });
    nowMs += 200;
    // Attempt 900 m instant jump in 0.2 s while walking (max 20 m/s) -> velocity-clamped!
    const jumped = await pushAgentPoseToShard(shard, {
      authorId: 'agent:gemini:walker',
      form: 'explorer',
      pos: { ts0: 0, s: 1_000, u: 100, h: 10 },
      yawRad: 0,
      pitchRad: 0,
    });
    expect(jumped.ok).toBe(true);
    if (jumped.ok) expect(jumped.clamped).toBe(true);
    const decoded = decodePosePacket(viewer.sentBinary[1] as Uint8Array);
    expect(decoded?.sRegionM).toBeLessThan(150);

    // HTTP method/content-type/size guards
    expect(
      (await shard.fetch(new Request(`https://region-shard.internal${INTERNAL_AGENT_POSE_PATH}`)))
        .status,
    ).toBe(405);
    expect(
      (
        await shard.fetch(
          new Request(`https://region-shard.internal${INTERNAL_AGENT_POSE_PATH}`, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain' },
            body: '{}',
          }),
        )
      ).status,
    ).toBe(415);
    expect(
      (
        await shard.fetch(
          new Request(`https://region-shard.internal${INTERNAL_AGENT_POSE_PATH}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: 'x'.repeat(5_000),
          }),
        )
      ).status,
    ).toBe(413);
  });
});

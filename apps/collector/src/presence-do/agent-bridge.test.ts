import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { emitAgentPresencePose } from '../mcp/presence-hook.ts';
import { queryChunkEdits } from '../shared-edits/store.ts';
import { chunkAndRegionForPos } from '../shared-edits/validate.ts';
import { INTERNAL_AGENT_EDIT_PATH } from '../sidekick-do/shared/public.ts';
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
import { isValidAttachment, isValidPersistedVirtualAgent } from './shard-helpers.ts';
import {
  type DoStateLike,
  type DoStorageLike,
  type DoWebSocketLike,
  validatePresenceAuthor,
  validateTrustedAgentAuthor,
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

describe('RegionShardDO hibernation & int32/float32 bounds regressions', () => {
  function createPersistentDoHarness() {
    const kv = new Map<string, unknown>();
    const sockets: {
      sent: (string | Uint8Array)[];
      attachment: unknown;
      closed: boolean;
      send(msg: string | ArrayBuffer | ArrayBufferView): void;
      close(): void;
      serializeAttachment(v: unknown): void;
      deserializeAttachment(): unknown;
    }[] = [];
    let lastAlarmMs: number | null = null;
    let alarmDeletes = 0;

    const state = {
      storage: {
        async get<T = unknown>(key: string): Promise<T | undefined> {
          const val = kv.get(key);
          return val === undefined ? undefined : (structuredClone(val) as T);
        },
        async put<T = unknown>(key: string, value: T): Promise<void> {
          kv.set(key, structuredClone(value));
        },
        async delete(key: string): Promise<boolean> {
          return kv.delete(key);
        },
        async setAlarm(scheduledTime: number | Date): Promise<void> {
          lastAlarmMs = typeof scheduledTime === 'number' ? scheduledTime : scheduledTime.getTime();
        },
        async deleteAlarm(): Promise<void> {
          lastAlarmMs = null;
          alarmDeletes += 1;
        },
      },
      acceptWebSocket(ws: (typeof sockets)[number]) {
        sockets.push(ws);
      },
      getWebSockets() {
        return sockets.filter((s) => !s.closed);
      },
    };

    const makeSocket = () => ({
      sent: [] as (string | Uint8Array)[],
      attachment: null as unknown,
      closed: false,
      send(msg: string | ArrayBuffer | ArrayBufferView) {
        if (typeof msg === 'string') {
          this.sent.push(msg);
        } else if (msg instanceof ArrayBuffer) {
          this.sent.push(new Uint8Array(msg.slice(0)));
        } else {
          this.sent.push(
            new Uint8Array(msg.buffer.slice(msg.byteOffset, msg.byteOffset + msg.byteLength)),
          );
        }
      },
      close() {
        this.closed = true;
      },
      serializeAttachment(v: unknown) {
        this.attachment = structuredClone(v);
      },
      deserializeAttachment() {
        return this.attachment;
      },
    });

    return {
      state,
      makeSocket,
      getLastAlarmMs: () => lastAlarmMs,
      getAlarmDeletes: () => alarmDeletes,
    };
  }

  it('returns HTTP 400 (never RangeError/500) on out-of-range int32/f32/circumference inputs', async () => {
    const harness = createPersistentDoHarness();
    const shard = new RegionShardDO(harness.state, { now: () => 1_000 });

    const basePose = {
      authorId: 'agent:claude:bounds-probe',
      form: 'explorer',
      pos: { ts0: 0, s: 100, u: 25, h: 10 },
      yawRad: 0,
      pitchRad: 0,
    };

    const badPayloads: unknown[] = [
      { ...basePose, pos: { ts0: 0, s: 100, u: 1e18, h: 10 } },
      { ...basePose, pos: { ts0: 0, s: 100, u: -1e18, h: 10 } },
      { ...basePose, pos: { ts0: 0x80000000, s: 100, u: 25, h: 10 } },
      { ...basePose, pos: { ts0: 0, s: 1e308, u: 25, h: 10 } },
      { ...basePose, circumferenceM: 1e16 },
    ];

    for (const payload of badPayloads) {
      const res = await shard.fetch(
        new Request('https://region-shard.internal/internal/agent-pose', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as { ok: boolean; code: string; error: string };
      expect(body.ok).toBe(false);
      expect(body.code).toBe('invalid_input');
      expect(body.error.length).toBeGreaterThan(0);
    }
  });

  it('persists virtual agents across DO hibernation, avoids entityId collisions, and sweeps ghost avatars on alarm/leave', async () => {
    let nowMs = 10_000;
    const harness = createPersistentDoHarness();
    const humanWs = harness.makeSocket();

    const shard1 = new RegionShardDO(harness.state, { now: () => nowMs });
    const humanAtt = shard1.attachSocket(humanWs, {
      authorId: 'human:paul',
      actorKind: 'human',
    });
    expect(humanAtt?.entityId).toBe(1);

    const firstPose = await pushAgentPoseToShard(shard1, {
      authorId: 'agent:claude:hibernator',
      form: 'flycycle',
      pos: { ts0: 0, s: 250, u: 40, h: 20 },
      yawRad: 0.4,
      pitchRad: 0,
    });
    expect(firstPose.ok).toBe(true);
    if (!firstPose.ok) throw new Error('expected first pose to succeed');
    expect(firstPose.entityId).toBe(2);

    // Simulate Durable Object eviction & cold wake on a brand-new instance backed by the same storage.
    nowMs += 20;
    const shard2 = new RegionShardDO(harness.state, { now: () => nowMs });

    const statusRes = await shard2.fetch(new Request('https://region-shard.internal/status'));
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({
      connected: 1,
      humans: 1,
      agents: 1,
      readOnlySubscribers: 0,
    });

    // 10 Hz rate limit state survives hibernation.
    const tooFast = await pushAgentPoseToShard(shard2, {
      authorId: 'agent:claude:hibernator',
      form: 'flycycle',
      pos: { ts0: 0, s: 251, u: 40, h: 20 },
      yawRad: 0.4,
      pitchRad: 0,
    });
    expect(tooFast).toMatchObject({ ok: false, status: 429, code: 'rate_limited' });

    // Valid follow-up pose keeps the same entityId and advances without entityId collision.
    nowMs += 200;
    const secondPose = await pushAgentPoseToShard(shard2, {
      authorId: 'agent:claude:hibernator',
      form: 'flycycle',
      pos: { ts0: 0, s: 255, u: 40, h: 20 },
      yawRad: 0.5,
      pitchRad: 0,
    });
    expect(secondPose.ok).toBe(true);
    if (secondPose.ok) expect(secondPose.entityId).toBe(2);

    // A new WebSocket client joining after hibernation never collides with entityId 2.
    const human2Ws = harness.makeSocket();
    const shard2Upgrade = new RegionShardDO(harness.state, { now: () => nowMs });
    await shard2Upgrade.fetch(new Request('https://region-shard.internal/status'));
    const human2Att = shard2Upgrade.attachSocket(human2Ws, {
      authorId: 'human:guest',
      actorKind: 'human',
    });
    expect(human2Att?.entityId).toBe(3);
    const welcome2 = JSON.parse(human2Ws.sent[0] as string) as { type: string; entityId: number };
    expect(welcome2.type).toBe('welcome');
    expect(welcome2.entityId).toBe(3);

    // Hibernated explicit leave broadcasts peer_left and clears agent from persistent storage.
    const leaveRes = await shard2Upgrade.fetch(
      new Request('https://region-shard.internal/internal/agent-leave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ authorId: 'agent:claude:hibernator' }),
      }),
    );
    expect(leaveRes.status).toBe(200);
    expect(await leaveRes.json()).toEqual({
      ok: true,
      authorId: 'agent:claude:hibernator',
      removed: true,
    });
    expect(
      humanWs.sent.some(
        (m) => typeof m === 'string' && m.includes('"peer_left"') && m.includes('"entityId":2'),
      ),
    ).toBe(true);

    // Re-spawn a second agent, hibernate, advance past 15s TTL, and wake directly via alarm().
    nowMs += 200;
    const shard3 = new RegionShardDO(harness.state, { now: () => nowMs });
    const thirdPose = await pushAgentPoseToShard(shard3, {
      authorId: 'agent:codex:ghost-check',
      form: 'explorer',
      pos: { ts0: 0, s: 300, u: 50, h: 12 },
      yawRad: 0,
      pitchRad: 0,
    });
    expect(thirdPose.ok).toBe(true);
    const ghostEntityId = thirdPose.ok ? thirdPose.entityId : -1;
    expect(ghostEntityId).toBe(4);
    expect(harness.getLastAlarmMs()).toBe(nowMs + 15_000);

    nowMs += 15_001;
    const shard4 = new RegionShardDO(harness.state, { now: () => nowMs });
    await shard4.alarm();

    expect(
      humanWs.sent.some(
        (m) =>
          typeof m === 'string' &&
          m.includes('"peer_left"') &&
          m.includes(`"entityId":${ghostEntityId}`),
      ),
    ).toBe(true);
    expect(harness.getAlarmDeletes()).toBeGreaterThanOrEqual(1);

    const finalStatus = await shard4.fetch(new Request('https://region-shard.internal/status'));
    expect(await finalStatus.json()).toEqual({
      connected: 2,
      humans: 2,
      agents: 0,
      readOnlySubscribers: 0,
    });
  });
});

describe('Server-minted agent owner validation in trusted agent bridge (#5570)', () => {
  const VALID_SERVER_MINTED = 'agent:p_0123456789abcdef0123456789abcdef:1';
  const VALID_SLOT_12 = 'agent:p_fedcba9876543210fedcba9876543210:12';

  it('accepts agent:p_<32 lowercase hex>:<slot> only in trusted agent validation and rejects forged/malformed variants', () => {
    expect(validateTrustedAgentAuthor(VALID_SERVER_MINTED)).toEqual({
      authorId: VALID_SERVER_MINTED,
      actorKind: 'agent',
    });
    expect(validateTrustedAgentAuthor(VALID_SLOT_12)).toEqual({
      authorId: VALID_SLOT_12,
      actorKind: 'agent',
    });
    expect(
      validatePresenceAuthor(VALID_SERVER_MINTED, 'agent', { allowServerMintedAgent: true }),
    ).toEqual({
      authorId: VALID_SERVER_MINTED,
      actorKind: 'agent',
    });

    // Default validatePresenceAuthor and human paths must ALWAYS reject server-minted agent IDs.
    expect(validatePresenceAuthor(VALID_SERVER_MINTED, 'agent')).toBeNull();
    expect(validatePresenceAuthor(VALID_SERVER_MINTED, 'human')).toBeNull();
    expect(
      validatePresenceAuthor(VALID_SERVER_MINTED, 'human', { allowServerMintedAgent: true }),
    ).toBeNull();

    // Public human author bounds (1..64 chars) remain unchanged.
    expect(validatePresenceAuthor('p_0123456789abcdef0123456789abcdef', 'human')).toEqual({
      authorId: 'p_0123456789abcdef0123456789abcdef',
      actorKind: 'human',
    });
    expect(validatePresenceAuthor('a'.repeat(64), 'human')).toEqual({
      authorId: 'a'.repeat(64),
      actorKind: 'human',
    });
    expect(validatePresenceAuthor('a'.repeat(65), 'human')).toBeNull();

    // Forged / malformed server-minted agent owners must be rejected even on the trusted bridge.
    const invalidIds = [
      'agent:p_0123456789abcdef0123456789abcdef:0', // slot 0
      'agent:p_0123456789abcdef0123456789abcdef:01', // leading zero
      'agent:p_0123456789abcdef0123456789abcdef:-1', // negative slot
      'agent:p_0123456789abcdef0123456789abcdef:scout', // non-numeric slot
      'agent:p_0123456789abcdef0123456789abcdef:1:extra', // extra colon
      'agent:p_0123456789ABCDEF0123456789abcdef:1', // uppercase hex
      'agent:p_0123456789abcdef0123456789abcde:1', // 31 hex chars
      'agent:p_0123456789abcdef0123456789abcdef0:1', // 33 hex chars
      'agent:p_0123456789abcdef0123456789abcdeg:1', // non-hex char
      'agent:q_0123456789abcdef0123456789abcdef:1', // wrong prefix
      'agent:p-0123456789abcdef0123456789abcdef:1', // hyphen instead of underscore
      'agent:p_0123456789abcdef0123456789abcdef:1234567', // > 6 digits
      'agent:arbitrary_provider_longer_than_24c:1', // non-p_ provider > 24 chars
      'AGENT:p_0123456789abcdef0123456789abcdef:1', // uppercase prefix
      'p_0123456789abcdef0123456789abcdef:1', // missing agent: prefix
    ];
    for (const badId of invalidIds) {
      expect(validateTrustedAgentAuthor(badId), badId).toBeNull();
      expect(
        validateHeadlessAgentPoseInput({
          authorId: badId,
          form: 'explorer',
          pos: { ts0: 0, s: 10, u: 10, h: 5 },
          yawRad: 0,
          pitchRad: 0,
        }).ok,
        badId,
      ).toBe(false);
    }

    // The Worker now authenticates delegated agents before the DO creates the attachment.
    const attachment = {
      entityId: 1,
      authorId: VALID_SERVER_MINTED,
      actorKind: 'agent',
      readOnly: false,
      hideAgents: false,
    };
    expect(isValidAttachment(attachment)).toBe(true);
    expect(isValidAttachment({ ...attachment, actorKind: 'human' })).toBe(false);
    for (const authorId of invalidIds) {
      expect(isValidAttachment({ ...attachment, authorId }), authorId).toBe(false);
    }
  });

  it('supports server-minted agent owners end-to-end across emitAgentPresencePose, DO hibernation, and /internal/agent-leave', async () => {
    let nowMs = 1_700_000_000_000;
    const state = createFakeDoState();
    const shard = new RegionShardDO(state, { now: () => nowMs });

    const visibleViewer = new FakeWebSocket();
    const hiddenViewer = new FakeWebSocket();
    shard.attachSocket(visibleViewer, {
      authorId: 'explorer-ada',
      actorKind: 'human',
      hideAgents: false,
    });
    shard.attachSocket(hiddenViewer, {
      authorId: 'explorer-quiet',
      actorKind: 'human',
      hideAgents: true,
    });

    // Forward through MCP presence-hook (emitAgentPresencePose) -> POST /internal/agent-pose.
    const fakeEnv = {
      REGION_SHARD_DO: {
        idFromName: (name: string) =>
          ({ name, toString: () => name }) as unknown as DurableObjectId,
        get: () => shard as unknown as DurableObjectStub,
      },
    } as unknown as Env;
    const emitted = await emitAgentPresencePose(
      {
        ringKey: 'amber-hollow',
        authorId: VALID_SERVER_MINTED,
        mode: 'flycycle',
        pos: { ts0: 1, s: 40, u: 25, h: 18 },
        yawRad: 0.5,
        pitchRad: -0.05,
        circumferenceM: 262_144,
      },
      fakeEnv,
    );
    expect(emitted.emitted).toBe(true);
    expect(visibleViewer.sentBinary).toHaveLength(1);
    expect(hiddenViewer.sentBinary).toHaveLength(0);
    const decoded = decodePosePacket(visibleViewer.sentBinary[0] as Uint8Array);
    expect(decoded?.actorKind).toBe('agent');
    expect(decoded?.mode).toBe('flycycle');
    expect(shard.getVirtualAgentCount()).toBe(1);

    // Persisted virtual agent record preserves full 42-char server-minted authorId and passes hydration guard.
    const persisted = await state.storage.get<{ agents: unknown[] }>('presence:virtualAgents:v1');
    expect(persisted?.agents).toHaveLength(1);
    const persistedAgent = persisted?.agents[0];
    expect(isValidPersistedVirtualAgent(persistedAgent)).toBe(true);
    expect((persistedAgent as { authorId?: string } | undefined)?.authorId).toBe(
      VALID_SERVER_MINTED,
    );

    // Cold wake on a new RegionShardDO instance preserves entityId and 10 Hz rate limit.
    nowMs += 40;
    const wokenShard = new RegionShardDO(state, { now: () => nowMs });
    const rateLimited = await pushAgentPoseToShard(wokenShard, {
      authorId: VALID_SERVER_MINTED,
      form: 'flycycle',
      pos: { ts0: 1, s: 41, u: 25, h: 18 },
      yawRad: 0.5,
      pitchRad: -0.05,
    });
    expect(rateLimited).toMatchObject({ ok: false, status: 429, code: 'rate_limited' });

    nowMs += HEADLESS_AGENT_MIN_INTERVAL_MS;
    const updated = await pushAgentPoseToShard(wokenShard, {
      authorId: VALID_SERVER_MINTED,
      form: 'flycycle',
      pos: { ts0: 1, s: 45, u: 25, h: 18 },
      yawRad: 0.6,
      pitchRad: 0,
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.authorId).toBe(VALID_SERVER_MINTED);
    expect(updated.entityId).toBe(decoded?.entityId);

    // Forged server-minted ID is rejected with 400 on /internal/agent-leave.
    const badLeave = await wokenShard.fetch(
      new Request(`https://region-shard.internal${INTERNAL_AGENT_LEAVE_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ authorId: 'agent:p_0123456789ABCDEF0123456789abcdef:1' }),
      }),
    );
    expect(badLeave.status).toBe(400);

    // Valid /internal/agent-leave removes the server-minted virtual agent and broadcasts peer_left.
    visibleViewer.sentText.length = 0;
    const leaveRes = await wokenShard.fetch(
      new Request(`https://region-shard.internal${INTERNAL_AGENT_LEAVE_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ authorId: VALID_SERVER_MINTED }),
      }),
    );
    expect(leaveRes.status).toBe(200);
    expect(await leaveRes.json()).toEqual({
      ok: true,
      authorId: VALID_SERVER_MINTED,
      removed: true,
    });
    expect(wokenShard.getVirtualAgentCount()).toBe(0);
    expect(visibleViewer.sentText.map((s) => JSON.parse(s))).toContainEqual({
      type: 'peer_left',
      entityId: updated.entityId,
    });
  });

  it('handles POST /internal/agent-edit, persists to D1 shared_edit_ops, enforces protected/private guards, and honors hideAgents WS broadcasts (#5808)', async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const sql = readFileSync(
      join(here, '..', '..', 'migrations', '2026-12-09-shared-edits.sql'),
      'utf8',
    );
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(sql);
    const wrap = (query: string, params: unknown[]): D1PreparedStatement =>
      ({
        bind: (...next: unknown[]) => wrap(query, next),
        first: async <T = unknown>() =>
          (sqlite.prepare(query).get(...(params as never[])) as T | undefined) ?? null,
        all: async <T = unknown>() => {
          const results = sqlite.prepare(query).all(...(params as never[])) as T[];
          return {
            results,
            success: true,
            meta: {
              changed_db: false,
              changes: 0,
              duration: 0,
              last_row_id: 0,
              rows_read: results.length,
              rows_written: 0,
              size_after: 0,
            },
          };
        },
        run: async () => {
          const info = sqlite.prepare(query).run(...(params as never[]));
          return {
            results: [],
            success: true,
            meta: {
              changed_db: Number(info.changes) > 0,
              changes: Number(info.changes),
              duration: 0,
              last_row_id: Number(info.lastInsertRowid),
              rows_read: 0,
              rows_written: Number(info.changes),
              size_after: 0,
            },
          };
        },
      }) as unknown as D1PreparedStatement;
    const db = { prepare: (q: string) => wrap(q, []) } as unknown as D1Database;

    try {
      const noDbShard = new RegionShardDO(createFakeDoState(), { now: () => 5_000 });
      const getMethod = await noDbShard.fetch(
        new Request(`https://region-shard.internal${INTERNAL_AGENT_EDIT_PATH}`, { method: 'GET' }),
      );
      expect(getMethod.status).toBe(405);
      const noDbPost = await noDbShard.fetch(
        new Request(`https://region-shard.internal${INTERNAL_AGENT_EDIT_PATH}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }),
      );
      expect(noDbPost.status).toBe(503);

      const state = createFakeDoState();
      const shard = new RegionShardDO(state, {
        env: {
          OBS_DB: db,
          ISOLATION_MODE: 'enforce',
          ENV: 'dev',
          ASSETS: { fetch: async () => new Response('ok') },
        },
        now: () => 10_000,
      });
      const visibleViewer = new FakeWebSocket();
      const hiddenViewer = new FakeWebSocket();
      shard.attachSocket(visibleViewer, {
        authorId: 'guest:visible',
        actorKind: 'human',
        hideAgents: false,
        readOnly: false,
      });
      shard.attachSocket(hiddenViewer, {
        authorId: 'guest:hidden',
        actorKind: 'human',
        hideAgents: true,
        readOnly: false,
      });

      const pos = { ts0: 2, s: 25, u: 120, h: 14.5 };
      const { chunk, rs, ru } = chunkAndRegionForPos(pos, 262_144);
      const opBody = {
        worldScope: 'shared',
        ringKey: 'amber-hollow',
        circumferenceM: 262_144,
        ownerId: 'p_0123456789abcdef0123456789abcdef',
        leaseVersion: 1,
        kind: 'dig',
        action: 'flatten',
        entityId: 'sidekick-1-1',
        clientOpId: 'sk-flatten-1',
        authorId: VALID_SERVER_MINTED,
        authorKind: 'agent',
        simTimeS: 2,
        rs,
        ru,
        chunkX: chunk.chunkX,
        chunkY: chunk.chunkY,
        chunkZ: chunk.chunkZ,
        payload: { pos, radiusM: 1.5, strength: 0.75, targetHM: 14.5 },
        sidekickMeta: {
          originalBrushKind: 'flatten',
          targetHM: 14.5,
          taskId: 't-1',
          commandId: 'c-1',
          opSeq: 1,
        },
      };

      const privRes = await shard.fetch(
        new Request(`https://region-shard.internal${INTERNAL_AGENT_EDIT_PATH}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...opBody, worldScope: 'private' }),
        }),
      );
      expect(privRes.status).toBe(403);

      const okRes = await shard.fetch(
        new Request(`https://region-shard.internal${INTERNAL_AGENT_EDIT_PATH}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(opBody),
        }),
      );
      expect(okRes.status).toBe(201);
      const okJson = (await okRes.json()) as {
        ok: boolean;
        seq: number;
        broadcastedTo: number;
      };
      expect(okJson.ok).toBe(true);
      expect(okJson.broadcastedTo).toBe(1);

      const visibleEdits = visibleViewer.sentText
        .map(
          (s) =>
            JSON.parse(s) as {
              type: string;
              seq?: number;
              sidekickMeta?: { targetHM?: number };
            },
        )
        .filter((m) => m.type === 'shared_edit_accepted');
      const hiddenEdits = hiddenViewer.sentText
        .map((s) => JSON.parse(s) as { type: string })
        .filter((m) => m.type === 'shared_edit_accepted');
      expect(visibleEdits).toHaveLength(1);
      expect(hiddenEdits).toHaveLength(0);
      expect(visibleEdits[0]?.seq).toBe(okJson.seq);
      expect(visibleEdits[0]?.sidekickMeta?.targetHM).toBe(14.5);

      // Idempotent duplicate retry returns 200 without duplicating D1 row or WebSocket broadcast
      const dupRes = await shard.fetch(
        new Request(`https://region-shard.internal${INTERNAL_AGENT_EDIT_PATH}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(opBody),
        }),
      );
      expect(dupRes.status).toBe(200);
      const dupJson = (await dupRes.json()) as { duplicate: boolean; broadcastedTo: number };
      expect(dupJson.duplicate).toBe(true);
      expect(dupJson.broadcastedTo).toBe(0);
      expect(
        visibleViewer.sentText.filter(
          (s) => (JSON.parse(s) as { type: string }).type === 'shared_edit_accepted',
        ),
      ).toHaveLength(1);

      const stored = await queryChunkEdits(db, 'amber-hollow', chunk);
      expect(stored.ops).toHaveLength(1);
      expect(stored.ops[0]?.authorId).toBe(VALID_SERVER_MINTED);
    } finally {
      sqlite.close();
    }
  });
});

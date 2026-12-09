import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachLivePresence,
  EXPLORER_AVATARS_EVENT,
  LIVE_PRESENCE_EVENT,
  shouldToggleLivePresencePill,
} from './boot.ts';
import {
  createLivePresenceClient,
  type ExplorerAvatarsPayload,
  type LivePresenceStatus,
} from './client.ts';
import {
  decodePosePacket,
  encodePosePacket,
  POSE_PACKET_BYTES,
  type PosePacket,
  posePacketFromJson,
  posePacketToRingPos,
  poseSendIntervalMs,
  poseSendRateHz,
  ringPosToRegionLocal,
  type WebSocketLike,
  WS_CONNECTING,
  WS_OPEN,
} from './wire.ts';

class MockWebSocket implements WebSocketLike {
  readyState = WS_CONNECTING;
  binaryType = 'blob';
  readonly sentText: string[] = [];
  readonly sentBinary: Uint8Array[] = [];
  closed = false;
  readonly url: string;
  readonly #listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, listener: (ev: unknown) => void): void {
    let set = this.#listeners.get(type);
    if (!set) {
      set = new Set();
      this.#listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (ev: unknown) => void): void {
    this.#listeners.get(type)?.delete(listener);
  }

  send(data: string | ArrayBufferLike | Uint8Array): void {
    if (typeof data === 'string') {
      this.sentText.push(data);
    } else if (data instanceof Uint8Array) {
      this.sentBinary.push(data.slice());
    } else {
      this.sentBinary.push(new Uint8Array(data).slice());
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = WS_OPEN;
    this.#emit('open', {});
  }

  receiveBinary(bytes: Uint8Array): void {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    this.#emit('message', { data: ab });
  }

  receiveJson(payload: unknown): void {
    this.#emit('message', { data: JSON.stringify(payload) });
  }

  #emit(type: string, ev: unknown): void {
    for (const fn of [...(this.#listeners.get(type) ?? [])]) {
      fn(ev);
    }
  }
}

describe('web/live-presence — 44-byte binary pose codec & region geometry', () => {
  it('round-trips human & agent 44-byte binary poses and rejects malformed frames', () => {
    const agentPose: PosePacket = {
      actorKind: 'agent',
      mode: 'flycycle',
      emote: 'survey',
      entityId: 4096,
      simTick: 123_456,
      rs: 127,
      ru: -3,
      sRegionM: 1984.25,
      uRegionM: 102.5,
      h: 245.75,
      yaw: 1.5708,
      pitch: -0.25,
      vx: 38.4,
      vy: -2.15,
      vz: 4.5,
    };

    const bytes = encodePosePacket(agentPose);
    expect(bytes.byteLength).toBe(POSE_PACKET_BYTES);
    const decoded = decodePosePacket(bytes);
    expect(decoded).not.toBeNull();
    expect(decoded?.actorKind).toBe('agent');
    expect(decoded?.mode).toBe('flycycle');
    expect(decoded?.emote).toBe('survey');
    expect(decoded?.entityId).toBe(4096);
    expect(decoded?.simTick).toBe(123_456);
    expect(decoded?.rs).toBe(127);
    expect(decoded?.ru).toBe(-3);
    expect(decoded?.sRegionM).toBeCloseTo(1984.25, 6);
    expect(decoded?.uRegionM).toBeCloseTo(102.5, 4);
    expect(decoded?.h).toBeCloseTo(245.75, 4);
    expect(decoded?.yaw).toBeCloseTo(1.5708, 3);
    expect(decoded?.pitch).toBeCloseTo(-0.25, 3);
    expect(decoded?.vx).toBeCloseTo(38.4, 2);
    expect(decoded?.vy).toBeCloseTo(-2.15, 2);
    expect(decoded?.vz).toBeCloseTo(4.5, 2);

    // Truncated / bad-version / NaN rejection.
    expect(decodePosePacket(bytes.subarray(0, 43))).toBeNull();
    const badVer = bytes.slice();
    badVer[0] = (badVer[0] ?? 0) ^ 0x03;
    expect(decodePosePacket(badVer)).toBeNull();
    expect(() => encodePosePacket({ ...agentPose, sRegionM: Number.NaN })).toThrow(RangeError);
    expect(posePacketFromJson({ actorKind: 'bad', mode: 'walk' })).toBeNull();

    // Exact Level-5 region <-> RingPos round-trip across great-ring wrap.
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const pos = posePacketToRingPos(decoded as PosePacket, spec.circumferenceM);
    const back = ringPosToRegionLocal(pos, spec.circumferenceM);
    expect(back.rs).toBe(127);
    expect(back.ru).toBe(-3);
    expect(back.sRegionM).toBeCloseTo(1984.25, 4);
    expect(back.uRegionM).toBeCloseTo(102.5, 3);

    // Adaptive send cadence rates (10 Hz walk, 15 Hz craft, 0 Hz idle).
    expect(poseSendRateHz('walk', true)).toBe(10);
    expect(poseSendRateHz('flycycle', true)).toBe(15);
    expect(poseSendRateHz('ship', true)).toBe(15);
    expect(poseSendRateHz('walk', false)).toBe(0);
    expect(poseSendIntervalMs('walk', false)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('web/live-presence — shard routing, privacy defaults, cadence & hideAgents', () => {
  it('stays 100% network-silent on /r/ solo worlds', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const sockets: MockWebSocket[] = [];
    const client = createLivePresenceClient({
      ringKey: ringKey(spec),
      circumferenceM: spec.circumferenceM,
      sharedMode: false,
      createSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });
    client.setVisibility('public');
    client.tick({ pos: { ts0: 0, s: 10, u: 10, h: 5 }, yaw: 0, pitch: 0 });
    expect(sockets).toHaveLength(0);
    expect(client.status().sharedMode).toBe(false);
    client.stop();
  });

  it('defaults to stealth, connects RingPresenceDO + active shard + 3 wrap-safe border neighbors, and adapts send cadence', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const rk = ringKey(spec);
    const sockets: MockWebSocket[] = [];
    let now = 10_000;
    const avatarEvents: ExplorerAvatarsPayload[] = [];

    const client = createLivePresenceClient({
      ringKey: rk,
      circumferenceM: spec.circumferenceM,
      sharedMode: true,
      origin: 'https://arcward.app',
      localEntityId: 42,
      nowMs: () => now,
      createSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      onAvatarsChange: (p) => avatarEvents.push(p),
    });

    // Privacy default MUST be `'stealth'`.
    expect(client.status().visibility).toBe('stealth');

    // Stand near (0, 0) corner (< 256 m from both s=0 wrap edge and u=0 edge):
    // expects 1 RingPresenceDO + 1 active shard (0:0) + 3 read-only border neighbors = 5 sockets.
    const cornerSample = {
      pos: { ts0: 0, s: 20, u: 20, h: 12 },
      yaw: 0.2,
      pitch: 0,
      vx: 3,
      mode: 'walk' as const,
    };
    client.tick(cornerSample);

    expect(sockets).toHaveLength(5);
    const presenceWs = sockets.find((s) => s.url.includes('/presence/ws'));
    const activeShardWs = sockets.find(
      (s) => s.url.includes('/shard/0/0/ws') && !s.url.includes('ro=1'),
    );
    const neighborShards = sockets.filter((s) => s.url.includes('ro=1'));
    expect(presenceWs).toBeDefined();
    expect(activeShardWs).toBeDefined();
    expect(neighborShards).toHaveLength(3);
    expect(sockets.every((s) => s.binaryType === 'arraybuffer')).toBe(true);

    for (const ws of sockets) ws.open();

    // Still in `'stealth'`: zero binary pose frames sent even while moving; heartbeat omits (rs, ru).
    now += 200;
    client.tick(cornerSample);
    expect(activeShardWs?.sentBinary).toHaveLength(0);
    const heartbeats = (presenceWs?.sentText ?? [])
      .map((t) => JSON.parse(t) as Record<string, unknown>)
      .filter((m) => m.type === 'heartbeat');
    expect(heartbeats).toHaveLength(1);
    expect(heartbeats[0]?.visibility).toBe('stealth');
    expect(heartbeats[0]?.rs).toBeUndefined();

    // Explicit opt-in to `'public'` begins 10 Hz walk pose broadcasts (100 ms interval).
    client.setVisibility('public');
    client.tick(cornerSample);
    expect(activeShardWs?.sentBinary).toHaveLength(1);
    now += 50; // < 100 ms walk interval -> throttled
    client.tick(cornerSample);
    expect(activeShardWs?.sentBinary).toHaveLength(1);
    now += 60; // >= 100 ms -> sends 2nd packet
    client.tick(cornerSample);
    expect(activeShardWs?.sentBinary).toHaveLength(2);

    // Switching to flycycle lifts cadence to 15 Hz (~67 ms).
    now += 70;
    client.tick({ ...cornerSample, mode: 'flycycle', vx: 30 });
    expect(activeShardWs?.sentBinary).toHaveLength(3);

    // Idle hibernation (> 1,500 ms motionless) drops send rate to 0 Hz.
    const stillSample = { pos: { ts0: 0, s: 20, u: 20, h: 12 }, yaw: 0.2, pitch: 0, vx: 0 };
    now += 200;
    client.tick(stillSample); // resets lastLocalSample at stillSample
    const countBeforeIdle = activeShardWs?.sentBinary.length ?? 0;
    now += 2_000;
    client.tick(stillSample);
    expect(client.status().idling).toBe(true);
    expect(activeShardWs?.sentBinary.length).toBe(countBeforeIdle);

    // Receive 1 remote human binary pose + 1 remote AI agent binary pose; verify hideAgents toggle.
    const remoteHuman = encodePosePacket({
      actorKind: 'human',
      mode: 'walk',
      emote: 'wave',
      entityId: 77,
      simTick: 10,
      rs: 0,
      ru: 0,
      sRegionM: 45,
      uRegionM: 30,
      h: 12,
      yaw: 0.5,
      pitch: 0,
      vx: 1,
      vy: 0,
      vz: 0,
    });
    const remoteAgent = encodePosePacket({
      actorKind: 'agent',
      mode: 'ship',
      emote: 'beacon',
      entityId: 99,
      simTick: 11,
      rs: 0,
      ru: 0,
      sRegionM: 90,
      uRegionM: 60,
      h: 85,
      yaw: 1.1,
      pitch: 0.1,
      vx: 25,
      vy: 0,
      vz: 0,
    });
    activeShardWs?.receiveBinary(remoteHuman);
    activeShardWs?.receiveBinary(remoteAgent);
    expect(client.actors()).toHaveLength(2);
    expect(avatarEvents.at(-1)?.actors.map((a) => a.entityId)).toEqual([77, 99]);

    // Human sovereignty: hideAgents immediately filters AI explorers locally & notifies shards.
    client.setHideAgents(true);
    expect(client.actors().map((a) => a.entityId)).toEqual([77]);
    expect(avatarEvents.at(-1)?.hideAgents).toBe(true);
    const filterMsgs = (activeShardWs?.sentText ?? [])
      .map((t) => JSON.parse(t) as Record<string, unknown>)
      .filter((m) => m.type === 'set_hide_agents');
    expect(filterMsgs.at(-1)?.hideAgents).toBe(true);

    // RegionShardDO `peer_left` immediately drops disconnected actors.
    activeShardWs?.receiveJson({ type: 'peer_left', entityId: 77 });
    expect(client.actors()).toHaveLength(0);
    // Re-add human peer so stale-peer pruning test below exercises timeout eviction too.
    activeShardWs?.receiveBinary(remoteHuman);
    expect(client.actors()).toHaveLength(1);

    // Moving deep into interior of (1:0) closes old shards cleanly and opens 1 active shard (0 neighbors).
    now += 200;
    client.tick({ pos: { ts0: 48, s: 0, u: 1024, h: 12 }, yaw: 0, pitch: 0, vx: 5 });
    expect(client.status().activeRegion).toEqual({ rs: 1, ru: 0 });
    expect(client.status().neighborRegions).toHaveLength(0);
    expect(activeShardWs?.closed).toBe(true);

    // Stale peer pruning after > 12 s removes timed-out actors.
    now += 15_000;
    client.tick({ pos: { ts0: 48, s: 0, u: 1024, h: 12 }, yaw: 0, pitch: 0, vx: 5 });
    expect(client.actors()).toHaveLength(0);

    client.stop();
    expect(sockets.every((s) => s.closed)).toBe(true);
  });
});

describe('web/live-presence — boot lifecycle, hotkey guards & ExplorerAvatars dispatch', () => {
  it('enforces Alt+Shift+P guards, dispatches avatar & status events, resets on ring change, and cleans up on stop()', () => {
    const specA = ringSpecFromName('amber-hollow', presets.small).spec;
    const specB = ringSpecFromName('velvet-ridge', presets.small).spec;
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    const ringListeners: Array<(u: AppRingUpdate) => void> = [];
    const sockets: MockWebSocket[] = [];
    const stubDoc = {
      dispatchEvent: (ev: Event) => {
        dispatched.push({ type: ev.type, detail: (ev as CustomEvent).detail });
        return true;
      },
      documentElement: { classList: { contains: () => false } },
      querySelector: () => null,
    } as unknown as Document;

    const app = {
      spec: specA,
      readLiveView: () => ({
        pos: { ts0: 16, s: 0, u: 1024, h: 10 },
        look: [0, 0] as [number, number],
      }),
      readCurrentView: () => null,
      onRingChange: (fn: (u: AppRingUpdate) => void) => {
        ringListeners.push(fn);
        return () => {
          const i = ringListeners.indexOf(fn);
          if (i >= 0) ringListeners.splice(i, 1);
        };
      },
    } as unknown as Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>;

    const ctrl = attachLivePresence(app, {
      pathname: '/w/amber-hollow',
      doc: stubDoc,
      win: null,
      manualTickOnly: true,
      createSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    ctrl.tickNow();
    for (const s of sockets) s.open();

    // Receive a JSON pose mirror from the active shard -> dispatches EXPLORER_AVATARS_EVENT.
    const shard = sockets.find((s) => s.url.includes('/shard/'));
    shard?.receiveJson({
      type: 'pose',
      actorKind: 'agent',
      mode: 'walk',
      emote: 'none',
      entityId: 501,
      simTick: 1,
      rs: 0,
      ru: 0,
      sRegionM: 1000,
      uRegionM: 1024,
      h: 10,
      yaw: 0,
      pitch: 0,
      vx: 0,
      vy: 0,
      vz: 0,
    });
    const avatarEvent = dispatched.find((e) => e.type === EXPLORER_AVATARS_EVENT);
    expect(avatarEvent).toBeDefined();
    const avatarDetail = avatarEvent?.detail as {
      hideAgents?: boolean;
      clear?: boolean;
      avatars?: Array<{
        id: string;
        actorKind: string;
        form: string;
        yawRad: number;
        pitchRad: number;
        velS: number;
        velU: number;
        velH: number;
      }>;
    };
    expect(avatarDetail.clear).toBe(false);
    expect(avatarDetail.hideAgents).toBe(false);
    expect(avatarDetail.avatars).toHaveLength(1);
    expect(avatarDetail.avatars?.[0]).toMatchObject({
      id: 'agent:501',
      actorKind: 'agent',
      form: 'explorer',
      yawRad: 0,
      pitchRad: 0,
      velS: 0,
      velU: 0,
      velH: 0,
    });
    expect(dispatched.some((e) => e.type === LIVE_PRESENCE_EVENT)).toBe(true);

    // Ring switch closes old sockets and updates ringKey cleanly.
    for (const fn of ringListeners) {
      fn({ spec: specB } as AppRingUpdate);
    }
    expect(sockets.every((s) => s.closed)).toBe(true);
    expect((ctrl.status() as LivePresenceStatus).ringKey).toBe(ringKey(specB));

    // Alt+Shift+P hotkey guards.
    expect(
      shouldToggleLivePresencePill(
        {
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: 'KeyP',
        } as KeyboardEvent,
        stubDoc,
      ),
    ).toBe(true);
    expect(
      shouldToggleLivePresencePill(
        {
          altKey: false,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: 'KeyP',
        } as KeyboardEvent,
        stubDoc,
      ),
    ).toBe(false);
    expect(
      shouldToggleLivePresencePill(
        {
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: 'KeyP',
          repeat: true,
        } as KeyboardEvent,
        stubDoc,
      ),
    ).toBe(false);

    ctrl.stop();
    expect(ringListeners).toHaveLength(0);
    expect(ctrl.status().active).toBe(false);
  });
});

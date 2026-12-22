import { TILE_BASE_M } from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { EYE_HEIGHT_M } from '@arcward/sim';
import { computeReconnectDelayMs } from '@arcward/transport';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  parseBuildingEnclosureActivity,
  parseCraftFlightEnvelopeActivity,
  parseDigSalvageYieldActivity,
  parseFaunaCallActivity,
  parseSystemSpaceActivity,
  parseTransitRelayActivity,
  parseTransitRideActivity,
} from './activity.ts';
import {
  attachLivePresence,
  BUILDING_ENCLOSURE_EVENT,
  buildAgentCliJoinCommand,
  buildSharedWorldInviteUrl,
  buildWorldModeToggleUrl,
  COEXPLORER_ACTIVITY_EVENTS,
  CRAFT_FLIGHT_ENVELOPE_EVENT,
  classifyPresenceOneillStrip,
  DIG_SALVAGE_YIELD_EVENT,
  EXPLORER_AVATARS_EVENT,
  FAUNA_CALL_EVENT,
  formatCoExplorerRoster,
  formatLivePresenceHealth,
  isSafeRelativeWorldUrl,
  isStrictCliRingKey,
  LIVE_PRESENCE_CSS,
  LIVE_PRESENCE_EVENT,
  resolvePresenceOptionBPairCount,
  resolveStrictCliRingKey,
  SYSTEM_SPACE_RENDER_EVENT,
  shouldToggleLivePresencePill,
  TRANSIT_RELAY_REPAIRED_EVENT,
  TRANSIT_RIDE_EVENT,
} from './boot.ts';
import {
  createLivePresenceClient,
  type ExplorerAvatarsPayload,
  type LivePresenceStatus,
} from './client.ts';
import { resolveWorldRingSlug } from './coexplore.ts';
import {
  buildRegionShardWsUrl,
  buildRingPresenceWsUrl,
  decodePosePacket,
  encodePosePacket,
  openManagedSocket,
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
  bufferedAmount = 0;
  readonly sentText: string[] = [];
  readonly sentBinary: Uint8Array[] = [];
  closed = false;
  readonly url: string;
  readonly #listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
  }

  listenerCount(type: string): number {
    return this.#listeners.get(type)?.size ?? 0;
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

  simulateDisconnect(code?: number): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.#emit('close', code !== undefined ? { code, reason: '' } : {});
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

    // Adaptive send cadence rates (10 Hz walk, 15 Hz craft, one pose every 4 s when still).
    expect(poseSendRateHz('walk', true)).toBe(10);
    expect(poseSendRateHz('flycycle', true)).toBe(15);
    expect(poseSendRateHz('ship', true)).toBe(15);
    expect(poseSendIntervalMs('walk', false)).toBe(4_000);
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

  it('respects initial stealth, connects RingPresenceDO + active shard + 3 wrap-safe border neighbors, and adapts send cadence', () => {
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
      initialVisibility: 'stealth',
      nowMs: () => now,
      createSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      onAvatarsChange: (p) => avatarEvents.push(p),
    });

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

    // Standing still (> 1,500 ms motionless) repeats the pose only every 4 s.
    const stillSample = { pos: { ts0: 0, s: 20, u: 20, h: 12 }, yaw: 0.2, pitch: 0, vx: 0 };
    now += 200;
    client.tick(stillSample); // resets lastLocalSample at stillSample
    const countBeforeIdle = activeShardWs?.sentBinary.length ?? 0;
    now += 2_000;
    client.tick(stillSample);
    expect(client.status().idling).toBe(true);
    expect(activeShardWs?.sentBinary.length).toBe(countBeforeIdle);
    // The repeat keeps a still player on others' screens, well inside their 10 s timeout.
    now += 2_100;
    client.tick(stillSample);
    expect(activeShardWs?.sentBinary.length).toBe(countBeforeIdle + 1);
    // A gesture goes out at once, and so does its end.
    const lastEmote = () => {
      const bytes = activeShardWs?.sentBinary.at(-1);
      return bytes ? decodePosePacket(bytes)?.emote : undefined;
    };
    now += 70;
    client.tick({ ...stillSample, emote: 'wave' });
    expect(activeShardWs?.sentBinary.length).toBe(countBeforeIdle + 2);
    expect(lastEmote()).toBe('wave');
    now += 70;
    client.tick({ ...stillSample, emote: 'wave' });
    expect(activeShardWs?.sentBinary.length).toBe(countBeforeIdle + 2);
    now += 70;
    client.tick(stillSample);
    expect(activeShardWs?.sentBinary.length).toBe(countBeforeIdle + 3);
    expect(lastEmote()).toBe('none');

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
  it('announces mounted craft at body height on shard open and switches remote forms even at rest', () => {
    let now = 1000;
    let mode: 'walk' | 'fly' = 'walk';
    const pos = { ts0: 0, s: 1000, u: 1024, h: 101.35 };
    const look = [1, 0.25] as const;
    type Mount = { mounted: boolean; tier: string };
    let telemetry: (update: Mount) => void = () => {};
    const unsubscribe = vi.fn();
    const sockets: MockWebSocket[] = [];
    const avatars: unknown[] = [];
    const app = {
      spec: ringSpecFromName('amber-hollow', presets.small).spec,
      readLiveView: () => ({ tick: 7, pos, look }),
      readCurrentView: () => ({ pos, look, mode, timeS: 1 }),
      sim: {
        on(type: string, listener: (update: Mount) => void) {
          if (type === 'craft') telemetry = listener;
          return unsubscribe;
        },
      } as unknown as App['sim'],
    };
    const ctrl = attachLivePresence(app, {
      pathname: '/w/amber-hollow',
      doc: {
        dispatchEvent(event: CustomEvent) {
          if (event.type === EXPLORER_AVATARS_EVENT) avatars.push(...event.detail.avatars);
        },
      } as unknown as Document,
      win: null,
      manualTickOnly: true,
      nowMs: () => now,
      localEntityId: 42,
      initialVisibility: 'public',
      createSocket(url) {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });
    telemetry({ mounted: true, tier: 'flycycle' });
    ctrl.tickNow();
    for (const ws of sockets) ws.open();
    const shard = sockets.find((ws) => ws.sentBinary.length > 0);
    if (!shard) throw new Error('Missing initial shard pose');
    const checkPose = (index: number, expected: string, form: string, h: number) => {
      const bytes = shard.sentBinary[index];
      const packet = bytes && decodePosePacket(bytes);
      if (!packet) throw new Error(`Missing or invalid pose ${index}`);
      expect(packet.mode).toBe(expected);
      expect(packet.h).toBeCloseTo(h);
      shard.receiveBinary(encodePosePacket({ ...packet, entityId: 43 }));
      const h0 = expected === 'walk' ? packet.h - EYE_HEIGHT_M : packet.h;
      expect(avatars.at(-1)).toMatchObject({ form, pos: { h: h0 } });
    };
    checkPose(0, 'flycycle', 'flycycle', 100);
    expect(pos.h).toBe(101.35);
    now += 10_000;
    pos.h = 101.8;
    telemetry({ mounted: true, tier: 'ship' });
    ctrl.tickNow();
    checkPose(1, 'ship', 'ship', 100);
    now += 200;
    mode = 'fly';
    ctrl.tickNow();
    checkPose(2, 'fly', 'explorer', 101.8);
    now += 200;
    mode = 'walk';
    telemetry({ mounted: false, tier: 'ship' });
    ctrl.tickNow();
    checkPose(3, 'walk', 'explorer', 101.8);
    ctrl.setVisibility('stealth');
    now += 200;
    telemetry({ mounted: true, tier: 'ship' });
    ctrl.tickNow();
    expect(shard.sentBinary).toHaveLength(4);
    ctrl.setVisibility('public');
    checkPose(4, 'ship', 'ship', 100);
    ctrl.stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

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
      sRegionM: 864,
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
      actors: Array<{ pos: { h: number } }>;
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
    // The roster keeps eye altitude; the distant billboard starts at the floor.
    expect(avatarDetail.actors[0]?.pos.h).toBe(10);
    expect(avatarDetail.avatars?.[0]).toMatchObject({
      id: 'agent:501',
      actorKind: 'agent',
      form: 'explorer',
      pos: { h: 8.35 },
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

describe('web/live-presence — connection health (LinkQualityTracker) & deterministic ReconnectBackoff', () => {
  it('formats compact WCAG link-health readouts across all states', () => {
    const baseQuality = {
      state: 'excellent' as const,
      rttMs: 24.2,
      jitterMs: 1.5,
      minRttMs: 20,
      maxRttMs: 28,
      packetLossPct: 0,
      sampleCount: 4,
      windowSamples: 4,
      consecutiveTimeouts: 0,
    };

    expect(
      formatLivePresenceHealth({
        sharedMode: false,
        presenceConnected: false,
        connectedShards: 0,
        linkQuality: { ...baseQuality, state: 'offline', sampleCount: 0 },
        reconnecting: false,
        reconnectInMs: null,
        reconnectAttempt: 0,
      }).text,
    ).toBe('');

    expect(
      formatLivePresenceHealth({
        sharedMode: true,
        presenceConnected: true,
        connectedShards: 1,
        linkQuality: baseQuality,
        reconnecting: false,
        reconnectInMs: null,
        reconnectAttempt: 0,
      }),
    ).toMatchObject({ text: 'Excellent · 24 ms', tone: 'excellent' });

    expect(
      formatLivePresenceHealth({
        sharedMode: true,
        presenceConnected: true,
        connectedShards: 1,
        linkQuality: { ...baseQuality, state: 'good', rttMs: 68.4 },
        reconnecting: false,
        reconnectInMs: null,
        reconnectAttempt: 0,
      }),
    ).toMatchObject({ text: 'Good · 68 ms', tone: 'good' });

    expect(
      formatLivePresenceHealth({
        sharedMode: true,
        presenceConnected: true,
        connectedShards: 1,
        linkQuality: { ...baseQuality, state: 'degraded', sampleCount: 0, consecutiveTimeouts: 1 },
        reconnecting: false,
        reconnectInMs: null,
        reconnectAttempt: 0,
      }),
    ).toMatchObject({ text: 'Degraded', tone: 'degraded' });

    expect(
      formatLivePresenceHealth({
        sharedMode: true,
        presenceConnected: false,
        connectedShards: 0,
        linkQuality: { ...baseQuality, state: 'offline' },
        reconnecting: true,
        reconnectInMs: 2_400,
        reconnectAttempt: 2,
      }),
    ).toMatchObject({ text: 'Reconnecting in 2.4 s…', tone: 'reconnecting' });
  });

  it('tracks real shard ping/pong RTT, presence heartbeat_ack RTT, and ping timeouts into LinkQualityTracker', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const sockets: MockWebSocket[] = [];
    let now = 50_000;

    const client = createLivePresenceClient({
      ringKey: ringKey(spec),
      circumferenceM: spec.circumferenceM,
      sharedMode: true,
      origin: 'https://arcward.app',
      localEntityId: 88,
      pingIntervalMs: 2_000,
      pingTimeoutMs: 1_500,
      nowMs: () => now,
      createSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    const sample = { pos: { ts0: 16, s: 0, u: 1024, h: 10 }, yaw: 0, pitch: 0 };
    client.tick(sample);
    const presenceWs = sockets.find((s) => s.url.includes('/presence/ws'));
    const shardWs = sockets.find((s) => s.url.includes('/shard/'));
    presenceWs?.open();
    shardWs?.open();

    // Tick emits ping probe on active shard & heartbeat with ts on presence.
    client.tick(sample);
    const pings = (shardWs?.sentText ?? [])
      .map((t) => JSON.parse(t) as Record<string, unknown>)
      .filter((m) => m.type === 'ping');
    expect(pings).toHaveLength(1);
    expect(pings[0]?.ts).toBe(50_000);

    // 24 ms RTT pong -> 'excellent'.
    now += 24;
    shardWs?.receiveJson({ type: 'pong', ts: 50_000 });
    expect(client.status().linkQuality.state).toBe('excellent');
    expect(client.status().linkQuality.rttMs).toBe(24);
    expect(client.status().linkQuality.sampleCount).toBe(1);

    // Presence heartbeat_ack also feeds real RTT samples (e.g. 68 ms -> still healthy).
    now = 50_068;
    presenceWs?.receiveJson({ type: 'heartbeat_ack', ts: 50_000 });
    expect(client.status().linkQuality.sampleCount).toBe(2);

    // Unanswered ping probe times out after pingTimeoutMs -> 'degraded' (1 consecutive timeout).
    now = 53_000;
    client.tick(sample); // sends 2nd ping at 53_000
    now = 54_600; // >= 1,500 ms without pong
    client.tick(sample);
    expect(client.status().linkQuality.consecutiveTimeouts).toBe(1);
    expect(client.status().linkQuality.state).toBe('degraded');

    // Two more consecutive timeouts -> 'offline'.
    now = 56_000;
    client.tick(sample); // sends 3rd ping
    now = 57_600;
    client.tick(sample); // timeout #2
    now = 59_000;
    client.tick(sample); // sends 4th ping
    now = 60_600;
    client.tick(sample); // timeout #3
    expect(client.status().linkQuality.consecutiveTimeouts).toBe(3);
    expect(client.status().linkQuality.state).toBe('offline');

    // Region exit clears any pending shard ping cleanly without recording a false timeout.
    now = 62_000;
    shardWs?.receiveJson({ type: 'pong', ts: 61_980 }); // recover -> 0 consecutiveTimeouts
    expect(client.status().linkQuality.consecutiveTimeouts).toBe(0);
    now = 65_000;
    client.tick(sample); // sends ping on shard (0:0)
    now = 65_100;
    client.tick({ pos: { ts0: 48, s: 0, u: 1024, h: 10 }, yaw: 0, pitch: 0 }); // move to (1:0)
    now = 67_000;
    client.tick({ pos: { ts0: 48, s: 0, u: 1024, h: 10 }, yaw: 0, pitch: 0 });
    expect(client.status().linkQuality.consecutiveTimeouts).toBe(0);

    client.stop();
  });

  it('uses deterministic ReconnectBackoff on transient disconnects and resets cleanly on open, wakeup, and ring change', () => {
    const specA = ringSpecFromName('amber-hollow', presets.small).spec;
    const specB = ringSpecFromName('velvet-ridge', presets.small).spec;
    const sockets: MockWebSocket[] = [];
    let now = 100_000;
    const backoffCfg = { baseMs: 1_000, maxMs: 8_000, jitterFraction: 0.25, seed: 42 };

    const client = createLivePresenceClient({
      ringKey: ringKey(specA),
      circumferenceM: specA.circumferenceM,
      sharedMode: true,
      origin: 'https://arcward.app',
      localEntityId: 12,
      reconnectBackoff: backoffCfg,
      nowMs: () => now,
      createSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    const sample = { pos: { ts0: 16, s: 0, u: 1024, h: 10 }, yaw: 0, pitch: 0 };
    client.tick(sample);
    const presence1 = sockets.find((s) => s.url.includes('/presence/ws')) as MockWebSocket;
    const shard1 = sockets.find((s) => s.url.includes('/shard/')) as MockWebSocket;
    presence1.open();
    shard1.open();
    expect(client.status().reconnecting).toBe(false);

    // Transient drop on presence socket -> schedules exact deterministic attempt-0 backoff.
    const expectedDelay0 = computeReconnectDelayMs({ ...backoffCfg, attempt: 0 });
    presence1.simulateDisconnect();
    expect(client.status().reconnecting).toBe(true);
    expect(client.status().reconnectAttempt).toBe(1);
    expect(client.status().reconnectInMs).toBe(expectedDelay0);

    // Before deadline: tick must NOT open a premature duplicate presence socket.
    const countAfterDrop = sockets.length;
    now += expectedDelay0 - 50;
    client.tick(sample);
    expect(sockets).toHaveLength(countAfterDrop);
    expect(client.status().reconnectInMs).toBe(50);

    // Once deadline elapses: tick opens retry socket cleanly.
    now += 50;
    client.tick(sample);
    expect(sockets).toHaveLength(countAfterDrop + 1);
    const presence2 = sockets.at(-1) as MockWebSocket;
    expect(presence2.url).toContain('/presence/ws');

    // Second drop before open advances attempt counter to 2 with exponential backoff.
    const expectedDelay1 = computeReconnectDelayMs({ ...backoffCfg, attempt: 1 });
    presence2.simulateDisconnect();
    expect(client.status().reconnectAttempt).toBe(2);
    expect(client.status().reconnectInMs).toBe(expectedDelay1);

    // Advance to retry #2 and succeed -> backoff resets to attempt 0.
    now += expectedDelay1;
    client.tick(sample);
    const presence3 = sockets.at(-1) as MockWebSocket;
    presence3.open();
    expect(client.status().reconnecting).toBe(false);
    expect(client.status().reconnectAttempt).toBe(0);
    expect(client.status().reconnectInMs).toBeNull();

    // Drop again -> tab wakeup (`handleWakeup`) immediately cancels backoff and reconnects.
    presence3.simulateDisconnect();
    expect(client.status().reconnecting).toBe(true);
    const beforeWakeCount = sockets.length;
    client.handleWakeup();
    expect(sockets).toHaveLength(beforeWakeCount + 1);
    expect(client.status().reconnecting).toBe(false);
    expect(client.status().reconnectAttempt).toBe(0);

    // Drop again -> ring change resets backoff and linkQuality cleanly.
    (sockets.at(-1) as MockWebSocket).simulateDisconnect();
    expect(client.status().reconnecting).toBe(true);
    client.setRing(ringKey(specB), specB.circumferenceM);
    expect(client.status().reconnecting).toBe(false);
    expect(client.status().reconnectAttempt).toBe(0);
    expect(client.status().linkQuality.sampleCount).toBe(0);

    client.stop();
  });

  function visit(pathname: string, localStorage?: Pick<Storage, 'getItem' | 'setItem'>) {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const sockets: MockWebSocket[] = [];
    let now = 20_000;

    interface StubEl {
      tag: string;
      id: string;
      className: string;
      textContent: string;
      title: string;
      type: string;
      hidden: boolean;
      disabled: boolean;
      attrs: Map<string, string>;
      children: StubEl[];
      listeners: Map<string, Set<() => void>>;
      removed: boolean;
      setAttribute(k: string, v: string): void;
      getAttribute(k: string): string | null;
      removeAttribute(k: string): void;
      appendChild(c: StubEl): StubEl;
      addEventListener(t: string, fn: () => void): void;
      removeEventListener(t: string, fn: () => void): void;
      remove(): void;
    }

    const makeEl = (tag: string): StubEl => {
      const el: StubEl = {
        tag,
        id: '',
        className: '',
        textContent: '',
        title: '',
        type: '',
        hidden: false,
        disabled: false,
        attrs: new Map(),
        children: [],
        listeners: new Map(),
        removed: false,
        setAttribute(k, v) {
          this.attrs.set(k, v);
        },
        getAttribute(k) {
          return this.attrs.get(k) ?? null;
        },
        removeAttribute(k) {
          this.attrs.delete(k);
        },
        appendChild(c) {
          this.children.push(c);
          return c;
        },
        addEventListener(t, fn) {
          let s = this.listeners.get(t);
          if (!s) {
            s = new Set();
            this.listeners.set(t, s);
          }
          s.add(fn);
        },
        removeEventListener(t, fn) {
          this.listeners.get(t)?.delete(fn);
        },
        remove() {
          this.removed = true;
        },
      };
      return el;
    };

    const head = makeEl('head');
    const body = makeEl('body');
    const docListeners = new Map<string, Set<EventListener>>();
    const winListeners = new Map<string, Set<EventListener>>();

    const stubDoc = {
      head,
      body,
      visibilityState: 'visible',
      createElement: (tag: string) => makeEl(tag),
      getElementById: () => null,
      dispatchEvent: () => true,
      addEventListener: (t: string, fn: EventListener) => {
        let s = docListeners.get(t);
        if (!s) {
          s = new Set();
          docListeners.set(t, s);
        }
        s.add(fn);
      },
      removeEventListener: (t: string, fn: EventListener) => {
        docListeners.get(t)?.delete(fn);
      },
      documentElement: { classList: { contains: () => false } },
      querySelector: () => null,
    } as unknown as Document;

    const stubWin = {
      addEventListener: (t: string, fn: EventListener) => {
        let s = winListeners.get(t);
        if (!s) {
          s = new Set();
          winListeners.set(t, s);
        }
        s.add(fn);
      },
      removeEventListener: (t: string, fn: EventListener) => {
        winListeners.get(t)?.delete(fn);
      },
    } as unknown as Window;

    const app = {
      spec,
      readLiveView: () => ({
        pos: { ts0: 16, s: 0, u: 1024, h: 10 },
        look: [0, 0] as [number, number],
      }),
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>;

    const ctrl = attachLivePresence(app, {
      pathname,
      doc: stubDoc,
      win: Object.assign(stubWin, { localStorage }),
      manualTickOnly: true,
      nowMs: () => now,
      reconnectBackoff: { baseMs: 2_400, maxMs: 2_400, jitterFraction: 0 },
      createSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    expect(body.children).toHaveLength(1);
    const pill = body.children[0] as StubEl;
    return {
      ctrl,
      sockets,
      pill,
      docListeners,
      winListeners,
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  it('starts /w/ public and applies explicit pill choices before any handshake or pose', () => {
    const saved = new Map<string, string>();
    const storage = {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    };
    for (const [visibility, choice] of [
      ['public', 'stealth'],
      ['stealth', 'public'],
      ['public', null],
    ] as const) {
      const { ctrl, sockets, pill } = visit('/w/amber-hollow', storage);
      ctrl.tickNow();
      for (const ws of sockets) ws.open();
      ctrl.tickNow();
      expect(sockets.length).toBeGreaterThan(1);
      for (const ws of sockets) {
        expect(JSON.parse(ws.sentText[0] ?? '{}')).toMatchObject({ visibility });
      }
      expect(sockets.some((ws) => ws.sentBinary.length > 0)).toBe(visibility === 'public');
      if (choice) {
        if (visibility === 'public') expect(saved.size).toBe(0);
        const button = pill.children.find(
          (c) => c.getAttribute('data-role') === 'visibility-toggle',
        );
        expect(button?.disabled).toBe(false);
        for (const click of button?.listeners.get('click') ?? []) click();
        expect(saved.get('arcward.live-visibility.v1')).toBe(choice);
      }
      ctrl.stop();
    }
    const solo = visit('/r/amber-hollow', storage);
    solo.ctrl.tickNow();
    expect(solo.sockets).toHaveLength(0);
    solo.ctrl.stop();
  });

  it('starts hidden when storage itself is unavailable', () => {
    const { ctrl } = visit('/w/amber-hollow');
    expect(ctrl.status().visibility).toBe('stealth');
    ctrl.stop();
  });

  it('warns when hiding is temporary because a saved public choice cannot be overwritten', () => {
    const storage = {
      getItem: () => 'public',
      setItem: () => {
        throw new Error('quota exceeded');
      },
    };
    const { ctrl, sockets, pill, advance } = visit('/w/amber-hollow', storage);
    ctrl.tickNow();
    for (const ws of sockets) ws.open();
    expect(ctrl.status().visibility).toBe('public');
    const button = pill.children.find((c) => c.getAttribute('data-role') === 'visibility-toggle');
    const label = pill.children.find((c) => c.className === 'aw-live-presence__label');
    for (const click of button?.listeners.get('click') ?? []) click();
    expect(ctrl.status().visibility).toBe('stealth');
    expect(label?.textContent).toBe('Hidden until reload');
    advance(1000);
    ctrl.tickNow();
    expect(label?.textContent).toBe('Hidden until reload');
    ctrl.stop();

    const reload = visit('/w/amber-hollow', storage);
    reload.ctrl.tickNow();
    expect(reload.sockets.length).toBeGreaterThan(0);
    for (const ws of reload.sockets) {
      ws.open();
      expect(JSON.parse(ws.sentText[0] ?? '{}')).toMatchObject({ visibility: 'public' });
    }
    reload.ctrl.stop();
  });

  it('keeps unreadable or invalid preferences private and lets the pill work without storage', () => {
    const blocked = (): never => {
      throw new Error('storage blocked');
    };
    for (const getItem of [blocked, () => 'invalid']) {
      const { ctrl, pill } = visit('/w/amber-hollow', { getItem, setItem: blocked });
      expect(ctrl.status().visibility).toBe('stealth');
      const button = pill.children.find((c) => c.getAttribute('data-role') === 'visibility-toggle');
      for (const click of button?.listeners.get('click') ?? []) click();
      expect(ctrl.status().visibility).toBe('public');
      ctrl.stop();
    }
  });

  it('renders inline aria-live="polite" health readout inside the existing pill and cleans up visibility/online listeners on stop()', () => {
    const { ctrl, sockets, pill, docListeners, winListeners, advance } = visit('/w/amber-hollow');
    expect(pill.className).toBe('aw-live-presence');
    const healthSpan = pill.children.find((c) => c.getAttribute('data-role') === 'link-health');
    expect(healthSpan).toBeDefined();
    expect(healthSpan?.getAttribute('aria-live')).toBe('polite');
    expect(healthSpan?.textContent).toBe('Connecting…');

    ctrl.tickNow();
    for (const s of sockets) s.open();
    ctrl.tickNow();
    const shard = sockets.find((s) => s.url.includes('/shard/')) as MockWebSocket;
    advance(24);
    shard.receiveJson({ type: 'pong', ts: 20_000 });
    expect(healthSpan?.textContent).toBe('Excellent · 24 ms');
    expect(healthSpan?.getAttribute('data-health')).toBe('excellent');

    // Transient disconnect shows deterministic countdown inside existing pill.
    const presence = sockets.find((s) => s.url.includes('/presence/ws')) as MockWebSocket;
    presence.simulateDisconnect();
    expect(healthSpan?.textContent).toBe('Reconnecting in 2.4 s…');
    expect(healthSpan?.getAttribute('data-health')).toBe('reconnecting');

    // Browser `visibilitychange` -> `'visible'` triggers tab-wakeup immediate reconnect.
    const countBeforeWake = sockets.length;
    for (const fn of docListeners.get('visibilitychange') ?? []) fn(new Event('visibilitychange'));
    expect(sockets).toHaveLength(countBeforeWake + 1);

    // Browser `offline` marks link offline cleanly; `online` triggers wakeup.
    for (const fn of winListeners.get('offline') ?? []) fn(new Event('offline'));
    expect(ctrl.status().linkQuality.state).toBe('offline');
    for (const fn of winListeners.get('online') ?? []) fn(new Event('online'));

    // `stop()` removes pill, style, and ALL event listeners.
    ctrl.stop();
    expect(pill.removed).toBe(true);
    expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
    expect(winListeners.get('online')?.size ?? 0).toBe(0);
    expect(winListeners.get('offline')?.size ?? 0).toBe(0);
    expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
  });

  it('builds safe /r/ <-> /w/ mode toggle & invite URLs, formats nearest-first Human+AI roster, and keeps CSS #5106 compliant', () => {
    const toShared = buildWorldModeToggleUrl({
      pathname: '/r/island-three-banded',
      search: '?ends=caps&bands=6&gen=oneill-banded-v1&flags=oneill-cylinder',
      hash: '#vista',
      targetMode: 'shared',
    });
    expect(toShared).toMatch(/^\/w\/island-three-banded\?/);
    expect(toShared).toContain('ends=caps');
    expect(toShared).toContain('bands=6');
    expect(toShared).toContain('gen=oneill-banded-v1');
    expect(toShared).toContain('live-presence');
    expect(toShared).toContain('explorer-avatars');
    expect(toShared).toContain('shared-edits');
    expect(toShared).toContain('shared-world-sync');
    expect(toShared?.endsWith('#vista')).toBe(true);

    const toSolo = buildWorldModeToggleUrl({
      pathname: '/w/island-three-banded',
      search: '?ends=caps&bands=6&flags=oneill-cylinder,live-presence',
      targetMode: 'solo',
    });
    expect(toSolo).toMatch(/^\/r\/island-three-banded\?/);
    expect(toSolo).toContain('ends=caps');
    expect(toSolo).toContain('bands=6');

    const invite = buildSharedWorldInviteUrl({
      origin: 'https://arcward.app/',
      pathname: '/r/amber-hollow',
      search: '?gen=volcanic-caldera-v1',
    });
    expect(invite).toMatch(/^https:\/\/arcward\.app\/w\/amber-hollow\?/);
    expect(invite).toContain('gen=volcanic-caldera-v1');
    expect(invite).not.toContain('flags=');

    // Rejects invalid/unsafe slugs cleanly
    expect(
      buildWorldModeToggleUrl({
        pathname: '/r/..%2Fevil',
        ringKey: 'javascript:alert(1)',
        targetMode: 'shared',
      }),
    ).toBeNull();

    // Nearest-first Human + AI co-explorer roster with wrap-safe distances & bearings
    const roster = formatCoExplorerRoster(
      [
        {
          entityId: 42,
          actorKind: 'agent',
          mode: 'fly',
          emote: 'none',
          pos: { ts0: 0, s: 120, u: 0, h: 10 },
          yaw: 0,
          pitch: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          rs: 0,
          ru: 0,
          lastSeenMs: 9_800,
        },
        {
          entityId: 7,
          actorKind: 'human',
          mode: 'walk',
          emote: 'wave',
          pos: { ts0: 0, s: 25, u: 0, h: 10 },
          yaw: 0,
          pitch: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          rs: 0,
          ru: 0,
          lastSeenMs: 9_900,
        },
      ],
      { ts0: 0, s: 0, u: 0, h: 10 },
      65_536,
      10_000,
    );
    expect(roster).toHaveLength(2);
    expect(roster[0]).toMatchObject({
      actorKind: 'human',
      displayName: 'Explorer #7',
      modeLabel: 'Walking',
      distanceLabel: '25 m',
      freshnessLabel: 'live',
    });
    expect(roster[1]).toMatchObject({
      actorKind: 'agent',
      displayName: 'AI Agent #42',
      modeLabel: 'Flying',
      distanceLabel: '120 m',
    });

    // CSS hygiene checks (#5106 + forced-colors hover/disabled/focus + reduced-motion + zero !important)
    expect(LIVE_PRESENCE_CSS).not.toMatch(/\.aw-ui\s*\[hidden\]/);
    expect(LIVE_PRESENCE_CSS).not.toContain('!important');
    expect(LIVE_PRESENCE_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(LIVE_PRESENCE_CSS).toContain('body.aw-clean');
    expect(LIVE_PRESENCE_CSS).toContain('prefers-reduced-motion: reduce');
    expect(LIVE_PRESENCE_CSS).toContain('forced-colors: active');
    expect(LIVE_PRESENCE_CSS).toContain(':hover:not(:disabled)');
    expect(LIVE_PRESENCE_CSS).toContain('GrayText');
  });

  it('tracks passive M3/M5/M6 co-explorer activity with doc->win deduplication, resets on ring swap & stop, and validates strict AI Agent CLI join commands', () => {
    expect(isStrictCliRingKey('amber-hollow')).toBe(true);
    expect(isStrictCliRingKey('island-three-banded')).toBe(true);
    expect(isStrictCliRingKey('bad..slug')).toBe(false);
    expect(isStrictCliRingKey('foo:bar')).toBe(false);
    expect(isStrictCliRingKey('a/b')).toBe(false);
    expect(isStrictCliRingKey('')).toBe(false);

    // Pathname containing .. or : is strictly rejected with zero fallback to ringName.
    expect(resolveStrictCliRingKey('/w/bad..slug', 'amber-hollow')).toBeNull();
    expect(resolveStrictCliRingKey('/w/bad:key', 'amber-hollow')).toBeNull();
    expect(resolveStrictCliRingKey('/w/amber-hollow', 'other-ring')).toBe('amber-hollow');
    expect(resolveStrictCliRingKey('/', 'Island-Three')).toBe('island-three');

    const oneillCmd = buildAgentCliJoinCommand({
      origin: 'https://preview.arcward.app/',
      pathname: '/w/island-three',
      search: '?ends=caps&bands=6&gen=oneill-banded-v1',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });
    expect(oneillCmd).toBe(
      'node tools/mcp-explorer/src/cli.ts explore --url https://preview.arcward.app/mcp --ring island-three --agent explorer --steps 6 --leave-beacon --generator oneill-banded-v1 --ends caps --bands 6 --avoid-windows',
    );
    expect(
      buildAgentCliJoinCommand({
        origin: 'https://arcward.app',
        pathname: '/w/evil..traversal',
        ringName: 'amber-hollow',
      }),
    ).toBeNull();
    expect(
      buildAgentCliJoinCommand({
        origin: 'https://arcward.app',
        pathname: '/w/colon:injected',
        ringName: 'amber-hollow',
      }),
    ).toBeNull();

    // Passive doc->win deduplicated listeners + ring-swap reset + full stop() teardown.
    const docListeners = new Map<string, Set<EventListener>>();
    const winListeners = new Map<string, Set<EventListener>>();
    const ringChangeCbs: ((update: AppRingUpdate) => void)[] = [];
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;

    const stubDoc = {
      addEventListener: (t: string, fn: EventListener) => {
        let s = docListeners.get(t);
        if (!s) {
          s = new Set();
          docListeners.set(t, s);
        }
        s.add(fn);
      },
      removeEventListener: (t: string, fn: EventListener) => {
        docListeners.get(t)?.delete(fn);
      },
      dispatchEvent: () => true,
      documentElement: { classList: { contains: () => false } },
      body: null,
      querySelector: () => null,
    } as unknown as Document;

    const stubWin = {
      addEventListener: (t: string, fn: EventListener) => {
        let s = winListeners.get(t);
        if (!s) {
          s = new Set();
          winListeners.set(t, s);
        }
        s.add(fn);
      },
      removeEventListener: (t: string, fn: EventListener) => {
        winListeners.get(t)?.delete(fn);
      },
    } as unknown as Window;

    const app = {
      spec,
      readLiveView: () => ({
        pos: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0] as [number, number],
      }),
      readCurrentView: () => null,
      onRingChange: (cb: (update: AppRingUpdate) => void) => {
        ringChangeCbs.push(cb);
        return () => {
          const idx = ringChangeCbs.indexOf(cb);
          if (idx >= 0) ringChangeCbs.splice(idx, 1);
        };
      },
    } as unknown as Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>;

    const ctrl = attachLivePresence(app, {
      pathname: '/w/amber-hollow',
      origin: 'https://arcward.app',
      doc: stubDoc,
      win: stubWin,
      manualTickOnly: true,
      nowMs: () => 50_000,
    });

    expect(ctrl.getAgentCliJoinCommand()).toContain('--ring amber-hollow');
    expect(ctrl.getActivity().badges).toHaveLength(0);

    // Emit the exact same event instance to both doc & win (simulating bubbling) -> deduplicated cleanly.
    const shelterEv = new CustomEvent(BUILDING_ENCLOSURE_EVENT, {
      detail: { enclosed: true, hearthLit: true, enclosure: 0.86 },
    });
    for (const fn of docListeners.get(BUILDING_ENCLOSURE_EVENT) ?? []) fn(shelterEv);
    for (const fn of winListeners.get(BUILDING_ENCLOSURE_EVENT) ?? []) fn(shelterEv);
    expect(ctrl.getActivity().sheltered?.label).toBe('Sheltered');
    expect(ctrl.getActivity().sheltered?.detail).toContain('Hearth lit');

    const faunaEv = new CustomEvent(FAUNA_CALL_EVENT, {
      detail: { species: 'Sky-heron', distanceM: 180 },
    });
    for (const fn of docListeners.get(FAUNA_CALL_EVENT) ?? []) fn(faunaEv);
    expect(ctrl.getActivity().wildlifeCall?.label).toBe('Wildlife Call');
    expect(ctrl.getActivity().wildlifeCall?.detail).toContain('Sky-heron');

    const relayEv = new CustomEvent(TRANSIT_RELAY_REPAIRED_EVENT, {
      detail: { stationId: 'hub-03', stage: 'online' },
    });
    for (const fn of docListeners.get(TRANSIT_RELAY_REPAIRED_EVENT) ?? []) fn(relayEv);
    expect(ctrl.getActivity().transitRelay?.label).toBe('Transit Relay');
    expect(ctrl.getActivity().transitRelay?.detail).toContain('hub-03');

    const craftEv = new CustomEvent(CRAFT_FLIGHT_ENVELOPE_EVENT, {
      detail: { orbitalHandoffReady: true, rcsAuthority: 0.92, altitudeM: 32_500 },
    });
    for (const fn of winListeners.get(CRAFT_FLIGHT_ENVELOPE_EVENT) ?? []) fn(craftEv);
    expect(ctrl.getActivity().orbitalAscent?.label).toBe('Orbital Ascent');
    expect(ctrl.getActivity().orbitalAscent?.detail).toContain('Handoff ready');
    expect(ctrl.getActivity().badges).toHaveLength(4);

    // Leaving shelter & returning to low atmospheric flight clears those two badges.
    const unenclosedEv = new CustomEvent(BUILDING_ENCLOSURE_EVENT, {
      detail: { enclosed: false, hearthLit: false, enclosure: 0.1 },
    });
    for (const fn of docListeners.get(BUILDING_ENCLOSURE_EVENT) ?? []) fn(unenclosedEv);
    const aeroEv = new CustomEvent(CRAFT_FLIGHT_ENVELOPE_EVENT, {
      detail: { orbitalHandoffReady: false, rcsAuthority: 0.05, regime: 'aero', altitudeM: 120 },
    });
    for (const fn of docListeners.get(CRAFT_FLIGHT_ENVELOPE_EVENT) ?? []) fn(aeroEv);
    expect(ctrl.getActivity().sheltered).toBeNull();
    expect(ctrl.getActivity().orbitalAscent).toBeNull();
    expect(ctrl.getActivity().badges).toHaveLength(2);

    // Ring swap clears all M3/M5/M6 activity state cleanly.
    const nextSpec = ringSpecFromName('brightwater', presets.small).spec;
    for (const cb of ringChangeCbs) cb({ spec: nextSpec } as unknown as AppRingUpdate);
    expect(ctrl.getActivity().badges).toHaveLength(0);

    // stop() detaches ALL passive activity listeners from both doc and win.
    ctrl.stop();
    for (const eventName of COEXPLORER_ACTIVITY_EVENTS) {
      expect(docListeners.get(eventName)?.size ?? 0).toBe(0);
      expect(winListeners.get(eventName)?.size ?? 0).toBe(0);
    }
  });

  it('tracks live M4/M5/M6 transit-ride, dig-salvage, all 5 craft regimes, system-space, Option B 3L+3W strips, and clean-view/forced-colors CSS', () => {
    // 1. O'Neill Option B 3L+3W normalization (even 6, odd 3, defaulted oneill-banded-v1) & multi-tile absS wrap.
    expect(resolvePresenceOptionBPairCount({ ends: 'caps', bands: 6 })).toBe(3);
    expect(resolvePresenceOptionBPairCount({ ends: 'caps', bands: 3 })).toBe(3);
    expect(resolvePresenceOptionBPairCount({ ends: 'caps', generator: 'oneill-banded-v1' })).toBe(
      3,
    );
    expect(
      resolvePresenceOptionBPairCount({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(resolvePresenceOptionBPairCount({ ends: 'rim', generator: 'oneill-banded-v1' })).toBe(0);

    const oneillSpec = {
      ends: 'caps' as const,
      generator: 'oneill-banded-v1',
      circumferenceM: 20_480,
    };
    const landStrip = classifyPresenceOneillStrip({ ts0: 0, s: 1_000, u: 0, h: 5 }, oneillSpec);
    expect(landStrip.surface).toBe('land-strip');
    expect(landStrip.onWindow).toBe(false);
    expect(landStrip.badgeLabel).toBe('Land Strip 1/3 (3L+3W)');

    const hugeTs0 = Math.floor((6 * 20_480 + 4_500) / TILE_BASE_M);
    const hugeRem = 6 * 20_480 + 4_500 - hugeTs0 * TILE_BASE_M;
    const winStrip = classifyPresenceOneillStrip(
      { ts0: hugeTs0, s: hugeRem, u: 0, h: 5 },
      oneillSpec,
    );
    expect(winStrip.surface).toBe('window-strip');
    expect(winStrip.onWindow).toBe(true);
    expect(winStrip.badgeLabel).toBe('Window Strip 1/3 (3L+3W)');

    // 2. Clean View 4-selector & Forced-Colors parity with zero !important.
    expect(LIVE_PRESENCE_CSS).not.toContain('!important');
    expect(LIVE_PRESENCE_CSS).toContain('html.aw-clean .aw-live-presence');
    expect(LIVE_PRESENCE_CSS).toContain('body.aw-clean .aw-live-presence');
    expect(LIVE_PRESENCE_CSS).toContain('.aw-live-presence__btn:disabled');
    expect(LIVE_PRESENCE_CSS).toContain('color: GrayText;');
    expect(LIVE_PRESENCE_CSS).toContain('.aw-live-presence__drawer-meta');

    // 3. Live M4/M5/M6 passive activity signals + ring-swap reset + stop() teardown.
    const docListeners = new Map<string, Set<(ev: Event) => void>>();
    const winListeners = new Map<string, Set<(ev: Event) => void>>();
    const ringChangeCbs: ((next: AppRingUpdate) => void)[] = [];
    const docStub = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let s = docListeners.get(type);
        if (!s) {
          s = new Set();
          docListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent: () => true,
    };
    const winStub = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let s = winListeners.get(type);
        if (!s) {
          s = new Set();
          winListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        winListeners.get(type)?.delete(fn);
      },
    };
    const baseSpec = {
      ...ringSpecFromName('island-three', presets.small).spec,
      circumferenceM: 20_480,
      ends: 'caps' as const,
      bands: 3,
      generator: 'oneill-banded-v1',
    };
    const app = {
      spec: baseSpec,
      readLiveView: () => ({ pos: { ts0: 0, s: 4_500, u: 0, h: 10 }, look: [0, 0] as const }),
      readCurrentView: () => null,
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringChangeCbs.push(cb);
        return () => {};
      },
    } as unknown as Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>;

    const ctrl = attachLivePresence(app, {
      pathname: '/r/island-three',
      manualTickOnly: true,
      doc: docStub as unknown as Document,
      win: winStub as unknown as Window,
    });
    expect(ctrl.getStripClassification().surface).toBe('window-strip');

    // Transit ride (active tube-cruise -> Riding Transit; idle / ride: null -> cleared).
    const rideEv = new CustomEvent(TRANSIT_RIDE_EVENT, {
      detail: {
        active: true,
        ride: { phase: 'tube-cruise', toName: 'North Hub', speedKms: 4.2 },
      },
    });
    for (const fn of docListeners.get(TRANSIT_RIDE_EVENT) ?? []) fn(rideEv);
    for (const fn of winListeners.get(TRANSIT_RIDE_EVENT) ?? []) fn(rideEv); // WeakSet dedup
    expect(ctrl.getActivity().transitRide?.label).toBe('Riding Transit');
    expect(ctrl.getActivity().transitRide?.detail).toContain('North Hub');

    const idleRideEv = new CustomEvent(TRANSIT_RIDE_EVENT, {
      detail: { active: true, ride: { phase: 'idle' } },
    });
    for (const fn of docListeners.get(TRANSIT_RIDE_EVENT) ?? []) fn(idleRideEv);
    expect(ctrl.getActivity().transitRide).toBeNull();

    // Dig salvage yield -> Excavating.
    const digEv = new CustomEvent(DIG_SALVAGE_YIELD_EVENT, {
      detail: { stratum: 'builder-alloy', excavatedVolumeM3: 1.5, builderAlloy: 2 },
    });
    for (const fn of docListeners.get(DIG_SALVAGE_YIELD_EVENT) ?? []) fn(digEv);
    expect(ctrl.getActivity().excavating?.label).toBe('Excavating');
    expect(ctrl.getActivity().excavating?.detail).toContain('Builder alloy');

    // All 5 live #3410 flight regimes: oneill-axial-lowg -> Axial Low-G, exosphere-rcs -> Orbital Ascent, surface-aero -> clears.
    for (const fn of winListeners.get(CRAFT_FLIGHT_ENVELOPE_EVENT) ?? []) {
      fn(
        new CustomEvent(CRAFT_FLIGHT_ENVELOPE_EVENT, {
          detail: { regime: 'oneill-axial-lowg', altitudeM: 2_600, rcsAuthority: 0.2 },
        }),
      );
    }
    expect(ctrl.getActivity().orbitalAscent?.label).toBe('Axial Low-G');

    for (const fn of winListeners.get(CRAFT_FLIGHT_ENVELOPE_EVENT) ?? []) {
      fn(
        new CustomEvent(CRAFT_FLIGHT_ENVELOPE_EVENT, {
          detail: { regime: 'exosphere-rcs', altitudeM: 42_000, rcsAuthority: 0.3 },
        }),
      );
    }
    expect(ctrl.getActivity().orbitalAscent?.label).toBe('Orbital Ascent');

    for (const fn of winListeners.get(CRAFT_FLIGHT_ENVELOPE_EVENT) ?? []) {
      fn(
        new CustomEvent(CRAFT_FLIGHT_ENVELOPE_EVENT, {
          detail: {
            regime: 'surface-aero',
            orbitalHandoffReady: false,
            altitudeM: 80,
            rcsAuthority: 0,
          },
        }),
      );
    }
    expect(ctrl.getActivity().orbitalAscent).toBeNull();

    // System Space render -> System Space; active: false -> clears.
    for (const fn of docListeners.get(SYSTEM_SPACE_RENDER_EVENT) ?? []) {
      fn(
        new CustomEvent(SYSTEM_SPACE_RENDER_EVENT, {
          detail: { active: true, gateApproach01: 0.72 },
        }),
      );
    }
    expect(ctrl.getActivity().systemSpace?.label).toBe('System Space');
    expect(ctrl.getActivity().systemSpace?.detail).toContain('Jump gate 72%');

    for (const fn of docListeners.get(SYSTEM_SPACE_RENDER_EVENT) ?? []) {
      fn(new CustomEvent(SYSTEM_SPACE_RENDER_EVENT, { detail: { active: false } }));
    }
    expect(ctrl.getActivity().systemSpace).toBeNull();

    // Ring change resets activity & switches strip classification cleanly.
    const nextOpenSpec = ringSpecFromName('amber-hollow', presets.small).spec;
    for (const cb of ringChangeCbs) cb({ spec: nextOpenSpec } as unknown as AppRingUpdate);
    expect(ctrl.getActivity().badges).toHaveLength(0);
    expect(ctrl.getStripClassification().surface).toBe('open-ring');

    ctrl.stop();
    expect(COEXPLORER_ACTIVITY_EVENTS).toHaveLength(7);
    for (const eventName of COEXPLORER_ACTIVITY_EVENTS) {
      expect(docListeners.get(eventName)?.size ?? 0).toBe(0);
      expect(winListeners.get(eventName)?.size ?? 0).toBe(0);
    }
  });

  it('hardens /w/ join URLs, standing-still live pose broadcast, socket-constructor fallback, Option B roster strips, and ref-counted teardown (v5)', () => {
    // 1. Canonical `/w/<ring>/<sector>/<x>,<y>` coordinate preservation + traversal rejection.
    expect(isSafeRelativeWorldUrl('/w/amber-hollow/kalo/1.5,-2?flags=live-presence')).toBe(true);
    expect(isSafeRelativeWorldUrl('/r/amber-hollow/kalo')).toBe(true);
    expect(isSafeRelativeWorldUrl('/w/amber-hollow/../etc/passwd')).toBe(false);
    expect(isSafeRelativeWorldUrl('/w/amber-hollow/a/b/c')).toBe(false);
    expect(isSafeRelativeWorldUrl('//evil.example/w/amber-hollow')).toBe(false);

    const toggleToSolo = buildWorldModeToggleUrl({
      targetMode: 'solo',
      pathname: '/w/amber-hollow/kalo/1.5,-2',
      search: '?gen=volcanic-caldera-v1&flags=live-presence,shared-world&t=12.5',
      hash: '#look=0.2,-0.1',
    });
    expect(toggleToSolo).toBe(
      '/r/amber-hollow/kalo/1.5,-2?gen=volcanic-caldera-v1&flags=live-presence%2Cshared-world&t=12.5#look=0.2,-0.1',
    );

    const toggleToShared = buildWorldModeToggleUrl({
      targetMode: 'shared',
      pathname: '/r/amber-hollow/kalo/1.5,-2',
      search: '?gen=volcanic-caldera-v1',
    });
    expect(toggleToShared).toBe(
      '/w/amber-hollow/kalo/1.5,-2?gen=volcanic-caldera-v1&flags=live-presence%2Cexplorer-avatars%2Cshared-edits%2Cshared-world-sync',
    );

    const inviteUrl = buildSharedWorldInviteUrl({
      origin: 'https://arcward.app',
      pathname: '/w/amber-hollow/kalo/1.5,-2',
      search: '?gen=volcanic-caldera-v1',
    });
    expect(inviteUrl).toBe(
      'https://arcward.app/w/amber-hollow/kalo/1.5,-2?gen=volcanic-caldera-v1',
    );

    // Canonical signed decimal coordinates (negative x and negative x,y) must also preserve cleanly.
    const negXShared = buildWorldModeToggleUrl({
      targetMode: 'shared',
      pathname: '/r/delvor-furraszen/ba-bil/-2.5,1',
      search: '?t=0.38',
    });
    expect(negXShared).toBe(
      '/w/delvor-furraszen/ba-bil/-2.5,1?flags=live-presence%2Cexplorer-avatars%2Cshared-edits%2Cshared-world-sync',
    );
    const negXYInvite = buildSharedWorldInviteUrl({
      origin: 'https://arcward.app',
      pathname: '/w/kulnon-berosrus/ba-bil/-127.501,-11.763',
      search: '',
    });
    expect(negXYInvite).toBe('https://arcward.app/w/kulnon-berosrus/ba-bil/-127.501,-11.763');
    expect(
      buildSharedWorldInviteUrl({
        origin: 'https://arcward.app',
        pathname: '/w/amber-hollow/--flag-inject',
        search: '',
      }),
    ).toBe('https://arcward.app/w/amber-hollow');

    // Path traversal segments in pathname are stripped cleanly instead of leaking into invite links.
    const traversalInvite = buildSharedWorldInviteUrl({
      origin: 'https://arcward.app',
      pathname: '/w/amber-hollow/../admin',
      search: '',
    });
    expect(traversalInvite).toBe('https://arcward.app/w/amber-hollow');

    // 2. Defaulted `oneill-banded-v1` (omitted `bands`) emits canonical 3L+3W `--ends caps --bands 6 --avoid-windows`.
    const defaultedOneillCli = buildAgentCliJoinCommand({
      origin: 'https://arcward.app',
      ringName: 'island-three',
      ends: 'caps',
      generator: 'oneill-banded-v1',
    });
    expect(defaultedOneillCli).toContain('--ends caps --bands 6 --avoid-windows');

    // 3. Standing-still host going `'public'` immediately broadcasts a 44-byte pose packet,
    // preserves `'public'` across shard reconnects, immediately re-broadcasts on reconnect,
    // and catches synchronous socket-constructor throws without uncaught errors.
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const sockets: MockWebSocket[] = [];
    let now = 40_000;
    let failSocketCtor = false;

    const client = createLivePresenceClient({
      ringKey: ringKey(spec),
      circumferenceM: spec.circumferenceM,
      sharedMode: true,
      origin: 'https://arcward.app',
      localEntityId: 77,
      initialVisibility: 'stealth',
      reconnectBackoff: { baseMs: 1_000, maxMs: 4_000, jitterFraction: 0 },
      nowMs: () => now,
      createSocket: (url) => {
        if (failSocketCtor) {
          throw new Error('simulated offline WebSocket constructor error');
        }
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    const stillSample = { pos: { ts0: 16, s: 0, u: 1024, h: 10 }, yaw: 0.4, pitch: -0.1 };
    client.tick(stillSample);
    const presenceWs = sockets.find((s) => s.url.includes('/presence/ws')) as MockWebSocket;
    const shardWs1 = sockets.find((s) => s.url.includes('/shard/')) as MockWebSocket;
    presenceWs.open();
    shardWs1.open();

    // Advance 15 s without moving -> idling=true while still stealth (0 packets sent).
    now += 15_000;
    client.tick(stillSample);
    expect(client.status().visibility).toBe('stealth');
    expect(shardWs1.sentBinary).toHaveLength(0);

    // Clicking "Live" (`setVisibility('public')`) while standing still must transmit immediately.
    client.setVisibility('public');
    client.tick(stillSample);
    expect(client.status().visibility).toBe('public');
    expect(shardWs1.sentBinary).toHaveLength(1);
    expect(shardWs1.sentBinary[0]?.byteLength).toBe(POSE_PACKET_BYTES);
    expect(decodePosePacket(shardWs1.sentBinary[0] as Uint8Array)?.entityId).toBe(77);

    // Drop shard socket while standing still -> preserves `'public'`, catches ctor error cleanly,
    // then reconnects on next backoff tick and immediately re-broadcasts standing-still pose.
    shardWs1.simulateDisconnect();
    expect(client.status().visibility).toBe('public');
    expect(client.status().reconnecting).toBe(true);

    failSocketCtor = true;
    now += 1_000;
    expect(() => client.tick(stillSample)).not.toThrow();
    expect(client.status().visibility).toBe('public');
    expect(client.status().reconnecting).toBe(true);

    failSocketCtor = false;
    now += 2_000;
    client.tick(stillSample);
    const shardWs2 = sockets.at(-1) as MockWebSocket;
    expect(shardWs2).not.toBe(shardWs1);
    expect(shardWs2.url).toContain('/shard/');
    shardWs2.open();
    client.tick(stillSample);
    expect(client.status().visibility).toBe('public');
    expect(shardWs2.sentBinary).toHaveLength(1);
    expect(shardWs2.sentBinary[0]?.byteLength).toBe(POSE_PACKET_BYTES);

    client.stop();

    // 4. Option B `3L+3W` strip classification on `formatCoExplorerRoster`.
    const oneillSpec = {
      ends: 'caps' as const,
      generator: 'oneill-banded-v1',
      circumferenceM: 20_480,
    };
    const roster = formatCoExplorerRoster(
      [
        {
          entityId: 10,
          actorKind: 'human',
          mode: 'walk',
          emote: 'none',
          rs: 0,
          ru: 0,
          pos: { ts0: 0, s: 1_000, u: 0, h: 5 },
          yaw: 0,
          pitch: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          lastSeenMs: 9_800,
        },
        {
          entityId: 20,
          actorKind: 'agent',
          mode: 'fly',
          emote: 'none',
          rs: 0,
          ru: 0,
          pos: { ts0: 0, s: 4_500, u: 0, h: 40 },
          yaw: 0,
          pitch: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          lastSeenMs: 9_900,
        },
      ],
      { ts0: 0, s: 1_000, u: 0, h: 5 },
      20_480,
      10_000,
      oneillSpec,
    );
    expect(roster[0]?.stripSurface).toBe('land-strip');
    expect(roster[0]?.onOptionBWindow).toBe(false);
    expect(roster[1]?.stripSurface).toBe('window-strip');
    expect(roster[1]?.onOptionBWindow).toBe(true);
  });

  it('closes prototype-key activity leaks, pose JSON coercion/i32/UTF-8 WS caps, Option B NaN bands, health NaN leaks, and peer map bounds (v6)', () => {
    // 1. Prototype-key safety & C0/DEL control stripping in activity parsers.
    expect(parseTransitRideActivity({ active: true, ride: { phase: 'toString' } }, 100)).toBeNull();
    expect(
      parseTransitRideActivity({ active: true, ride: { phase: 'constructor' } }, 100),
    ).toBeNull();
    const digProto = parseDigSalvageYieldActivity(
      { active: true, excavatedVolumeM3: 1.5, stratum: 'toString' },
      100,
    );
    expect(digProto?.detail).toBe('tostring · 1.5 m3');
    expect(digProto?.detail).not.toContain('function');
    const digCtrl = parseDigSalvageYieldActivity(
      { active: true, excavatedVolumeM3: 2.0, stratum: 'soil\u001b[31m\u0000' },
      100,
    );
    expect(
      Array.from(digCtrl?.detail ?? '').some((ch) => {
        const code = ch.charCodeAt(0);
        return code < 0x20 || code === 0x7f;
      }),
    ).toBe(false);

    // 2. Wire codec hardening: nullish guards, strict JSON numeric types (no ''/null/false coercion),
    // array rejection, signed int32 rs/ru bounds, and true UTF-8 byte cap on managed WebSockets.
    expect(() => encodePosePacket(null as unknown as PosePacket)).toThrow(RangeError);
    expect(decodePosePacket(null as unknown as Uint8Array)).toBeNull();
    expect(posePacketFromJson([])).toBeNull();
    expect(
      posePacketFromJson({
        actorKind: 'human',
        mode: 'walk',
        entityId: '',
        sRegionM: '',
        uRegionM: '',
        h: '',
      }),
    ).toBeNull();
    expect(
      posePacketFromJson({
        actorKind: 'human',
        mode: 'walk',
        entityId: 5,
        rs: 0x80000000,
        ru: 0,
        sRegionM: 10,
        uRegionM: 10,
        h: 2,
      }),
    ).toBeNull();
    expect(
      posePacketFromJson(
        Object.create({
          actorKind: 'human',
          mode: 'walk',
          entityId: 5,
          sRegionM: 10,
          uRegionM: 10,
          h: 2,
        }),
      ),
    ).toBeNull();

    // Multibyte UTF-8 frame (>64 KiB UTF-8 bytes despite <64k UTF-16 chars) dropped on both send & recv.
    const ws = new MockWebSocket('wss://arcward.app/_/w/test/presence/ws');
    const receivedJson: unknown[] = [];
    const managed = openManagedSocket('wss://arcward.app/_/w/test/presence/ws', () => ws, {
      onJson: (m) => receivedJson.push(m),
    });
    ws.open();
    managed.sendJson({ pad: '€'.repeat(25_000) });
    expect(ws.sentText).toHaveLength(0);
    ws.receiveJson({ pad: '€'.repeat(25_000) });
    expect(receivedJson).toHaveLength(0);
    managed.close();

    // 3. Option B non-finite bands -> 3L+3W default, non-string URL safety, and bearing/overflow guards.
    expect(
      resolvePresenceOptionBPairCount({
        ends: 'caps',
        bands: Number.NaN,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);
    expect(isSafeRelativeWorldUrl(null as unknown as string)).toBe(false);
    const extremeRoster = formatCoExplorerRoster(
      [
        {
          entityId: 3,
          actorKind: 'human',
          mode: 'walk',
          emote: 'none',
          rs: 0,
          ru: 0,
          pos: { ts0: 1e308, s: 10, u: 0, h: 0 },
          yaw: 0,
          pitch: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          lastSeenMs: 9_900,
        },
      ],
      { ts0: 0, s: 0, u: 0, h: 0 },
      0,
      10_000,
    );
    expect(Number.isFinite(extremeRoster[0]?.distanceM)).toBe(true);
    expect(extremeRoster[0]?.bearingDeg).toBeGreaterThanOrEqual(0);
    expect(extremeRoster[0]?.bearingDeg).toBeLessThan(360);

    // 4. Health formatter never leaks NaN into aria-live HUD text or title.
    const nanHealth = formatLivePresenceHealth({
      sharedMode: true,
      presenceConnected: true,
      connectedShards: 1,
      reconnecting: false,
      reconnectInMs: null,
      reconnectAttempt: Number.NaN,
      linkQuality: {
        state: 'excellent',
        rttMs: Number.NaN,
        minRttMs: 0,
        maxRttMs: 0,
        jitterMs: Number.NaN,
        packetLossPct: Number.NaN,
        sampleCount: 3,
        windowSamples: 3,
        consecutiveTimeouts: Number.NaN,
      },
    });
    expect(nanHealth.text).toBe('Excellent');
    expect(nanHealth.text).not.toContain('NaN');
    expect(nanHealth.title).not.toContain('NaN');

    const nanRecon = formatLivePresenceHealth({
      sharedMode: true,
      presenceConnected: false,
      connectedShards: 0,
      reconnecting: true,
      reconnectInMs: 1_500,
      reconnectAttempt: Number.NaN,
      linkQuality: {
        state: 'offline',
        rttMs: 0,
        minRttMs: 0,
        maxRttMs: 0,
        jitterMs: 0,
        packetLossPct: 0,
        sampleCount: 0,
        windowSamples: 0,
        consecutiveTimeouts: 0,
      },
    });
    expect(nanRecon.title).toBe('Reconnecting (attempt 1)');

    // 5. Client bounds remotePeers at 256, clamps summary counts, ignores bogus pong RTTs, and isolates throwing readSample / bad simTick.
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const sockets: MockWebSocket[] = [];
    let now = 50_000;
    const client = createLivePresenceClient({
      ringKey: ringKey(spec),
      circumferenceM: spec.circumferenceM,
      sharedMode: true,
      origin: 'https://arcward.app',
      localEntityId: 1,
      initialVisibility: 'public',
      nowMs: () => now,
      readSample: () => {
        throw new Error('sample boom');
      },
      createSocket: (url) => {
        const s = new MockWebSocket(url);
        sockets.push(s);
        return s;
      },
    });
    expect(() => client.tick()).not.toThrow();
    client.tick({ pos: { ts0: 0, s: 100, u: 0, h: 2 }, yaw: 0, pitch: 0, simTick: Number.NaN });
    const presenceWs = sockets.find((s) => s.url.includes('/presence/ws')) as MockWebSocket;
    const shardWs = sockets.find((s) => s.url.includes('/shard/')) as MockWebSocket;
    presenceWs.open();
    shardWs.open();
    // Extreme simTick / out-of-range h never throws inside tick().
    expect(() =>
      client.tick({ pos: { ts0: 0, s: 120, u: 0, h: 1e40 }, yaw: 0, pitch: 0, simTick: -5 }),
    ).not.toThrow();
    // Bogus pong timestamp (-1e15) must not poison linkQuality RTT; huge summary counts clamped <= 1_000_000.
    shardWs.receiveJson({ type: 'pong', ts: -1e15 });
    expect(client.status().linkQuality.sampleCount).toBe(0);
    presenceWs.receiveJson({ type: 'summary', humanCount: 99_999_999, agentCount: 88_888_888 });
    expect(client.status().ringHumans).toBe(1_000_000);
    expect(client.status().ringAgents).toBe(1_000_000);
    // Flood 300 distinct remote peer entityIds -> bounded at 256 internal peers.
    for (let id = 2; id <= 301; id++) {
      now += 1;
      shardWs.receiveBinary(
        encodePosePacket({
          actorKind: 'human',
          mode: 'walk',
          emote: 'none',
          entityId: id,
          simTick: id,
          rs: 0,
          ru: 0,
          sRegionM: 10,
          uRegionM: 10,
          h: 2,
          yaw: 0,
          pitch: 0,
          vx: 0,
          vy: 0,
          vz: 0,
        }),
      );
    }
    expect(client.status().nearbyHumans).toBeLessThanOrEqual(256);
    client.stop();
  });

  it('hardens prototype-inherited activity/health payloads, C1 controls, NaN strip ts0, WS scheme validation, extreme ringPosToRegionLocal, composedPath hotkeys & copyText rejections', async () => {
    // 1. Prototype-inherited payloads ignored across health & all activity parsers.
    const inheritedHealth = Object.create({
      sharedMode: true,
      presenceConnected: true,
      connectedShards: 1,
      linkQuality: { state: 'excellent', rttMs: 12, sampleCount: 3 },
    });
    expect(formatLivePresenceHealth(inheritedHealth).text).toBe('');
    const bogusStateHealth = formatLivePresenceHealth({
      sharedMode: true,
      presenceConnected: true,
      connectedShards: 1,
      reconnecting: false,
      reconnectInMs: null,
      reconnectAttempt: 0,
      linkQuality: {
        state: 'injected' as unknown as 'offline',
        rttMs: 10,
        minRttMs: 10,
        maxRttMs: 10,
        jitterMs: 1,
        packetLossPct: 0,
        sampleCount: 1,
        windowSamples: 1,
        consecutiveTimeouts: 0,
      },
    });
    expect(bogusStateHealth.tone).toBe('offline');
    expect(bogusStateHealth.title).not.toContain('injected');

    expect(parseBuildingEnclosureActivity(Object.create({ enclosed: true }), 100)).toBeNull();
    expect(parseFaunaCallActivity(Object.create({ species: 'Strider' }), 100)?.detail).toBe(
      'Nearby fauna call',
    );
    expect(parseTransitRelayActivity(Object.create({ hubName: 'North' }), 100)?.detail).toBe(
      'Relay online',
    );
    expect(
      parseCraftFlightEnvelopeActivity(Object.create({ regime: 'exosphere-rcs' }), 100),
    ).toBeNull();
    expect(parseSystemSpaceActivity(Object.create({ active: true }), 100)).toBeNull();
    // Negative yields cannot cancel or fabricate positive excavation activity; C1 controls stripped.
    expect(
      parseDigSalvageYieldActivity({ soil: -5, calcite: -2, excavatedVolumeM3: -1 }, 100),
    ).toBeNull();
    const cleanedFauna = parseFaunaCallActivity({ species: 'Ridge\u0085Call\u009bTest' }, 100);
    expect(cleanedFauna?.detail).toBe('Ridge Call Test');

    // 2. NaN pos.ts0 in classifyPresenceOneillStrip never produces "NaN" strip labels.
    const oneillSpec = { ends: 'caps' as const, bands: 6, circumferenceM: 20_480 };
    const nanStrip = classifyPresenceOneillStrip(
      { ts0: Number.NaN, s: 100, u: 0, h: 0 },
      oneillSpec,
    );
    expect(Number.isFinite(nanStrip.stripIndex)).toBe(true);
    expect(nanStrip.badgeLabel).not.toContain('NaN');

    // 3. C1 controls rejected in relative world URLs & javascript: origins blocked in WS URLs.
    expect(isSafeRelativeWorldUrl('/w/amber-hollow?x=1\u0085')).toBe(false);
    expect(
      buildSharedWorldInviteUrl({ origin: 'http://evil..com', pathname: '/w/amber-hollow' }),
    ).toBe('https://arcward.app/w/amber-hollow');
    expect(buildRegionShardWsUrl('javascript:alert(1)', 'amber-hollow', { rs: 0, ru: 0 })).toBe(
      'wss://arcward.app/_/w/amber-hollow/shard/0/0/ws',
    );
    expect(buildRingPresenceWsUrl('data:text/html,x', 'amber-hollow')).toBe(
      'wss://arcward.app/_/w/amber-hollow/presence/ws',
    );

    // 4. Extreme ts0=1e305 & s=1e308 wrap cleanly in ringPosToRegionLocal without NaN/Infinity.
    const extremeLocal = ringPosToRegionLocal({ ts0: 1e305, s: 1e308, u: 120, h: 5 }, 20_480);
    expect(Number.isFinite(extremeLocal.rs)).toBe(true);
    expect(Number.isFinite(extremeLocal.sRegionM)).toBe(true);

    // 5. shouldToggleLivePresencePill walks full composedPath and respects .aw-clean / aria-modal.
    expect(
      shouldToggleLivePresencePill(
        {
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: 'KeyP',
          composedPath: () => [{ tagName: 'SPAN' }, { tagName: 'INPUT', type: 'text' }],
        } as unknown as KeyboardEvent,
        null,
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
        } as unknown as KeyboardEvent,
        {
          activeElement: null,
          querySelector: (sel: string) => (sel === '.aw-clean' ? ({} as Element) : null),
          documentElement: { classList: { contains: () => false } },
        } as unknown as Document,
      ),
    ).toBe(false);

    // 6. Null opts in createLivePresenceClient and throwing readLiveView fallback in attachLivePresence.
    const nullClient = createLivePresenceClient(
      null as unknown as Parameters<typeof createLivePresenceClient>[0],
    );
    expect(nullClient.status().sharedMode).toBe(false);
    nullClient.stop();

    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const ctrl = attachLivePresence(
      {
        spec,
        readLiveView: () => {
          throw new Error('live boom');
        },
        readCurrentView: () => ({
          pos: { ts0: 0, s: 50, u: 0, h: 5 },
          look: [0, 0] as [number, number],
        }),
        onRingChange: () => () => {},
      } as unknown as Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
      {
        pathname: '/r/amber-hollow',
        doc: null,
        win: null,
        manualTickOnly: true,
        copyText: () => Promise.reject(new Error('clipboard blocked')),
      },
    );
    expect(ctrl.getStripClassification().surface).toBe('open-ring');
    expect(LIVE_PRESENCE_CSS).toContain('100dvw');
    expect(LIVE_PRESENCE_CSS).toContain('100dvh');
    ctrl.stop();
  });
});

describe('web/live-presence — graceful unavailable fallback on repeated upgrade failures (#5490)', () => {
  it('stops reconnect churn after repeated never-opened failures, formats calm solo status, and recovers on wakeup', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const sockets: MockWebSocket[] = [];
    let now = 10_000;
    const statuses: LivePresenceStatus[] = [];

    const client = createLivePresenceClient({
      ringKey: ringKey(spec),
      circumferenceM: spec.circumferenceM,
      sharedMode: true,
      origin: 'https://arcward.app',
      localEntityId: 55,
      maxConnectFailures: 3,
      reconnectBackoff: { baseMs: 1_000, maxMs: 1_000, jitterFraction: 0 },
      nowMs: () => now,
      createSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      onStatusChange: (st) => statuses.push(st),
    });

    const sample = { pos: { ts0: 16, s: 0, u: 1024, h: 10 }, yaw: 0, pitch: 0 };

    // Attempt 1 (initial): both presence and shard fail without opening -> still reconnecting.
    client.tick(sample);
    expect(sockets).toHaveLength(2);
    for (const s of sockets) s.simulateDisconnect();
    expect(client.status().unavailable).toBe(false);
    expect(client.status().reconnecting).toBe(true);

    // Attempt 2: advance past backoff, fail without opening again.
    now += 1_000;
    client.tick(sample);
    expect(sockets).toHaveLength(4);
    for (const s of sockets.slice(2)) s.simulateDisconnect();
    expect(client.status().unavailable).toBe(false);
    expect(client.status().reconnecting).toBe(true);

    // Attempt 3: final failure triggers calm unavailable fallback and cancels reconnect churn!
    now += 1_000;
    client.tick(sample);
    expect(sockets).toHaveLength(6);
    for (const s of sockets.slice(4)) s.simulateDisconnect();
    expect(client.status().unavailable).toBe(true);
    expect(client.status().reconnecting).toBe(false);
    expect(client.status().reconnectInMs).toBeNull();

    // Format health readout calmly when unavailable.
    const health = formatLivePresenceHealth(client.status());
    expect(health).toMatchObject({
      text: 'Live presence unavailable — exploring solo',
      tone: 'offline',
    });

    // Subsequent ticks over a long period MUST NOT open any new sockets (zero reconnect churn!).
    for (let i = 0; i < 10; i++) {
      now += 5_000;
      client.tick(sample);
    }
    expect(sockets).toHaveLength(6);

    // Tab wakeup / network online clears unavailable state and allows clean recovery!
    client.handleWakeup();
    expect(client.status().unavailable).toBe(false);
    expect(sockets).toHaveLength(8);
    for (const s of sockets.slice(6)) s.open();
    expect(client.status().presenceConnected).toBe(true);
    expect(client.status().connectedShards).toBe(1);
    expect(statuses.some((s) => s.unavailable)).toBe(true);

    client.stop();
  });

  it('surfaces "Live presence unavailable — exploring solo" in the pill and disables Go Public while unavailable', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const sockets: MockWebSocket[] = [];
    let now = 30_000;

    interface MiniEl {
      className: string;
      textContent: string;
      title: string;
      type: string;
      hidden: boolean;
      disabled: boolean;
      attrs: Map<string, string>;
      children: MiniEl[];
      setAttribute(k: string, v: string): void;
      getAttribute(k: string): string | null;
      removeAttribute(k: string): void;
      appendChild(c: MiniEl): MiniEl;
      addEventListener(): void;
      removeEventListener(): void;
      remove(): void;
    }
    const makeEl = (): MiniEl => ({
      className: '',
      textContent: '',
      title: '',
      type: '',
      hidden: false,
      disabled: false,
      attrs: new Map(),
      children: [],
      setAttribute(k, v) {
        this.attrs.set(k, v);
      },
      getAttribute(k) {
        return this.attrs.get(k) ?? null;
      },
      removeAttribute(k) {
        this.attrs.delete(k);
      },
      appendChild(c) {
        this.children.push(c);
        return c;
      },
      addEventListener() {},
      removeEventListener() {},
      remove() {},
    });

    const head = makeEl();
    const body = makeEl();
    const stubDoc = {
      head,
      body,
      visibilityState: 'visible',
      createElement: () => makeEl(),
      getElementById: () => null,
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
      documentElement: { classList: { contains: () => false } },
      querySelector: () => null,
    } as unknown as Document;

    const app = {
      spec,
      readLiveView: () => ({
        pos: { ts0: 16, s: 0, u: 1024, h: 10 },
        look: [0, 0] as [number, number],
      }),
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>;

    const ctrl = attachLivePresence(app, {
      pathname: '/w/amber-hollow',
      doc: stubDoc,
      win: null,
      manualTickOnly: true,
      maxConnectFailures: 2,
      reconnectBackoff: { baseMs: 500, maxMs: 500, jitterFraction: 0 },
      nowMs: () => now,
      createSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    ctrl.tickNow();
    for (const s of sockets) s.simulateDisconnect();
    now += 500;
    ctrl.tickNow();
    for (const s of sockets.slice(2)) s.simulateDisconnect();

    const pill = body.children[0] as MiniEl;
    const healthSpan = pill.children.find((c) => c.getAttribute('data-role') === 'link-health');
    const visBtn = pill.children.find((c) => c.getAttribute('data-role') === 'visibility-toggle');
    expect(ctrl.status().unavailable).toBe(true);
    expect(healthSpan?.textContent).toBe('Live presence unavailable — exploring solo');
    expect(healthSpan?.getAttribute('data-health')).toBe('offline');
    expect(visBtn?.disabled).toBe(true);

    ctrl.stop();
  });
});

describe('web/live-presence — @arcward/transport WebSocketDoAdapter unification (#5377 Phase B.3)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  function makeTestPose(simTick: number, entityId = 19): Uint8Array {
    return encodePosePacket({
      actorKind: 'human',
      mode: 'walk',
      emote: 'none',
      entityId,
      simTick,
      rs: 0,
      ru: 0,
      sRegionM: simTick * 2,
      uRegionM: 16,
      h: 8,
      yaw: 0.4,
      pitch: -0.1,
      vx: 3,
      vy: 0,
      vz: 0,
    });
  }

  it('routes JSON control and 44 B binary poses via WebSocketDoAdapter, enforces readOnly, drops stale datagrams under congestion, and cleans up on close()', () => {
    const sockets: MockWebSocket[] = [];
    const ctrlSeen: unknown[] = [];
    const binSeen: Uint8Array[] = [];
    let closedCalls = 0;

    const managed = openManagedSocket(
      'wss://arcward.app/_/w/amber-hollow/shard/0/0/ws',
      (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      {
        maxDatagramQueued: 2,
        congestionBytes: 1024,
        onJson: (m) => ctrlSeen.push(m),
        onBinary: (b) => binSeen.push(b),
        onClose: () => {
          closedCalls += 1;
        },
      },
    );

    const ws = sockets[0] as MockWebSocket;
    expect(ws).toBeDefined();
    expect(managed.adapter.kind).toBe('do-websocket');
    expect(managed.adapter.capabilities.hibernatable).toBe(true);
    expect(managed.adapter.state()).toBe('connecting');

    // Control plane queues before open; binary scratch buffer copies cleanly and drops oldest past maxDatagramQueued.
    managed.sendJson({ type: 'hello', seq: 1 });
    const scratch = new Uint8Array(POSE_PACKET_BYTES);
    for (const tick of [10, 11, 12]) {
      scratch.set(makeTestPose(tick));
      managed.sendBinary(scratch);
    }
    expect(managed.adapter.datagrams.queued).toBe(2);
    expect(managed.adapter.datagrams.dropped).toBe(1);

    ws.open();
    expect(managed.isOpen()).toBe(true);
    expect(managed.adapter.state()).toBe('open');
    expect(ws.sentText.map((t) => JSON.parse(t))).toEqual([{ type: 'hello', seq: 1 }]);
    expect(ws.sentBinary.map((b) => decodePosePacket(b)?.simTick)).toEqual([11, 12]);

    // Congestion drops oldest queued binary frame without losing newest pose on drain.
    ws.bufferedAmount = 4096;
    managed.sendBinary(makeTestPose(20));
    managed.sendBinary(makeTestPose(21));
    managed.sendBinary(makeTestPose(22));
    expect(managed.adapter.datagrams.queued).toBe(2);
    ws.bufferedAmount = 0;
    managed.sendBinary(makeTestPose(23));
    expect(ws.sentBinary.slice(-3).map((b) => decodePosePacket(b)?.simTick)).toEqual([21, 22, 23]);

    // Strict lane separation on receive: binary -> onBinary only; JSON -> onJson only.
    ws.receiveBinary(makeTestPose(99, 88));
    ws.receiveJson({ type: 'pong', ts: 42 });
    expect(binSeen).toHaveLength(1);
    expect(decodePosePacket(binSeen[0] as Uint8Array)?.entityId).toBe(88);
    expect(ctrlSeen).toEqual([{ type: 'pong', ts: 42 }]);

    // Intentional close() removes all WS listeners, sets closed state, and never invokes failure onClose().
    managed.close();
    expect(managed.isOpen()).toBe(false);
    expect(managed.adapter.state()).toBe('closed');
    expect(closedCalls).toBe(0);
    expect(ws.listenerCount('open')).toBe(0);
    expect(ws.listenerCount('message')).toBe(0);
    expect(ws.listenerCount('close')).toBe(0);
    expect(ws.listenerCount('error')).toBe(0);

    // Read-only adapter blocks outbound datagrams at transport layer while forwarding JSON subscribe control.
    const roSockets: MockWebSocket[] = [];
    const roManaged = openManagedSocket(
      'wss://arcward.app/_/w/amber-hollow/shard/1/0/ws?ro=1',
      (url) => {
        const s = new MockWebSocket(url);
        roSockets.push(s);
        return s;
      },
      { readOnly: true },
    );
    const roWs = roSockets[0] as MockWebSocket;
    roWs.open();
    expect(roManaged.adapter.datagrams.send(makeTestPose(1))).toBe(false);
    roManaged.sendJson({ type: 'subscribe', readOnly: true });
    expect(roWs.sentText).toHaveLength(1);
    expect(roWs.sentBinary).toHaveLength(0);
    roManaged.close();
  });

  it('drives deterministic reconnect backoff through WebSocketDoAdapter and cancels timers cleanly on close()', async () => {
    vi.useFakeTimers();
    const sockets: MockWebSocket[] = [];
    const states: string[] = [];

    const managed = openManagedSocket(
      'wss://arcward.app/_/w/amber-hollow/presence/ws',
      (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      {
        autoReconnect: true,
        reconnectBackoff: { baseMs: 250, maxMs: 1000, jitterFraction: 0 },
        onOpen: () => states.push('open'),
        onReconnecting: () => states.push('reconnecting'),
        onClose: () => states.push('closed'),
      },
    );

    expect(sockets).toHaveLength(1);
    sockets[0]?.open();
    expect(states).toEqual(['open']);

    // Abnormal disconnect schedules exact 250 ms reconnect attempt via WebSocketDoAdapter.
    sockets[0]?.simulateDisconnect(1006);
    expect(managed.adapter.state()).toBe('reconnecting');
    expect(states).toEqual(['open', 'reconnecting']);

    await vi.advanceTimersByTimeAsync(249);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);

    sockets[1]?.open();
    expect(managed.adapter.state()).toBe('open');
    expect(states).toEqual(['open', 'reconnecting', 'open']);

    // Closing while reconnecting cancels pending reconnect timer and prevents zombie dials.
    sockets[1]?.simulateDisconnect(1006);
    expect(managed.adapter.state()).toBe('reconnecting');
    managed.close();
    expect(managed.adapter.state()).toBe('closed');
    await vi.advanceTimersByTimeAsync(5000);
    expect(sockets).toHaveLength(2);
    expect(states).toEqual(['open', 'reconnecting', 'open', 'reconnecting']);
  });

  it('enforces offline resilience when navigator.onLine is false and recovers cleanly on wakeup', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const sockets: MockWebSocket[] = [];
    let now = 80_000;
    let online = false;
    vi.stubGlobal('navigator', {
      get onLine() {
        return online;
      },
    });

    const client = createLivePresenceClient({
      ringKey: ringKey(spec),
      circumferenceM: spec.circumferenceM,
      sharedMode: true,
      origin: 'https://arcward.app',
      localEntityId: 33,
      reconnectBackoff: { baseMs: 500, maxMs: 2000, jitterFraction: 0 },
      nowMs: () => now,
      createSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    const sampleA = { pos: { ts0: 16, s: 0, u: 1024, h: 10 }, yaw: 0, pitch: 0 };
    // Starting offline produces zero WebSocket dials and zero spurious unavailable fallback churn.
    client.tick(sampleA);
    now += 2_000;
    client.tick(sampleA);
    expect(sockets).toHaveLength(0);
    expect(client.status().unavailable).toBe(false);
    expect(client.status().reconnecting).toBe(false);
    expect(client.status().linkQuality.state).toBe('offline');

    // Coming back online + wakeup connects presence and shard immediately.
    online = true;
    client.handleWakeup();
    expect(sockets).toHaveLength(2);
    for (const s of sockets) s.open();
    expect(client.status().presenceConnected).toBe(true);
    expect(client.status().connectedShards).toBe(1);

    // Dropping offline mid-session closes active sockets cleanly and rejects subsequent offline ticks.
    online = false;
    client.handleOffline();
    expect(sockets.every((s) => s.closed)).toBe(true);
    expect(client.status().presenceConnected).toBe(false);
    expect(client.status().connectedShards).toBe(0);
    expect(client.status().reconnecting).toBe(false);

    // Solo movement while offline updates lastKnownPos safely without opening WebSockets.
    const movedPos = { ts0: 80, s: 0, u: 1024, h: 10 };
    client.tick({ pos: movedPos, yaw: 0, pitch: 0 });
    expect(sockets).toHaveLength(2);

    // Coming online + wakeup connects straight to the explorer's latest region shard.
    online = true;
    client.handleWakeup();
    expect(sockets).toHaveLength(4);
    for (const s of sockets.slice(2)) s.open();
    expect(client.status().activeRegion).toEqual({ rs: 2, ru: 0 });

    client.stop();
  });

  it('preserves Vite BASE_URL prefix, coordinates, and strict CLI/route validation (#6210)', () => {
    vi.stubEnv('BASE_URL', '/ring-world/');

    expect(resolveWorldRingSlug('/ring-world/w/amber-hollow/kalo/1.5,-2')).toBe('amber-hollow');
    expect(resolveWorldRingSlug('/ring-world-2/w/amber-hollow')).toBeNull();
    expect(resolveStrictCliRingKey('/ring-world/w/amber-hollow/kalo/1.5,-2')).toBe('amber-hollow');
    expect(
      isSafeRelativeWorldUrl('/ring-world/w/amber-hollow/kalo/1.5,-2?flags=live-presence'),
    ).toBe(true);
    expect(isSafeRelativeWorldUrl('/ring-world-2/w/amber-hollow')).toBe(false);

    expect(
      buildWorldModeToggleUrl({
        targetMode: 'shared',
        pathname: '/ring-world/r/amber-hollow/kalo/1.5,-2',
        search: '?t=0.38',
      }),
    ).toBe(
      '/ring-world/w/amber-hollow/kalo/1.5,-2?flags=live-presence%2Cexplorer-avatars%2Cshared-edits%2Cshared-world-sync',
    );
    expect(
      buildWorldModeToggleUrl({
        targetMode: 'solo',
        pathname: '/ring-world/w/amber-hollow/kalo/1.5,-2',
        search: '?t=0.38',
      }),
    ).toBe('/ring-world/r/amber-hollow/kalo/1.5,-2?t=0.38');
    expect(
      buildSharedWorldInviteUrl({
        origin: 'https://paulkinlan.github.io',
        pathname: '/ring-world/r/amber-hollow/kalo/1.5,-2',
        search: '?gen=oneill-banded-v1',
      }),
    ).toBe(
      'https://paulkinlan.github.io/ring-world/w/amber-hollow/kalo/1.5,-2?gen=oneill-banded-v1',
    );

    vi.unstubAllEnvs();
  });
});

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { RingSpec, SidekickSnapshot, SidekickTask } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { testSession } from '../identity/fixtures.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { RegionShardDO } from '../presence-do/region-shard-do.ts';
import type { DoStateLike, DoStorageLike, DoWebSocketLike } from '../presence-do/types.ts';
import { queryChunkEdits } from '../shared-edits/store.ts';
import { chunkAndRegionForPos } from '../shared-edits/validate.ts';
import {
  base64ToArrayBuffer,
  decodeSidekickSnapshotWire,
  encodeSidekickSnapshotWire,
  packAreaEditsBinary,
  unpackAreaEditsBinary,
} from './codec.ts';
import {
  bytesEqualArrayBuffer,
  handleSidekickDoRequest,
  isSidekickDoPath,
  replaySidekickOpLog,
  SIDEKICK_METRIC_ACTIVE,
  SIDEKICK_METRIC_ALARMS,
  SIDEKICK_METRIC_CPU_MS,
  SidekickDO,
  type SidekickDoMetricEvent,
  type SidekickDoStateLike,
  type SidekickDoStorageLike,
  type SidekickRecordedOp,
  SidekickRunner,
  sidekickDoId,
} from './public.ts';

function makeTestEnv(overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('ok') },
    OBS_DB: {} as D1Database,
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
    IDENTITY_SECRET: 'sidekick-do-test-secret-0123456789',
    ...overrides,
  };
}

function createFakeDoStorage(): SidekickDoStorageLike & {
  nextAlarm: number | null;
  kv: Map<string, unknown>;
} {
  const kv = new Map<string, unknown>();
  return {
    kv,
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
    async deleteAlarm() {
      this.nextAlarm = null;
    },
    async setAlarm(time: number | Date) {
      this.nextAlarm = typeof time === 'number' ? time : time.getTime();
    },
  };
}

function createFakeDoState(
  storage = createFakeDoStorage(),
): SidekickDoStateLike & { readonly storage: typeof storage } {
  return {
    storage,
    acceptWebSocket() {},
    getWebSockets() {
      return [];
    },
  };
}

function makeGatewayNamespace(doFactory: (doName: string) => SidekickDO): DurableObjectNamespace {
  const cache = new Map<string, SidekickDO>();
  return {
    idFromName(name: string): DurableObjectId {
      return { name, toString: () => name };
    },
    get(id: DurableObjectId): DurableObjectStub {
      const name = id.name ?? id.toString();
      let instance = cache.get(name);
      if (!instance) {
        instance = doFactory(name);
        cache.set(name, instance);
      }
      return {
        id,
        name,
        fetch(input: RequestInfo | URL, init?: RequestInit) {
          const req = input instanceof Request ? input : new Request(input, init);
          return instance.fetch(req);
        },
      };
    },
  };
}

function makeTestSnapshot(
  ownerId: string,
  queue: readonly SidekickTask[],
  spec: RingSpec = ringSpecFromSeed(4878n, 'sidekick-test', { ringClass: 'small' }).spec,
  pos = { ts0: 0, s: 1_024, u: 0, h: 42 },
): SidekickSnapshot {
  return {
    spec,
    state: {
      ownerId,
      sidekick: `${ownerId}:1`,
      pose: { pos, look: { yaw: 0, pitch: 0 } },
      mode: 'fly',
      queue,
      status: queue.length > 0 ? 'running' : 'idle',
    },
    areaEdits: new ArrayBuffer(0),
  };
}

describe('SidekickDO server continuation (#4878)', () => {
  it('enforces strict wire validation (uint64 seed, binary chunks, prototype & owner guards)', () => {
    const spec = ringSpecFromSeed(9001n, 'sidekick-codec', { ringClass: 'small' }).spec;
    const snap = makeTestSnapshot('p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', [], spec);
    const wire = encodeSidekickSnapshotWire(snap);
    expect(typeof (wire.spec as { seed: unknown }).seed).toBe('string');
    const decoded = decodeSidekickSnapshotWire(wire, 'p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(decoded.spec.seed).toBe(9001n);
    expect(bytesEqualArrayBuffer(decoded.areaEdits, new ArrayBuffer(0))).toBe(true);

    const packed = packAreaEditsBinary([new Uint8Array([1, 2, 3, 4]).buffer]);
    expect(unpackAreaEditsBinary(packed).chunks.length).toBe(1);
    expect(() => unpackAreaEditsBinary(new Uint8Array([0, 1, 2]).buffer)).toThrow(RangeError);

    expect(() =>
      decodeSidekickSnapshotWire(
        { ...wire, spec: { ...(wire.spec as object), seed: '99999999999999999999999999' } },
        'p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      ),
    ).toThrow(RangeError);
    expect(() =>
      decodeSidekickSnapshotWire(
        { ...wire, placeMemory: ['secret base'] },
        'p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      ),
    ).toThrow(RangeError);
    expect(() => decodeSidekickSnapshotWire(wire, 'p_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')).toThrow(
      RangeError,
    );
    expect(() => sidekickDoId('bad:owner', 1)).toThrow(RangeError);
  });

  it('rejects unauthenticated callers, cross-owner access, shared worlds, and saturated rate limits', async () => {
    const env = makeTestEnv();
    const alice = await testSession(env);
    const bob = await testSession(env);
    const metrics: SidekickDoMetricEvent[] = [];
    const doCache = new Map<string, SidekickDO>();
    const ns = makeGatewayNamespace((name) => {
      const d = new SidekickDO(createFakeDoState(), { env, onMetric: (m) => metrics.push(m) });
      doCache.set(name, d);
      return d;
    });

    expect(isSidekickDoPath('/_/sidekick/p_1234/handoff')).toBe(true);
    expect(isSidekickDoPath('/_/sidekick/p_1234/other')).toBe(false);
    expect(isSidekickDoPath('/_/sidekick/%ZZ/status')).toBe(false);
    const badPathRes = await handleSidekickDoRequest(
      new Request('https://arcward.app/_/sidekick/%ZZ/status', { headers: alice.human }),
      env,
      { namespace: ns },
    );
    expect(badPathRes.status).toBe(404);

    const snap = makeTestSnapshot(alice.playerId, []);
    const handoffPayload = JSON.stringify({
      worldScope: 'private',
      leaseVersion: 0,
      snapshot: encodeSidekickSnapshotWire(snap),
    });

    // 1. Missing owner token -> 401 before touching DO
    const unauth = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: handoffPayload,
      }),
      env,
      { namespace: ns },
    );
    expect(unauth.status).toBe(401);
    expect(doCache.size).toBe(0);

    // 2. Wrong owner trying to address Alice's sidekick -> 403 before touching DO
    const crossOwner = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/handoff`, {
        method: 'POST',
        headers: { ...bob.human, 'Content-Type': 'application/json' },
        body: handoffPayload,
      }),
      env,
      { namespace: ns },
    );
    expect(crossOwner.status).toBe(403);
    expect(doCache.size).toBe(0);

    // 3. Shared world scope rejected (Wave 20 private `/r/` only)
    const sharedRes = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/handoff`, {
        method: 'POST',
        headers: { ...alice.agent, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'shared',
          leaseVersion: 0,
          snapshot: encodeSidekickSnapshotWire(snap),
        }),
      }),
      env,
      { namespace: ns },
    );
    expect(sharedRes.status).toBe(403);

    // 4. Dual per-identity / per-IP rate limits fail closed (429) without entering DO
    // for both read status checks (`readIpLimiter` / `RL_MCP_READ_ID`) and writes (`ipLimiter` / `RL_WORLD_WRITE_ID`).
    const tightIp = new RateLimiter(0, 0);
    const readIpLimited = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/status`, {
        method: 'GET',
        headers: { ...alice.human, 'CF-Connecting-IP': '203.0.113.10' },
      }),
      env,
      { namespace: ns, readIpLimiter: tightIp },
    );
    expect(readIpLimited.status).toBe(429);

    const writeIpLimited = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/handoff`, {
        method: 'POST',
        headers: {
          ...alice.human,
          'CF-Connecting-IP': '203.0.113.10',
          'Content-Type': 'application/json',
        },
        body: handoffPayload,
      }),
      env,
      { namespace: ns, ipLimiter: tightIp },
    );
    expect(writeIpLimited.status).toBe(429);

    let readRlChecks = 0;
    let writeRlChecks = 0;
    const readBindingLimited = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/status`, {
        method: 'GET',
        headers: { ...alice.human },
      }),
      {
        ...env,
        RL_MCP_READ_ID: {
          limit: async () => {
            readRlChecks += 1;
            return { success: false };
          },
        },
        RL_WORLD_WRITE_ID: {
          limit: async () => {
            writeRlChecks += 1;
            return { success: true };
          },
        },
      },
      { namespace: ns },
    );
    expect(readBindingLimited.status).toBe(429);
    expect(readRlChecks).toBe(1);
    expect(writeRlChecks).toBe(0);

    const writeBindingLimited = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/take-back`, {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedLeaseVersion: 0 }),
      }),
      {
        ...env,
        RL_WORLD_WRITE_ID: {
          limit: async () => {
            writeRlChecks += 1;
            return { success: false };
          },
        },
      },
      { namespace: ns },
    );
    expect(writeBindingLimited.status).toBe(429);
    expect(writeRlChecks).toBe(1);
    expect(metrics.length).toBe(0);
  });

  it('isolates GET /status read rate limits from write actions and prevents polling starvation', async () => {
    const baseEnv = makeTestEnv();
    const alice = await testSession(baseEnv);
    const ns = makeGatewayNamespace(() => new SidekickDO(createFakeDoState(), { env: baseEnv }));
    const readKeys: string[] = [];
    const writeKeys: string[] = [];
    const env: Env = {
      ...baseEnv,
      RL_MCP_READ_ID: {
        limit: async ({ key }) => {
          readKeys.push(key);
          return { success: true };
        },
      },
      RL_MCP_READ_IP: {
        limit: async ({ key }) => {
          readKeys.push(key);
          return { success: true };
        },
      },
      RL_WORLD_WRITE_ID: {
        limit: async ({ key }) => {
          writeKeys.push(key);
          return { success: true };
        },
      },
      RL_WORLD_WRITE_IP: {
        limit: async ({ key }) => {
          writeKeys.push(key);
          return { success: true };
        },
      },
    };

    const fixedNow = () => 1_700_000_000_000;
    const ipHeaders = { ...alice.human, 'CF-Connecting-IP': '198.51.100.51' };
    const snap = makeTestSnapshot(alice.playerId, []);
    const encodedSnap = encodeSidekickSnapshotWire(snap);

    // 1. Initial write uses 1 of writeOwnerLimiter's 20 tokens at t=0.
    const firstWrite = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/handoff`, {
        method: 'POST',
        headers: { ...ipHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'private',
          leaseVersion: 0,
          snapshot: encodedSnap,
        }),
      }),
      env,
      { namespace: ns, now: fixedNow },
    );
    expect(firstWrite.status).toBe(200);
    expect(writeKeys).toEqual([`sidekick:id:${alice.playerId}`, 'sidekick:ip:ip:198.51.100.51']);
    expect(readKeys.length).toBe(0);

    // 2. 40 consecutive GET /status polls with zero elapsed time all succeed (200)
    // and never consume RL_WORLD_WRITE_* or writeOwnerLimiter tokens.
    for (let i = 0; i < 40; i++) {
      const poll = await handleSidekickDoRequest(
        new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/status`, {
          method: 'GET',
          headers: ipHeaders,
        }),
        env,
        { namespace: ns, now: fixedNow },
      );
      expect(poll.status).toBe(200);
    }
    expect(writeKeys.length).toBe(2);
    expect(readKeys.length).toBe(80);
    expect(readKeys[0]).toBe(`sidekick:read:id:${alice.playerId}`);
    expect(readKeys[1]).toBe('sidekick:read:ip:ip:198.51.100.51');

    // 3. All remaining 19 write tokens (20 total - 1 initial) remain unstarved at t=0,
    // while the 21st write fails closed (429) and status polling still returns 200.
    let leaseVersion = 1;
    for (let i = 0; i < 19; i++) {
      const isHandoff = leaseVersion % 2 === 0;
      const writeRes = await handleSidekickDoRequest(
        new Request(
          `https://arcward.app/_/sidekick/${alice.playerId}:1/${isHandoff ? 'handoff' : 'take-back'}`,
          {
            method: 'POST',
            headers: { ...ipHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify(
              isHandoff
                ? { worldScope: 'private', leaseVersion, snapshot: encodedSnap }
                : { expectedLeaseVersion: leaseVersion },
            ),
          },
        ),
        env,
        { namespace: ns, now: fixedNow },
      );
      expect(writeRes.status).toBe(200);
      leaseVersion += 1;
    }

    const writeExhausted = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/take-back`, {
        method: 'POST',
        headers: { ...ipHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedLeaseVersion: leaseVersion }),
      }),
      env,
      { namespace: ns, now: fixedNow },
    );
    expect(writeExhausted.status).toBe(429);

    const statusDuringWriteLimit = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/status`, {
        method: 'GET',
        headers: ipHeaders,
      }),
      env,
      { namespace: ns, now: fixedNow },
    );
    expect(statusDuringWriteLimit.status).toBe(200);

    // 4. Read status endpoint still enforces its own dedicated readOwnerLimiter ceiling
    // independently of injected write limiters.
    const opts = {
      namespace: ns,
      now: fixedNow,
      ownerLimiter: new RateLimiter(1, 0),
      ipLimiter: new RateLimiter(10, 0),
      readOwnerLimiter: new RateLimiter(3, 0),
      readIpLimiter: new RateLimiter(10, 0),
    };
    const w1 = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/handoff`, {
        method: 'POST',
        headers: { ...ipHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'private',
          leaseVersion,
          snapshot: encodedSnap,
        }),
      }),
      env,
      opts,
    );
    const w2 = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/take-back`, {
        method: 'POST',
        headers: { ...ipHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedLeaseVersion: leaseVersion + 1 }),
      }),
      env,
      opts,
    );
    expect([w1.status, w2.status]).toEqual([200, 429]);
    const r1 = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/status`, {
        method: 'GET',
        headers: ipHeaders,
      }),
      env,
      opts,
    );
    const r2 = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/status`, {
        method: 'GET',
        headers: ipHeaders,
      }),
      env,
      opts,
    );
    const r3 = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/status`, {
        method: 'GET',
        headers: ipHeaders,
      }),
      env,
      opts,
    );
    const r4 = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/status`, {
        method: 'GET',
        headers: ipHeaders,
      }),
      env,
      opts,
    );
    expect([r1.status, r2.status, r3.status, r4.status]).toEqual([200, 200, 200, 429]);
  });

  it('rejects stale/simultaneous leases, handles DO restart & duplicate alarms, and purges cleanly', async () => {
    const env = makeTestEnv();
    const alice = await testSession(env);
    const storage = createFakeDoStorage();
    let wallNow = Date.UTC(2026, 11, 13, 18, 0, 0);
    let cpuNow = 100;
    const metrics: SidekickDoMetricEvent[] = [];

    const makeDo = () =>
      new SidekickDO(createFakeDoState(storage), {
        env,
        now: () => wallNow,
        cpuNow: () => cpuNow,
        sliceMaxOps: 1,
        dailyCpuMs: 25,
        maxWallMs: 8 * 60 * 60_000,
        privateRetentionMs: 30 * 24 * 60 * 60_000,
        onMetric: (e) => metrics.push(e),
      });

    let serverDo = makeDo();
    const task: SidekickTask = {
      ownerId: alice.playerId,
      sidekick: `${alice.playerId}:1`,
      id: 't-flatten-1',
      commandId: 'c-1',
      behaviour: { kind: 'terraform', area: '@target', radiusM: 3.5, shape: 'flatten' },
    };
    const snap = makeTestSnapshot(alice.playerId, [task]);

    const res1 = await serverDo.fetch(
      new Request('https://sidekick.internal/handoff', {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'private',
          leaseVersion: 0,
          snapshot: encodeSidekickSnapshotWire(snap),
          resolvedRefs: { '@target': { ts0: 0, s: 1_024, u: 0, h: 42 } },
        }),
      }),
    );
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as { lease: { version: number; holder: string } };
    expect(body1.lease.version).toBe(1);
    expect(body1.lease.holder).toBe('server');
    expect(storage.nextAlarm).toBe(wallNow + 500);

    // Simultaneous writer conflict while server holds active lease -> 409
    const conflict = await serverDo.fetch(
      new Request('https://sidekick.internal/handoff', {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'private',
          leaseVersion: 1,
          snapshot: encodeSidekickSnapshotWire(snap),
        }),
      }),
    );
    expect(conflict.status).toBe(409);

    // Step 1 alarm slice, then simulate full DO cold restart on same persisted storage
    wallNow += 500;
    cpuNow += 3;
    await serverDo.alarm();
    serverDo = makeDo();

    wallNow += 500;
    cpuNow += 4;
    await serverDo.alarm();

    // Take back mid-job with stale leaseVersion=0 -> 409; valid version=1 -> 200 & revokes lease
    const staleTake = await serverDo.fetch(
      new Request('https://sidekick.internal/take-back', {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedLeaseVersion: 0 }),
      }),
    );
    expect(staleTake.status).toBe(409);

    const takeRes = await serverDo.fetch(
      new Request('https://sidekick.internal/take-back', {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedLeaseVersion: 1 }),
      }),
    );
    expect(takeRes.status).toBe(200);
    const taken = (await takeRes.json()) as {
      lease: { holder: string; version: number };
      ops: SidekickRecordedOp[];
    };
    expect(taken.lease.holder).toBe('client');
    expect(taken.lease.version).toBe(2);
    expect(taken.ops.length).toBe(2);
    expect(storage.nextAlarm).toBeNull();

    // Duplicate / racing alarm after take-back is a safe no-op
    await serverDo.alarm();
    const afterStatus = (await (
      await serverDo.fetch(
        new Request('https://sidekick.internal/status', { headers: alice.human }),
      )
    ).json()) as { completedOps: number; active: boolean };
    expect(afterStatus.completedOps).toBe(2);
    expect(afterStatus.active).toBe(false);

    // Stale writer handoff with version=1 < 2 rejected -> 409
    const staleWrite = await serverDo.fetch(
      new Request('https://sidekick.internal/handoff', {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'private',
          leaseVersion: 1,
          snapshot: encodeSidekickSnapshotWire(snap),
        }),
      }),
    );
    expect(staleWrite.status).toBe(409);

    // Confirm ack purge clears private snapshot/ops while keeping monotonic lease
    const ackRes = await serverDo.fetch(
      new Request('https://sidekick.internal/ack', {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({ leaseVersion: 2 }),
      }),
    );
    expect(ackRes.status).toBe(200);
    const purgedStatus = (await (
      await serverDo.fetch(
        new Request('https://sidekick.internal/status', { headers: alice.human }),
      )
    ).json()) as { completedOps: number };
    expect(purgedStatus.completedOps).toBe(0);
    expect(metrics.some((m) => m.name === SIDEKICK_METRIC_CPU_MS && m.value > 0)).toBe(true);
    expect(metrics.some((m) => m.name === SIDEKICK_METRIC_ALARMS)).toBe(true);
    expect(metrics.some((m) => m.name === SIDEKICK_METRIC_ACTIVE && m.value === 0)).toBe(true);
  });

  it('enforces daily CPU budget, 8h wall cap, and 30-day private payload expiry', async () => {
    const env = makeTestEnv();
    const alice = await testSession(env);
    const storage = createFakeDoStorage();
    let wallNow = Date.UTC(2026, 11, 13, 23, 50, 0);
    let cpuTick = 0;

    const serverDo = new SidekickDO(createFakeDoState(storage), {
      env,
      now: () => wallNow,
      cpuNow: () => {
        cpuTick += 6;
        return cpuTick;
      },
      dailyCpuMs: 10,
      sliceMaxOps: 1,
      maxWallMs: 8 * 60 * 60_000,
      privateRetentionMs: 30 * 24 * 60 * 60_000,
    });
    const tasks: SidekickTask[] = [
      {
        ownerId: alice.playerId,
        sidekick: `${alice.playerId}:1`,
        id: 't-dig',
        commandId: 'c-dig',
        behaviour: { kind: 'dig_down', at: '@target', depthM: 8 },
      },
    ];
    await serverDo.fetch(
      new Request('https://sidekick.internal/handoff', {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'private',
          leaseVersion: 0,
          snapshot: encodeSidekickSnapshotWire(makeTestSnapshot(alice.playerId, tasks)),
          resolvedRefs: { '@target': { ts0: 0, s: 1_024, u: 0, h: 42 } },
        }),
      }),
    );

    // Exhaust 10 ms daily CPU while wall elapsed is only 500 ms (distinguishing CPU vs elapsed)
    wallNow += 500;
    await serverDo.alarm();
    const cpuCapped = (await (
      await serverDo.fetch(
        new Request('https://sidekick.internal/status', { headers: alice.human }),
      )
    ).json()) as { stopReason: string; active: boolean };
    expect(cpuCapped.active).toBe(false);
    expect(cpuCapped.stopReason).toBe('cap_cpu');

    // Cross into next UTC day + resume, then hit 8h wall cap
    wallNow += 20 * 60_000;
    await serverDo.fetch(
      new Request('https://sidekick.internal/handoff', {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'private',
          leaseVersion: 1,
          snapshot: encodeSidekickSnapshotWire(makeTestSnapshot(alice.playerId, tasks)),
          resolvedRefs: { '@target': { ts0: 0, s: 1_024, u: 0, h: 42 } },
        }),
      }),
    );
    wallNow += 8 * 60 * 60_000 + 1;
    await serverDo.alarm();
    const wallCapped = (await (
      await serverDo.fetch(
        new Request('https://sidekick.internal/status', { headers: alice.human }),
      )
    ).json()) as { stopReason: string; active: boolean };
    expect(wallCapped.stopReason).toBe('cap_wall');
    expect(wallCapped.active).toBe(false);

    // 30-day retention alarm auto-purges private `/r/` snapshot and ops
    wallNow += 30 * 24 * 60 * 60_000 + 10;
    await serverDo.alarm();
    const expired = (await (
      await serverDo.fetch(
        new Request('https://sidekick.internal/status', { headers: alice.human }),
      )
    ).json()) as { stopReason: string; completedOps: number };
    expect(expired.stopReason).toBe('expired');
    expect(expired.completedOps).toBe(0);
  });

  it('matches uninterrupted client simulation byte-for-byte after interrupted DO flatten + replay', async () => {
    const env = makeTestEnv();
    const alice = await testSession(env);
    const spec = ringSpecFromSeed(123456n, 'sidekick-parity', { ringClass: 'small' }).spec;
    const queue: SidekickTask[] = [
      {
        ownerId: alice.playerId,
        sidekick: `${alice.playerId}:1`,
        id: 't-flat-parity',
        commandId: 'c-flat-parity',
        behaviour: { kind: 'terraform', area: '@target', radiusM: 4, shape: 'flatten' },
      },
      {
        ownerId: alice.playerId,
        sidekick: `${alice.playerId}:1`,
        id: 't-dig-parity',
        commandId: 'c-dig-parity',
        behaviour: { kind: 'dig_down', at: '@target', depthM: 3 },
      },
    ];
    const startSnap = makeTestSnapshot(alice.playerId, queue, spec, {
      ts0: 0,
      s: 990,
      u: 12,
      h: 40,
    });
    const resolvedRefs = { '@target': { ts0: 0, s: 1_024, u: 0, h: 40 } };

    // 1. Uninterrupted local client reference run
    const clientRunner = new SidekickRunner(startSnap, { resolvedRefs });
    while (!clientRunner.isFinished) {
      clientRunner.stepSlice({ maxOps: 100, maxTicks: 256 });
    }
    const clientPacked = clientRunner.exportAreaEdits();

    // 2. Multi-alarm interrupted SidekickDO execution across simulated restarts
    const storage = createFakeDoStorage();
    let wallNow = Date.UTC(2026, 11, 13, 19, 0, 0);
    const makeDo = () =>
      new SidekickDO(createFakeDoState(storage), {
        env,
        now: () => wallNow,
        cpuNow: () => 5,
        sliceMaxOps: 2,
      });
    let serverDo = makeDo();
    await serverDo.fetch(
      new Request('https://sidekick.internal/handoff', {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'private',
          leaseVersion: 0,
          snapshot: encodeSidekickSnapshotWire(startSnap),
          resolvedRefs,
        }),
      }),
    );

    for (let guard = 0; guard < 32 && storage.nextAlarm !== null; guard++) {
      const stRes = await serverDo.fetch(
        new Request('https://sidekick.internal/status', { headers: alice.human }),
      );
      const st = (await stRes.json()) as { active: boolean };
      if (!st.active) break;
      wallNow = storage.nextAlarm;
      await serverDo.alarm();
      serverDo = makeDo();
    }

    const takeRes = await serverDo.fetch(
      new Request('https://sidekick.internal/take-back', {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedLeaseVersion: 1 }),
      }),
    );
    const taken = (await takeRes.json()) as {
      stopReason: string;
      ops: SidekickRecordedOp[];
      events: unknown[];
      finalAreaEditsBase64: string;
    };
    const replayed = replaySidekickOpLog(spec, startSnap.areaEdits, taken.ops);
    const doFinalBuf = base64ToArrayBuffer(taken.finalAreaEditsBase64);

    expect(taken.stopReason).toBe('completed');
    expect(taken.ops.length).toBeGreaterThan(2);
    expect(replayed.chunkCount).toBeGreaterThan(0);
    expect(bytesEqualArrayBuffer(replayed.packedAreaEdits, clientPacked)).toBe(true);
    expect(bytesEqualArrayBuffer(doFinalBuf, clientPacked)).toBe(true);
  });

  it('refuses Option-B protected windows, blocks unresolved refs, and meets slice CPU budget', async () => {
    const env = makeTestEnv();
    const alice = await testSession(env);

    // Unresolved @place ref -> blocked with reason 'unresolved'
    const unresolvedRunner = new SidekickRunner(
      makeTestSnapshot(alice.playerId, [
        {
          ownerId: alice.playerId,
          sidekick: `${alice.playerId}:1`,
          id: 't-unres',
          commandId: 'c-unres',
          behaviour: { kind: 'go_to', to: '@place:missing-camp' },
        },
      ]),
    );
    const stepUnres = unresolvedRunner.stepSlice({ maxOps: 2, maxTicks: 8 });
    expect(stepUnres.stopReason).toBe('blocked');
    expect(stepUnres.eventsEmitted[0]?.reason).toBe('unresolved');

    // Option-B closed-cylinder window -> refused with reason 'protected' and 0 edits
    const cylBase = ringSpecFromSeed(2026n, 'sidekick-cyl', {
      ringClass: 'small',
      ends: 'caps',
      bands: 4,
    }).spec;
    const windowPos = { ts0: 0, s: 0, u: 0, h: 20 };
    const windowRunner = new SidekickRunner(
      makeTestSnapshot(
        alice.playerId,
        [
          {
            ownerId: alice.playerId,
            sidekick: `${alice.playerId}:1`,
            id: 't-win',
            commandId: 'c-win',
            behaviour: { kind: 'terraform', area: '@target', radiusM: 3, shape: 'dig' },
          },
        ],
        cylBase,
        windowPos,
      ),
      { resolvedRefs: { '@target': windowPos } },
    );
    const stepWin = windowRunner.stepSlice({ maxOps: 2, maxTicks: 128 });
    expect(stepWin.opsEmitted.length).toBe(0);
    expect(stepWin.eventsEmitted[0]?.reason).toBe('protected');

    // Measure bounded 2-op slice CPU budget via perfkit (25 ms slice cap -> 250 ms 10x guard)
    const spec = ringSpecFromSeed(555n, 'sidekick-budget', { ringClass: 'small' }).spec;
    const snap = makeTestSnapshot(
      alice.playerId,
      [
        {
          ownerId: alice.playerId,
          sidekick: `${alice.playerId}:1`,
          id: 't-budget',
          commandId: 'c-budget',
          behaviour: { kind: 'terraform', area: '@target', radiusM: 4, shape: 'flatten' },
        },
      ],
      spec,
    );
    const m = await measureBudget(
      () => {
        const r = new SidekickRunner(snap, {
          resolvedRefs: { '@target': { ts0: 0, s: 1_024, u: 0, h: 42 } },
        });
        return r.stepSlice({ maxOps: 2, maxTicks: 8 });
      },
      { rounds: 3, warmups: 1, pauseMs: 2 },
    );
    console.info(
      `sidekick.do slice (2 ops): best ${m.ms.toFixed(2)} ms, normalised ${m.normalisedMs.toFixed(2)} ms (factor ${m.runnerFactor.toFixed(2)})`,
    );
    expect(m.normalisedMs).toBeLessThan(250);
  });

  it('runs shared-world /w/ handoffs, alarm dispatch to RegionShardDO, restart persistence, protected-zone refusal, and concurrent take-back safety (#5808)', async () => {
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

    class MockShardWs implements DoWebSocketLike {
      attachment: unknown = null;
      readonly sentText: string[] = [];
      send(message: string | ArrayBuffer | ArrayBufferView): void {
        if (typeof message === 'string') this.sentText.push(message);
      }
      close(): void {}
      serializeAttachment(value: unknown): void {
        this.attachment = structuredClone(value);
      }
      deserializeAttachment(): unknown {
        return structuredClone(this.attachment);
      }
    }

    try {
      const env = makeTestEnv({ OBS_DB: db });
      const alice = await testSession(env);
      const spec = ringSpecFromSeed(9292n, 'amber-hollow', { ringClass: 'small' }).spec;
      let wallNow = 50_000;
      const shards = new Map<string, RegionShardDO>();
      const visibleWs = new MockShardWs();
      const hiddenWs = new MockShardWs();
      const resolveShard = (shardId: string) => {
        let shard = shards.get(shardId);
        if (!shard) {
          const kv = new Map<string, unknown>();
          const storage: DoStorageLike = {
            get: async <T = unknown>(k: string) => kv.get(k) as T | undefined,
            put: async (k: string, v: unknown) => {
              kv.set(k, structuredClone(v));
            },
            delete: async (k: string) => kv.delete(k),
            setAlarm: async () => {},
          };
          const sockets: DoWebSocketLike[] = [];
          const shardState: DoStateLike = {
            storage,
            acceptWebSocket(ws) {
              sockets.push(ws);
            },
            getWebSockets: () => sockets,
          };
          shard = new RegionShardDO(shardState, { env, now: () => wallNow });
          shard.attachSocket(visibleWs, {
            authorId: 'guest:visible',
            actorKind: 'human',
            hideAgents: false,
            readOnly: false,
          });
          shard.attachSocket(hiddenWs, {
            authorId: 'guest:hidden',
            actorKind: 'human',
            hideAgents: true,
            readOnly: false,
          });
          shards.set(shardId, shard);
        }
        return shard;
      };

      const doState = createFakeDoState();
      // A host pause during snapshot decoding can exhaust the slice before the first shard RPC.
      const options = { env, resolveShard, now: () => wallNow, cpuNow: () => 0 };
      const sidekickDo = new SidekickDO(doState, options);

      const workPos = { ts0: 6, s: 10, u: 128, h: 16 };
      const snap = makeTestSnapshot(
        alice.playerId,
        [
          {
            ownerId: alice.playerId,
            sidekick: `${alice.playerId}:1`,
            id: 'shared-dig-1',
            commandId: 'cmd-shared-1',
            behaviour: { kind: 'terraform', area: '@target', radiusM: 1.5, shape: 'dig' },
          },
          {
            ownerId: alice.playerId,
            sidekick: `${alice.playerId}:1`,
            id: 'shared-flatten-2',
            commandId: 'cmd-shared-2',
            behaviour: { kind: 'terraform', area: '@target', radiusM: 1.5, shape: 'flatten' },
          },
          {
            ownerId: alice.playerId,
            sidekick: `${alice.playerId}:1`,
            id: 'shared-smooth-3',
            commandId: 'cmd-shared-3',
            behaviour: { kind: 'terraform', area: '@target', radiusM: 1.5, shape: 'smooth' },
          },
        ],
        spec,
        workPos,
      );

      // 1. Shared handoff missing/invalid ringKey fails cleanly
      const missingRing = await sidekickDo.fetch(
        new Request('https://sidekick.internal/handoff', {
          method: 'POST',
          headers: { ...alice.human, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            worldScope: 'shared',
            leaseVersion: 0,
            snapshot: encodeSidekickSnapshotWire(snap),
            resolvedRefs: { '@target': workPos },
          }),
        }),
      );
      expect(missingRing.status).toBe(403);

      const badRing = await sidekickDo.fetch(
        new Request('https://sidekick.internal/handoff', {
          method: 'POST',
          headers: { ...alice.human, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            worldScope: 'shared',
            ringKey: '../bad-ring',
            leaseVersion: 0,
            snapshot: encodeSidekickSnapshotWire(snap),
            resolvedRefs: { '@target': workPos },
          }),
        }),
      );
      expect(badRing.status).toBe(400);

      // 2. Valid shared /w/ handoff accepts lease, survives DO restart, and dispatches ops via alarm
      const okHandoff = await sidekickDo.fetch(
        new Request('https://sidekick.internal/handoff', {
          method: 'POST',
          headers: { ...alice.human, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            worldScope: 'shared',
            ringKey: 'amber-hollow',
            leaseVersion: 0,
            snapshot: encodeSidekickSnapshotWire(snap),
            resolvedRefs: { '@target': workPos },
          }),
        }),
      );
      expect(okHandoff.status).toBe(200);
      expect(await okHandoff.json()).toMatchObject({
        ok: true,
        worldScope: 'shared',
        ringKey: 'amber-hollow',
      });

      const restartedDo = new SidekickDO(doState, {
        ...options,
        alarmIntervalMs: 10,
      });
      for (let i = 0; i < 16; i++) {
        wallNow += 200;
        await restartedDo.alarm();
        const st = (await (
          await restartedDo.fetch(
            new Request('https://sidekick.internal/status', { headers: alice.human }),
          )
        ).json()) as {
          active: boolean;
          stopReason: string;
          completedOps: number;
          worldScope: string;
        };
        expect(st.worldScope).toBe('shared');
        if (!st.active) {
          expect(st.stopReason).toBe('completed');
          expect(st.completedOps).toBe(3);
          break;
        }
      }

      interface SharedBroadcastEvent {
        type: string;
        op?: { chunk: { chunkX: number; chunkY: number; chunkZ: number } };
        sidekickMeta?: { originalBrushKind?: string; targetHM?: number };
      }
      const visibleEdits = visibleWs.sentText
        .map((s) => JSON.parse(s) as SharedBroadcastEvent)
        .filter((m) => m.type === 'shared_edit_accepted');
      const hiddenEdits = hiddenWs.sentText
        .map((s) => JSON.parse(s) as SharedBroadcastEvent)
        .filter((m) => m.type === 'shared_edit_accepted');
      expect(visibleEdits).toHaveLength(3);
      expect(hiddenEdits).toHaveLength(0);
      const [ev0, ev1, ev2] = visibleEdits;
      expect(ev0?.type).toBe('shared_edit_accepted');
      expect(ev0?.sidekickMeta?.originalBrushKind).toBe('dig');
      expect(ev1?.sidekickMeta?.originalBrushKind).toBe('flatten');
      expect(typeof ev1?.sidekickMeta?.targetHM).toBe('number');
      expect(ev2?.sidekickMeta?.originalBrushKind).toBe('smooth');
      expect(typeof ev2?.sidekickMeta?.targetHM).toBe('number');

      const actualChunk =
        ev0?.op?.chunk ?? chunkAndRegionForPos(workPos, spec.circumferenceM).chunk;
      const stored = await queryChunkEdits(db, 'amber-hollow', actualChunk);
      expect(stored.ops).toHaveLength(3);
      expect(stored.ops[0]?.authorId).toBe(`agent:${alice.playerId}:1`);
      expect(stored.ops[0]?.action).toBe('carve');
      expect(stored.ops[1]?.action).toBe('flatten');
      expect(stored.ops[2]?.action).toBe('flatten');

      // 3. Shared task targeting 35 m spawn protected zone stops cleanly with stopReason 'blocked'
      const spawnPos = { ts0: 0, s: 5, u: 0, h: 12 };
      const blockedState = createFakeDoState();
      const blockedDo = new SidekickDO(blockedState, options);
      const blockedSnap = makeTestSnapshot(
        alice.playerId,
        [
          {
            ownerId: alice.playerId,
            sidekick: `${alice.playerId}:1`,
            id: 'shared-prot-1',
            commandId: 'cmd-prot-1',
            behaviour: { kind: 'terraform', area: '@target', radiusM: 2.0, shape: 'dig' },
          },
        ],
        spec,
        spawnPos,
      );
      const handoffBlocked = await blockedDo.fetch(
        new Request('https://sidekick.internal/handoff', {
          method: 'POST',
          headers: { ...alice.human, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            worldScope: 'shared',
            ringKey: 'amber-hollow',
            leaseVersion: 0,
            snapshot: encodeSidekickSnapshotWire(blockedSnap),
            resolvedRefs: { '@target': spawnPos },
          }),
        }),
      );
      expect(handoffBlocked.status).toBe(200);
      wallNow += 200;
      await blockedDo.alarm();
      const blockedStatus = (await (
        await blockedDo.fetch(
          new Request('https://sidekick.internal/status', { headers: alice.human }),
        )
      ).json()) as { active: boolean; stopReason: string; completedOps: number };
      expect(blockedStatus.active).toBe(false);
      expect(blockedStatus.stopReason).toBe('blocked');
      expect(blockedStatus.completedOps).toBe(0);

      // 4. Concurrent /take-back during async shard RPC prevents alarm from restoring server lease
      let releaseRpc!: () => void;
      const rpcGate = new Promise<void>((resolve) => {
        releaseRpc = resolve;
      });
      let rpcStartedResolve!: () => void;
      const rpcStarted = new Promise<void>((resolve) => {
        rpcStartedResolve = resolve;
      });
      const racingState = createFakeDoState();
      const racingDo = new SidekickDO(racingState, {
        ...options,
        resolveShard: (shardId) => ({
          fetch: async (req) => {
            rpcStartedResolve();
            await rpcGate;
            return resolveShard(shardId).fetch(req);
          },
        }),
      });
      const racePos = { ts0: 9, s: 20, u: 160, h: 14 };
      const raceSnap = makeTestSnapshot(
        alice.playerId,
        [
          {
            ownerId: alice.playerId,
            sidekick: `${alice.playerId}:1`,
            id: 'shared-race-1',
            commandId: 'cmd-race-1',
            behaviour: { kind: 'terraform', area: '@target', radiusM: 2.0, shape: 'dig' },
          },
        ],
        spec,
        racePos,
      );
      expect(
        (
          await racingDo.fetch(
            new Request('https://sidekick.internal/handoff', {
              method: 'POST',
              headers: { ...alice.human, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                worldScope: 'shared',
                ringKey: 'amber-hollow',
                leaseVersion: 0,
                snapshot: encodeSidekickSnapshotWire(raceSnap),
                resolvedRefs: { '@target': racePos },
              }),
            }),
          )
        ).status,
      ).toBe(200);

      wallNow += 200;
      const alarmPromise = racingDo.alarm();
      await rpcStarted;
      const takeBackDuringRpc = await racingDo.fetch(
        new Request('https://sidekick.internal/take-back', {
          method: 'POST',
          headers: { ...alice.human, 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedLeaseVersion: 1 }),
        }),
      );
      expect(takeBackDuringRpc.status).toBe(200);
      releaseRpc();
      await alarmPromise;

      const postRaceStatus = (await (
        await racingDo.fetch(
          new Request('https://sidekick.internal/status', { headers: alice.human }),
        )
      ).json()) as { active: boolean; lease: { holder: string; version: number } };
      expect(postRaceStatus.active).toBe(false);
      expect(postRaceStatus.lease.holder).toBe('client');
      expect(postRaceStatus.lease.version).toBe(2);
    } finally {
      sqlite.close();
    }
  });

  it('guarantees at least one runner slice when snapshot decode triggers a 25 ms host pause (#5938)', async () => {
    const env = makeTestEnv();
    const alice = await testSession(env);
    const storage = createFakeDoStorage();
    let wallNow = Date.UTC(2026, 11, 13, 22, 0, 0);
    let cpuTick = 0;
    const cpuPausing = () => {
      cpuTick += 30;
      return cpuTick;
    };

    const doInstance = new SidekickDO(createFakeDoState(storage), {
      env,
      now: () => wallNow,
      cpuNow: cpuPausing,
      sliceMaxCpuMs: 25,
      sliceMaxOps: 4,
      dailyCpuMs: 30_000,
    });
    const tasks: SidekickTask[] = [
      {
        ownerId: alice.playerId,
        sidekick: `${alice.playerId}:1`,
        id: 'pause-flatten-1',
        commandId: 'pause-cmd-1',
        behaviour: { kind: 'terraform', area: '@target', radiusM: 2.0, shape: 'flatten' },
      },
    ];
    const handoffRes = await doInstance.fetch(
      new Request('https://sidekick.internal/handoff', {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'private',
          leaseVersion: 0,
          snapshot: encodeSidekickSnapshotWire(makeTestSnapshot(alice.playerId, tasks)),
          resolvedRefs: { '@target': { ts0: 0, s: 1_024, u: 0, h: 42 } },
        }),
      }),
    );
    expect(handoffRes.status).toBe(200);

    wallNow += 500;
    await doInstance.alarm();
    const status = (await (
      await doInstance.fetch(
        new Request('https://sidekick.internal/status', { headers: alice.human }),
      )
    ).json()) as { metrics: { alarms: number }; completedOps: number };
    expect(status.metrics.alarms).toBe(1);
    expect(status.completedOps).toBeGreaterThan(0);
  });
});

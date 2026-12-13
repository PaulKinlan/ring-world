import type { RingSpec, SidekickSnapshot, SidekickTask } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { testSession } from '../identity/fixtures.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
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
    const tightIp = new RateLimiter(0, 0);
    const limited = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/status`, {
        method: 'GET',
        headers: { ...alice.human, 'CF-Connecting-IP': '203.0.113.10' },
      }),
      env,
      { namespace: ns, ipLimiter: tightIp },
    );
    expect(limited.status).toBe(429);

    let rlChecks = 0;
    const bindingLimited = await handleSidekickDoRequest(
      new Request(`https://arcward.app/_/sidekick/${alice.playerId}:1/status`, {
        method: 'GET',
        headers: { ...alice.human },
      }),
      {
        ...env,
        RL_WORLD_WRITE_ID: {
          limit: async () => {
            rlChecks += 1;
            return { success: false };
          },
        },
      },
      { namespace: ns },
    );
    expect(bindingLimited.status).toBe(429);
    expect(rlChecks).toBe(1);
    expect(metrics.length).toBe(0);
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
});

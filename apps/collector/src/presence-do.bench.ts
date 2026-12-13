// Pure-JS/TS edge Worker benchmark suite for `@arcward/collector` Durable Objects & shared edits:
// 44-byte binary PosePacket codec + velocity clamp + MP3 interest tiers,
// RingPresenceDO heartbeats & constellations, RegionShardDO WebSocket pose fan-out (8 / 32 / 64 peers),
// rate-limiting, and shared-edits validation + chunk snapshot compaction (in-memory SQLite D1).
// Zero network, zero Wrangler/Miniflare daemon (`docs/tasks/bench-collector-edge-do-mcp.md`).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { checkDualRateLimit, RateLimiter, tokenBucketQuota } from './lib/rate-limit.ts';
import {
  clampPoseVelocityEnvelope,
  decodePosePacket,
  encodePosePacket,
  POSE_PACKET_BYTES,
  POSE_PACKET_VERSION,
  type PosePacket,
  selectInterestTiers,
} from './presence-do/codec.ts';
import { RegionShardDO } from './presence-do/region-shard-do.ts';
import { RingPresenceDO } from './presence-do/ring-presence-do.ts';
import type { DoStateLike, DoStorageLike, DoWebSocketLike } from './presence-do/types.ts';
import {
  compactChunkSnapshot,
  HourlyEditRateLimiter,
  submitSharedEditOp,
} from './shared-edits/store.ts';
import {
  checkProtectedZones,
  checkSharedEditOpInput,
  type ProtectedZoneAnchor,
} from './shared-edits/validate.ts';

const WORKER_FREE_CPU_MS = 10;
const WORKER_STD_CPU_MS = 50;

function logScorecard(
  label: string,
  res: {
    readonly latency: {
      readonly p50: number;
      readonly p75: number;
      readonly p99: number;
    };
    readonly throughput: { readonly mean: number };
  },
): void {
  const { p50, p75, p99 } = res.latency;
  const ops = res.throughput.mean;
  const freeHeadroom = WORKER_FREE_CPU_MS / Math.max(p99, 1e-6);
  const stdHeadroom = WORKER_STD_CPU_MS / Math.max(p99, 1e-6);
  const flag = p99 > WORKER_FREE_CPU_MS ? ' [FLAG: >10ms ALGO_TS_FIRST]' : ' [OK]';
  console.log(
    `[collector:do]   ${label.padEnd(48)} p50=${p50.toFixed(3)}ms  p75=${p75.toFixed(3)}ms  p99=${p99.toFixed(3)}ms  ops=${ops.toFixed(0)}/s  headroom(10ms=${freeHeadroom.toFixed(1)}x, 50ms=${stdHeadroom.toFixed(1)}x)${flag}`,
  );
}

class BenchWebSocket implements DoWebSocketLike {
  attachment: unknown = null;
  sentBytes = 0;
  sentFrames = 0;
  closed = false;

  send(message: string | ArrayBuffer | ArrayBufferView): void {
    this.sentFrames += 1;
    if (typeof message === 'string') {
      this.sentBytes += message.length;
    } else {
      this.sentBytes += message.byteLength;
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

function createBenchDoState(): DoStateLike & { readonly sockets: Set<BenchWebSocket> } {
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
    async setAlarm() {
      // No-op in microbenchmark.
    },
  };
  const sockets = new Set<BenchWebSocket>();
  return {
    storage,
    sockets,
    acceptWebSocket(ws: DoWebSocketLike) {
      sockets.add(ws as BenchWebSocket);
    },
    getWebSockets() {
      return [...sockets].filter((s) => !s.closed);
    },
  };
}

function makePose(overrides: Partial<PosePacket> = {}): PosePacket {
  return {
    version: POSE_PACKET_VERSION,
    actorKind: 'human',
    mode: 'glide',
    emote: 'none',
    entityId: 1,
    simTick: 1000,
    sRegionM: 512,
    uRegionM: 512,
    h: 140,
    yawRad: 0.42,
    pitchRad: -0.05,
    vx: 18.2,
    vy: -2.4,
    vz: -0.6,
    rs: 4,
    ru: 0,
    ...overrides,
  };
}

const here = dirname(fileURLToPath(import.meta.url));
const sharedEditsSql = readFileSync(
  join(here, '..', 'migrations', '2026-12-09-shared-edits.sql'),
  'utf8',
);

function createSqliteD1(): { db: D1Database; close: () => void } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(sharedEditsSql);
  const wrap = (sql: string, params: unknown[]): D1PreparedStatement =>
    ({
      bind(...next: unknown[]) {
        return wrap(sql, next);
      },
      async first<T = unknown>() {
        const row = sqlite.prepare(sql).get(...(params as never[])) as T | undefined;
        return row ?? null;
      },
      async all<T = unknown>() {
        const results = sqlite.prepare(sql).all(...(params as never[])) as T[];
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
      async run() {
        const info = sqlite.prepare(sql).run(...(params as never[]));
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

  const db = {
    prepare(sql: string) {
      return wrap(sql, []);
    },
  } as unknown as D1Database;

  return { db, close: () => sqlite.close() };
}

let sink = 0;

test('presence-do: 44-byte PosePacket encode/decode, velocity clamp & MP3 interest tiers', async ({
  bench,
}) => {
  const pktPrev = makePose({ sRegionM: 500, uRegionM: 500, h: 140 });
  const pktNext = makePose({ sRegionM: 502.5, uRegionM: 500.3, h: 139.8, simTick: 1001 });
  const scratch = new Uint8Array(POSE_PACKET_BYTES);
  const encoded = encodePosePacket(pktNext);

  const peers64 = Array.from({ length: 64 }, (_, i) => ({
    entityId: i + 1,
    actorKind: (i % 5 === 0 ? 'agent' : 'human') as 'human' | 'agent',
    distM: 12 + i * 18,
  }));

  const encode = encodePosePacket;
  const decode = decodePosePacket;
  const clamp = clampPoseVelocityEnvelope;
  const selectTiers = selectInterestTiers;

  const rCodec = await bench('44B PosePacket encode + decode + velocityClamp', () => {
    const raw = encode(pktNext, scratch, 0);
    const dec = decode(raw);
    if (!dec) throw new Error('decode failed');
    const clamped = clamp(pktPrev, dec, 0.1);
    sink += clamped.packet.entityId;
  }).run({ time: 200 });
  logScorecard('44B PosePacket encode+decode+velocityClamp', rCodec);

  const rDecode = await bench('44B PosePacket decodePosePacket only', () => {
    const dec = decode(encoded);
    sink += dec?.simTick ?? 0;
  }).run({ time: 200 });
  logScorecard('44B PosePacket decodePosePacket', rDecode);

  const rTiers = await bench('selectInterestTiers (64 peers, MP3 3-tier)', () => {
    const tiers = selectTiers(peers64, false);
    sink += tiers.size;
  }).run({ time: 200 });
  logScorecard('selectInterestTiers (64 peers)', rTiers);

  expect(sink).toBeGreaterThan(0);
});

test('presence-do: RegionShardDO 44B WebSocket fan-out across 8 / 32 / 64 peers', async ({
  bench,
}) => {
  for (const peerCount of [8, 32, 64] as const) {
    let clock = 100_000;
    const state = createBenchDoState();
    const shard = new RegionShardDO(state, { now: () => clock });
    const sockets: BenchWebSocket[] = [];
    for (let i = 0; i < peerCount; i++) {
      const ws = new BenchWebSocket();
      shard.attachSocket(ws, {
        authorId: i % 8 === 0 ? `agent:mcp:scout-${i}` : `guest:explorer-${i}`,
        actorKind: i % 8 === 0 ? 'agent' : 'human',
        hideAgents: false,
      });
      // Seed initial peer positions in a ring around (512, 512).
      const angle = (i / peerCount) * Math.PI * 2;
      const dist = 20 + (i % 16) * 15;
      shard.webSocketMessage(
        ws,
        encodePosePacket(
          makePose({
            sRegionM: 512 + Math.cos(angle) * dist,
            uRegionM: 512 + Math.sin(angle) * dist,
            h: 140,
          }),
        ),
      );
      sockets.push(ws);
    }

    const senderWs = sockets[1] as BenchWebSocket;
    let tick = 2000;
    const scratch = new Uint8Array(POSE_PACKET_BYTES);

    const rFanout = await bench(`RegionShardDO 44B pose fan-out (${peerCount} peers)`, () => {
      // Advance clock by 120 ms per pose (below 20/s rate warn ceiling, matching 10 Hz tier cadence).
      clock += 120;
      tick += 1;
      const bytes = encodePosePacket(
        makePose({
          simTick: tick,
          sRegionM: 512 + ((tick & 63) - 32) * 0.25,
          uRegionM: 512 + (((tick >> 2) & 31) - 16) * 0.25,
          h: 140,
        }),
        scratch,
        0,
      );
      shard.webSocketMessage(senderWs, bytes);
      sink += sockets[2]?.sentFrames ?? 0;
    }).run({ time: 250 });
    logScorecard(`RegionShardDO 44B pose fan-out (${peerCount} peers)`, rFanout);
    expect(sockets[2]?.sentFrames ?? 0).toBeGreaterThan(0);
  }
});

test('presence-do: RingPresenceDO heartbeat, constellation snapshot & rate limiter', async ({
  bench,
}) => {
  let clock = 2_000_000;
  const state = createBenchDoState();
  const presence = new RingPresenceDO(state, {
    ringKey: 'amber-hollow',
    now: () => clock,
    limiter: new RateLimiter(1_000_000, 1_000_000),
  });

  // Populate 48 active explorers across 8 sectors.
  for (let i = 0; i < 48; i++) {
    await presence.fetch(
      new Request('https://do.internal/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authorId: i % 6 === 0 ? `agent:mcp:scout-${i}` : `guest:user-${i}`,
          actorKind: i % 6 === 0 ? 'agent' : 'human',
          visibility: i % 6 === 0 ? 'rally' : 'public',
          sectorKey: `sector-${i % 8}`,
          activity: 'gliding',
          exactPos: { ts0: i, s: 120, u: -40, h: 150 },
        }),
      }),
    );
  }

  const hbPayload = JSON.stringify({
    authorId: 'guest:user-1',
    actorKind: 'human',
    visibility: 'public',
    sectorKey: 'sector-1',
    activity: 'exploring',
  });

  const rHb = await bench('RingPresenceDO POST /heartbeat (48 active)', async () => {
    clock += 10;
    const res = await presence.fetch(
      new Request('https://do.internal/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: hbPayload,
      }),
    );
    sink += res.status;
  }).run({ time: 200 });
  logScorecard('RingPresenceDO POST /heartbeat (48 active)', rHb);

  const rConst = await bench('RingPresenceDO GET /constellations (48 active)', async () => {
    const res = await presence.fetch(new Request('https://do.internal/constellations'));
    sink += res.status;
  }).run({ time: 200 });
  logScorecard('RingPresenceDO GET /constellations (48 active)', rConst);

  const rlMem = new RateLimiter(1_000_000, 1_000_000);
  const ipMem = new RateLimiter(1_000_000, 1_000_000);
  const rRl = await bench('checkDualRateLimit (in-memory token buckets)', async () => {
    const res = await checkDualRateLimit({
      identityMemory: tokenBucketQuota(rlMem, 'guest:user-1', clock),
      ipMemory: tokenBucketQuota(ipMem, '198.51.100.7', clock),
    });
    sink += res.allowed ? 1 : 0;
  }).run({ time: 200 });
  logScorecard('checkDualRateLimit (token buckets)', rRl);
});

test('shared-edits: validation, protected zones, and 64-op chunk snapshot compaction', async ({
  bench,
}) => {
  const { db, close } = createSqliteD1();
  try {
    const zones: readonly ProtectedZoneAnchor[] = [
      { id: 'spawn', kind: 'spawn', pos: { ts0: 0, s: 0, u: 0, h: 100 } },
      { id: 'arch', kind: 'landmark', pos: { ts0: 12, s: 20, u: 150, h: 120 } },
    ];
    const sampleOp = {
      kind: 'build',
      action: 'place',
      entityId: 'part-bench-1',
      clientOpId: 'op-bench-1',
      authorId: 'guest:builder-1',
      authorKind: 'human',
      simTimeS: 42.5,
      payload: {
        partKind: 'pillar',
        material: 'stone',
        pos: { ts0: 25, s: 18.4, u: 410.2, h: 112.5 },
        yawRad: 0.75,
        scale: 1.0,
      },
    };

    const rVal = await bench('shared-edits validate + protectedZones', () => {
      const checked = checkSharedEditOpInput(sampleOp, 262_144);
      if (!checked.ok) throw new Error(checked.error);
      const pz = checkProtectedZones(checked.value.payload.pos, 262_144, zones);
      sink += pz ? 0 : 1;
    }).run({ time: 200 });
    logScorecard('shared-edits validate + protectedZones', rVal);

    // Seed 64 build/dig ops in a single 32 m chunk to benchmark merge + snapshot compaction serialization.
    const limiter = new HourlyEditRateLimiter(10_000, 10_000);
    let targetChunk = { chunkX: 0, chunkY: 0, chunkZ: 0 };
    for (let i = 0; i < 64; i++) {
      const res = await submitSharedEditOp(
        db,
        'amber-hollow',
        i % 4 === 0
          ? {
              kind: 'dig',
              action: 'carve',
              entityId: `dig-${i}`,
              clientOpId: `op-dig-${i}`,
              authorId: 'guest:builder-1',
              authorKind: 'human',
              simTimeS: 10 + i,
              payload: { pos: { ts0: 25, s: 10 + (i & 7), u: 410, h: 110 }, radiusM: 1.5 },
            }
          : {
              kind: 'build',
              action: 'place',
              entityId: `part-${i}`,
              clientOpId: `op-build-${i}`,
              authorId: 'guest:builder-1',
              authorKind: 'human',
              simTimeS: 10 + i,
              payload: {
                partKind: 'wall',
                material: 'basalt',
                pos: { ts0: 25, s: 10 + (i & 7), u: 410, h: 110 + (i % 3) },
                yawRad: 0,
                scale: 1,
              },
            },
        {
          circumferenceM: 262_144,
          protectedZones: zones,
          limiter,
          now: () => 1_765_620_000_000 + i,
        },
      );
      if (!res.ok) throw new Error(res.error);
      targetChunk = res.op.chunk;
    }

    const rCompact = await bench('shared-edits compactChunkSnapshot (64 ops)', async () => {
      const snap = await compactChunkSnapshot(db, 'amber-hollow', targetChunk, {
        now: () => 1_765_620_100_000,
      });
      if (!snap) throw new Error('compaction returned null');
      sink += snap.opCount;
    }).run({ time: 250 });
    logScorecard('shared-edits compactChunkSnapshot (64 ops)', rCompact);
  } finally {
    close();
  }
  expect(sink).toBeGreaterThan(0);
});

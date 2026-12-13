// Pure-TS benchmark suite for `@arcward/transport` (`docs/tasks/bench-platform-packages-suite.md`).
// Covers 44-byte PosePacket encode/decode (single & 64-peer), MP3 interest sorting,
// seqlock SnapshotWriter/Reader (shared vs copy), WebSocketPort framing, LinkQualityTracker,
// IndexedHeap scheduling, warm-loop heap allocation delta, and cold ESM parse cost.
import { emptyViewState, readView, VIEW_SNAPSHOT_BYTES, writeView } from '@arcward/core';
import { afterAll, describe, test } from 'vitest';
import { type HeapItem, IndexedHeap } from './heap.ts';
import { LinkQualityTracker } from './link-quality.ts';
import {
  decodePosePacket,
  encodePosePacket,
  POSE_PACKET_BYTES,
  type PosePacket,
  type PresenceInterestCandidate,
  selectPresenceInterest,
} from './presence-wire.ts';
import { SnapshotReader, SnapshotWriter } from './snapshot.ts';
import { type WebSocketLike, WebSocketPort, WS_READY_OPEN } from './ws-port.ts';

interface WarmMetrics {
  readonly label: string;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly opsPerSec: number;
  readonly heapDeltaBytesPerOp: number;
}

type BuiltinFs = {
  readdirSync(
    path: string,
    opts: { withFileTypes: true },
  ): Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
  readFileSync(path: string, enc: 'utf8'): string;
};
type BuiltinPath = { join(...parts: string[]): string; dirname(p: string): string };
type BuiltinUrl = { fileURLToPath(url: string): string };
type BuiltinModule = {
  stripTypeScriptTypes?(code: string, opts?: { mode?: 'strip' | 'transform' }): string;
};
type BuiltinVm = {
  SourceTextModule?: new (code: string, opts?: { identifier?: string }) => unknown;
};
type NodeProcessLike = {
  memoryUsage?: () => { heapUsed: number };
  getBuiltinModule?: (id: string) => unknown;
};

const NODE_PROC = (globalThis as { process?: NodeProcessLike }).process;
const RUN_OPTS = { time: 160, warmupTime: 40 };
let checksumSink = 0;

function percentileSorted(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))] ?? 0;
}

function measureWarmLoop(
  label: string,
  batchSize: number,
  rounds: number,
  fn: (iter: number) => number,
): WarmMetrics {
  for (let i = 0; i < batchSize * 3; i++) checksumSink = (checksumSink + fn(i)) | 0;
  const samplesMs: number[] = [];
  const heapBefore = NODE_PROC?.memoryUsage?.().heapUsed ?? 0;
  let totalCalls = 0;
  for (let r = 0; r < rounds; r++) {
    const t0 = performance.now();
    for (let k = 0; k < batchSize; k++) {
      checksumSink = (checksumSink + fn(totalCalls++)) | 0;
    }
    samplesMs.push((performance.now() - t0) / batchSize);
  }
  const heapAfter = NODE_PROC?.memoryUsage?.().heapUsed ?? 0;
  const sorted = samplesMs.slice().sort((a, b) => a - b);
  const meanMs = samplesMs.reduce((a, b) => a + b, 0) / samplesMs.length;
  return {
    label,
    p50Ms: percentileSorted(sorted, 0.5),
    p95Ms: percentileSorted(sorted, 0.95),
    opsPerSec: meanMs > 0 ? 1000 / meanMs : 0,
    heapDeltaBytesPerOp: totalCalls > 0 ? (heapAfter - heapBefore) / totalCalls : 0,
  };
}

function measureColdEsmParse(): { files: number; jsBytes: number; parseMs: number | null } {
  const fs = NODE_PROC?.getBuiltinModule?.('node:fs') as BuiltinFs | undefined;
  const path = NODE_PROC?.getBuiltinModule?.('node:path') as BuiltinPath | undefined;
  const url = NODE_PROC?.getBuiltinModule?.('node:url') as BuiltinUrl | undefined;
  const mod = NODE_PROC?.getBuiltinModule?.('node:module') as BuiltinModule | undefined;
  const vm = NODE_PROC?.getBuiltinModule?.('node:vm') as BuiltinVm | undefined;
  if (!fs || !path || !url) return { files: 0, jsBytes: 0, parseMs: null };
  const srcDir = path.dirname(url.fileURLToPath(import.meta.url));
  const sources: Array<{ id: string; code: string }> = [];
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name !== 'fixtures' && ent.name !== 'test-workers') walk(full);
      } else if (
        ent.isFile() &&
        ent.name.endsWith('.ts') &&
        !ent.name.endsWith('.test.ts') &&
        !ent.name.endsWith('.bench.ts')
      ) {
        const ts = fs.readFileSync(full, 'utf8');
        const js = mod?.stripTypeScriptTypes ? mod.stripTypeScriptTypes(ts, { mode: 'strip' }) : ts;
        sources.push({ id: `cold-parse://${full}`, code: js });
      }
    }
  };
  walk(srcDir);
  const jsBytes = sources.reduce((sum, s) => sum + s.code.length, 0);
  const STM = vm?.SourceTextModule;
  if (typeof STM !== 'function') return { files: sources.length, jsBytes, parseMs: null };
  const t0 = performance.now();
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i] as { id: string; code: string };
    const m = new STM(s.code, { identifier: `${s.id}?cold=${i}` });
    if (m) checksumSink = (checksumSink + s.code.length) | 0;
  }
  return { files: sources.length, jsBytes, parseMs: performance.now() - t0 };
}

const PEER_COUNT = 64;
const SAMPLE_POSES: readonly PosePacket[] = Array.from({ length: PEER_COUNT }, (_, i) => ({
  actorKind: i % 5 === 0 ? 'agent' : 'human',
  mode: i % 3 === 0 ? 'flycycle' : 'walk',
  emote: i % 8 === 0 ? 'wave' : 'none',
  entityId: 100 + i,
  simTick: 12_000 + i,
  sRegionM: 1_024.5 + i * 17.25,
  uRegionM: -310.5 + (i % 16) * 24,
  h: 12.75 + (i % 7) * 3.5,
  yawRad: ((i * 0.37) % (Math.PI * 2)) - Math.PI,
  pitchRad: ((i % 9) - 4) * 0.12,
  vxMps: 4.5 + (i % 5),
  vyMps: -1.25,
  vzMps: 0.1,
  rs: 42 + (i % 3),
  ru: -3 + (i % 2),
}));

const SCRATCH_PACKET = new Uint8Array(POSE_PACKET_BYTES);
const PEER_PACKETS: readonly Uint8Array[] = SAMPLE_POSES.map((p) => encodePosePacket(p));
const PEER_SCRATCH: readonly Uint8Array[] = Array.from(
  { length: PEER_COUNT },
  () => new Uint8Array(POSE_PACKET_BYTES),
);
const PRESENCE_CANDIDATES: readonly PresenceInterestCandidate[] = Array.from(
  { length: PEER_COUNT },
  (_, i) => ({
    entityId: 100 + i,
    distM: ((i * 37) % 64) * 18 + 5,
    actorKind: i % 5 === 0 ? 'agent' : 'human',
  }),
);

// Snapshot fixtures (direct seqlock buffer vs copy-port fallback).
const DIRECT_BUF = new ArrayBuffer(VIEW_SNAPSHOT_BYTES);
const DIRECT_WRITER = new SnapshotWriter(DIRECT_BUF, { name: 'view', ports: [] });
const DIRECT_READER = new SnapshotReader(DIRECT_BUF, { name: 'view', bytes: VIEW_SNAPSHOT_BYTES });

let copyPortWrites = 0;
const COPY_PORT_WRITER = new SnapshotWriter(new ArrayBuffer(VIEW_SNAPSHOT_BYTES), {
  name: 'view',
  ports: [
    {
      postMessage(msg: unknown) {
        copyPortWrites += typeof msg === 'object' && msg !== null ? 1 : 0;
      },
      addEventListener() {},
      removeEventListener() {},
    },
  ],
});
const SNAPSHOT_STATE = { ...emptyViewState(), tick: 42, s: 512.5, u: -18.25, timeS: 100 };
const SNAPSHOT_OUT = emptyViewState();

// WebSocketPort framing fixtures (zero actual socket I/O).
let wsBytesSent = 0;
let wsBinaryIn = 0;
let wsControlIn = 0;
const MOCK_SOCKET: WebSocketLike = {
  readyState: WS_READY_OPEN,
  send(data) {
    wsBytesSent += typeof data === 'string' ? data.length : data.byteLength;
  },
};
const WS_PORT = new WebSocketPort(MOCK_SOCKET, {
  onBinary(bytes) {
    wsBinaryIn += bytes.byteLength;
  },
  deliverBinaryAsMessage: false,
});
WS_PORT.addEventListener('message', (ev) => {
  wsControlIn += ev.data !== undefined ? 1 : 0;
});
const CONTROL_MSG = { v: 1, type: 'presence.ping', tick: 9001, ok: true };
const CONTROL_JSON = JSON.stringify(CONTROL_MSG);
const BINARY_POSE_REF = PEER_PACKETS[0] as Uint8Array;

// LinkQuality & IndexedHeap fixtures.
const LINK_TRACKER = new LinkQualityTracker({ windowSize: 32 });
for (let i = 0; i < 32; i++) LINK_TRACKER.recordSample(24 + (i % 7) * 3);

interface BenchJob extends HeapItem {
  id: number;
  prio: number;
}
const HEAP_POOL: BenchJob[] = Array.from({ length: 64 }, (_, id) => ({
  id,
  prio: (id * 7919) % 1000,
  heapIndex: -1,
}));
const JOB_HEAP = new IndexedHeap<BenchJob>((a, b) => a.prio < b.prio);

describe('@arcward/transport pure-JS/TS suite', () => {
  test('44-byte binary PosePacket codec and 64-peer fanout', async ({ bench }) => {
    const p0 = SAMPLE_POSES[0] as PosePacket;
    await bench.compare(
      bench('encodePosePacket (zero-alloc scratch, 1 peer)', () => {
        const out = encodePosePacket(p0, SCRATCH_PACKET);
        checksumSink = (checksumSink + (out[0] ?? 0) + (out[4] ?? 0)) | 0;
      }),
      bench('encodePosePacket (allocating 44B buffer, 1 peer)', () => {
        const out = encodePosePacket(p0);
        checksumSink = (checksumSink + (out[0] ?? 0) + (out[4] ?? 0)) | 0;
      }),
      bench('decodePosePacket (44B payload, 1 peer)', () => {
        const dec = decodePosePacket(BINARY_POSE_REF);
        checksumSink = (checksumSink + dec.entityId + (dec.sRegionM | 0)) | 0;
      }),
      bench('64-peer batch encode + decode + interest sort', () => {
        for (let i = 0; i < PEER_COUNT; i++) {
          const pkt = encodePosePacket(SAMPLE_POSES[i] as PosePacket, PEER_SCRATCH[i]);
          const dec = decodePosePacket(pkt);
          checksumSink = (checksumSink + dec.entityId) | 0;
        }
        const assigned = selectPresenceInterest(PRESENCE_CANDIDATES);
        checksumSink = (checksumSink + assigned.length) | 0;
      }),
      RUN_OPTS,
    );
  });

  test('snapshot seqlock write/read (direct vs copy fallback)', async ({ bench }) => {
    await bench.compare(
      bench('SnapshotWriter.write (direct seqlock, ports=[])', () => {
        SNAPSHOT_STATE.tick = (SNAPSHOT_STATE.tick + 1) | 0;
        DIRECT_WRITER.write(writeView, SNAPSHOT_STATE);
        checksumSink = (checksumSink + SNAPSHOT_STATE.tick) | 0;
      }),
      bench('SnapshotReader.read (consistent seqlock)', () => {
        const ok = DIRECT_READER.read(readView, SNAPSHOT_OUT);
        checksumSink = (checksumSink + (ok ? SNAPSHOT_OUT.tick : 0)) | 0;
      }),
      bench('SnapshotWriter.write (copy-mode slice + postMessage)', () => {
        SNAPSHOT_STATE.tick = (SNAPSHOT_STATE.tick + 1) | 0;
        COPY_PORT_WRITER.write(writeView, SNAPSHOT_STATE);
        checksumSink = (checksumSink + copyPortWrites) | 0;
      }),
      RUN_OPTS,
    );
  });

  test('WebSocketPort framing, link quality, and job heap scheduling', async ({ bench }) => {
    await bench.compare(
      bench('WebSocketPort binary outbound + inbound (44B pose)', () => {
        WS_PORT.postMessage(BINARY_POSE_REF);
        WS_PORT.deliverMessage(BINARY_POSE_REF);
        checksumSink = (checksumSink + wsBytesSent + wsBinaryIn) | 0;
      }),
      bench('WebSocketPort JSON outbound + inbound control frame', () => {
        WS_PORT.postMessage(CONTROL_MSG);
        WS_PORT.deliverMessage(CONTROL_JSON);
        checksumSink = (checksumSink + wsControlIn) | 0;
      }),
      bench('LinkQualityTracker recordSample + getSnapshot', () => {
        LINK_TRACKER.recordSample(28.5);
        const snap = LINK_TRACKER.getSnapshot();
        checksumSink = (checksumSink + snap.sampleCount + (snap.rttMs | 0)) | 0;
      }),
      bench('IndexedHeap push/update/pop cycle (64 jobs)', () => {
        for (let i = 0; i < HEAP_POOL.length; i++) JOB_HEAP.push(HEAP_POOL[i] as BenchJob);
        for (let i = 0; i < 16; i++) {
          const j = HEAP_POOL[i] as BenchJob;
          j.prio = (j.prio + 113) % 1000;
          JOB_HEAP.update(j);
        }
        while (JOB_HEAP.size > 0) {
          const popped = JOB_HEAP.pop();
          if (popped) checksumSink = (checksumSink + popped.id) | 0;
        }
      }),
      RUN_OPTS,
    );
  });

  afterAll(() => {
    const summary: WarmMetrics[] = [
      measureWarmLoop('pose-encode-zero-alloc-1p', 2000, 25, (iter) => {
        const pkt = encodePosePacket(SAMPLE_POSES[iter & 63] as PosePacket, SCRATCH_PACKET);
        return pkt[0] ?? 0;
      }),
      measureWarmLoop('pose-decode-1p', 2000, 25, (iter) => {
        return decodePosePacket(PEER_PACKETS[iter & 63] as Uint8Array).entityId;
      }),
      measureWarmLoop('pose-64peer-encode-decode', 100, 25, () => {
        let acc = 0;
        for (let i = 0; i < PEER_COUNT; i++) {
          const pkt = encodePosePacket(SAMPLE_POSES[i] as PosePacket, PEER_SCRATCH[i]);
          acc += decodePosePacket(pkt).entityId;
        }
        return acc;
      }),
      measureWarmLoop('presence-interest-sort-64p', 500, 25, () => {
        return selectPresenceInterest(PRESENCE_CANDIDATES).length;
      }),
      measureWarmLoop('snapshot-seqlock-write-read', 2000, 25, (iter) => {
        SNAPSHOT_STATE.tick = iter;
        DIRECT_WRITER.write(writeView, SNAPSHOT_STATE);
        return DIRECT_READER.read(readView, SNAPSHOT_OUT) ? SNAPSHOT_OUT.tick : 0;
      }),
      measureWarmLoop('snapshot-copy-fallback-write', 500, 25, (iter) => {
        SNAPSHOT_STATE.tick = iter;
        COPY_PORT_WRITER.write(writeView, SNAPSHOT_STATE);
        return copyPortWrites;
      }),
      measureWarmLoop('ws-port-binary-roundtrip-44b', 1000, 25, () => {
        WS_PORT.postMessage(BINARY_POSE_REF);
        WS_PORT.deliverMessage(BINARY_POSE_REF);
        return wsBinaryIn;
      }),
      measureWarmLoop('ws-port-json-control-roundtrip', 500, 25, () => {
        WS_PORT.postMessage(CONTROL_MSG);
        WS_PORT.deliverMessage(CONTROL_JSON);
        return wsControlIn;
      }),
    ];
    WS_PORT.dispose();
    const cold = measureColdEsmParse();
    console.log(
      `[bench:platform:transport] ${JSON.stringify({ checksumSink, coldParse: cold, summary })}`,
    );
  });
});

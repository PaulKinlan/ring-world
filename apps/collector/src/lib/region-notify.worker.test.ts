import { setTimeout as delay } from 'node:timers/promises';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { testSession } from '../identity/fixtures.ts';
import {
  closeWebSocketGracefully,
  openWebSocketWithLoopbackRetry,
  startTestWorker,
  type TestWorker,
} from '../test/worker.ts';

let worker: TestWorker;
const sockets: WebSocket[] = [];
beforeAll(async () => {
  worker = await startTestWorker();
});
afterEach(async () => {
  await Promise.all(sockets.splice(0).map((socket) => closeWebSocketGracefully(socket)));
});
afterAll(async () => {
  await Promise.all(sockets.splice(0).map((socket) => closeWebSocketGracefully(socket)));
  await worker?.dispose();
});

const { spec } = ringSpecFromName('amber-hollow');
const root = `/_/w/${encodeURIComponent(ringKey(spec))}`;
const { name: _name, ...built } = spec;
const specHeader = Buffer.from(
  JSON.stringify({ ...built, seed: BigInt.asUintN(64, built.seed).toString(16).padStart(16, '0') }),
).toString('base64url');
async function listen(path: string) {
  const notices: unknown[] = [];
  const socket = await openWebSocketWithLoopbackRetry(
    `ws://${worker.url.host}${root}/shard/${path}`,
    {
      onOpen(ws) {
        ws.onmessage = ({ data }) => {
          if (typeof data !== 'string') return;
          const message = JSON.parse(data);
          if (message.type === 'region_changed') notices.push(message);
        };
      },
    },
  );
  sockets.push(socket);
  return notices;
}
function post(store: string, body: unknown, headers: Record<string, string>) {
  return worker.fetch(`${root}/${store}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-arcward-ring-spec': specHeader, ...headers },
    body: JSON.stringify(body),
  });
}
function op(i: number, rs = 0) {
  return {
    kind: 'marking',
    action: 'stamp',
    rs,
    ru: 0,
    entityId: `mark-${i}`,
    clientOpId: `stamp-${i}`,
    simTimeS: 1,
    payload: {
      pos: { ts0: 0, s: 96, u: 128, h: 12 },
      normal: [0, 1, 0],
      tangent: [1, 0, 0],
      radiusM: 1,
      stampId: 'glyph-water',
      pigment: 'spore-ink',
      sheltered: false,
    },
  };
}

it('delivers the last committed seq and ignores the rate-limited tail', async () => {
  const notices = await listen('1/0/ws');
  const { agent } = await testSession(worker);
  let seq = 0;
  for (let i = 0; i < 4; i++) {
    const res = await post('ops', op(i, 1), agent);
    expect(res.status).toBe(201);
    seq = ((await res.json()) as { op: { seq: number } }).op.seq;
  }
  await expect
    .poll(() => notices.at(-1), { timeout: 3000 })
    .toEqual({ type: 'region_changed', rs: 1, ru: 0, stores: ['ops'], seq });
  const count = notices.length;
  expect((await post('ops', op(4, 1), agent)).status).toBe(429);
  await delay(300);
  expect(notices).toHaveLength(count);
});

it('notifies both subscribers only for fresh commits in their region, respecting hideAgents', async () => {
  const [all, humans, other] = await Promise.all([
    listen('0/0/ws'),
    listen('0/0/ws?hideAgents=1&readOnly=1'),
    listen('0/1/ws'),
  ]);
  const { human, agent } = await testSession(worker);
  const pos = { ts0: 0, s: 96, u: 128, h: 12 };
  const expected = [];
  for (const [route, store, body] of [
    ['ops', 'ops', op(20)],
    [
      'echo-stones',
      'echo',
      {
        objectId: 'stone-1',
        timbre: 'crystal',
        cadence: 'beacon',
        transcript: 'Follow the ridge.',
        pos,
        normal: [0, 1, 0],
        createdSimS: 3,
      },
    ],
  ] as const) {
    const res = await post(route, body, human);
    expect(res.status).toBe(201);
    const result = (await res.json()) as { seq?: number; op: { seq: number } };
    expected.push({
      type: 'region_changed',
      rs: 0,
      ru: 0,
      stores: [store],
      seq: result.seq ?? result.op.seq,
    });
    await expect.poll(() => humans.length, { timeout: 3000 }).toBe(expected.length);
    expect((await post(route, body, human)).status).toBe(200);
  }
  expect((await post('ops', {}, human)).status).toBe(400);
  const res = await post('ops', op(21), agent);
  expect(res.status).toBe(201);
  const { op: committed } = (await res.json()) as { op: { seq: number } };
  await expect.poll(() => all.length, { timeout: 3000 }).toBe(expected.length + 1);
  expect(humans).toEqual(expected);
  expect(all).toEqual([
    ...expected,
    { type: 'region_changed', rs: 0, ru: 0, stores: ['ops'], seq: committed.seq },
  ]);
  expect(other).toEqual([]);
});

it('routes a dig to its derived region, once even after replay', async () => {
  const [all, humans, other] = await Promise.all([
    listen('0/-1/ws'),
    listen('0/-1/ws?hideAgents=1'),
    listen('0/0/ws'),
  ]);
  const { human } = await testSession(worker);
  const body = {
    kind: 'dig',
    action: 'carve',
    entityId: 'dig-1',
    clientOpId: 'carve-1',
    simTimeS: 2,
    payload: { pos: { ts0: 0, s: 96, u: -128, h: 12 }, radiusM: 1, strength: 0.8 },
  };
  const res = await post('edits', body, human);
  expect(res.status).toBe(201);
  const { seq } = (await res.json()) as { seq: number };
  await expect.poll(() => humans.length, { timeout: 3000 }).toBe(1);
  expect((await post('edits', body, human)).status).toBe(200);
  await delay(300);
  expect(all).toEqual([
    {
      type: 'region_changed',
      rs: 0,
      ru: -1,
      stores: ['edits'],
      seq,
      chunks: [{ chunkX: 3, chunkY: 0, chunkZ: -4 }],
    },
  ]);
  expect(humans).toEqual(all);
  expect(other).toEqual([]);
});

it('pushes changed adjacent 32 m chunk coordinates on edits notices so neighbours fetch targeted deltas (#6138)', async () => {
  const notices = await listen('1/0/ws');
  const { human } = await testSession(worker);
  // Warm the 1/0 shard so leading-edge + 250ms coalesce delivers a single batched or sequential push.
  const warm = await worker.fetch(`${root}/region/1/0`);
  expect(warm.status).toBe(200);
  await warm.arrayBuffer();

  // Two ops in adjacent 32 m chunks inside region (rs=1, ru=0): s=2064 (chunkX=64) and s=2096 (chunkX=65).
  const digRes = await post(
    'edits',
    {
      kind: 'dig',
      action: 'carve',
      entityId: 'adj-dig-1',
      clientOpId: 'adj-dig-1',
      simTimeS: 5,
      payload: { pos: { ts0: 0, s: 2064, u: 64, h: 12 }, radiusM: 1, strength: 0.7 },
    },
    human,
  );
  expect(digRes.status).toBe(201);
  const digJson = (await digRes.json()) as {
    seq: number;
    op: { chunk: { chunkX: number; chunkY: number; chunkZ: number } };
  };

  const buildRes = await post(
    'edits',
    {
      kind: 'build',
      action: 'place',
      entityId: 'adj-wall-1',
      clientOpId: 'adj-wall-1',
      simTimeS: 6,
      payload: {
        pos: { ts0: 0, s: 2096, u: 64, h: 12 },
        partKind: 'wall',
        material: 'stone',
        yawDeg: 0,
      },
    },
    human,
  );
  expect(buildRes.status).toBe(201);
  const buildJson = (await buildRes.json()) as {
    seq: number;
    op: { chunk: { chunkX: number; chunkY: number; chunkZ: number } };
  };

  expect(digJson.op.chunk).toEqual({ chunkX: 64, chunkY: 0, chunkZ: 2 });
  expect(buildJson.op.chunk).toEqual({ chunkX: 65, chunkY: 0, chunkZ: 2 });

  // Wait until notices report both changed chunks (either combined or consecutive flushes).
  const seenChunks = new Set<string>();
  await expect
    .poll(
      () => {
        for (const msg of notices as {
          chunks?: { chunkX: number; chunkY: number; chunkZ: number }[];
        }[]) {
          for (const c of msg.chunks ?? []) {
            seenChunks.add(`${c.chunkX},${c.chunkY},${c.chunkZ}`);
          }
        }
        return seenChunks.has('64,0,2') && seenChunks.has('65,0,2');
      },
      { timeout: 3000 },
    )
    .toBe(true);

  // Target the notified neighbour chunk (65, 0, 2) directly without guessing or full-region fanout.
  const neighbourRes = await worker.fetch(`${root}/edits/65/0/2?since=0`);
  expect(neighbourRes.status).toBe(200);
  const neighbourJson = (await neighbourRes.json()) as { ops: { entityId: string }[] };
  expect(neighbourJson.ops.map((o) => o.entityId)).toEqual(['adj-wall-1']);

  // Region delta read also retrieves both changed chunks in one bounded call.
  const regionDeltaRes = await worker.fetch(`${root}/edits/region/1/0?since=0`);
  expect(regionDeltaRes.status).toBe(200);
  const regionDeltaJson = (await regionDeltaRes.json()) as {
    chunks: { chunkX: number; chunkY: number; chunkZ: number }[];
    ops: { entityId: string }[];
    hasMore: boolean;
  };
  expect(regionDeltaJson.hasMore).toBe(false);
  expect(regionDeltaJson.chunks).toEqual([
    { chunkX: 64, chunkY: 0, chunkZ: 2 },
    { chunkX: 65, chunkY: 0, chunkZ: 2 },
  ]);
  expect(regionDeltaJson.ops.map((o) => o.entityId)).toEqual(['adj-dig-1', 'adj-wall-1']);
});

it('commits sequential signed marking stamps in 1 D1 trip each with Server-Timing and pushes region_changed', async () => {
  const readerNotices = await listen('2/0/ws?hideAgents=1&readOnly=1');
  const { human } = await testSession(worker);
  const warm = await worker.fetch(`${root}/region/2/0`);
  expect(warm.status).toBe(200);
  await warm.arrayBuffer();

  let lastSeq = 0;
  for (let i = 0; i < 5; i++) {
    const res = await post('ops', op(100 + i, 2), human);
    expect(res.status).toBe(201);
    const serverTiming = res.headers.get('server-timing') ?? '';
    expect(serverTiming).toContain('desc="trips=1"');
    expect(serverTiming).toContain('total;dur=');
    lastSeq = ((await res.json()) as { op: { seq: number } }).op.seq;
  }

  await expect
    .poll(() => readerNotices.at(-1), { timeout: 3000 })
    .toEqual({ type: 'region_changed', rs: 2, ru: 0, stores: ['ops'], seq: lastSeq });

  const countBeforeReplay = readerNotices.length;
  const replay = await post('ops', op(104, 2), human);
  expect(replay.status).toBe(200);
  expect(replay.headers.get('server-timing') ?? '').toContain('desc="trips=0"');
  expect(((await replay.json()) as { duplicate: boolean }).duplicate).toBe(true);
  await delay(300);
  expect(readerNotices).toHaveLength(countBeforeReplay);
});

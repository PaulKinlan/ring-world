import { setTimeout as delay } from 'node:timers/promises';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testSession } from '../identity/fixtures.ts';
import { startTestWorker, type TestWorker } from '../test/worker.ts';

let worker: TestWorker;
const sockets: WebSocket[] = [];
beforeAll(async () => {
  worker = await startTestWorker();
});
afterAll(async () => {
  for (const socket of sockets) socket.close();
  await worker?.dispose();
});

const { spec } = ringSpecFromName('amber-hollow');
const root = `/_/w/${encodeURIComponent(ringKey(spec))}`;
const { name: _name, ...built } = spec;
const specHeader = Buffer.from(
  JSON.stringify({ ...built, seed: BigInt.asUintN(64, built.seed).toString(16).padStart(16, '0') }),
).toString('base64url');
async function listen(path: string) {
  const socket = new WebSocket(`ws://${worker.url.host}${root}/shard/${path}`);
  sockets.push(socket);
  const notices: unknown[] = [];
  socket.onmessage = ({ data }) => {
    if (typeof data !== 'string') return;
    const message = JSON.parse(data);
    if (message.type === 'region_changed') notices.push(message);
  };
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = reject;
  });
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
  expect(all).toEqual([{ type: 'region_changed', rs: 0, ru: -1, stores: ['edits'], seq }]);
  expect(humans).toEqual(all);
  expect(other).toEqual([]);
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

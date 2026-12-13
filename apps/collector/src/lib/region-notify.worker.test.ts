import { setTimeout as delay } from 'node:timers/promises';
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

const root = '/_/w/amber-hollow';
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
    headers: { 'Content-Type': 'application/json', ...headers },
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

it('coalesces a burst, delivers the last committed seq and ignores the rate-limited tail', async () => {
  const notices = await listen('1/0/ws');
  const { human } = await testSession(worker);
  const times = [];
  let seq = 0;
  for (let i = 0; i < 12; i++) {
    const start = performance.now();
    const res = await post('ops', op(i, 1), human);
    times.push(performance.now() - start);
    expect(res.status).toBe(201);
    seq = ((await res.json()) as { op: { seq: number } }).op.seq;
  }
  console.log('ops write p50 ms', times.sort((a, b) => a - b)[5]);
  await delay(350);
  expect((await post('ops', op(12, 1), human)).status).toBe(429);
  await delay(300);
  expect(notices.length).toBeLessThanOrEqual(4);
  expect(notices.at(-1)).toEqual({ type: 'region_changed', rs: 1, ru: 0, stores: ['ops'], seq });
});

it('notifies both subscribers only for fresh commits in their region, respecting hideAgents', async () => {
  const all = await listen('0/0/ws');
  const humans = await listen('0/0/ws?hideAgents=1&readOnly=1');
  const other = await listen('0/1/ws');
  const { human, agent } = await testSession(worker);
  const pos = { ts0: 0, s: 96, u: 128, h: 12 };
  const expected = [];
  for (const [route, store, body] of [
    ['ops', 'ops', op(20)],
    [
      'edits',
      'edits',
      {
        kind: 'dig',
        action: 'carve',
        entityId: 'dig-1',
        clientOpId: 'carve-1',
        simTimeS: 2,
        payload: { pos, radiusM: 1, strength: 0.8 },
      },
    ],
    [
      'echo-stones',
      'echo',
      {
        objectId: 'stone-1',
        timbre: 'crystal',
        cadence: 'beacon',
        pos,
        normal: [0, 1, 0],
        createdSimS: 3,
      },
    ],
  ] as const) {
    const start = performance.now();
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
    await expect.poll(() => humans.length).toBe(expected.length);
    console.log(store, 'second socket ms', performance.now() - start);
    expect((await post(route, body, human)).status).toBe(200);
  }
  expect((await post('ops', {}, human)).status).toBe(400);
  const res = await post('ops', op(21), agent);
  expect(res.status).toBe(201);
  const { op: committed } = (await res.json()) as { op: { seq: number } };
  await delay(350);
  expect(humans).toEqual(expected);
  expect(all).toEqual([
    ...expected,
    { type: 'region_changed', rs: 0, ru: 0, stores: ['ops'], seq: committed.seq },
  ]);
  expect(other).toEqual([]);
});

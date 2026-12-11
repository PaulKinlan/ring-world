// Live Cloudflare Workers (`workerd`) + Miniflare `ratelimits` DO verification (#4862, Threat Model S2).
// Proves the Workers Rate Limiting bindings configured in `apps/collector/wrangler.jsonc` are
// wired cleanly into Miniflare/workerd and enforce 429 limits below the isolate's in-memory ceiling.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestWorker, type TestWorker } from '../test/worker.ts';

let w: TestWorker;
beforeAll(async () => {
  w = await startTestWorker();
});
afterAll(async () => {
  await w?.dispose();
});

function editPayload(authorId: string, clientOpId: string, ts0: number) {
  return JSON.stringify({
    kind: 'dig',
    action: 'carve',
    entityId: `e-${clientOpId}`,
    clientOpId,
    authorId,
    authorKind: 'human',
    simTimeS: ts0,
    payload: { pos: { ts0, s: 64, u: 96, h: 16 }, radiusM: 1.5, strength: 0.7 },
  });
}

describe('Workers Rate Limiting bindings live in workerd + wrangler.jsonc (#4862)', () => {
  it('enforces RL_WORLD_WRITE_ID (30/60s) and RL_WORLD_WRITE_IP (60/60s) below isolate 256/1024 hourly caps', async () => {
    // 1. Same authorId across distinct CF-Connecting-IPs hits RL_WORLD_WRITE_ID at request #31
    // (long before the in-memory 256/hr isolate bucket could deny).
    const idStatuses: number[] = [];
    for (let i = 1; i <= 31; i++) {
      const res = await w.fetch('/_/w/amber-hollow/edits', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': `198.51.100.${i}`,
        },
        body: editPayload('rl-live-id-author', `rl-id-op-${i}`, 10 + i),
      });
      await res.arrayBuffer();
      idStatuses.push(res.status);
    }
    expect(idStatuses.slice(0, 30).every((s) => s === 201)).toBe(true);
    expect(idStatuses[30]).toBe(429);

    // 2. Single CF-Connecting-IP rotating distinct authorIds hits RL_WORLD_WRITE_IP at request #61
    // (long before the in-memory 1024/hr IP bucket or 256/hr author bucket could deny).
    const ipStatuses: number[] = [];
    for (let i = 1; i <= 61; i++) {
      const res = await w.fetch('/_/w/amber-hollow/edits', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.200',
        },
        body: editPayload(`rl-live-rot-${i}`, `rl-ip-op-${i}`, 100 + i),
      });
      await res.arrayBuffer();
      ipStatuses.push(res.status);
    }
    expect(ipStatuses.slice(0, 60).every((s) => s === 201)).toBe(true);
    expect(ipStatuses[60]).toBe(429);

    // 3. Newly rate-limited POST /_/w/:ringKey/echo-stones/:objectId/report stops Sybil griefing in live workerd.
    const placeStone = await w.fetch('/_/w/amber-hollow/echo-stones', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '198.51.100.210',
      },
      body: JSON.stringify({
        objectId: 'rl-report-target',
        authorId: 'rl-stone-owner',
        authorKind: 'human',
        timbre: 'crystal',
        cadence: 'welcome',
        pos: { ts0: 12, s: 64, u: 96, h: 16 },
        normal: [0, 1, 0],
        transcript: 'Shelter behind the arch.',
        createdSimS: 10,
      }),
    });
    expect(placeStone.status).toBe(201);
    const repStatuses: number[] = [];
    for (let i = 1; i <= 25; i++) {
      const rep = await w.fetch('/_/w/amber-hollow/echo-stones/rl-report-target/report', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': `198.51.100.${100 + i}`,
        },
        body: JSON.stringify({ reporterId: 'rl-sybil-rep', reason: 'spam' }),
      });
      await rep.arrayBuffer();
      repStatuses.push(rep.status);
    }
    expect(repStatuses.slice(0, 24).every((s) => s === 200)).toBe(true);
    expect(repStatuses[24]).toBe(429);
  });
});

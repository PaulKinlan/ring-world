// Live Cloudflare Workers (`workerd`) + D1 migrations E2E test for shared ring repairs
// (`apps/collector/src/ring-repairs/ring-repairs.worker.test.ts`, Closes #4937):
//   - Preserves normal SPA `/r/amber-hollow` HTML responses untouched
//   - Refuses forged fault ids (400) and extra fields (400)
//   - Totals work across two distinct players, records completion once, refuses post-completion work (409)
//   - Delivers completion notices to two connected browsers (`GET /r/:ring/repairs/events` + polling cursor)
import { absS, fromAbsS } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { registerAllWorldGenerators, ringContext, ringFaults } from '@arcward/worldgen';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestWorker, type TestWorker } from '../test/worker.ts';
import type { RingRepairsDocument } from './store.ts';

let w: TestWorker;
beforeAll(async () => {
  w = await startTestWorker();
});
afterAll(async () => {
  await w?.dispose();
});

function cookiePairFrom(res: Response): string {
  const setCookie = res.headers.get('set-cookie') ?? '';
  const pair = setCookie.split(';')[0]?.trim() ?? '';
  expect(pair.startsWith('arcward_id=')).toBe(true);
  return pair;
}

describe('Shared ring repairs in live workerd + D1 (#4937)', () => {
  it('verifies Sill Weir v2, orders door steps and replays retries without charging twice', async () => {
    registerAllWorldGenerators();
    const { spec } = ringSpecFromName(
      'sill-weir',
      { ringClass: 'small' },
      { terrainVersion: 2, classAtmosphere: true },
    );
    expect(spec.condition).toBe('failing');
    const fault = ringFaults(ringContext(spec)).find((f) => f.id === 'ls-8');
    if (!fault) throw new Error('missing water house');
    const key = ringKey(spec);
    const url = `/_/w/${encodeURIComponent(key)}/repairs`;
    const { name: _name, ...built } = spec;
    const headers = {
      'x-arcward-ring-spec': Buffer.from(
        JSON.stringify(built, (_, value) =>
          typeof value === 'bigint' ? value.toString(16).padStart(16, '0') : value,
        ),
      ).toString('base64url'),
    };
    expect(key).toBe('1-dev:d1257431e23b586d:31e89f3b6ec5d7af');
    expect(fault.workNeeded).toBe(15);
    expect((await w.fetch(url, { headers })).status).toBe(200);
    const named = '/r/sill-weir/repairs';
    const query = '?class=small&terrainVersion=2';
    expect(await (await w.fetch(named + query)).json()).toMatchObject({
      ring: { name: 'sill-weir', ringKey: key },
    });
    expect((await w.fetch(`${named}?class=small`, { headers })).status).toBe(400);
    expect((await w.fetch(url)).status).toBe(400);
    expect(
      (await w.fetch(url.replace(key.slice(-16), '0000000000000000'), { headers })).status,
    ).toBe(400);
    const { pos } = fault.site;
    const playerPos = fromAbsS(absS(pos) + 4.6, spec.circumferenceM, pos.u, pos.h);
    let cookie = '';
    const post = (body: unknown) =>
      w.fetch(`${url}/ls-8/work`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify(body),
      });
    const first = { clientOpId: 'first', amount: 4, stepIndex: 0, playerPos };
    expect(
      (
        await w.fetch(`${named}/ls-8/work${query}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(first),
        })
      ).status,
    ).toBe(400);
    for (const bad of [
      { amount: 15 },
      { ...first, amount: 15 },
      { ...first, playerPos: { ...playerPos, ts0: -1 } },
      { ...first, playerPos: { ...playerPos, inside: true } },
      { ...first, clientOpId: '' },
    ]) {
      expect((await post(bad)).status).toBe(400);
    }
    for (const invalid of [
      pos,
      { ...playerPos, h: pos.h + 100 },
      { ...playerPos, u: pos.u + 19 },
    ]) {
      expect((await post({ ...first, playerPos: invalid })).status).toBe(422);
    }
    expect((await post({ ...first, stepIndex: 1 })).status).toBe(409);
    const accepted = await post(first);
    expect(accepted.status).toBe(201);
    cookie = cookiePairFrom(accepted);
    expect(await (await post(first)).json()).toMatchObject({
      workDone: 4,
      workAdded: 0,
      remainingInHour: 56,
    });
    expect((await post({ ...first, stepIndex: 1 })).status).toBe(409);
    const second = { ...first, stepIndex: 1, clientOpId: 'second' };
    const race = await Promise.all([post(second), post(second)]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 201]);
    const originalCookie = cookie;
    cookie = '';
    // Two other identities racing the same ordinal cannot both advance it.
    const third = { ...first, stepIndex: 2 };
    const clients = await Promise.all([post(third), post(third)]);
    expect(clients.map((r) => r.status).sort()).toEqual([201, 409]);
    cookie = originalCookie;
    const last = { ...first, stepIndex: 3, clientOpId: 'last' };
    expect(await (await post(last)).json()).toMatchObject({
      justCompleted: true,
      workAdded: 3,
      remainingInHour: 49,
    });
    expect(await (await post(last)).json()).toMatchObject({
      completed: true,
      justCompleted: false,
      workAdded: 0,
    });
    const events = await w.fetch(`${url}/events?once=1`, { headers });
    expect((await events.text()).match(/event: repairComplete/g)).toHaveLength(1);
  });

  it('preserves SPA /r/:ring, refuses forged faults, totals multi-player work once, and notifies two clients', async () => {
    registerAllWorldGenerators();
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    const faults = ringFaults(ringContext(spec));
    const solo = faults.find((f) => f.workNeeded <= 24);
    if (!solo) throw new Error('expected solo fault on amber-hollow small');

    // 1. Normal SPA `/r/amber-hollow` still returns HTML with isolation headers untouched.
    const spa = await w.fetch('/r/amber-hollow');
    expect(spa.status).toBe(200);
    expect(spa.headers.get('content-type')).toContain('text/html');
    expect(spa.headers.get('cross-origin-opener-policy')).toBeTruthy();

    // 2. Forged fault id refused (400)
    const forged = await w.fetch('/r/amber-hollow/repairs/nonexistent-99/work?class=small', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 4 }),
    });
    expect(forged.status).toBe(400);
    expect(await forged.json()).toMatchObject({ ok: false, code: 'unknown_fault' });

    // 3. Initial GET shows 0 repaired
    const initRes = await w.fetch('/r/amber-hollow/repairs?class=small');
    expect(initRes.status).toBe(200);
    const initDoc = (await initRes.json()) as RingRepairsDocument;
    expect(initDoc.repaired).toEqual([]);
    expect(initDoc.faults.some((f) => f.id === solo.id && !f.completed)).toBe(true);

    // 4. Player 1 contributes first half; Player 2 completes the repair!
    const half = Math.max(1, Math.floor(solo.workNeeded / 2));
    const rest = solo.workNeeded - half;

    const p1 = await w.fetch(`/r/amber-hollow/repairs/${solo.id}/work?class=small`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: half }),
    });
    expect(p1.status).toBe(201);
    const cookie1 = cookiePairFrom(p1);
    expect(await p1.json()).toMatchObject({
      ok: true,
      workDone: half,
      completed: false,
      justCompleted: false,
    });

    const p2 = await w.fetch(`/r/amber-hollow/repairs/${solo.id}/work?class=small`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: rest }),
    });
    expect(p2.status).toBe(201);
    expect(await p2.json()).toMatchObject({
      ok: true,
      workDone: solo.workNeeded,
      completed: true,
      justCompleted: true,
    });

    // 5. Post-completion work from Player 1 is permanently refused (409 already_repaired)
    const postComp = await w.fetch(`/r/amber-hollow/repairs/${solo.id}/work?class=small`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ amount: 1 }),
    });
    expect(postComp.status).toBe(409);
    expect(await postComp.json()).toMatchObject({ ok: false, code: 'already_repaired' });

    // 6. Two clients checking SSE / polling cursor sinceSeq=0 both see the single completion notice
    const [sseA, sseB] = await Promise.all([
      w.fetch('/r/amber-hollow/repairs/events?class=small&sinceSeq=0&once=1'),
      w.fetch('/r/amber-hollow/repairs/events?class=small&sinceSeq=0&once=1'),
    ]);
    expect(sseA.status).toBe(200);
    expect(sseB.status).toBe(200);
    expect(sseA.headers.get('content-type')).toContain('text/event-stream');
    const textA = await sseA.text();
    const textB = await sseB.text();
    expect(textA).toContain('event: repairComplete');
    expect(textA).toContain(`"faultId":"${solo.id}"`);
    expect(textB).toContain('event: repairComplete');
    expect(textB).toContain(`"faultId":"${solo.id}"`);

    const finalRes = await w.fetch('/r/amber-hollow/repairs?class=small');
    const finalDoc = (await finalRes.json()) as RingRepairsDocument;
    expect(finalDoc.repaired).toEqual([solo.id]);
    expect(finalDoc.notices.length).toBe(1);
  });
});

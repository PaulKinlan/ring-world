// Live Cloudflare Workers (`workerd`) + local D1 migration E2E test for the Ring of the Day
// shared atlas (`apps/collector/src/day-atlas/day-atlas.worker.test.ts`, Closes #4922):
//   - `POST /day/:date/survey` (unknown ids refused, free text refused, one identity counts once)
//   - `GET  /day/:date/atlas` (live counts for today; frozen snapshot with immutable cache for past days)
//   - `POST /day/:date/postcard` & `GET /day/:date/postcard/:id` (D1 BLOB round-trip, MIME/magic/size checks)
//   - Writes to frozen past days refused (409); future dates refused (404) without revealing tomorrow's ring
import { dateOfDay, dayNumber, dayOf, ringOfTheDay } from '@arcward/address';
import { ringSpecFromName, sectorCounts } from '@arcward/ringspec';
import {
  type RingContext,
  registerAllWorldGenerators,
  ringContext,
  sectorFeatures,
} from '@arcward/worldgen';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestWorker, type TestWorker } from '../test/worker.ts';
import type { DayAtlasDocument } from './store.ts';

let w: TestWorker;
beforeAll(async () => {
  w = await startTestWorker();
});
afterAll(async () => {
  await w?.dispose();
});

function makePng(width = 320, height = 180, tag = 1): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(33);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  view.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  bytes[24] = 8;
  bytes[25] = 2;
  view.setUint32(29, tag, false);
  return bytes;
}

// A daily ring can have an empty origin sector (e.g. 2026-12-20).
function firstSurveyTarget(ctx: RingContext): {
  sectorId: string;
  feat1: number;
  unknownFeat: number;
} {
  const { along, maxAbsJ } = sectorCounts(ctx.spec);
  for (let i = 0; i < along; i++) {
    for (let j = 0; j <= maxAbsJ; j++) {
      for (const row of j === 0 ? [0] : [j, -j]) {
        const { features } = sectorFeatures(ctx, i, row);
        const first = features[0];
        if (first) {
          return { sectorId: `${i}/${row}`, feat1: first.id, unknownFeat: features.length + 100 };
        }
      }
    }
  }
  throw new Error('No surveyable feature on today’s ring');
}

function cookiePairFrom(res: Response): string {
  const setCookie = res.headers.get('set-cookie') ?? '';
  const pair = setCookie.split(';')[0]?.trim() ?? '';
  expect(pair.startsWith('arcward_id=')).toBe(true);
  return pair;
}

describe('Ring of the Day shared atlas in live workerd + D1 (#4922)', () => {
  it('validates ids, deduplicates per identity, serves live atlas + postcards, freezes past days immutably, and blocks future days', async () => {
    const today = dayOf(Date.now());
    const todayNum = dayNumber(today) as number;
    const yesterday = dateOfDay(todayNum - 1);
    const tomorrow = dateOfDay(todayNum + 1);

    registerAllWorldGenerators();
    const todayDaily = ringOfTheDay(today);
    const { spec } = ringSpecFromName(todayDaily.address.ring, todayDaily.address.overrides);
    const { sectorId, feat1, unknownFeat } = firstSurveyTarget(ringContext(spec));

    // 1. Unknown sector & unknown feature & free-text field refused (400)
    const badSector = await w.fetch(`/day/${today}/survey`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sectorId: `${sectorCounts(spec).along}/0`, featureId: feat1 }),
    });
    expect(badSector.status).toBe(400);
    expect(await badSector.json()).toMatchObject({ ok: false, code: 'unknown_sector' });

    const badFeature = await w.fetch(`/day/${today}/survey`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sectorId, featureId: unknownFeat }),
    });
    expect(badFeature.status).toBe(400);
    expect(await badFeature.json()).toMatchObject({ ok: false, code: 'unknown_feature' });

    const freeText = await w.fetch(`/day/${today}/survey`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sectorId, featureId: feat1, note: 'hi' }),
    });
    expect(freeText.status).toBe(400);
    expect(await freeText.json()).toMatchObject({ ok: false, code: 'unexpected_field' });

    // 2. Player 1 surveys feat1 -> 201 + server-issued HttpOnly cookie; repeat -> 200 duplicate
    const p1 = await w.fetch(`/day/${today}/survey`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sectorId, featureId: feat1 }),
    });
    expect(p1.status).toBe(201);
    expect(p1.headers.get('cache-control')).toBe('no-store');
    expect(p1.headers.get('cross-origin-opener-policy')).toBeTruthy();
    const cookie1 = cookiePairFrom(p1);

    const p1Dup = await w.fetch(`/day/${today}/survey`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ sectorId, featureId: feat1 }),
    });
    expect(p1Dup.status).toBe(200);
    expect(await p1Dup.json()).toMatchObject({ ok: true, duplicate: true });

    // Player 2 (fresh identity) surveys feat1 -> 201 (count becomes 2)
    const p2 = await w.fetch(`/day/${today}/survey`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sectorId, featureId: feat1 }),
    });
    expect(p2.status).toBe(201);

    // 3. Offer a valid PNG postcard (D1 BLOB fallback in local workerd) and reject SVG / spoofed PNG
    const svgReject = await w.fetch(`/day/${today}/postcard`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/svg+xml', Cookie: cookie1 },
      body: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    });
    expect(svgReject.status).toBe(415);

    const fakePng = await w.fetch(`/day/${today}/postcard`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', Cookie: cookie1 },
      body: new TextEncoder().encode('not really a png at all'),
    });
    expect(fakePng.status).toBe(415);

    const pngBytes = makePng(320, 180, 77);
    const postCard = await w.fetch(`/day/${today}/postcard?sector=${sectorId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', Cookie: cookie1 },
      body: pngBytes,
    });
    expect(postCard.status).toBe(201);
    const cardBody = (await postCard.json()) as {
      ok: boolean;
      storage: string;
      postcard: { id: string; url: string; contentType: string; width: number; height: number };
    };
    expect(cardBody.ok).toBe(true);
    expect(cardBody.storage).toBe('d1');
    expect(cardBody.postcard.width).toBe(320);
    expect(cardBody.postcard.height).toBe(180);

    const getCard = await w.fetch(cardBody.postcard.url);
    expect(getCard.status).toBe(200);
    expect(getCard.headers.get('content-type')).toBe('image/png');
    expect(getCard.headers.get('x-content-type-options')).toBe('nosniff');
    expect(getCard.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(new Uint8Array(await getCard.arrayBuffer())).toEqual(pngBytes);

    // 4. GET /day/<today>/atlas reflects exact counts & postcard, no player identity leaked
    const liveRes = await w.fetch(`/day/${today}/atlas`);
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get('cache-control')).not.toContain('immutable');
    const liveDoc = (await liveRes.json()) as DayAtlasDocument;
    expect(liveDoc.date).toBe(today);
    expect(liveDoc.ring.name).toBe(todayDaily.ring);
    expect(liveDoc.frozen).toBe(false);
    expect(liveDoc.surveyors).toBe(2);
    expect(liveDoc.sectors).toHaveLength(1);
    expect(liveDoc.sectors[0]).toMatchObject({ sectorId, surveyors: 2, featuresFound: 1 });
    expect(liveDoc.features).toEqual([
      { featureKey: `${sectorId}/${feat1}`, sectorId, featureId: feat1, surveyors: 2 },
    ]);
    expect(liveDoc.postcards).toHaveLength(1);
    expect(liveDoc.postcards[0]).toMatchObject({ id: cardBody.postcard.id, sectorId });

    // 5. Writes to frozen yesterday refused (409); GET yesterday freezes with immutable cache
    const pastWrite = await w.fetch(`/day/${yesterday}/survey`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ sectorId: '0/0' }),
    });
    expect(pastWrite.status).toBe(409);
    expect(await pastWrite.json()).toMatchObject({ ok: false, code: 'day_frozen' });

    const pastCard = await w.fetch(`/day/${yesterday}/postcard`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', Cookie: cookie1 },
      body: pngBytes,
    });
    expect(pastCard.status).toBe(409);

    const pastAtlas = await w.fetch(`/day/${yesterday}/atlas`);
    expect(pastAtlas.status).toBe(200);
    expect(pastAtlas.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const pastDoc = (await pastAtlas.json()) as DayAtlasDocument;
    expect(pastDoc.frozen).toBe(true);
    expect(pastDoc.date).toBe(yesterday);

    // 6. Future date refused (404) and never leaks tomorrow's ring name
    const tomorrowRing = ringOfTheDay(tomorrow);
    const futureRes = await w.fetch(`/day/${tomorrow}/atlas`);
    expect(futureRes.status).toBe(404);
    expect(futureRes.headers.get('cache-control')).toBe('no-store');
    expect(await futureRes.text()).not.toContain(tomorrowRing.ring);

    // 7. Existing HTML /day/<today> route still works cleanly alongside day-atlas API routes
    const htmlRes = await w.fetch(`/day/${today}`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');
    await htmlRes.arrayBuffer();
  });
});

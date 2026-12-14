// Unit and in-memory D1 tests for the Ring of the Day shared atlas (task collector-day-atlas, #4922):
//   - Unknown sector/feature IDs, cross-sector refs, and free-text fields refused (400)
//   - Server-issued HMAC identity cookie: one identity counts once per feature & sector; tampered cookies refused (401)
//   - Midnight UTC freeze: writes refused (409) after 00:00 UTC; frozen GET returns immutable cache headers forever
//   - Future dates refused (404) without revealing tomorrow's ring
//   - Postcard uploads checked for MIME type, magic bytes, dimensions, size cap, per-identity/per-day caps, and R2/D1 round-trip
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { encodeSector, ringOfTheDay } from '@arcward/address';
import {
  isValidSectorIndex,
  presets,
  ringSpecFromName,
  sectorCounts,
  sectorSizeM,
} from '@arcward/ringspec';
import {
  registerAllWorldGenerators,
  ringContext,
  sectorBoundsFor,
  sectorFeatures,
} from '@arcward/worldgen';
import { afterEach, describe, expect, it } from 'vitest';
import type { Env, R2Bucket } from '../env.ts';
import { HourlyQuotaLimiter } from '../lib/rate-limit.ts';
import { isDayAtlasPath } from './path.ts';
import { type DayAtlasHandlerOptions, handleDayAtlas } from './route.ts';
import {
  type DayAtlasDocument,
  freezeDayAtlas,
  freezePendingPastDays,
  offerDayPostcard,
} from './store.ts';
import {
  DAY_POSTCARD_MAX_BYTES,
  DAY_POSTCARD_MAX_PER_IDENTITY,
  validatePostcardImage,
} from './validate.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-11-day_atlas.sql'),
  'utf8',
);

const TEST_DATE = '2026-12-11';
const BEFORE_MIDNIGHT_MS = Date.UTC(2026, 11, 11, 23, 59, 59);
const AFTER_MIDNIGHT_MS = Date.UTC(2026, 11, 12, 0, 0, 1);

function makeSqliteD1(): { db: D1Database; sqlite: DatabaseSync; close: () => void } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migrationSql);

  const wrap = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
    ({
      bind(...values: unknown[]) {
        return wrap(sql, values as SQLInputValue[]);
      },
      async first<T>() {
        const row = sqlite.prepare(sql).get(...params) as T | undefined;
        return row ?? null;
      },
      async all<T>() {
        const results = sqlite.prepare(sql).all(...params) as T[];
        return { results, success: true, meta: { changes: 0 } };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...params);
        return {
          results: [],
          success: true,
          meta: {
            changed_db: Number(info.changes) > 0,
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
        };
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare(sql: string) {
      return wrap(sql);
    },
    async batch(stmts: { run: () => Promise<unknown> }[]) {
      const results = [];
      for (const s of stmts) results.push(await s.run());
      return results;
    },
  } as unknown as D1Database;

  return { db, sqlite, close: () => sqlite.close() };
}

function makeMemoryR2(): {
  bucket: R2Bucket;
  objects: Map<string, { bytes: Uint8Array; contentType?: string }>;
} {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const bucket: R2Bucket = {
    async get(key) {
      const entry = objects.get(key);
      if (!entry) return null;
      const copy = new Uint8Array(entry.bytes.byteLength);
      copy.set(entry.bytes);
      return {
        key,
        size: entry.bytes.byteLength,
        ...(entry.contentType ? { httpMetadata: { contentType: entry.contentType } } : {}),
        async arrayBuffer() {
          return copy.buffer;
        },
      };
    },
    async put(key, value, options) {
      let bytes: Uint8Array;
      if (value instanceof Uint8Array) {
        bytes = new Uint8Array(value);
      } else if (value instanceof ArrayBuffer) {
        bytes = new Uint8Array(value.slice(0));
      } else {
        bytes = new Uint8Array(0);
      }
      objects.set(key, {
        bytes,
        ...(options?.httpMetadata?.contentType
          ? { contentType: options.httpMetadata.contentType }
          : {}),
      });
    },
  };
  return { bucket, objects };
}

function makeEnv(db: D1Database, extra: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    OBS_DB: db,
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
    IDENTITY_SECRET: 'unit-test-hmac-secret-key-32bytes',
    ...extra,
  };
}

function makeHandlerOpts(nowMs: () => number): DayAtlasHandlerOptions {
  return {
    now: nowMs,
    surveyLimiter: new HourlyQuotaLimiter(120, 60),
    surveyIpLimiter: new HourlyQuotaLimiter(360, 360),
    postcardLimiter: new HourlyQuotaLimiter(12, 6),
    postcardIpLimiter: new HourlyQuotaLimiter(48, 48),
  };
}

/** Builds a structurally valid minimal PNG with custom dimensions and unique pixel tag byte. */
function makePng(width = 320, height = 180, tag = 1): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(33);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  // PNG signature
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // IHDR chunk length = 13
  view.setUint32(8, 13, false);
  // "IHDR"
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  bytes[24] = 8; // bit depth
  bytes[25] = 2; // color type RGB
  bytes[26] = 0;
  bytes[27] = 0;
  bytes[28] = 0;
  view.setUint32(29, tag, false);
  return bytes;
}

/** Builds a minimal valid JPEG SOI + SOF0 header with dimensions and unique tag byte. */
function makeJpeg(width = 640, height = 360, tag = 1): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(20);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  bytes[0] = 0xff;
  bytes[1] = 0xd8; // SOI
  bytes[2] = 0xff;
  bytes[3] = 0xc0; // SOF0
  view.setUint16(4, 11, false); // segment length
  bytes[6] = 8; // precision
  view.setUint16(7, height, false);
  view.setUint16(9, width, false);
  bytes[11] = 3; // components
  bytes[12] = tag & 0xff;
  bytes[18] = 0xff;
  bytes[19] = 0xd9; // EOI
  return bytes;
}

/** Builds a minimal valid WebP RIFF + VP8X header with dimensions and unique tag byte. */
function makeWebp(width = 480, height = 270, tag = 1): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(32);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 24, true);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  view.setUint32(16, 10, true);
  bytes[20] = 0;
  bytes[21] = tag & 0xff;
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  bytes[24] = wMinus1 & 0xff;
  bytes[25] = (wMinus1 >> 8) & 0xff;
  bytes[26] = (wMinus1 >> 16) & 0xff;
  bytes[27] = hMinus1 & 0xff;
  bytes[28] = (hMinus1 >> 8) & 0xff;
  bytes[29] = (hMinus1 >> 16) & 0xff;
  return bytes;
}

function extractCookiePair(res: Response): string {
  const raw = res.headers.get('Set-Cookie') ?? '';
  const first = raw.split(';')[0]?.trim() ?? '';
  expect(first.startsWith('arcward_id=')).toBe(true);
  return first;
}

function validFeatureIdsFor(date: string, i = 0, j = 0): number[] {
  registerAllWorldGenerators();
  const daily = ringOfTheDay(date);
  const { spec } = ringSpecFromName(daily.address.ring, daily.address.overrides);
  const ctx = ringContext(spec);
  return sectorFeatures(ctx, i, j).features.map((f) => f.id);
}

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

describe('day-atlas path matching', () => {
  it('matches only day-atlas API paths and never collides with HTML /day/:date routes', () => {
    expect(isDayAtlasPath('/day/2026-12-11/atlas')).toBe(true);
    expect(isDayAtlasPath('/day/2026-12-11/survey')).toBe(true);
    expect(isDayAtlasPath('/day/2026-12-11/postcard')).toBe(true);
    expect(isDayAtlasPath(`/day/2026-12-11/postcard/${'a'.repeat(64)}`)).toBe(true);
    expect(isDayAtlasPath('/day')).toBe(false);
    expect(isDayAtlasPath('/day/')).toBe(false);
    expect(isDayAtlasPath('/day/today')).toBe(false);
    expect(isDayAtlasPath('/day/2026-12-11')).toBe(false);
    expect(isDayAtlasPath('/day/2026-12-11/other')).toBe(false);
  });
});

describe('collector-day-atlas: survey validation, identity dedup, and midnight UTC freeze (#4922)', () => {
  it('refuses unknown sector IDs, unknown feature IDs, cross-sector feature refs, and any free-text fields', async () => {
    const { db, close } = makeSqliteD1();
    closers.push(close);
    const env = makeEnv(db);
    const opts = makeHandlerOpts(() => BEFORE_MIDNIGHT_MS);
    const validIds = validFeatureIdsFor(TEST_DATE, 0, 0);
    expect(validIds.length).toBeGreaterThanOrEqual(2);
    const firstId = validIds[0] as number;
    const outOfRangeFeatureId = validIds.length + 50;

    const postSurvey = (body: unknown) =>
      handleDayAtlas(
        new Request(`https://arcward.app/day/${TEST_DATE}/survey`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
          body: JSON.stringify(body),
        }),
        env,
        opts,
      );

    // Out-of-range sector on this day's ring
    const badSector = await postSurvey({ sectorId: '999999/0', featureId: firstId });
    expect(badSector.status).toBe(400);
    expect(await badSector.json()).toMatchObject({ ok: false, code: 'unknown_sector' });

    // Out-of-range u-band sector
    const badBand = await postSurvey({ sectorId: '0/999', featureId: firstId });
    expect(badBand.status).toBe(400);
    expect(await badBand.json()).toMatchObject({ ok: false, code: 'unknown_sector' });

    // Nonsense sector string
    const garbageSector = await postSurvey({
      sectorId: 'not-a-valid-sector-xyz',
      featureId: firstId,
    });
    expect(garbageSector.status).toBe(400);

    // Valid sector, unknown feature ID
    const badFeature = await postSurvey({ sectorId: '0/0', featureId: outOfRangeFeatureId });
    expect(badFeature.status).toBe(400);
    expect(await badFeature.json()).toMatchObject({ ok: false, code: 'unknown_feature' });

    // Feature ID 0 or negative refused
    expect((await postSurvey({ sectorId: '0/0', featureId: 0 })).status).toBe(400);
    expect((await postSurvey({ sectorId: '0/0', featureId: -1 })).status).toBe(400);

    // Canonical feature ref belonging to a different sector refused
    const mismatch = await postSurvey({ sectorId: '0/0', featureId: `1/0/${firstId}` });
    expect(mismatch.status).toBe(400);

    // Any free text or unexpected key refused (zero free text)
    for (const extra of [
      { sectorId: '0/0', featureId: firstId, note: 'hello world' },
      { sectorId: '0/0', featureId: firstId, playerName: 'Alice' },
      { sectorId: '0/0', featureId: firstId, authorId: 'spoofed' },
      { sectorId: '0/0', featureId: firstId, caption: 'nice ridge' },
    ]) {
      const res = await postSurvey(extra);
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(await res.json()).toMatchObject({ ok: false, code: 'unexpected_field' });
    }

    // Confirm zero rows written to D1 after all rejections
    const atlasRes = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/atlas`),
      env,
      opts,
    );
    expect(atlasRes.status).toBe(200);
    const doc = (await atlasRes.json()) as DayAtlasDocument;
    expect(doc.surveyors).toBe(0);
    expect(doc.sectors).toEqual([]);
    expect(doc.features).toEqual([]);
  });

  it('counts one server-issued identity strictly once per feature and sector, rejects tampered cookies, and never exposes identities', async () => {
    const { db, close } = makeSqliteD1();
    closers.push(close);
    const env = makeEnv(db);
    const opts = makeHandlerOpts(() => BEFORE_MIDNIGHT_MS);
    const validIds = validFeatureIdsFor(TEST_DATE, 0, 0);
    const feat1 = validIds[0] as number;
    const feat2 = validIds[1] as number;
    const sector0Word = encodeSector(0, 0);

    // Player 1 first survey (no cookie -> server issues signed HttpOnly; Secure; SameSite=Strict cookie)
    const p1First = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/survey`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.20' },
        body: JSON.stringify({ sectorId: sector0Word, featureId: feat1 }),
      }),
      env,
      opts,
    );
    expect(p1First.status).toBe(201);
    const setCookie = p1First.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Strict');
    const cookie1 = extractCookiePair(p1First);
    expect(await p1First.json()).toMatchObject({
      ok: true,
      duplicate: false,
      sectorId: '0/0',
      featureId: feat1,
    });

    // Player 1 repeats the exact same feature (using "0/0" and canonical "0/0/1") -> duplicate, count stays 1
    const p1Repeat = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/survey`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookie1,
          'CF-Connecting-IP': '198.51.100.20',
        },
        body: JSON.stringify({ sectorId: '0/0', featureId: `0/0/${feat1}` }),
      }),
      env,
      opts,
    );
    expect(p1Repeat.status).toBe(200);
    expect(p1Repeat.headers.get('Set-Cookie')).toBeNull();
    expect(await p1Repeat.json()).toMatchObject({ ok: true, duplicate: true });

    // Player 1 surveys a second feature in the SAME sector -> sector surveyor count remains 1!
    const p1Feat2 = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/survey`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookie1,
          'CF-Connecting-IP': '198.51.100.20',
        },
        body: JSON.stringify({ sectorId: '0/0', featureId: feat2 }),
      }),
      env,
      opts,
    );
    expect(p1Feat2.status).toBe(201);

    // Tampered cookie is rejected with 401 without touching D1
    const tamperedCookie = `${cookie1.slice(0, -1)}${cookie1.endsWith('0') ? '1' : '0'}`;
    const tampered = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/survey`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: tamperedCookie,
          'CF-Connecting-IP': '198.51.100.20',
        },
        body: JSON.stringify({ sectorId: '0/0', featureId: feat1 }),
      }),
      env,
      opts,
    );
    expect(tampered.status).toBe(401);
    expect(await tampered.json()).toMatchObject({ ok: false, code: 'invalid_identity' });

    // Player 2 (fresh server-issued identity) surveys feat1 -> feat1 count = 2, sector count = 2
    const p2First = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/survey`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.21' },
        body: JSON.stringify({ sectorId: '0/0', featureId: feat1 }),
      }),
      env,
      opts,
    );
    expect(p2First.status).toBe(201);
    const cookie2 = extractCookiePair(p2First);
    expect(cookie2).not.toBe(cookie1);

    // Check GET /day/:date/atlas live document
    const atlasRes = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/atlas`),
      env,
      opts,
    );
    expect(atlasRes.status).toBe(200);
    expect(atlasRes.headers.get('Set-Cookie')).toBeNull();
    expect(atlasRes.headers.get('Cache-Control')).not.toContain('immutable');
    const rawText = await atlasRes.text();
    // No player identity tokens or hashes ever leak into the public atlas document
    expect(rawText).not.toContain('p_');
    expect(rawText).not.toContain('arcward_id');

    const doc = JSON.parse(rawText) as DayAtlasDocument;
    expect(doc.frozen).toBe(false);
    expect(doc.frozenAt).toBeNull();
    expect(doc.surveyors).toBe(2);
    expect(doc.sectorsFound).toBe(1);
    expect(doc.featuresFound).toBe(2);
    expect(doc.sectors).toEqual([
      { sectorId: '0/0', sectorWord: sector0Word, surveyors: 2, featuresFound: 2 },
    ]);
    expect(doc.features).toEqual([
      { featureKey: `0/0/${feat1}`, sectorId: '0/0', featureId: feat1, surveyors: 2 },
      { featureKey: `0/0/${feat2}`, sectorId: '0/0', featureId: feat2, surveyors: 1 },
    ]);
  });

  it('freezes cleanly at midnight UTC, refuses writes to frozen days (409), and serves immutable cache headers forever', async () => {
    const { db, sqlite, close } = makeSqliteD1();
    closers.push(close);
    const env = makeEnv(db);
    let clockMs = BEFORE_MIDNIGHT_MS;
    const opts = makeHandlerOpts(() => clockMs);
    const [feat1] = validFeatureIdsFor(TEST_DATE, 0, 0);
    expect(feat1).toBeDefined();

    // 1. Before midnight UTC (23:59:59 UTC): survey + postcard succeed
    const sRes = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/survey`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.30' },
        body: JSON.stringify({ sectorId: '0/0', featureId: feat1 }),
      }),
      env,
      opts,
    );
    expect(sRes.status).toBe(201);
    const cookie = extractCookiePair(sRes);

    const pRes = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/postcard?sector=0/0`, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          Cookie: cookie,
          'CF-Connecting-IP': '198.51.100.30',
        },
        body: makePng(320, 180, 42),
      }),
      env,
      opts,
    );
    expect(pRes.status).toBe(201);

    // Live cache-control right before midnight is clamped so it never crosses 00:00 UTC
    const liveAtlas = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/atlas`),
      env,
      opts,
    );
    expect(liveAtlas.status).toBe(200);
    expect(liveAtlas.headers.get('Cache-Control')).toContain('max-age=1');
    expect(liveAtlas.headers.get('Cache-Control')).not.toContain('immutable');

    // 2. Cross midnight UTC (2026-12-12T00:00:01Z)
    clockMs = AFTER_MIDNIGHT_MS;

    // Writes to the now-frozen day are refused with 409 day_frozen
    const frozenSurvey = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/survey`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookie,
          'CF-Connecting-IP': '198.51.100.30',
        },
        body: JSON.stringify({ sectorId: '0/0', featureId: feat1 }),
      }),
      env,
      opts,
    );
    expect(frozenSurvey.status).toBe(409);
    expect(await frozenSurvey.json()).toMatchObject({ ok: false, code: 'day_frozen' });

    const frozenPostcard = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/postcard`, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          Cookie: cookie,
          'CF-Connecting-IP': '198.51.100.30',
        },
        body: makePng(320, 180, 99),
      }),
      env,
      opts,
    );
    expect(frozenPostcard.status).toBe(409);
    expect(await frozenPostcard.json()).toMatchObject({ ok: false, code: 'day_frozen' });

    // GET /day/2026-12-11/atlas freezes, persists snapshot, and serves immutable cache forever
    const frozenGet = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/atlas`),
      env,
      opts,
    );
    expect(frozenGet.status).toBe(200);
    expect(frozenGet.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    const etag = frozenGet.headers.get('ETag');
    expect(etag).toBe(`"day-atlas-${TEST_DATE}-v1"`);
    const frozenDoc = (await frozenGet.json()) as DayAtlasDocument;
    expect(frozenDoc.frozen).toBe(true);
    expect(frozenDoc.frozenAt).toBe(AFTER_MIDNIGHT_MS);
    expect(frozenDoc.surveyors).toBe(1);
    expect(frozenDoc.postcards).toHaveLength(1);

    // Persisted in day_atlas_frozen
    const frozenRows = sqlite
      .prepare('SELECT day_date, frozen_at FROM day_atlas_frozen WHERE day_date = ?')
      .all(TEST_DATE) as Array<{ day_date: string; frozen_at: number }>;
    expect(frozenRows).toEqual([{ day_date: TEST_DATE, frozen_at: AFTER_MIDNIGHT_MS }]);

    // If-None-Match returns 304 Not Modified with immutable cache header
    const notMod = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/atlas`, {
        headers: { 'If-None-Match': etag ?? '' },
      }),
      env,
      opts,
    );
    expect(notMod.status).toBe(304);
    expect(notMod.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');

    // Explicit freeze helper is idempotent and never overwrites an existing frozen snapshot
    const refreeze = await freezeDayAtlas(db, TEST_DATE, AFTER_MIDNIGHT_MS + 60_000);
    expect(refreeze.alreadyFrozen).toBe(true);
    expect(refreeze.document.frozenAt).toBe(AFTER_MIDNIGHT_MS);

    // Batch helper freezes any un-materialized past day in [epoch, yesterday]
    const batch = await freezePendingPastDays(db, Date.UTC(2026, 11, 13, 0, 5, 0));
    expect(batch.frozenDates).toEqual(['2026-12-12']);
  });

  it('refuses future dates without revealing tomorrow ring, and serves pre-epoch past dates with zero D1 writes', async () => {
    const { db, sqlite, close } = makeSqliteD1();
    closers.push(close);
    const env = makeEnv(db);
    const opts = makeHandlerOpts(() => BEFORE_MIDNIGHT_MS);
    const tomorrow = '2026-12-12';
    const tomorrowRing = ringOfTheDay(tomorrow);

    const futGet = await handleDayAtlas(
      new Request(`https://arcward.app/day/${tomorrow}/atlas`),
      env,
      opts,
    );
    expect(futGet.status).toBe(404);
    expect(futGet.headers.get('Cache-Control')).toBe('no-store');
    const futText = await futGet.text();
    expect(futText).not.toContain(tomorrowRing.ring);

    const futSurvey = await handleDayAtlas(
      new Request(`https://arcward.app/day/${tomorrow}/survey`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sectorId: '0/0', featureId: 1 }),
      }),
      env,
      opts,
    );
    expect(futSurvey.status).toBe(404);

    // Pre-epoch date (before 2026-12-11) returns empty immutable frozen atlas with 0 D1 writes
    const preEpoch = await handleDayAtlas(
      new Request('https://arcward.app/day/2026-12-10/atlas'),
      env,
      opts,
    );
    expect(preEpoch.status).toBe(200);
    expect(preEpoch.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    const preDoc = (await preEpoch.json()) as DayAtlasDocument;
    expect(preDoc.frozen).toBe(true);
    expect(preDoc.surveyors).toBe(0);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM day_atlas_frozen').get()).toEqual({ n: 0 });
  });

  it('validates offered postcards (MIME, magic bytes, size, dimensions, per-identity cap, R2 storage, and fail-closed prod secret)', async () => {
    // Unit-check validatePostcardImage across PNG, JPEG, WebP, SVG, mismatched magic, and oversize
    expect(validatePostcardImage('image/png', makePng(400, 225))).toMatchObject({
      ok: true,
      contentType: 'image/png',
      width: 400,
      height: 225,
    });
    expect(validatePostcardImage('image/jpeg', makeJpeg(640, 360))).toMatchObject({
      ok: true,
      contentType: 'image/jpeg',
      width: 640,
      height: 360,
    });
    expect(validatePostcardImage('image/webp', makeWebp(480, 270))).toMatchObject({
      ok: true,
      contentType: 'image/webp',
      width: 480,
      height: 270,
    });
    expect(
      validatePostcardImage('image/svg+xml', new TextEncoder().encode('<svg></svg>')),
    ).toMatchObject({
      ok: false,
      status: 415,
    });
    expect(validatePostcardImage('image/png', makeJpeg(320, 180))).toMatchObject({
      ok: false,
      status: 415,
    });
    expect(validatePostcardImage('image/png', makePng(4096, 4096))).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(
      validatePostcardImage('image/png', new Uint8Array(DAY_POSTCARD_MAX_BYTES + 1)),
    ).toMatchObject({
      ok: false,
      status: 413,
    });

    const { db, close } = makeSqliteD1();
    closers.push(close);
    const { bucket, objects } = makeMemoryR2();
    const env = makeEnv(db, { DAY_POSTCARDS_BUCKET: bucket });
    const opts = makeHandlerOpts(() => BEFORE_MIDNIGHT_MS);

    // Upload valid WebP -> stored in R2, served back bit-for-bit with nosniff + sandbox CSP + immutable
    const webp = makeWebp(480, 270, 7);
    const upload = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/postcard`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/webp', 'CF-Connecting-IP': '198.51.100.40' },
        body: webp,
      }),
      env,
      opts,
    );
    expect(upload.status).toBe(201);
    const cookie = extractCookiePair(upload);
    const meta = (await upload.json()) as {
      ok: boolean;
      storage: string;
      postcard: { id: string; url: string; width: number; height: number };
    };
    expect(meta.ok).toBe(true);
    expect(meta.storage).toBe('r2');
    expect(objects.size).toBe(1);

    const imgRes = await handleDayAtlas(
      new Request(`https://arcward.app${meta.postcard.url}`),
      env,
      opts,
    );
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('Content-Type')).toBe('image/webp');
    expect(imgRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(imgRes.headers.get('Content-Security-Policy')).toContain('sandbox');
    expect(imgRes.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(new Uint8Array(await imgRes.arrayBuffer())).toEqual(webp);

    // Duplicate upload of identical bytes is idempotent (200) and doesn't burn per-identity quota
    const dup = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/postcard`, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/webp',
          Cookie: cookie,
          'CF-Connecting-IP': '198.51.100.40',
        },
        body: webp,
      }),
      env,
      opts,
    );
    expect(dup.status).toBe(200);
    expect(await dup.json()).toMatchObject({ ok: true, duplicate: true });

    // Per-identity cap (4 unique postcards per day): 2nd, 3rd, 4th succeed; 5th refused (429)
    for (let k = 2; k <= DAY_POSTCARD_MAX_PER_IDENTITY; k++) {
      const r = await handleDayAtlas(
        new Request(`https://arcward.app/day/${TEST_DATE}/postcard`, {
          method: 'POST',
          headers: {
            'Content-Type': 'image/png',
            Cookie: cookie,
            'CF-Connecting-IP': '198.51.100.40',
          },
          body: makePng(320, 180, k + 10),
        }),
        env,
        opts,
      );
      expect(r.status).toBe(201);
    }
    const fifth = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/postcard`, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          Cookie: cookie,
          'CF-Connecting-IP': '198.51.100.40',
        },
        body: makePng(320, 180, 99),
      }),
      env,
      opts,
    );
    expect(fifth.status).toBe(429);
    expect(await fifth.json()).toMatchObject({ ok: false, code: 'postcard_limit' });

    // Production without IDENTITY_SECRET fails closed on writes (503) while reads still work (200)
    const prodNoSecretEnv = makeEnv(db, { ENV: 'prod', IDENTITY_SECRET: undefined });
    const prodWrite = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/survey`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sectorId: '0/0' }),
      }),
      prodNoSecretEnv,
      opts,
    );
    expect(prodWrite.status).toBe(503);
    expect(await prodWrite.json()).toMatchObject({ ok: false, code: 'identity_unconfigured' });

    const prodRead = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/atlas`),
      prodNoSecretEnv,
      opts,
    );
    expect(prodRead.status).toBe(200);

    // Cross-day postcard isolation: postcard uploaded on TEST_DATE returns 404 on another date
    const crossDay = await handleDayAtlas(
      new Request(`https://arcward.app/day/2026-12-10/postcard/${meta.postcard.id}`),
      env,
      opts,
    );
    expect(crossDay.status).toBe(404);

    // Unknown ?sector= on postcard upload is rejected with 400
    const badCardSector = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/postcard?sector=999999/0`, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          Cookie: cookie,
          'CF-Connecting-IP': '198.51.100.41',
        },
        body: makePng(320, 180, 123),
      }),
      env,
      opts,
    );
    expect(badCardSector.status).toBe(400);
    expect(await badCardSector.json()).toMatchObject({ ok: false, code: 'unknown_sector' });

    // HTTP method enforcement (405) & HEAD support
    expect(
      (await handleDayAtlas(new Request(`https://arcward.app/day/${TEST_DATE}/survey`), env, opts))
        .status,
    ).toBe(405);
    expect(
      (
        await handleDayAtlas(
          new Request(`https://arcward.app/day/${TEST_DATE}/atlas`, { method: 'POST' }),
          env,
          opts,
        )
      ).status,
    ).toBe(405);
    const headAtlas = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/atlas`, { method: 'HEAD' }),
      env,
      opts,
    );
    expect(headAtlas.status).toBe(200);
    expect((await headAtlas.arrayBuffer()).byteLength).toBe(0);
    const headCard = await handleDayAtlas(
      new Request(`https://arcward.app${meta.postcard.url}`, { method: 'HEAD' }),
      env,
      opts,
    );
    expect(headCard.status).toBe(200);
    expect(headCard.headers.get('Content-Type')).toBe('image/webp');
    expect((await headCard.arrayBuffer()).byteLength).toBe(0);

    // Additional bitstream validators: WebP VP8 lossy, WebP VP8L lossless, and JPEG with APP1 before SOF0
    const vp8Buf = new ArrayBuffer(30);
    const vp8 = new Uint8Array(vp8Buf);
    vp8.set([0x52, 0x49, 0x46, 0x46, 22, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0);
    vp8.set([0x56, 0x50, 0x38, 0x20, 10, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a], 12);
    vp8[26] = 640 & 0xff;
    vp8[27] = (640 >> 8) & 0x3f;
    vp8[28] = 360 & 0xff;
    vp8[29] = (360 >> 8) & 0x3f;
    expect(validatePostcardImage('image/webp', vp8)).toMatchObject({
      ok: true,
      width: 640,
      height: 360,
    });

    const vp8lBuf = new ArrayBuffer(25);
    const vp8l = new Uint8Array(vp8lBuf);
    vp8l.set([0x52, 0x49, 0x46, 0x46, 17, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0);
    vp8l.set([0x56, 0x50, 0x38, 0x4c, 5, 0, 0, 0, 0x2f], 12);
    const packed = ((320 - 1) & 0x3fff) | (((180 - 1) & 0x3fff) << 14);
    vp8l[21] = packed & 0xff;
    vp8l[22] = (packed >>> 8) & 0xff;
    vp8l[23] = (packed >>> 16) & 0xff;
    vp8l[24] = (packed >>> 24) & 0xff;
    expect(validatePostcardImage('image/webp', vp8l)).toMatchObject({
      ok: true,
      width: 320,
      height: 180,
    });

    const jpegApp1Buf = new ArrayBuffer(28);
    const jpegApp1 = new Uint8Array(jpegApp1Buf);
    const jpegApp1View = new DataView(jpegApp1Buf);
    jpegApp1.set([0xff, 0xd8, 0xff, 0xe1], 0); // SOI + APP1
    jpegApp1View.setUint16(4, 8, false); // APP1 length (6 payload bytes)
    jpegApp1.set([0xff, 0xc2], 12); // SOF2 progressive
    jpegApp1View.setUint16(14, 11, false);
    jpegApp1[16] = 8;
    jpegApp1View.setUint16(17, 540, false); // height
    jpegApp1View.setUint16(19, 960, false); // width
    jpegApp1[26] = 0xff;
    jpegApp1[27] = 0xd9;
    expect(validatePostcardImage('image/jpeg', jpegApp1)).toMatchObject({
      ok: true,
      width: 960,
      height: 540,
    });
  });

  it('scales cleanly to 1,000 players (10,000 surveys + 64 postcards) with a compact frozen atlas document', async () => {
    const { db, sqlite, close } = makeSqliteD1();
    closers.push(close);

    // Seed 1,000 distinct players × 10 surveys each across 80 sectors / 240 distinct features + 64 postcards
    const insertSurvey = sqlite.prepare(
      `INSERT INTO day_atlas_surveys (day_date, identity_hash, sector_id, feature_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const insertCard = sqlite.prepare(
      `INSERT INTO day_atlas_postcards
         (day_date, postcard_id, identity_hash, content_type, byte_length, width, height, sector_id, r2_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    );
    sqlite.exec('BEGIN');
    for (let p = 0; p < 1_000; p++) {
      const idHash = `id_${String(p).padStart(6, '0')}`;
      for (let k = 0; k < 10; k++) {
        const sIdx = (p * 7 + k) % 80;
        const fId = ((p + k) % 3) + 1;
        insertSurvey.run(TEST_DATE, idHash, `${sIdx}/0`, fId, BEFORE_MIDNIGHT_MS - 1_000 + k);
      }
    }
    for (let c = 0; c < 64; c++) {
      const cardId = c.toString(16).padStart(64, '0');
      insertCard.run(
        TEST_DATE,
        cardId,
        `id_${String(c).padStart(6, '0')}`,
        'image/webp',
        42_000,
        480,
        270,
        `${c % 80}/0`,
        BEFORE_MIDNIGHT_MS - 64_000 + c * 1000,
      );
    }
    sqlite.exec('COMMIT');

    const frozen = await freezeDayAtlas(db, TEST_DATE, AFTER_MIDNIGHT_MS);
    expect(frozen.alreadyFrozen).toBe(false);
    expect(frozen.document.surveyors).toBe(1_000);
    expect(frozen.document.sectorsFound).toBe(80);
    expect(frozen.document.featuresFound).toBe(240);
    expect(frozen.document.sectors).toHaveLength(80);
    expect(frozen.document.features).toHaveLength(240);
    expect(frozen.document.postcards).toHaveLength(64);
    const bytes = new TextEncoder().encode(JSON.stringify(frozen.document)).byteLength;
    expect(bytes).toBeLessThan(48 * 1024);
  });

  it('enforces postcard cap atomically under concurrency without leaving orphan R2/D1 blobs (#5277)', async () => {
    const { db, sqlite, close } = makeSqliteD1();
    closers.push(close);
    const { bucket, objects } = makeMemoryR2();

    const yieldTick = () => new Promise<void>((r) => setTimeout(r, 0));
    const wrapStmt = (stmt: D1PreparedStatement): D1PreparedStatement =>
      ({
        bind(...args: unknown[]) {
          return wrapStmt(stmt.bind(...args));
        },
        async first<T>() {
          await yieldTick();
          return stmt.first<T>();
        },
        async all<T>() {
          await yieldTick();
          return stmt.all<T>();
        },
        async run() {
          await yieldTick();
          return stmt.run();
        },
      }) as unknown as D1PreparedStatement;
    const asyncDb = { prepare: (sql: string) => wrapStmt(db.prepare(sql)) } as D1Database;

    for (let k = 1; k <= 2; k++) {
      const seed = await offerDayPostcard(
        asyncDb,
        bucket,
        TEST_DATE,
        'hash-concurrent',
        'image/png',
        makePng(320, 180, k),
        null,
        BEFORE_MIDNIGHT_MS + k,
      );
      expect(seed.ok).toBe(true);
    }
    expect(objects.size).toBe(2);

    const race = await Promise.all(
      [3, 4, 5, 6].map((k) =>
        offerDayPostcard(
          asyncDb,
          bucket,
          TEST_DATE,
          'hash-concurrent',
          'image/png',
          makePng(320, 180, k + 20),
          null,
          BEFORE_MIDNIGHT_MS + k + 10,
        ),
      ),
    );
    const allowed = race.filter((r) => r.ok);
    const rejected = race.filter((r) => !r.ok);
    expect(allowed).toHaveLength(DAY_POSTCARD_MAX_PER_IDENTITY - 2);
    expect(rejected).toHaveLength(2);
    for (const r of rejected) {
      expect(r).toMatchObject({ ok: false, status: 429, code: 'postcard_limit' });
    }

    const cardCount = sqlite
      .prepare('SELECT COUNT(*) AS n FROM day_atlas_postcards WHERE day_date = ?')
      .get(TEST_DATE) as { n: number };
    const blobCount = sqlite
      .prepare('SELECT COUNT(*) AS n FROM day_atlas_postcard_blobs')
      .get() as { n: number };
    expect(cardCount.n).toBe(DAY_POSTCARD_MAX_PER_IDENTITY);
    expect(blobCount.n).toBe(DAY_POSTCARD_MAX_PER_IDENTITY);
    expect(objects.size).toBe(DAY_POSTCARD_MAX_PER_IDENTITY);
  });

  it('rolls back postcard metadata row if R2 put fails (#5277)', async () => {
    const { db, sqlite, close } = makeSqliteD1();
    closers.push(close);
    const failingBucket: R2Bucket = {
      async put() {
        throw new Error('simulated r2 failure');
      },
      async get() {
        return null;
      },
    };
    await expect(
      offerDayPostcard(
        db,
        failingBucket,
        TEST_DATE,
        'hash-rollback',
        'image/png',
        makePng(320, 180, 91),
        null,
        BEFORE_MIDNIGHT_MS,
      ),
    ).rejects.toThrow('simulated r2 failure');

    const cardCount = sqlite
      .prepare('SELECT COUNT(*) AS n FROM day_atlas_postcards WHERE day_date = ?')
      .get(TEST_DATE) as { n: number };
    expect(cardCount.n).toBe(0);
  });

  it('rejects rate-limited POST /day/:date/postcard before buffering the request body (#5277)', async () => {
    const { db, close } = makeSqliteD1();
    closers.push(close);
    const env = makeEnv(db);
    const ipLimiter = new HourlyQuotaLimiter(1, 1);
    ipLimiter.allow('ip:198.51.100.77', 'human', BEFORE_MIDNIGHT_MS);
    const opts: DayAtlasHandlerOptions = {
      ...makeHandlerOpts(() => BEFORE_MIDNIGHT_MS),
      postcardIpLimiter: ipLimiter,
    };

    let pulls = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          controller.enqueue(makePng(320, 180, 77));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const res = await handleDayAtlas(
      new Request(`https://arcward.app/day/${TEST_DATE}/postcard`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/png', 'CF-Connecting-IP': '198.51.100.77' },
        body,
        duplex: 'half',
      } as RequestInit),
      env,
      opts,
    );
    expect(res.status).toBe(429);
    expect(pulls).toBe(0);
  });

  it('agrees between @arcward/ringspec isValidSectorIndex and @arcward/worldgen sectorBoundsFor across classes (#5924)', () => {
    for (const key of Object.keys(presets) as Array<keyof typeof presets>) {
      const { spec } = ringSpecFromName(`parity-${key}`, presets[key]);
      const counts = sectorCounts(spec);
      const size = sectorSizeM(spec);
      const narrow = { ...spec, widthM: size * 0.5 };
      for (const s of [spec, narrow]) {
        const c = sectorCounts(s);
        for (const [i, j] of [
          [0, 0],
          [0, c.maxAbsJ],
          [0, -c.maxAbsJ],
          [c.along - 1, c.maxAbsJ],
          [c.along, 0],
          [-1, 0],
          [0, c.maxAbsJ + 1],
          [0, -c.maxAbsJ - 1],
        ] as const) {
          let worldgenOk = true;
          try {
            sectorBoundsFor(s, i, j);
          } catch {
            worldgenOk = false;
          }
          expect(isValidSectorIndex(s, i, j)).toBe(worldgenOk);
        }
      }
      expect(counts.along).toBeGreaterThan(0);
    }
  });
});

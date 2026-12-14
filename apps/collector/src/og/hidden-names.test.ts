// Regression tests for #5929: moderator-hidden ring names (`moderation_hidden_names`)
// must be masked across link previews (`og/`, `/r/`, `/w/`, `/day/`, `/_/og/card.png`)
// and the Ring of the Day gallery (`/day/:date/atlas`).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ringOfTheDay } from '@arcward/address';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveDailyRingMeta } from '../day-atlas/ring.ts';
import { handleDayAtlas } from '../day-atlas/route.ts';
import type { DayAtlasDocument } from '../day-atlas/store.ts';
import type { Env } from '../env.ts';
import { maskHiddenOgMeta } from '../lib/hidden-names.ts';
import { route } from '../router.ts';
import { applyModerationAction } from '../routes/admin-reports.ts';
import { createReportsD1, type ReportsTestD1 } from '../routes/player-reports.test-d1.ts';
import { buildDayOgMeta, buildOgMeta } from './moderate.ts';
import { handleOgCard } from './route.ts';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');
const dayAtlasSql = readFileSync(join(migrationsDir, '2026-12-11-day_atlas.sql'), 'utf8');

function makeRouterEnv(db: D1Database | null): Env {
  const indexHtml =
    '<!doctype html><html><head><title>Arcward</title></head><body><main></main></body></html>';
  return {
    ENV: 'prod',
    ISOLATION_MODE: 'enforce',
    WORLD_DB: db as unknown as D1Database,
    ASSETS: {
      fetch: async (input: Request | string) => {
        const req = typeof input === 'string' ? new Request(input) : input;
        const pathname = new URL(req.url).pathname;
        if (pathname === '/') {
          return new Response(indexHtml, {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        return new Response('not found', {
          status: 404,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      },
    },
  } as unknown as Env;
}

describe('moderation_hidden_names in og/ previews & day-atlas gallery (#5929)', () => {
  const openDbs: ReportsTestD1[] = [];

  afterEach(() => {
    while (openDbs.length > 0) openDbs.pop()?.close();
  });

  function setupDb(): ReportsTestD1 {
    const d1 = createReportsD1();
    d1.exec(dayAtlasSql);
    openDbs.push(d1);
    return d1;
  }

  it('masks verifiedName, title prefix, /r/ canonicalUrl, and ?v= query in maskHiddenOgMeta', () => {
    const base = buildOgMeta(new URL('https://arcward.app/r/amber-hollow'));
    expect(base.verifiedName).toBe('amber-hollow');
    expect(base.title).toContain('amber-hollow — ');
    expect(base.fallbackImageUrl).toContain('v=amber-hollow');

    const masked = maskHiddenOgMeta(base);
    expect(masked.verifiedName).toBeNull();
    expect(masked.title).not.toContain('amber-hollow');
    expect(masked.canonicalUrl).toBe('https://arcward.app/');
    expect(masked.fallbackImageUrl).not.toContain('amber-hollow');

    const dayBase = buildDayOgMeta(
      new URL('https://arcward.app/day/2026-12-11'),
      Date.UTC(2026, 11, 11, 12, 0, 0),
    );
    const dayMasked = maskHiddenOgMeta(dayBase.meta);
    expect(dayMasked.verifiedName).toBeNull();
    expect(dayMasked.title).toContain('Ring of 2026-12-11');
    expect(dayMasked.title).not.toContain(dayBase.meta.verifiedName ?? 'NOPE');
    expect(dayMasked.canonicalUrl).toBe('https://arcward.app/day/2026-12-11');
    expect(dayMasked.fallbackImageUrl).not.toContain('v=');
  });

  it('hides moderator-removed ring names on /r/, /w/, /day/, and /_/og/card.png routes', async () => {
    const d1 = setupDb();
    const env = makeRouterEnv(d1.db);

    const dayDate = '2026-12-11';
    const dayRing = ringOfTheDay(dayDate).address.ring;

    await applyModerationAction(
      d1.db,
      'remove',
      { kind: 'name', ringKey: 'amber-hollow', targetId: 'amber-hollow' },
      'mod-paul',
      1_000,
    );
    await applyModerationAction(
      d1.db,
      'remove',
      { kind: 'name', ringKey: dayRing, targetId: dayRing },
      'mod-paul',
      1_001,
    );

    // 1. /r/<hidden> and /w/<hidden> omit the hidden name and disable edge caching.
    for (const path of ['/r/amber-hollow', '/w/amber-hollow']) {
      const res = await route(new Request(`https://arcward.app${path}`), env);
      const html = await res.text();
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(html).not.toContain('amber-hollow');
      expect(html).toContain('og:title');
    }

    // 2. Unhidden ring keeps its verified link preview normally.
    const visibleRes = await route(new Request('https://arcward.app/r/bishop-vista'), env);
    const visibleHtml = await visibleRes.text();
    expect(visibleHtml).toContain('bishop-vista');

    // 3. /day/<date> OG HTML strips the hidden ring-of-the-day name from preview tags.
    const dayHtmlRes = await route(new Request(`https://arcward.app/day/${dayDate}`), env);
    const dayHtml = await dayHtmlRes.text();
    expect(dayHtmlRes.status).toBe(200);
    expect(dayHtmlRes.headers.get('Cache-Control')).toBe('no-store');
    expect(dayHtml).toContain(`Ring of ${dayDate}`);
    expect(dayHtml).not.toContain(`og:title" content="${dayRing}`);
    expect(dayHtml).not.toContain(`<title>${dayRing}`);
    expect(dayHtml).not.toContain(`v=${dayRing}`);

    // 4. /_/og/card.png?v=<hidden> renders the unlabelled card (identical to no ?v=) with no-store.
    const hiddenCardRes = await handleOgCard(
      new Request('https://arcward.app/_/og/card.png?c=small&t=0.5&v=amber-hollow'),
      env,
    );
    const plainCardRes = await handleOgCard(
      new Request('https://arcward.app/_/og/card.png?c=small&t=0.5'),
      env,
    );
    const shownCardRes = await handleOgCard(
      new Request('https://arcward.app/_/og/card.png?c=small&t=0.5&v=bishop-vista'),
      env,
    );
    expect(hiddenCardRes.headers.get('Cache-Control')).toBe('no-store');
    const hiddenBytes = new Uint8Array(await hiddenCardRes.arrayBuffer());
    const plainBytes = new Uint8Array(await plainCardRes.arrayBuffer());
    const shownBytes = new Uint8Array(await shownCardRes.arrayBuffer());
    expect(hiddenBytes).toEqual(plainBytes);
    expect(shownBytes).not.toEqual(plainBytes);
  });

  it('masks hidden ring names in both live and frozen Ring of the Day gallery documents (/day/:date/atlas)', async () => {
    const d1 = setupDb();
    const env = makeRouterEnv(d1.db);
    const testDate = '2026-12-11';
    const meta = resolveDailyRingMeta(testDate);
    const liveNow = Date.UTC(2026, 11, 11, 12, 0, 0);
    const frozenNow = Date.UTC(2026, 11, 12, 12, 0, 0);

    // Before moderation: unhidden ring name is served cleanly.
    const liveBefore = await handleDayAtlas(
      new Request(`https://arcward.app/day/${testDate}/atlas`),
      env,
      { now: () => liveNow },
    );
    expect(liveBefore.status).toBe(200);
    const liveDocBefore = (await liveBefore.json()) as DayAtlasDocument;
    expect(liveDocBefore.ring.name).toBe(meta.name);

    // Hide the day ring name via moderation_hidden_names.
    await applyModerationAction(
      d1.db,
      'remove',
      { kind: 'name', ringKey: meta.name, targetId: meta.name },
      'mod-paul',
      liveNow + 1_000,
    );

    // Live gallery request masks name + address and disables public caching.
    const liveAfter = await handleDayAtlas(
      new Request(`https://arcward.app/day/${testDate}/atlas`),
      env,
      { now: () => liveNow + 2_000 },
    );
    expect(liveAfter.status).toBe(200);
    expect(liveAfter.headers.get('Cache-Control')).toBe('no-store');
    const liveDocAfter = (await liveAfter.json()) as DayAtlasDocument;
    expect(liveDocAfter.ring.name).toBe(`Ring of ${testDate}`);
    expect(liveDocAfter.ring.address).toBe(`/day/${testDate}`);

    // Frozen past gallery snapshot also masks the hidden ring name and suppresses immutable ETag.
    const frozenAfter = await handleDayAtlas(
      new Request(`https://arcward.app/day/${testDate}/atlas`),
      env,
      { now: () => frozenNow },
    );
    expect(frozenAfter.status).toBe(200);
    expect(frozenAfter.headers.get('Cache-Control')).toBe('no-store');
    expect(frozenAfter.headers.get('ETag')).toBeNull();
    const frozenDocAfter = (await frozenAfter.json()) as DayAtlasDocument;
    expect(frozenDocAfter.frozen).toBe(true);
    expect(frozenDocAfter.ring.name).toBe(`Ring of ${testDate}`);
    expect(frozenDocAfter.ring.address).toBe(`/day/${testDate}`);
  });

  it('fails open when moderation_hidden_names table has not migrated yet', async () => {
    const bareD1 = createReportsD1();
    openDbs.push(bareD1);
    bareD1.exec('DROP TABLE moderation_hidden_names');
    const env = makeRouterEnv(bareD1.db);

    const res = await route(new Request('https://arcward.app/r/amber-hollow'), env);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('amber-hollow');
  });
});

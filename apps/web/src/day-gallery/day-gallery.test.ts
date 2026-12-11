// Unit tests for the Ring of the Day shared atlas view & past-day gallery (`web-day-gallery`, #4923).
// Written first per task steps:
//   - Found-so-far layer is strictly hidden when the server is unreachable.
//   - Nothing ever parses, retains, or displays a player name or author id.
//   - Unsafe / off-origin postcard image URLs are rejected.
//   - Sector heat intensity, arch projection, survey submission, and postcard offering stay bounded and pure.
import { encodeSector, ringOfTheDay } from '@arcward/address';
import { ringSpecFromName, sectorSizeM } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  fetchDayAtlas,
  offerDayPostcard,
  parseDayAtlasDocument,
  submitDaySurvey,
} from './client.ts';
import {
  computeFoundSectors,
  describeFoundSummary,
  isFoundLayerVisible,
  projectFoundSectorsOnArch,
} from './found-layer.ts';

const LIVE_DATE = '2026-12-14';
const FROZEN_DATE = '2026-12-11';
const VALID_CARD_ID = 'a'.repeat(64);
const VALID_CARD_ID_2 = 'b'.repeat(64);

function makeRawAtlasPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const daily = ringOfTheDay(LIVE_DATE);
  return {
    version: 1,
    date: LIVE_DATE,
    ring: {
      name: daily.ring,
      kind: daily.kind,
      ringKey: 'v1:tuned:test1234',
      address: `/r/${daily.ring}?class=tuned`,
    },
    frozen: false,
    frozenAt: null,
    surveyors: 24,
    sectorsFound: 2,
    featuresFound: 5,
    // Adversarial player-name / author fields that MUST be stripped everywhere
    playerName: 'SHOULD_NEVER_APPEAR_ROOT',
    authorId: 'p_leaked_root',
    sectors: [
      {
        sectorId: '0/0',
        sectorWord: encodeSector(0, 0),
        surveyors: 18,
        featuresFound: 3,
        playerName: 'SHOULD_NEVER_APPEAR_SECTOR',
        discoveredBy: 'Alice',
      },
      {
        sectorId: '4/0',
        sectorWord: encodeSector(4, 0),
        surveyors: 6,
        featuresFound: 2,
      },
    ],
    features: [
      {
        featureKey: '0/0/1',
        sectorId: '0/0',
        featureId: 1,
        surveyors: 14,
        author: 'Bob',
      },
    ],
    postcards: [
      {
        id: VALID_CARD_ID,
        url: `/day/${LIVE_DATE}/postcard/${VALID_CARD_ID}`,
        contentType: 'image/webp',
        byteLength: 28_400,
        width: 480,
        height: 270,
        sectorId: '0/0',
        offeredAt: 1_797_200_000_000,
        authorName: 'SHOULD_NEVER_APPEAR_CARD',
        username: 'Charlie',
        votes: 999,
      },
    ],
    ...overrides,
  };
}

describe('day-gallery client & privacy guards (#4923)', () => {
  it('hides the found-so-far layer whenever the server is unreachable or returns errors', async () => {
    const netErrFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const netRes = await fetchDayAtlas(LIVE_DATE, { fetchFn: netErrFetch });
    expect(netRes).toEqual({ ok: false, unreachable: true });
    expect(isFoundLayerVisible(null)).toBe(false);
    expect(describeFoundSummary(null)).toBe('');

    const srvErrFetch = vi.fn(
      async () => new Response(JSON.stringify({ ok: false }), { status: 503 }),
    ) as unknown as typeof fetch;
    const srvRes = await fetchDayAtlas(LIVE_DATE, { fetchFn: srvErrFetch });
    expect(srvRes).toEqual({ ok: false, unreachable: true });

    const corruptFetch = vi.fn(
      async () => new Response('{not-json', { status: 200 }),
    ) as unknown as typeof fetch;
    const corruptRes = await fetchDayAtlas(LIVE_DATE, { fetchFn: corruptFetch });
    expect(corruptRes).toEqual({ ok: false, unreachable: true });

    // Even a reachable atlas with 0 surveyed sectors hides the found-so-far map layer
    const emptyDoc = parseDayAtlasDocument(
      makeRawAtlasPayload({
        surveyors: 0,
        sectorsFound: 0,
        featuresFound: 0,
        sectors: [],
        features: [],
      }),
    );
    expect(emptyDoc).not.toBeNull();
    expect(isFoundLayerVisible(emptyDoc)).toBe(false);
  });

  it('strips all player names/authors/votes and rejects unsafe or off-origin postcard URLs', () => {
    const raw = makeRawAtlasPayload({
      postcards: [
        {
          id: VALID_CARD_ID,
          url: `/day/${LIVE_DATE}/postcard/${VALID_CARD_ID}`,
          contentType: 'image/webp',
          byteLength: 20_000,
          width: 480,
          height: 270,
          sectorId: '0/0',
          offeredAt: 1_797_200_000_000,
          playerName: 'LeakedPlayer',
          authorId: 'p_1234',
        },
        // Off-origin URL must be dropped
        {
          id: VALID_CARD_ID_2,
          url: `https://evil.example/day/${LIVE_DATE}/postcard/${VALID_CARD_ID_2}`,
          contentType: 'image/png',
          byteLength: 10_000,
          width: 320,
          height: 180,
          sectorId: null,
          offeredAt: 1_797_200_001_000,
        },
        // javascript: URI must be dropped
        {
          id: 'c'.repeat(64),
          url: 'javascript:alert(1)',
          contentType: 'image/png',
          byteLength: 10_000,
          width: 320,
          height: 180,
          sectorId: null,
          offeredAt: 1_797_200_002_000,
        },
        // Cross-date URL mismatch must be dropped
        {
          id: 'd'.repeat(64),
          url: `/day/${FROZEN_DATE}/postcard/${'d'.repeat(64)}`,
          contentType: 'image/png',
          byteLength: 10_000,
          width: 320,
          height: 180,
          sectorId: null,
          offeredAt: 1_797_200_003_000,
        },
      ],
    });

    const parsed = parseDayAtlasDocument(raw);
    expect(parsed).not.toBeNull();
    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain('SHOULD_NEVER_APPEAR');
    expect(serialized).not.toContain('LeakedPlayer');
    expect(serialized).not.toContain('p_1234');
    expect(serialized).not.toContain('Alice');
    expect(serialized).not.toContain('Bob');
    expect(serialized).not.toContain('Charlie');
    expect(serialized).not.toContain('votes');
    // Only the single valid same-origin same-day postcard survives
    expect(parsed?.postcards).toHaveLength(1);
    expect(parsed?.postcards[0]?.id).toBe(VALID_CARD_ID);
    expect(isFoundLayerVisible(parsed)).toBe(true);
    expect(describeFoundSummary(parsed)).toBe('24 explorers · 2 sectors · 5 finds');
  });

  it('computes normalized sector heat and projects found sectors onto the overhead ring arch', () => {
    const daily = ringOfTheDay(LIVE_DATE);
    const { spec } = ringSpecFromName(daily.address.ring, daily.address.overrides);
    const parsed = parseDayAtlasDocument(makeRawAtlasPayload());
    expect(parsed).not.toBeNull();
    if (!parsed) return;

    const lit = computeFoundSectors(spec, parsed);
    expect(lit).toHaveLength(2);
    expect(lit[0]?.surveyors).toBe(18);
    expect(lit[0]?.intensity).toBe(1);
    expect(lit[1]?.surveyors).toBe(6);
    expect(lit[1]?.intensity).toBeGreaterThan(0.2);
    expect(lit[1]?.intensity).toBeLessThan(1);
    expect(lit[0]?.sNorm).toBeGreaterThanOrEqual(0);
    expect(lit[0]?.sNorm).toBeLessThan(1);

    // Place camera looking upward toward the opposite arch (+s, zenith pitch)
    const farSector = Math.floor(spec.circumferenceM / 2 / sectorSizeM(spec));
    const archDoc = parseDayAtlasDocument(
      makeRawAtlasPayload({
        sectors: [
          {
            sectorId: `${farSector}/0`,
            sectorWord: encodeSector(farSector, 0),
            surveyors: 12,
            featuresFound: 4,
          },
        ],
      }),
    );
    expect(archDoc).not.toBeNull();
    if (!archDoc) return;
    const archLit = computeFoundSectors(spec, archDoc);
    const projected = projectFoundSectorsOnArch(
      spec,
      archLit,
      {
        pos: { ts0: 0, s: 0, u: 0, h: 10 },
        yaw: 0,
        pitch: Math.PI / 2 - 0.05,
        fovRad: (80 * Math.PI) / 180,
      },
      1280,
      720,
    );
    expect(projected.length).toBeGreaterThanOrEqual(1);
    expect(projected[0]?.sectorId).toBe(`${farSector}/0`);
    expect(projected[0]?.x).toBeGreaterThan(0);
    expect(projected[0]?.x).toBeLessThan(1280);
    expect(projected[0]?.y).toBeGreaterThan(0);
    expect(projected[0]?.y).toBeLessThan(720);

    // Empty list projects nothing
    expect(
      projectFoundSectorsOnArch(
        spec,
        [],
        { pos: { ts0: 0, s: 0, u: 0, h: 10 }, yaw: 0, pitch: 0.6, fovRad: 1.2 },
        1280,
        720,
      ),
    ).toEqual([]);
  });

  it('sends strictly closed survey JSON and handles postcard offering outcomes cleanly', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push({ url, ...(init ? { init } : {}) });
      if (url.endsWith('/survey')) {
        return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 201 });
      }
      if (url.includes('/postcard')) {
        return new Response(
          JSON.stringify({
            ok: true,
            duplicate: false,
            postcard: {
              id: VALID_CARD_ID,
              url: `/day/${LIVE_DATE}/postcard/${VALID_CARD_ID}`,
              contentType: 'image/png',
              byteLength: 33,
              width: 320,
              height: 180,
              sectorId: '0/0',
              offeredAt: 1_797_200_000_000,
            },
          }),
          { status: 201 },
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const okSurvey = await submitDaySurvey(LIVE_DATE, '0/0', 2, { fetchFn: mockFetch });
    expect(okSurvey).toBe(true);
    expect(calls[0]?.url).toBe(`/day/${LIVE_DATE}/survey`);
    expect(calls[0]?.init?.credentials).toBe('same-origin');
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ sectorId: '0/0', featureId: 2 });

    const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
    const offered = await offerDayPostcard(LIVE_DATE, blob, {
      sectorId: '0/0',
      fetchFn: mockFetch,
    });
    expect(offered.ok).toBe(true);
    if (offered.ok) {
      expect(offered.duplicate).toBe(false);
      expect(offered.postcard.id).toBe(VALID_CARD_ID);
    }
    expect(calls[1]?.url).toBe(`/day/${LIVE_DATE}/postcard?sector=0%2F0`);

    // Frozen day 409 maps cleanly to 'day_frozen'
    const frozenFetch = vi.fn(
      async () => new Response(JSON.stringify({ ok: false, code: 'day_frozen' }), { status: 409 }),
    ) as unknown as typeof fetch;
    const frozenOffer = await offerDayPostcard(FROZEN_DATE, blob, { fetchFn: frozenFetch });
    expect(frozenOffer).toEqual({ ok: false, reason: 'day_frozen' });

    // Network failure maps cleanly to 'unreachable'
    const offlineFetch = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const offlineOffer = await offerDayPostcard(LIVE_DATE, blob, { fetchFn: offlineFetch });
    expect(offlineOffer).toEqual({ ok: false, reason: 'unreachable' });
  });
});

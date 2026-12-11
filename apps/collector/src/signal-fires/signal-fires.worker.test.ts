// Live Cloudflare Workers (`workerd`) + local D1 E2E test for `/r/:ring/fires` routes (#4927).
// Verifies two independent browser clients lighting, listing (with `Cache-Control: public, max-age=60`
// and zero player ids), feeding fires, rejecting extra fields, and preserving SPA HTML `/r/:ring`.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestWorker, type TestWorker } from '../test/worker.ts';

let w: TestWorker;
beforeAll(async () => {
  w = await startTestWorker();
});
afterAll(async () => {
  await w?.dispose();
});

describe('G2 Signal fires HTTP routes in live workerd + D1 (#4927)', () => {
  it('lets two browsers share fires on a ring without exposing player ids and preserves SPA /r/:ring', async () => {
    // 1. Refuse extra fields on POST /r/:ring/fires.
    const badRes = await w.fetch('/r/amber-hollow/fires', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        pos: { ts0: 20, s: 12, u: 4, h: 10 },
        message: 'unauthorized text',
      }),
    });
    expect(badRes.status).toBe(400);

    // 1b. Forged identity cookie is rejected fail-closed (401).
    const forgedRes = await w.fetch('/r/amber-hollow/fires', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: 'arcward_id=p_00000000000000000000000000000000.deadbeef',
      },
      body: JSON.stringify({ pos: { ts0: 20, s: 12, u: 4, h: 10 } }),
    });
    expect(forgedRes.status).toBe(401);

    // 2. Client 1 lights a fire at ts0=20, s=12, u=4, h=10 -> mints signed HttpOnly cookie.
    const lightRes = await w.fetch('/r/amber-hollow/fires', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pos: { ts0: 20, s: 12, u: 4, h: 10 } }),
    });
    expect(lightRes.status).toBe(201);
    expect(lightRes.headers.get('cache-control')).toBe('no-store');
    expect(lightRes.headers.get('cross-origin-opener-policy')).toBeTruthy();
    const setCookie = lightRes.headers.get('set-cookie') ?? '';
    const cookie1 = setCookie.split(';')[0] ?? '';
    expect(cookie1).toMatch(/^arcward_id=p_[0-9a-f]{32}\.[0-9a-f]{64}$/);
    const playerId1 = cookie1.slice('arcward_id='.length).split('.')[0] ?? '';

    const lightBody = (await lightRes.json()) as {
      ok: boolean;
      fire: {
        id: string;
        pos: { ts0: number; s: number; u: number; h: number };
        burnsOutAtS: number;
      };
    };
    expect(lightBody.ok).toBe(true);
    expect(lightBody.fire.pos).toEqual({ ts0: 20, s: 12, u: 4, h: 10 });
    expect(JSON.stringify(lightBody)).not.toContain(playerId1);

    // 3. Client 2 fetches GET /r/amber-hollow/fires -> sees Client 1's fire, cacheable 60 s, zero player ids.
    const listRes = await w.fetch('/r/amber-hollow/fires');
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get('cache-control')).toBe('public, max-age=60');
    const listText = await listRes.text();
    expect(listText).not.toContain(playerId1);
    const listJson = JSON.parse(listText) as {
      ok: boolean;
      fires: Array<{ id: string; burnsOutAtS: number; pos: { ts0: number } }>;
    };
    expect(listJson.ok).toBe(true);
    expect(listJson.fires.some((f) => f.id === lightBody.fire.id)).toBe(true);

    // 4. Client 2 feeds Client 1's fire (explicit `{}` JSON body, matching shared client).
    const feedRes = await w.fetch(`/r/amber-hollow/fires/${lightBody.fire.id}/feed`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    expect(feedRes.status).toBe(200);
    expect(feedRes.headers.get('set-cookie') ?? '').toMatch(/^arcward_id=p_[0-9a-f]{32}\./);
    const feedBody = (await feedRes.json()) as {
      ok: boolean;
      fire: { id: string; burnsOutAtS: number };
    };
    expect(feedBody.ok).toBe(true);
    expect(feedBody.fire.burnsOutAtS).toBeGreaterThan(lightBody.fire.burnsOutAtS);

    // 5. Canonical encoded ringKey (`gen:...:...`) resolves bounds & round-trips cleanly.
    const encodedKey = encodeURIComponent('gen:a1b2c3d4e5f60708:01020304');
    const canonicalLight = await w.fetch(`/r/${encodedKey}/fires`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie1,
      },
      body: JSON.stringify({ pos: { ts0: 25, s: 8, u: 0, h: 12 } }),
    });
    expect(canonicalLight.status).toBe(201);
    const canonicalList = await w.fetch(`/r/${encodedKey}/fires`);
    expect(canonicalList.status).toBe(200);
    const canonicalBody = (await canonicalList.json()) as {
      ok: boolean;
      ringKey: string;
      fires: unknown[];
    };
    expect(canonicalBody.ok).toBe(true);
    expect(canonicalBody.ringKey).toBe('gen:a1b2c3d4e5f60708:01020304');
    expect(canonicalBody.fires).toHaveLength(1);

    // 6. Regular SPA HTML route `/r/amber-hollow` remains HTML untouched.
    const spaRes = await w.fetch('/r/amber-hollow');
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get('content-type')).toContain('text/html');
  });
});

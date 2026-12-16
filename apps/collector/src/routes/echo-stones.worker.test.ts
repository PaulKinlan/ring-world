// Live Cloudflare Workers (`workerd`) + local D1 migration E2E test for M4 Echo-Stones routes
// (`apps/collector/src/routes/echo-stones.worker.test.ts`, Refs #193):
//   - `PUT  /_/w/:ringKey/echo-stones/audio` (D1 BLOB storage in local Wrangler without R2)
//   - `GET  /_/w/:ringKey/echo-stones/audio/:audioKey` (`nosniff`, `immutable`, exact binary round-trip)
//   - `POST /_/w/:ringKey/echo-stones` (`201`, `200` idempotent, `409` conflict, `403` protected_zone, `400`)
//   - `GET  /_/w/:ringKey/echo-stones/:rs/:ru?since=&viewerId=&hideAgents=1`
//   - `POST /_/w/:ringKey/echo-stones/:objectId/report` (per-viewer hide + >= 3 global hide)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cookieFrom, testSession } from '../identity/fixtures.ts';
import { startTestWorker, type TestWorker } from '../test/worker.ts';

let w: TestWorker;
beforeAll(async () => {
  w = await startTestWorker();
});
afterAll(async () => {
  await w?.dispose();
});

function makeOggClip(len = 64): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(4 + len));
  bytes[0] = 0x4f; // O
  bytes[1] = 0x67; // g
  bytes[2] = 0x67; // g
  bytes[3] = 0x53; // S
  for (let i = 4; i < bytes.length; i++) bytes[i] = (i * 13 + 7) & 0xff;
  return bytes;
}

describe('M4 Echo-Stones HTTP routes in live workerd + D1 (#193)', () => {
  it('supports Ogg audio upload/download, stone sync, idempotency, protected zone, hideAgents, and same-network report isolation', async () => {
    // 1. Upload valid OggS audio clip -> 201 (D1 fallback in local workerd)
    const clip = makeOggClip(80);
    const putAudio = await w.fetch('/_/w/amber-hollow/echo-stones/audio', {
      method: 'PUT',
      headers: {
        'Content-Type': 'audio/ogg; codecs=opus',
        'X-Arcward-Author-Id': 'e2e-human-1',
      },
      body: clip,
    });
    expect(putAudio.status).toBe(201);
    const audioMeta = (await putAudio.json()) as {
      ok: boolean;
      audioKey: string;
      byteLength: number;
      contentType: string;
      storage: string;
    };
    expect(audioMeta.ok).toBe(true);
    expect(audioMeta.byteLength).toBe(clip.byteLength);
    expect(audioMeta.contentType).toBe('audio/ogg');
    expect(audioMeta.storage).toBe('d1');
    expect(audioMeta.audioKey).toMatch(/^[0-9a-f]{64}$/);

    // 2. Fetch binary audio -> 200 with nosniff, immutable cache, and bit-exact bytes
    const getAudio = await w.fetch(`/_/w/amber-hollow/echo-stones/audio/${audioMeta.audioKey}`);
    expect(getAudio.status).toBe(200);
    expect(getAudio.headers.get('content-type')).toBe('audio/ogg');
    expect(getAudio.headers.get('x-content-type-options')).toBe('nosniff');
    expect(getAudio.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const fetchedBytes = new Uint8Array(await getAudio.arrayBuffer());
    expect(fetchedBytes).toEqual(clip);

    // 3. Protected 35 m spawn zone rejects near-origin Echo-Stone -> 403 protected_zone
    const stoneBody = {
      objectId: 'e2e-echo-1',
      authorId: 'e2e-human-1',
      authorKind: 'human',
      timbre: 'crystal',
      cadence: 'beacon',
      pos: { ts0: 14, s: 96, u: 128, h: 12 },
      normal: [0, 1, 0],
      audioKey: audioMeta.audioKey,
      transcript: 'Follow the canyon ridge toward the cascade.',
      createdSimS: 25.5,
    };
    const spawnRes = await w.fetch('/_/w/amber-hollow/echo-stones', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...stoneBody,
        objectId: 'e2e-echo-spawn',
        pos: { ts0: 0, s: 8, u: 0, h: 1 },
      }),
    });
    expect(spawnRes.status).toBe(403);
    expect(await spawnRes.json()).toMatchObject({ ok: false, code: 'protected_zone' });

    // 4. Missing audioKey rejected -> 400
    const badAudioRes = await w.fetch('/_/w/amber-hollow/echo-stones', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...stoneBody,
        objectId: 'e2e-echo-bad-audio',
        audioKey: '0'.repeat(64),
      }),
    });
    expect(badAudioRes.status).toBe(400);

    // 5. Place human Echo-Stone -> 201, replay -> 200, cross-author -> 409
    const createRes = await w.fetch('/_/w/amber-hollow/echo-stones', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stoneBody),
    });
    expect(createRes.status).toBe(201);
    expect(createRes.headers.get('cache-control')).toBe('no-store');
    expect(createRes.headers.get('cross-origin-opener-policy')).toBeTruthy();
    const created = (await createRes.json()) as {
      ok: boolean;
      duplicate: boolean;
      seq: number;
      stone: { rs: number; ru: number };
    };
    expect(created.ok).toBe(true);
    expect(created.duplicate).toBe(false);
    const { rs, ru } = created.stone;

    const replayRes = await w.fetch('/_/w/amber-hollow/echo-stones', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieFrom(createRes) },
      body: JSON.stringify(stoneBody),
    });
    expect(replayRes.status).toBe(200);
    expect(await replayRes.json()).toMatchObject({ ok: true, duplicate: true, seq: created.seq });

    const conflictRes = await w.fetch('/_/w/amber-hollow/echo-stones', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...stoneBody, authorId: 'e2e-human-2' }),
    });
    expect(conflictRes.status).toBe(409);

    // 6. Place an agent Echo-Stone in the same region -> 201
    const agentRes = await w.fetch('/_/w/amber-hollow/echo-stones', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await testSession(w)).agent },
      body: JSON.stringify({
        objectId: 'e2e-echo-agent-1',
        authorId: 'agent:claude:guide',
        authorKind: 'agent',
        timbre: 'reed',
        cadence: 'wonder',
        pos: { ts0: 14, s: 112, u: 128, h: 12 },
        normal: [0, 1, 0],
        transcript: 'Agent landmark chime near ridge.',
        createdSimS: 30,
      }),
    });
    expect(agentRes.status).toBe(201);

    // 7. Query region: 2 stones visible; hideAgents=1 returns only human stone
    const allRes = await w.fetch(`/_/w/amber-hollow/echo-stones/${rs}/${ru}?since=0`);
    expect(allRes.status).toBe(200);
    expect(allRes.headers.get('cache-control')).toBe('no-store');
    expect(((await allRes.json()) as { stones: unknown[] }).stones).toHaveLength(2);

    const humanOnlyRes = await w.fetch(
      `/_/w/amber-hollow/echo-stones/${rs}/${ru}?since=0&hideAgents=1`,
    );
    expect(humanOnlyRes.status).toBe(200);
    const humanOnly = (await humanOnlyRes.json()) as { stones: { objectId: string }[] };
    expect(humanOnly.stones.map((s) => s.objectId)).toEqual(['e2e-echo-1']);

    // 8. Moderation reports: 1st hides for reporter-1 only, three fresh cookies on one network still only hide locally
    const rep1 = await w.fetch('/_/w/amber-hollow/echo-stones/e2e-echo-1/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reporterId: 'e2e-rep-1', reason: 'noise' }),
    });
    expect(rep1.status).toBe(200);
    expect(await rep1.json()).toMatchObject({
      reported: true,
      hiddenForReporter: true,
      hiddenGlobally: false,
    });

    const rep1View = await w.fetch(`/_/w/amber-hollow/echo-stones/${rs}/${ru}?viewerId=e2e-rep-1`, {
      headers: { Cookie: cookieFrom(rep1) },
    });
    expect(
      ((await rep1View.json()) as { stones: { objectId: string }[] }).stones.map((s) => s.objectId),
    ).toEqual(['e2e-echo-agent-1']);

    const rep2 = await w.fetch('/_/w/amber-hollow/echo-stones/e2e-echo-1/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reporterId: 'e2e-rep-2', reason: 'spam' }),
    });
    expect(await rep2.json()).toMatchObject({ reported: true, hiddenGlobally: false });

    const rep3 = await w.fetch('/_/w/amber-hollow/echo-stones/e2e-echo-1/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reporterId: 'e2e-rep-3', reason: 'abuse' }),
    });
    expect(await rep3.json()).toMatchObject({
      reported: true,
      hiddenForReporter: true,
      hiddenGlobally: false,
    });

    const finalView = await w.fetch(`/_/w/amber-hollow/echo-stones/${rs}/${ru}?since=0`);
    expect(
      ((await finalView.json()) as { stones: { objectId: string }[] }).stones.map(
        (s) => s.objectId,
      ),
    ).toEqual(['e2e-echo-1', 'e2e-echo-agent-1']);
  });
});

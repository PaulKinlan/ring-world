// Live Cloudflare Workers (`workerd`) + Miniflare `ratelimits` DO verification (#4862, Threat Model S2).
// Proves the Workers Rate Limiting bindings configured in `apps/collector/wrangler.jsonc` are
// wired cleanly into Miniflare/workerd and enforce 429 limits below the isolate's in-memory ceiling.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cookieFrom } from '../identity/fixtures.ts';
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

const RL_PERIOD_MS = 60_000;
const WRITE_CONCURRENCY = 8;

/**
 * Miniflare's `RateLimiterObject` aligns 60 s buckets to wall-clock minutes
 * (`epoch = Math.floor(Date.now() / 60_000)`), resetting counters at every `:00.000` boundary.
 * Runs `fn(attempt)` and verifies the entire burst stayed inside one wall-clock minute; if a
 * `:00` rollover (or backward clock step) occurred mid-burst, retries once immediately with a
 * fresh attempt index inside the brand-new 60 s epoch (~59 s remaining).
 */
async function runWithinSingleMinuteEpoch<T>(
  fn: (attempt: number) => Promise<T>,
  nowMs: () => number = Date.now,
): Promise<T> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const startMs = nowMs();
    const startEpoch = Math.floor(startMs / RL_PERIOD_MS);
    const result = await fn(attempt);
    const endMs = nowMs();
    const endEpoch = Math.floor(endMs / RL_PERIOD_MS);
    if (endMs >= startMs && startEpoch === endEpoch) return result;
  }
  throw new Error('rate-limit burst straddled two consecutive 60s wall-clock epochs');
}

/** Runs `count` indexed async tasks with bounded concurrency, preserving index order. */
async function mapConcurrent<T>(
  count: number,
  concurrency: number,
  fn: (index: number) => Promise<T>,
): Promise<T[]> {
  const out = new Array<T>(count);
  let next = 0;
  const workerCount = Math.min(concurrency, count);
  const workers: Promise<void>[] = [];
  for (let k = 0; k < workerCount; k++) {
    workers.push(
      (async () => {
        while (next < count) {
          const idx = next++;
          out[idx] = await fn(idx);
        }
      })(),
    );
  }
  await Promise.all(workers);
  return out;
}

let testRunSeq = 0;

async function fetchSessionCookie(worker: TestWorker): Promise<string> {
  const res = await worker.fetch('/w/amber-hollow');
  const cookie = cookieFrom(res);
  await res.arrayBuffer();
  return cookie;
}

describe('Workers Rate Limiting bindings live in workerd + wrangler.jsonc (#4862)', () => {
  it('retries once with a fresh attempt index when a burst straddles a 60s wall-clock boundary (#5110)', async () => {
    const ticks = [59_900, 60_050, 60_060, 60_250];
    let idx = 0;
    const seenAttempts: number[] = [];
    const out = await runWithinSingleMinuteEpoch(
      async (attempt) => {
        seenAttempts.push(attempt);
        return attempt === 1 ? 'straddled' : 'clean';
      },
      () => ticks[idx++] ?? 60_250,
    );
    expect(seenAttempts).toEqual([1, 2]);
    expect(out).toBe('clean');

    // Backward wall-clock step also triggers a clean retry; two straddled epochs fail loudly.
    const backTicks = [60_500, 60_400, 60_410, 60_490];
    let bIdx = 0;
    expect(
      await runWithinSingleMinuteEpoch(
        async (attempt) => attempt,
        () => backTicks[bIdx++] ?? 60_490,
      ),
    ).toBe(2);

    const alwaysStraddle = [59_900, 60_100, 119_900, 120_100];
    let sIdx = 0;
    await expect(
      runWithinSingleMinuteEpoch(
        async (attempt) => attempt,
        () => alwaysStraddle[sIdx++] ?? 120_100,
      ),
    ).rejects.toThrow('straddled two consecutive 60s wall-clock epochs');
  });

  it('enforces RL_WORLD_WRITE_ID (30/60s) and RL_WORLD_WRITE_IP (60/60s) below isolate 256/1024 hourly caps', async () => {
    const run = ++testRunSeq;

    // 1. Same signed player session across distinct CF-Connecting-IPs hits RL_WORLD_WRITE_ID at request #31
    // (long before the in-memory 256/hr isolate bucket could deny).
    const idStatuses = await runWithinSingleMinuteEpoch(async (attempt) => {
      const cookie = await fetchSessionCookie(w);
      const ipOctet = ((run * 10 + attempt) % 240) + 1;
      const sendWrite = async (i: number): Promise<number> => {
        const res = await w.fetch('/_/w/amber-hollow/edits', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: cookie,
            'CF-Connecting-IP': `198.51.${ipOctet}.${i}`,
          },
          body: editPayload(
            `rl-live-id-author-r${run}-a${attempt}`,
            `rl-id-r${run}-a${attempt}-op-${i}`,
            10 + run * 1_000 + attempt * 100 + i,
          ),
        });
        await res.arrayBuffer();
        return res.status;
      };
      const first30 = await mapConcurrent(30, WRITE_CONCURRENCY, (idx) => sendWrite(idx + 1));
      const denied31 = await sendWrite(31);
      return [...first30, denied31];
    });
    expect(idStatuses.slice(0, 30).every((s) => s === 201)).toBe(true);
    expect(idStatuses[30]).toBe(429);

    // 2. Single CF-Connecting-IP rotating distinct authorIds hits RL_WORLD_WRITE_IP at request #61
    // (long before the in-memory 1024/hr IP bucket or 256/hr author bucket could deny).
    const ipStatuses = await runWithinSingleMinuteEpoch(async (attempt) => {
      const ip = `203.0.113.${((run * 10 + attempt) % 240) + 1}`;
      const sendWrite = async (i: number): Promise<number> => {
        const res = await w.fetch('/_/w/amber-hollow/edits', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': ip,
          },
          body: editPayload(
            `rl-live-rot-r${run}-a${attempt}-${i}`,
            `rl-ip-r${run}-a${attempt}-op-${i}`,
            10_000 + run * 1_000 + attempt * 100 + i,
          ),
        });
        await res.arrayBuffer();
        return res.status;
      };
      const first60 = await mapConcurrent(60, WRITE_CONCURRENCY, (idx) => sendWrite(idx + 1));
      const denied61 = await sendWrite(61);
      return [...first60, denied61];
    });
    expect(ipStatuses.slice(0, 60).every((s) => s === 201)).toBe(true);
    expect(ipStatuses[60]).toBe(429);

    // 3. Newly rate-limited POST /_/w/:ringKey/echo-stones/:objectId/report stops Sybil griefing in live workerd.
    const stoneId = `rl-report-target-r${run}`;
    const placeStone = await w.fetch('/_/w/amber-hollow/echo-stones', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': `198.51.250.${(run % 240) + 1}`,
      },
      body: JSON.stringify({
        objectId: stoneId,
        authorId: `rl-stone-owner-r${run}`,
        authorKind: 'human',
        timbre: 'crystal',
        cadence: 'welcome',
        pos: { ts0: 12 + run * 10, s: 64, u: 96, h: 16 },
        normal: [0, 1, 0],
        transcript: 'Shelter behind the arch.',
        createdSimS: 10 + run,
      }),
    });
    expect(placeStone.status).toBe(201);
    const repStatuses = await runWithinSingleMinuteEpoch(async (attempt) => {
      const cookie = await fetchSessionCookie(w);
      const ipOctet = ((run * 10 + attempt + 100) % 240) + 1;
      const sendReport = async (i: number): Promise<number> => {
        const rep = await w.fetch(`/_/w/amber-hollow/echo-stones/${stoneId}/report`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: cookie,
            'CF-Connecting-IP': `198.51.${ipOctet}.${100 + i}`,
          },
          body: JSON.stringify({ reporterId: `rl-sybil-rep-r${run}-a${attempt}`, reason: 'spam' }),
        });
        await rep.arrayBuffer();
        return rep.status;
      };
      const first24 = await mapConcurrent(24, WRITE_CONCURRENCY, (idx) => sendReport(idx + 1));
      const denied25 = await sendReport(25);
      return [...first24, denied25];
    });
    expect(repStatuses.slice(0, 24).every((s) => s === 200)).toBe(true);
    expect(repStatuses[24]).toBe(429);
  });
});

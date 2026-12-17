// Non-production shared-world write & cross-player read-back verification (#5904).
// Places a trail cairn (`POST /ops`) and terrain carve (`POST /edits`) on Player A
// outside the 35 m protected zone, reads both back on Player B, and cleans up the cairn.
import type { Page } from 'playwright';
import type { WritePhaseResult } from './types.ts';

async function pollUntil(
  deadlineMs: number,
  intervalMs: number,
  predicate: () => boolean | Promise<boolean>,
): Promise<boolean> {
  while (Date.now() < deadlineMs) {
    if (await predicate()) return true;
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(intervalMs, remaining)));
  }
  return Boolean(await predicate());
}

/** Places a trail cairn and terrain dig on Player A and polls Player B until both arrive. */
export async function runWriteRoundTrip(opts: {
  readonly pageA: Page;
  readonly pageB: Page;
  readonly ringKey: string;
  readonly specHeader: string;
  readonly rs: number;
  readonly ru: number;
  readonly pollTimeoutMs: number;
  readonly keepWrites: boolean;
}): Promise<WritePhaseResult> {
  const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const cairnEntityId = `smoke-cairn-${nonce}`;
  const cairnClientOpId = `smoke-cairn-op-${nonce}`;
  const digEntityId = `smoke-dig-${nonce}`;
  const digClientOpId = `smoke-dig-op-${nonce}`;

  const clampedRs = Math.max(-450, Math.min(450, opts.rs));
  const clampedRu = Math.max(-450, Math.min(450, opts.ru));
  const pos = { ts0: 0, s: clampedRs * 2048 + 128, u: clampedRu * 2048 + 128, h: 2 };
  const encodedRk = encodeURIComponent(opts.ringKey);

  let cairnRes: NonNullable<WritePhaseResult['cairn']> = {
    clientOpId: cairnClientOpId,
    entityId: cairnEntityId,
    visibleOnB: false,
    cleanedUp: false,
  };
  let digRes: NonNullable<WritePhaseResult['dig']> = {
    clientOpId: digClientOpId,
    entityId: digEntityId,
    visibleOnB: false,
  };

  const cairnPost = await opts.pageA.evaluate(
    async ({ rk, rs, ru, entityId, clientOpId, p }) => {
      const res = await fetch(`/_/w/${rk}/ops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rs,
          ru,
          kind: 'cairn',
          action: 'place',
          entityId,
          clientOpId,
          authorId: 'smoke-player-a',
          authorKind: 'human',
          simTimeS: 12.5,
          payload: {
            cairnKind: 'trail',
            pos: p,
            phrase: {
              direction: 'spinward',
              subject: 'water',
              distance: '200m',
              glyph: 'wave',
            },
          },
        }),
      });
      return { status: res.status, text: await res.text() };
    },
    {
      rk: encodedRk,
      rs: clampedRs,
      ru: clampedRu,
      entityId: cairnEntityId,
      clientOpId: cairnClientOpId,
      p: pos,
    },
  );

  if (cairnPost.status !== 200 && cairnPost.status !== 201) {
    cairnRes = {
      ...cairnRes,
      error: `POST /ops failed (${cairnPost.status}): ${cairnPost.text.slice(0, 200)}`,
    };
  } else {
    try {
      const parsed = JSON.parse(cairnPost.text) as { op?: { authorId?: string } };
      cairnRes = { ...cairnRes, authorIdA: parsed.op?.authorId };
    } catch {
      // Ignore optional metadata parse.
    }

    const seenOnB = await pollUntil(Date.now() + opts.pollTimeoutMs, 400, async () => {
      return await opts.pageB.evaluate(
        async ({ rk, rs, ru, expectedClientOpId, expectedEntityId }) => {
          const r = await fetch(`/_/w/${rk}/region/${rs}/${ru}?since=0&kind=cairn&limit=200`, {
            headers: { Accept: 'application/json' },
          });
          if (!r.ok) return false;
          const body = (await r.json()) as {
            ops?: Array<{ clientOpId?: string; entityId?: string; authorId?: string }>;
          };
          return Boolean(
            body.ops?.some(
              (op) =>
                op.clientOpId === expectedClientOpId &&
                op.entityId === expectedEntityId &&
                op.authorId !== 'explorer-local',
            ),
          );
        },
        {
          rk: encodedRk,
          rs: clampedRs,
          ru: clampedRu,
          expectedClientOpId: cairnClientOpId,
          expectedEntityId: cairnEntityId,
        },
      );
    });
    cairnRes = {
      ...cairnRes,
      visibleOnB: seenOnB,
      ...(seenOnB ? {} : { error: 'Player B did not observe placed cairn before poll timeout' }),
    };

    if (!opts.keepWrites) {
      const rmOk = await opts.pageA.evaluate(
        async ({ rk, rs, ru, entityId, clientOpId }) => {
          const r = await fetch(`/_/w/${rk}/ops`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              rs,
              ru,
              kind: 'cairn',
              action: 'remove',
              entityId,
              clientOpId: `${clientOpId}-rm`,
              authorId: 'smoke-player-a',
              authorKind: 'human',
              simTimeS: 13.5,
              payload: {},
            }),
          });
          return r.ok;
        },
        {
          rk: encodedRk,
          rs: clampedRs,
          ru: clampedRu,
          entityId: cairnEntityId,
          clientOpId: cairnClientOpId,
        },
      );
      cairnRes = { ...cairnRes, cleanedUp: Boolean(rmOk) };
    }
  }

  const digPost = await opts.pageA.evaluate(
    async ({ rk, entityId, clientOpId, p, specHeader }) => {
      const res = await fetch(`/_/w/${rk}/edits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-arcward-ring-spec': specHeader },
        body: JSON.stringify({
          kind: 'dig',
          action: 'carve',
          entityId,
          clientOpId,
          authorId: 'smoke-player-a',
          authorKind: 'human',
          simTimeS: 14.0,
          payload: { pos: p, radiusM: 1.5, strength: 0.8 },
        }),
      });
      return { status: res.status, text: await res.text() };
    },
    {
      rk: encodedRk,
      entityId: digEntityId,
      clientOpId: digClientOpId,
      p: pos,
      specHeader: opts.specHeader,
    },
  );

  if (digPost.status !== 200 && digPost.status !== 201) {
    digRes = {
      ...digRes,
      error: `POST /edits failed (${digPost.status}): ${digPost.text.slice(0, 200)}`,
    };
  } else {
    let chunk:
      | { readonly chunkX: number; readonly chunkY: number; readonly chunkZ: number }
      | undefined;
    try {
      const parsed = JSON.parse(digPost.text) as {
        op?: { authorId?: string; chunk?: { chunkX?: number; chunkY?: number; chunkZ?: number } };
      };
      digRes = { ...digRes, authorIdA: parsed.op?.authorId };
      const c = parsed.op?.chunk;
      if (
        c &&
        typeof c.chunkX === 'number' &&
        typeof c.chunkY === 'number' &&
        typeof c.chunkZ === 'number'
      ) {
        chunk = { chunkX: c.chunkX, chunkY: c.chunkY, chunkZ: c.chunkZ };
        digRes = { ...digRes, chunk };
      }
    } catch {
      // Handled below if chunk missing.
    }

    if (!chunk) {
      digRes = { ...digRes, error: 'Missing chunk coordinates in POST /edits acknowledgement' };
    } else {
      const seenOnB = await pollUntil(Date.now() + opts.pollTimeoutMs, 400, async () => {
        return await opts.pageB.evaluate(
          async ({ rk, c, expectedClientOpId, expectedEntityId }) => {
            const r = await fetch(
              `/_/w/${rk}/edits/${c.chunkX}/${c.chunkY}/${c.chunkZ}?since=0&limit=200`,
              { headers: { Accept: 'application/json' } },
            );
            if (!r.ok) return false;
            const body = (await r.json()) as {
              ops?: Array<{ clientOpId?: string; entityId?: string; authorId?: string }>;
            };
            return Boolean(
              body.ops?.some(
                (op) =>
                  op.clientOpId === expectedClientOpId &&
                  op.entityId === expectedEntityId &&
                  op.authorId !== 'explorer-local',
              ),
            );
          },
          {
            rk: encodedRk,
            c: chunk,
            expectedClientOpId: digClientOpId,
            expectedEntityId: digEntityId,
          },
        );
      });
      digRes = {
        ...digRes,
        visibleOnB: seenOnB,
        ...(seenOnB ? {} : { error: 'Player B did not observe dig edit before poll timeout' }),
      };
    }
  }

  const passed = cairnRes.visibleOnB && digRes.visibleOnB;
  return {
    status: passed ? 'passed' : 'failed',
    reason: passed
      ? 'Player A cairn & dig persisted and read back cleanly by Player B'
      : 'One or more write round-trip checks failed',
    cairn: cairnRes,
    dig: digRes,
  };
}

// Unit tests for M4 shared-world Echo-Stones validation, optional R2 + D1 audio storage,
// hourly rate limits, region delta queries, and per-reporter + >= 3 global report hiding
// (`apps/collector/src/echo-stones/echo-stones.test.ts`, Refs #193).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { R2Bucket, R2ObjectBody } from '../env.ts';
import {
  computeEchoAudioSha256,
  HourlyEchoRateLimiter,
  placeEchoStone,
  queryRegionEchoStones,
  readEchoAudio,
  reportEchoStone,
  storeEchoAudio,
} from './store.ts';
import {
  checkEchoStonePlaceInput,
  ECHO_STONE_HOURLY_LIMIT_AGENT,
  ECHO_STONE_HOURLY_LIMIT_HUMAN,
  ECHO_STONE_MAX_AUDIO_BYTES,
  ECHO_STONE_MAX_TRANSCRIPT_LEN,
  validateEchoAudioPayload,
  validateEchoTranscript,
} from './validate.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-10-echo-stones.sql'),
  'utf8',
);

const SMALL_CIRC_M = 262_144;

function makeOggBytes(payloadLen = 64, tag = 1): Uint8Array {
  const out = new Uint8Array(4 + payloadLen);
  out[0] = 0x4f; // 'O'
  out[1] = 0x67; // 'g'
  out[2] = 0x67; // 'g'
  out[3] = 0x53; // 'S'
  for (let i = 4; i < out.length; i++) out[i] = (i * 31 + tag) & 0xff;
  return out;
}

function makeWebmBytes(payloadLen = 64, tag = 2): Uint8Array {
  const out = new Uint8Array(4 + payloadLen);
  out[0] = 0x1a;
  out[1] = 0x45;
  out[2] = 0xdf;
  out[3] = 0xa3;
  for (let i = 4; i < out.length; i++) out[i] = (i * 17 + tag) & 0xff;
  return out;
}

function createSqliteD1(): { db: D1Database; close: () => void } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migrationSql);
  sqlite.exec(
    readFileSync(
      join(here, '..', '..', 'migrations', '2026-12-16-echo-report-networks.sql'),
      'utf8',
    ),
  );

  const wrap = (sql: string, params: unknown[]): D1PreparedStatement =>
    ({
      bind(...next: unknown[]) {
        return wrap(sql, next);
      },
      async first<T = unknown>() {
        const row = sqlite.prepare(sql).get(...(params as never[])) as T | undefined;
        return row ?? null;
      },
      async all<T = unknown>() {
        const results = sqlite.prepare(sql).all(...(params as never[])) as T[];
        return {
          results,
          success: true,
          meta: {
            changed_db: false,
            changes: 0,
            duration: 0,
            last_row_id: 0,
            rows_read: results.length,
            rows_written: 0,
            size_after: 0,
          },
        };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...(params as never[]));
        return {
          results: [],
          success: true,
          meta: {
            changed_db: Number(info.changes) > 0,
            changes: Number(info.changes),
            duration: 0,
            last_row_id: Number(info.lastInsertRowid),
            rows_read: 0,
            rows_written: Number(info.changes),
            size_after: 0,
          },
        };
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare(sql: string) {
      return wrap(sql, []);
    },
  } as unknown as D1Database;

  return { db, close: () => sqlite.close() };
}

function createMockR2Bucket(): {
  bucket: R2Bucket;
  objects: Map<string, { bytes: Uint8Array; contentType?: string }>;
} {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const bucket: R2Bucket = {
    async put(key, value, options) {
      let bytes: Uint8Array;
      if (value instanceof Uint8Array) {
        bytes = new Uint8Array(value);
      } else if (value instanceof ArrayBuffer) {
        bytes = new Uint8Array(value.slice(0));
      } else if (ArrayBuffer.isView(value)) {
        bytes = new Uint8Array(
          value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength),
        );
      } else {
        bytes = new Uint8Array(0);
      }
      objects.set(key, {
        bytes,
        ...(options?.httpMetadata?.contentType
          ? { contentType: options.httpMetadata.contentType }
          : {}),
      });
      return { key, size: bytes.byteLength };
    },
    async get(key) {
      const entry = objects.get(key);
      if (!entry) return null;
      const body: R2ObjectBody = {
        key,
        size: entry.bytes.byteLength,
        ...(entry.contentType ? { httpMetadata: { contentType: entry.contentType } } : {}),
        async arrayBuffer() {
          const copy = new Uint8Array(entry.bytes.byteLength);
          copy.set(entry.bytes);
          return copy.buffer;
        },
      };
      return body;
    },
  };
  return { bucket, objects };
}

describe('M4 shared-world Echo-Stones validation, storage (R2 & D1 fallback), and moderation (#193)', () => {
  it('validates catalogs, unit-normalizes surface normals, enforces accessible transcript rules, and verifies audio magic bytes', () => {
    // Valid placement normalizes non-unit normal to unit length
    const ok = checkEchoStonePlaceInput(
      {
        objectId: 'echo-1',
        authorId: 'explorer-1',
        authorKind: 'human',
        timbre: 'crystal',
        cadence: 'beacon',
        pos: { ts0: 4, s: 120, u: 80, h: 12 },
        normal: [0, 3, 4],
        transcript: '  Fresh water down the basalt terrace.  ',
        createdSimS: 42.5,
      },
      SMALL_CIRC_M,
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.normal[0]).toBe(0);
      expect(ok.value.normal[1]).toBeCloseTo(0.6, 6);
      expect(ok.value.normal[2]).toBeCloseTo(0.8, 6);
      expect(ok.value.transcript).toBe('Fresh water down the basalt terrace.');
      expect(ok.value.audioKey).toBeNull();
    }

    // Invalid timbre/cadence/zero normal/agent spoofing rejected
    expect(
      checkEchoStonePlaceInput({
        objectId: 'echo-bad',
        authorId: 'explorer-1',
        authorKind: 'human',
        timbre: 'violin',
        cadence: 'beacon',
        pos: { ts0: 4, s: 120, u: 80, h: 12 },
        normal: [0, 1, 0],
        transcript: 'hello',
      }).ok,
    ).toBe(false);

    expect(
      checkEchoStonePlaceInput({
        objectId: 'echo-zero-norm',
        authorId: 'explorer-1',
        authorKind: 'human',
        timbre: 'basalt',
        cadence: 'warning',
        pos: { ts0: 4, s: 120, u: 80, h: 12 },
        normal: [0, 0, 0],
        transcript: 'hello',
      }).ok,
    ).toBe(false);

    expect(
      checkEchoStonePlaceInput({
        objectId: 'echo-spoof',
        authorId: 'agent:claude:scout',
        authorKind: 'human',
        timbre: 'reed',
        cadence: 'wonder',
        pos: { ts0: 4, s: 120, u: 80, h: 12 },
        normal: [0, 1, 0],
        transcript: 'spoof attempt',
      }).ok,
    ).toBe(false);

    expect(
      checkEchoStonePlaceInput({
        objectId: 'echo-bad-agent',
        authorId: 'scout-1',
        authorKind: 'agent',
        timbre: 'reed',
        cadence: 'wonder',
        pos: { ts0: 4, s: 120, u: 80, h: 12 },
        normal: [0, 1, 0],
        transcript: 'missing prefix',
      }).ok,
    ).toBe(false);

    for (const mixedAgentId of ['Agent:bot:1', 'AGENT:bot:1']) {
      expect(
        checkEchoStonePlaceInput({
          objectId: `echo-mixed-${mixedAgentId}`,
          authorId: mixedAgentId,
          authorKind: 'human',
          timbre: 'reed',
          cadence: 'wonder',
          pos: { ts0: 4, s: 120, u: 80, h: 12 },
          normal: [0, 1, 0],
          transcript: 'mixed case spoof attempt',
        }).ok,
      ).toBe(false);
    }

    // Accessible transcript guards: non-empty, <= 280 chars, no control chars or < / >
    expect(validateEchoTranscript('   ').ok).toBe(false);
    expect(validateEchoTranscript('a'.repeat(ECHO_STONE_MAX_TRANSCRIPT_LEN + 1)).ok).toBe(false);
    expect(validateEchoTranscript('hello <script>alert(1)</script>').ok).toBe(false);
    expect(validateEchoTranscript('line1\u0007bell').ok).toBe(false);
    expect(validateEchoTranscript('a'.repeat(ECHO_STONE_MAX_TRANSCRIPT_LEN)).ok).toBe(true);

    // Audio magic-byte & size validation
    expect(validateEchoAudioPayload('audio/ogg; codecs=opus', makeOggBytes(32)).ok).toBe(true);
    expect(validateEchoAudioPayload('audio/webm; codecs=opus', makeWebmBytes(32)).ok).toBe(true);

    const mismatched = validateEchoAudioPayload('audio/ogg', makeWebmBytes(32));
    expect(mismatched.ok).toBe(false);
    if (!mismatched.ok) expect(mismatched.status).toBe(415);

    const wrongType = validateEchoAudioPayload('audio/mpeg', makeOggBytes(32));
    expect(wrongType.ok).toBe(false);
    if (!wrongType.ok) expect(wrongType.status).toBe(415);

    const tooLarge = validateEchoAudioPayload(
      'audio/ogg',
      makeOggBytes(ECHO_STONE_MAX_AUDIO_BYTES),
    );
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.status).toBe(413);
  });

  it('stores and reads audio via optional R2Bucket when bound AND falls back to D1 BLOB cleanly when unbound', async () => {
    const { db, close } = createSqliteD1();
    try {
      const ogg = makeOggBytes(96, 7);
      const webm = makeWebmBytes(120, 11);
      const { bucket, objects } = createMockR2Bucket();

      // 1. R2 path: writes to echo-stones/<sha256> and stores metadata with blob = NULL in D1
      const r2Stored = await storeEchoAudio(db, bucket, 'audio/ogg; codecs=opus', ogg, {
        now: () => 1_700_000_000_000,
      });
      expect(r2Stored.ok).toBe(true);
      if (!r2Stored.ok) return;
      expect(r2Stored.storage).toBe('r2');
      expect(r2Stored.duplicate).toBe(false);
      expect(r2Stored.audioKey).toBe(await computeEchoAudioSha256(ogg));
      expect(objects.has(`echo-stones/${r2Stored.audioKey}`)).toBe(true);

      // Idempotent duplicate upload returns duplicate: true
      const r2Dup = await storeEchoAudio(db, bucket, 'audio/ogg', ogg);
      expect(r2Dup).toMatchObject({
        ok: true,
        audioKey: r2Stored.audioKey,
        storage: 'r2',
        duplicate: true,
      });

      // Read back from R2 matches byte-for-byte
      const r2Read = await readEchoAudio(db, bucket, r2Stored.audioKey);
      expect(r2Read).not.toBeNull();
      expect(r2Read?.storage).toBe('r2');
      expect(r2Read?.contentType).toBe('audio/ogg');
      expect(r2Read?.bytes).toEqual(ogg);

      // 2. D1 fallback path (no R2 bucket bound)
      const d1Stored = await storeEchoAudio(db, undefined, 'audio/webm', webm, {
        now: () => 1_700_000_000_100,
      });
      expect(d1Stored.ok).toBe(true);
      if (!d1Stored.ok) return;
      expect(d1Stored.storage).toBe('d1');
      expect(d1Stored.duplicate).toBe(false);
      expect(d1Stored.contentType).toBe('audio/webm');

      const d1Read = await readEchoAudio(db, undefined, d1Stored.audioKey);
      expect(d1Read).not.toBeNull();
      expect(d1Read?.storage).toBe('d1');
      expect(d1Read?.bytes).toEqual(webm);
    } finally {
      close();
    }
  });

  it('enforces wrap-safe 35 m protected zones, idempotency/conflict, audioKey existence, and hourly quotas (12/hr human, 4/hr agent)', async () => {
    const { db, close } = createSqliteD1();
    try {
      const tilesAround = SMALL_CIRC_M / TILE_BASE_M;
      const zones = [
        {
          id: 'spawn-seam',
          kind: 'spawn' as const,
          pos: { ts0: 0, s: 5, u: 0, h: 0 },
        },
      ];
      let nowMs = 1_700_000_000_000;
      const limiter = new HourlyEchoRateLimiter();

      // 1. Wrap-safe 35 m seam exclusion (10 m across s = 0 / C boundary -> 403 protected_zone)
      const seamBlocked = await placeEchoStone(
        db,
        'amber-hollow',
        {
          objectId: 'echo-seam',
          authorId: 'human-1',
          authorKind: 'human',
          timbre: 'crystal',
          cadence: 'beacon',
          pos: { ts0: tilesAround - 1, s: TILE_BASE_M - 5, u: 0, h: 0 },
          normal: [0, 1, 0],
          transcript: 'Too close across the wrap seam',
        },
        { circumferenceM: SMALL_CIRC_M, protectedZones: zones, limiter, now: () => nowMs },
      );
      expect(seamBlocked).toMatchObject({ ok: false, status: 403, code: 'protected_zone' });

      // 2. Missing audioKey rejected (400)
      const missingAudio = await placeEchoStone(
        db,
        'amber-hollow',
        {
          objectId: 'echo-missing-audio',
          authorId: 'human-1',
          authorKind: 'human',
          timbre: 'brass',
          cadence: 'welcome',
          pos: { ts0: 20, s: 40, u: 120, h: 10 },
          normal: [0, 1, 0],
          audioKey: 'a'.repeat(64),
          transcript: 'Audio not uploaded yet',
        },
        { circumferenceM: SMALL_CIRC_M, protectedZones: zones, limiter, now: () => nowMs },
      );
      expect(missingAudio).toMatchObject({ ok: false, status: 400, code: 'invalid_input' });

      // 3. Upload valid audio then place stone -> 201, retry -> 200 duplicate, cross-author -> 409
      const audioRes = await storeEchoAudio(db, undefined, 'audio/ogg', makeOggBytes(48, 3));
      expect(audioRes.ok).toBe(true);
      if (!audioRes.ok) return;

      const stonePayload = {
        objectId: 'echo-valid-1',
        authorId: 'human-1',
        authorKind: 'human' as const,
        timbre: 'crystal' as const,
        cadence: 'wonder' as const,
        pos: { ts0: 20, s: 40, u: 120, h: 10 },
        normal: [0, 1, 0] as [number, number, number],
        audioKey: audioRes.audioKey,
        transcript: 'Clear overlook above the river gorge.',
        createdSimS: 100,
      };

      const created = await placeEchoStone(db, 'amber-hollow', stonePayload, {
        circumferenceM: SMALL_CIRC_M,
        protectedZones: zones,
        limiter,
        now: () => nowMs,
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      expect(created.duplicate).toBe(false);

      const dup = await placeEchoStone(db, 'amber-hollow', stonePayload, {
        circumferenceM: SMALL_CIRC_M,
        protectedZones: zones,
        limiter,
        now: () => nowMs,
      });
      expect(dup).toMatchObject({ ok: true, duplicate: true, seq: created.seq });

      const crossAuthor = await placeEchoStone(
        db,
        'amber-hollow',
        { ...stonePayload, authorId: 'human-2' },
        { circumferenceM: SMALL_CIRC_M, protectedZones: zones, limiter, now: () => nowMs },
      );
      expect(crossAuthor).toMatchObject({ ok: false, status: 409, code: 'conflict' });

      // 4. Agent rate limit: 4/hr allowed, 5th returns 429; after 1h+1ms allowed again
      for (let i = 0; i < ECHO_STONE_HOURLY_LIMIT_AGENT; i++) {
        const res = await placeEchoStone(
          db,
          'amber-hollow',
          {
            ...stonePayload,
            objectId: `agent-stone-${i}`,
            authorId: 'agent:claude:mapper',
            authorKind: 'agent',
            audioKey: null,
          },
          { circumferenceM: SMALL_CIRC_M, protectedZones: zones, limiter, now: () => nowMs },
        );
        expect(res.ok).toBe(true);
      }
      const agentLimited = await placeEchoStone(
        db,
        'amber-hollow',
        {
          ...stonePayload,
          objectId: 'agent-stone-overflow',
          authorId: 'agent:claude:mapper',
          authorKind: 'agent',
          audioKey: null,
        },
        { circumferenceM: SMALL_CIRC_M, protectedZones: zones, limiter, now: () => nowMs },
      );
      expect(agentLimited).toMatchObject({ ok: false, status: 429, code: 'rate_limited' });

      // Human rate limit: 1 already placed above, 11 more allowed (12 total), 13th returns 429
      for (let i = 1; i < ECHO_STONE_HOURLY_LIMIT_HUMAN; i++) {
        const res = await placeEchoStone(
          db,
          'amber-hollow',
          {
            ...stonePayload,
            objectId: `human-stone-${i}`,
            audioKey: null,
          },
          { circumferenceM: SMALL_CIRC_M, protectedZones: zones, limiter, now: () => nowMs },
        );
        expect(res.ok).toBe(true);
      }
      const humanLimited = await placeEchoStone(
        db,
        'amber-hollow',
        {
          ...stonePayload,
          objectId: 'human-stone-overflow',
          audioKey: null,
        },
        { circumferenceM: SMALL_CIRC_M, protectedZones: zones, limiter, now: () => nowMs },
      );
      expect(humanLimited).toMatchObject({ ok: false, status: 429, code: 'rate_limited' });

      // Advance 1 hour + 1 ms -> quota resets cleanly
      nowMs += 3_600_001;
      const afterWindow = await placeEchoStone(
        db,
        'amber-hollow',
        {
          ...stonePayload,
          objectId: 'agent-stone-next-hour',
          authorId: 'agent:claude:mapper',
          authorKind: 'agent',
          audioKey: null,
        },
        { circumferenceM: SMALL_CIRC_M, protectedZones: zones, limiter, now: () => nowMs },
      );
      expect(afterWindow.ok).toBe(true);
    } finally {
      close();
    }
  });

  it('hides reported stones immediately for the reporter, deduplicates repeat reports, and auto-hides globally at >= 3 distinct reports', async () => {
    const { db, close } = createSqliteD1();
    try {
      const placed = await placeEchoStone(
        db,
        'amber-hollow',
        {
          objectId: 'echo-mod-1',
          authorId: 'human-a',
          authorKind: 'human',
          timbre: 'basalt',
          cadence: 'warning',
          pos: { ts0: 40, s: 10, u: 500, h: 4 },
          normal: [0, 1, 0],
          transcript: 'Steep drop ahead',
        },
        { circumferenceM: SMALL_CIRC_M },
      );
      expect(placed.ok).toBe(true);
      if (!placed.ok) return;
      const { rs, ru } = placed.stone;

      // Also place an agent stone in the same region to verify hideAgents filter
      const agentPlaced = await placeEchoStone(
        db,
        'amber-hollow',
        {
          objectId: 'echo-agent-1',
          authorId: 'agent:gemini:scout',
          authorKind: 'agent',
          timbre: 'reed',
          cadence: 'beacon',
          pos: { ts0: 40, s: 20, u: 500, h: 4 },
          normal: [0, 1, 0],
          transcript: 'Automated ridge marker',
        },
        { circumferenceM: SMALL_CIRC_M },
      );
      expect(agentPlaced.ok).toBe(true);

      const allBefore = await queryRegionEchoStones(db, 'amber-hollow', rs, ru);
      expect(allBefore.stones).toHaveLength(2);

      const humanOnly = await queryRegionEchoStones(db, 'amber-hollow', rs, ru, {
        hideAgents: true,
      });
      expect(humanOnly.stones.map((s) => s.objectId)).toEqual(['echo-mod-1']);

      // Report #1 from viewer-1 -> hidden immediately for viewer-1, still visible to viewer-2
      const r1 = await reportEchoStone(
        db,
        'amber-hollow',
        'echo-mod-1',
        {
          reporterId: 'viewer-1',
          reason: 'spam',
        },
        { networkHash: 'network1' },
      );
      expect(r1).toMatchObject({
        ok: true,
        reported: true,
        duplicate: false,
        reportCount: 1,
        hiddenForReporter: true,
        hiddenGlobally: false,
      });

      // Duplicate report from viewer-1 does NOT increment reportCount
      const r1Dup = await reportEchoStone(db, 'amber-hollow', 'echo-mod-1', {
        reporterId: 'viewer-1',
        reason: 'spam again',
      });
      expect(r1Dup).toMatchObject({
        ok: true,
        duplicate: true,
        reportCount: 1,
        hiddenGlobally: false,
      });

      const forViewer1 = await queryRegionEchoStones(db, 'amber-hollow', rs, ru, {
        viewerId: 'viewer-1',
      });
      expect(forViewer1.stones.map((s) => s.objectId)).toEqual(['echo-agent-1']);

      const forViewer2 = await queryRegionEchoStones(db, 'amber-hollow', rs, ru, {
        viewerId: 'viewer-2',
      });
      expect(forViewer2.stones.map((s) => s.objectId)).toEqual(['echo-mod-1', 'echo-agent-1']);

      // Report #2 from viewer-2 -> still not globally hidden
      const r2 = await reportEchoStone(
        db,
        'amber-hollow',
        'echo-mod-1',
        {
          reporterId: 'viewer-2',
          reason: 'abuse',
        },
        { networkHash: 'network2' },
      );
      expect(r2).toMatchObject({ ok: true, reportCount: 2, hiddenGlobally: false });

      // Report #3 from viewer-3 -> auto-hides globally for ALL viewers (even anonymous)
      const r3 = await reportEchoStone(
        db,
        'amber-hollow',
        'echo-mod-1',
        {
          reporterId: 'viewer-3',
          reason: 'noise',
        },
        { networkHash: 'network3' },
      );
      expect(r3).toMatchObject({
        ok: true,
        reported: true,
        reportCount: 3,
        hiddenForReporter: true,
        hiddenGlobally: true,
      });

      const forAnonAfter = await queryRegionEchoStones(db, 'amber-hollow', rs, ru);
      expect(forAnonAfter.stones.map((s) => s.objectId)).toEqual(['echo-agent-1']);
    } finally {
      close();
    }
  });

  it('atomically converges report_count and global hiding under concurrent reports (#4762)', async () => {
    const { db, close } = createSqliteD1();
    try {
      const placed = await placeEchoStone(
        db,
        'amber-hollow',
        {
          objectId: 'echo-concurrent-1',
          authorId: 'human-author',
          authorKind: 'human',
          timbre: 'crystal',
          cadence: 'beacon',
          pos: { ts0: 40, s: 25, u: 520, h: 5 },
          normal: [0, 1, 0],
          transcript: 'Concurrent report target',
        },
        { circumferenceM: SMALL_CIRC_M },
      );
      expect(placed.ok).toBe(true);

      const reporters = ['v1', 'v2', 'v1', 'v3', 'v2', 'v4'];
      const results = await Promise.all(
        reporters.map((reporterId) =>
          reportEchoStone(
            db,
            'amber-hollow',
            'echo-concurrent-1',
            {
              reporterId,
              reason: 'spam',
            },
            { networkHash: `network-${reporterId}` },
          ),
        ),
      );
      for (const res of results) expect(res.ok).toBe(true);

      const row = await db
        .prepare(
          'SELECT report_count, hidden FROM echo_stones WHERE ring_key = ? AND object_id = ?',
        )
        .bind('amber-hollow', 'echo-concurrent-1')
        .first<{ report_count: number; hidden: number }>();
      expect(row?.report_count).toBe(4);
      expect(row?.hidden).toBe(1);
    } finally {
      close();
    }
  });
});

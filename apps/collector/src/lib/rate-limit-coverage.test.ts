// Threat Model 40 Rule S2 & #4862 coverage suite:
// 1. Verifies `wrangler.jsonc` configures matching `ratelimits` bindings across prod + `previews`.
// 2. Asserts every public write route (`/_/obs`, `/_/reports`, `/_/w/*/ops`, `/_/w/*/edits`,
//    `/_/w/*/echo-stones`, `.../audio`, `.../report`, `/_/w/*/traces*`, `/_/report`) and `/mcp` read/write tools consult
//    both a per-identity and a per-IP Rate Limiting binding and fail closed (`429`) when
//    either binding denies without touching D1/R2.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { handleDayAtlas } from '../day-atlas/route.ts';
import type { Env } from '../env.ts';
import { issueAgentToken } from '../identity/agent.ts';
import { testSession } from '../identity/fixtures.ts';
import { handleMcp, MCP_WRITE_TOOL_NAMES } from '../mcp/handler.ts';
import * as renderer from '../og/render-png.ts';
import { handlePush } from '../push/route.ts';
import { repairMembers, testCoordinator } from '../ring-repairs/members.test-helper.ts';
import { handleRingRepairs } from '../ring-repairs/route.ts';
import { route } from '../router.ts';
import { handleEchoStones } from '../routes/echo-stones.ts';
import { handleObs } from '../routes/obs.ts';
import { handlePlayerReport } from '../routes/player-reports.ts';
import { handleReports } from '../routes/reports.ts';
import { handleSharedEdits } from '../routes/shared-edits.ts';
import { handleSharedTraces } from '../routes/shared-traces.ts';
import { handleWorld } from '../routes/world.ts';
import { handleSignalFires } from '../signal-fires/route.ts';
import { batch, crash } from '../test/samples.ts';

const here = dirname(fileURLToPath(import.meta.url));
const collectorRoot = join(here, '..', '..');

function stripJsonComments(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? '';
    const next = raw[i + 1] ?? '';
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    out += ch;
  }
  return out;
}

interface WranglerRateLimitEntry {
  name: string;
  namespace_id: string;
  simple: { limit: number; period: number };
}

interface WranglerBindings {
  ratelimits?: WranglerRateLimitEntry[];
  r2_buckets?: { binding: string; bucket_name: string }[];
}

interface WranglerConfigShape extends WranglerBindings {
  previews?: WranglerBindings;
}

function makeFullSqliteD1(): { db: D1Database; close: () => void } {
  const sqlite = new DatabaseSync(':memory:');
  for (const mig of [
    '2026-12-08-initial.sql',
    '2026-12-08-resolved-stack.sql',
    '2026-12-09-shared-world.sql',
    '2026-12-09-shared-edits.sql',
    '2026-12-10-echo-stones.sql',
    '2026-12-11-day_atlas.sql',
    '2026-12-11-push-schedule.sql',
    '2026-12-11-ring_repairs.sql',
    '2026-12-16-ring_repairs_ops.sql',
    '2026-12-11-signal_fires.sql',
    '2026-12-13-player-reports.sql',
    '2026-12-14-shared-traces.sql',
    '2026-12-14-trace-moderation.sql',
    '2026-12-16-echo-report-networks.sql',
    '2026-12-16-trace-report-networks.sql',
  ]) {
    sqlite.exec(readFileSync(join(collectorRoot, 'migrations', mig), 'utf8'));
  }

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

  return { db, close: () => sqlite.close() };
}

function makeSpyBinding(denyKeySubstring?: string): {
  binding: RateLimit;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    binding: {
      async limit({ key }) {
        calls.push(key);
        if (denyKeySubstring !== undefined && key.includes(denyKeySubstring)) {
          return { success: false };
        }
        return { success: true };
      },
    },
  };
}

function makeSpyEnv(
  db: D1Database,
  opts: {
    readonly denyWorldId?: string;
    readonly denyWorldIp?: string;
    readonly denyTelId?: string;
    readonly denyTelIp?: string;
    readonly denyMcpReadId?: string;
    readonly denyMcpReadIp?: string;
    readonly envMode?: Env['ENV'];
  } = {},
) {
  const rlWorldId = makeSpyBinding(opts.denyWorldId);
  const rlWorldIp = makeSpyBinding(opts.denyWorldIp);
  const rlTelId = makeSpyBinding(opts.denyTelId);
  const rlTelIp = makeSpyBinding(opts.denyTelIp);
  const rlMcpReadId = makeSpyBinding(opts.denyMcpReadId);
  const rlMcpReadIp = makeSpyBinding(opts.denyMcpReadIp);

  const env: Env = {
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    OBS_DB: db,
    RL_WORLD_WRITE_ID: rlWorldId.binding,
    RL_WORLD_WRITE_IP: rlWorldIp.binding,
    RL_TELEMETRY_ID: rlTelId.binding,
    RL_TELEMETRY_IP: rlTelIp.binding,
    RL_MCP_READ_ID: rlMcpReadId.binding,
    RL_MCP_READ_IP: rlMcpReadIp.binding,
    ISOLATION_MODE: 'enforce',
    ENV: opts.envMode ?? 'prod',
    MCP_WRITE_TOKENS: 'test-write-token',
    IDENTITY_SECRET: 's2-coverage-identity-secret-32b',
  };

  return {
    env,
    rlWorldId,
    rlWorldIp,
    rlTelId,
    rlTelIp,
    rlMcpReadId,
    rlMcpReadIp,
  };
}

function makeOgg(): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(36));
  out[0] = 0x4f;
  out[1] = 0x67;
  out[2] = 0x67;
  out[3] = 0x53;
  for (let i = 4; i < out.length; i++) out[i] = (i * 7 + 3) & 0xff;
  return out;
}

describe('wrangler.jsonc ratelimits configuration & Threat Model S2 coverage (#4862)', () => {
  it('denies repair event connections by IP before catalogue, DO or D1 access', async () => {
    const { db, close } = makeFullSqliteD1();
    try {
      const { env, rlWorldIp } = makeSpyEnv(db, { denyWorldIp: 'repair-events:' });
      env.RING_REPAIRS_DO = testCoordinator(env).namespace;
      const lookup = vi.spyOn(env.RING_REPAIRS_DO, 'idFromName');
      const prepare = vi.spyOn(db, 'prepare');
      for (const ring of ['amber-hollow', 'invalid!']) {
        const response = await handleRingRepairs(
          new Request(`https://arcward.app/r/${ring}/repairs/events?class=small`, {
            headers: { 'CF-Connecting-IP': '203.0.113.97' },
          }),
          env,
        );
        expect(response.status).toBe(429);
      }
      expect(rlWorldIp.calls).toEqual(Array(2).fill('repair-events:ip:203.0.113.97'));
      expect(lookup).not.toHaveBeenCalled();
      expect(prepare).not.toHaveBeenCalled();
    } finally {
      close();
    }
  });

  it('declares matching production and preview ratelimits bindings with valid period/limit and disjoint namespace_ids', () => {
    const raw = readFileSync(join(collectorRoot, 'wrangler.jsonc'), 'utf8');
    const parsed = JSON.parse(stripJsonComments(raw)) as WranglerConfigShape;
    const expectedNames = [
      'RL_WORLD_WRITE_ID',
      'RL_WORLD_WRITE_IP',
      'RL_TELEMETRY_ID',
      'RL_TELEMETRY_IP',
      'RL_MCP_READ_ID',
      'RL_MCP_READ_IP',
    ];

    const prod = parsed.ratelimits ?? [];
    const preview = parsed.previews?.ratelimits ?? [];
    expect(prod.map((r) => r.name)).toEqual(expectedNames);
    expect(preview.map((r) => r.name)).toEqual(expectedNames);

    const allNamespaceIds = new Set<string>();
    for (const [idx, p] of prod.entries()) {
      const pv = preview[idx];
      expect(pv).toBeDefined();
      if (!pv) continue;
      expect(p.simple.limit).toBeGreaterThan(0);
      // A cold fork includes instructions, script, manifest and every bundle.
      if (p.name === 'RL_MCP_READ_IP') expect(p.simple.limit).toBeGreaterThanOrEqual(67);
      expect([10, 60]).toContain(p.simple.period);
      expect(pv.simple).toEqual(p.simple);
      expect(p.namespace_id).toMatch(/^[1-9]\d*$/);
      expect(pv.namespace_id).toMatch(/^[1-9]\d*$/);
      expect(pv.namespace_id).not.toBe(p.namespace_id);
      allNamespaceIds.add(p.namespace_id);
      allNamespaceIds.add(pv.namespace_id);
    }
    expect(allNamespaceIds.size).toBe(expectedNames.length * 2);
  });

  it('binds separate private blueprint buckets for production and previews', () => {
    const raw = readFileSync(join(collectorRoot, 'wrangler.jsonc'), 'utf8');
    const config = JSON.parse(stripJsonComments(raw)) as WranglerConfigShape;
    const bucket = (bindings?: WranglerBindings) =>
      bindings?.r2_buckets?.find((entry) => entry.binding === 'BLUEPRINTS_BUCKET')?.bucket_name;
    expect(bucket(config)).toBe('arcward-blueprints');
    expect(bucket(config.previews)).toBe('arcward-blueprints-preview');
  });

  it('fails closed before D1 when private blueprint storage is not bound', async () => {
    const { db, close } = makeFullSqliteD1();
    try {
      const { env } = makeSpyEnv(db);
      const { human } = await testSession(env);
      const prepare = vi.spyOn(db, 'prepare');
      const request = new Request(
        'https://arcward.app/_/blueprints?flags=sidekick,sidekick-build',
        {
          headers: human,
        },
      );
      expect((await route(request, env)).status).toBe(503);
      expect(prepare).not.toHaveBeenCalled();
    } finally {
      close();
    }
  });

  it.each(['PUT', 'DELETE'])(
    'blueprint %s enforces both limits before D1 or R2',
    async (method) => {
      const { db, close } = makeFullSqliteD1();
      try {
        const { human, playerId } = await testSession(makeSpyEnv(db).env);
        const prepare = vi.spyOn(db, 'prepare');
        const bucket = { get: vi.fn(), put: vi.fn(), delete: vi.fn() };
        for (const deny of [{ denyWorldId: 'blueprints:' }, { denyWorldIp: 'blueprints:' }]) {
          const { env, rlWorldId, rlWorldIp } = makeSpyEnv(db, deny);
          const request = new Request(
            'https://arcward.app/_/blueprints/home?flags=sidekick,sidekick-build',
            {
              method,
              headers: { ...human, 'CF-Connecting-IP': '192.0.2.81' },
            },
          );
          const response = await route(request, { ...env, BLUEPRINTS_BUCKET: bucket });
          expect(response.status).toBe(429);
          expect(rlWorldId.calls).toEqual([`blueprints:id:${playerId}`]);
          expect(rlWorldIp.calls).toEqual(['blueprints:ip:ip:192.0.2.81']);
          expect(prepare).not.toHaveBeenCalled();
          expect(bucket.put).not.toHaveBeenCalled();
          expect(bucket.delete).not.toHaveBeenCalled();
          expect(bucket.get).not.toHaveBeenCalled();
        }
      } finally {
        close();
      }
    },
  );

  it.each(['/_/sidekick/build', '/_/sidekick/build/warm'])(
    '%s rejects either world-write limit before D1',
    async (path) => {
      const { db, close } = makeFullSqliteD1();
      try {
        const { human, playerId } = await testSession(makeSpyEnv(db).env);
        const prepare = vi.spyOn(db, 'prepare');
        for (const deny of [{ denyWorldId: 'build:' }, { denyWorldIp: 'build:' }]) {
          const { env, rlWorldId, rlWorldIp } = makeSpyEnv(db, deny);
          const request = new Request(`https://arcward.app${path}?flags=sidekick-build`, {
            method: 'POST',
            headers: {
              ...human,
              Origin: 'https://arcward.app',
              'Content-Type': 'application/json',
              'CF-Connecting-IP': '192.0.2.80',
            },
            body: '{}',
          });
          const configured = { ...env, BUILD_BRAIN_API_KEY: 'test' };
          expect((await route(request, configured)).status).toBe(429);
          expect(rlWorldId.calls).toEqual([`build:${playerId}`]);
          expect(rlWorldIp.calls).toEqual(['build:ip:192.0.2.80']);
          expect(prepare).not.toHaveBeenCalled();
        }
      } finally {
        close();
      }
    },
  );

  it('consults BOTH per-identity and per-IP bindings on every public write route and enforces 429 when either rejects', async () => {
    const { db, close } = makeFullSqliteD1();
    try {
      // Seed an Echo-Stone first (outside rate-limit spies) for POST .../report target testing.
      const seedStoneEnv = makeSpyEnv(db).env;
      const seedRes = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' },
          body: JSON.stringify({
            objectId: 's2-target-stone',
            authorId: 'seed-walker',
            authorKind: 'human',
            timbre: 'crystal',
            cadence: 'welcome',
            pos: { ts0: 12, s: 60, u: 120, h: 8 },
            normal: [0, 1, 0],
            transcript: 'Look spinward.',
            createdSimS: 10,
          }),
        }),
        seedStoneEnv,
      );
      expect(seedRes.status).toBe(201);

      // 1. POST /_/obs
      {
        const s = makeSpyEnv(db);
        const res = await handleObs(
          new Request('https://arcward.app/_/obs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
            body: JSON.stringify(
              batch([{ k: 'count', n: 'c', th: 'main', t: 1, v: 1 }], 'sess-s2'),
            ),
          }),
          s.env,
        );
        expect(res.status).toBe(204);
        expect(s.rlTelId.calls).toEqual(['obs:id:sess-s2']);
        expect(s.rlTelIp.calls).toEqual(['obs:ip:ip:203.0.113.10']);

        // Rotated ctx.session from blocked IP returns 429
        const blockedIp = makeSpyEnv(db, { denyTelIp: 'ip:203.0.113.10' });
        const bRes = await handleObs(
          new Request('https://arcward.app/_/obs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
            body: JSON.stringify(
              batch([{ k: 'count', n: 'c', th: 'main', t: 1, v: 1 }], 'rotated-sess'),
            ),
          }),
          blockedIp.env,
        );
        expect(bRes.status).toBe(429);

        // Both sessions hit the same denied /48 even across different IPv6 subnets.
        const network = makeSpyEnv(db, { denyTelIp: 'obs:ip:ip:2001:db8:7' });
        for (const [session, ip] of [
          ['sess-a', '2001:db8:7::1'],
          ['sess-b', '2001:db8:7:2::3'],
        ] as const) {
          const response = await handleObs(
            new Request('https://arcward.app/_/obs', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
              body: JSON.stringify(
                batch([{ k: 'count', n: 'c', th: 'main', t: 1, v: 1 }], session),
              ),
            }),
            network.env,
          );
          expect(response.status).toBe(429);
        }
        expect(network.rlTelIp.calls).toEqual(['obs:ip:ip:2001:db8:7', 'obs:ip:ip:2001:db8:7']);

        // Blocked identity returns 429
        const blockedId = makeSpyEnv(db, { denyTelId: 'obs:id:noisy-sess' });
        const idRes = await handleObs(
          new Request('https://arcward.app/_/obs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.11' },
            body: JSON.stringify(
              batch([{ k: 'count', n: 'c', th: 'main', t: 1, v: 1 }], 'noisy-sess'),
            ),
          }),
          blockedId.env,
        );
        expect(idRes.status).toBe(429);
      }

      // 2. POST /_/reports
      {
        const s = makeSpyEnv(db);
        const res = await handleReports(
          new Request('https://arcward.app/_/reports', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/reports+json',
              'CF-Connecting-IP': '203.0.113.20',
            },
            body: JSON.stringify([crash]),
          }),
          s.env,
        );
        expect(res.status).toBe(204);
        expect(s.rlTelId.calls).toEqual(['reports:id:ip:203.0.113.20:type:crash']);
        expect(s.rlTelIp.calls).toEqual(['reports:ip:ip:203.0.113.20']);

        const blockedId = makeSpyEnv(db, { denyTelId: 'reports:id:' });
        expect(
          (
            await handleReports(
              new Request('https://arcward.app/_/reports', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/reports+json',
                  'CF-Connecting-IP': '203.0.113.20',
                },
                body: JSON.stringify([crash]),
              }),
              blockedId.env,
            )
          ).status,
        ).toBe(429);

        const blockedIp = makeSpyEnv(db, { denyTelIp: 'reports:ip:' });
        expect(
          (
            await handleReports(
              new Request('https://arcward.app/_/reports', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/reports+json',
                  'CF-Connecting-IP': '203.0.113.20',
                },
                body: JSON.stringify([crash]),
              }),
              blockedIp.env,
            )
          ).status,
        ).toBe(429);
      }

      // 3. POST /_/w/:ringKey/ops
      {
        const s = makeSpyEnv(db);
        const makeOpReq = (authorId: string, clientOpId: string) =>
          new Request('https://arcward.app/_/w/amber-hollow/ops', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.30' },
            body: JSON.stringify({
              rs: 3,
              ru: -1,
              kind: 'cairn',
              action: 'place',
              entityId: `c-${clientOpId}`,
              clientOpId,
              authorId,
              authorKind: 'human',
              simTimeS: 10,
              payload: {
                cairnKind: 'trail',
                pos: { ts0: 12, s: 32.5, u: -18.25, h: 145 },
                phrase: {
                  direction: 'spinward',
                  subject: 'overlook',
                  distance: '200m',
                  glyph: 'arch',
                },
              },
            }),
          });
        expect((await handleWorld(makeOpReq('walker-ops', 's2-op-1'), s.env)).status).toBe(201);
        expect(s.rlWorldId.calls).toEqual([
          expect.stringMatching(/^wops:id:human:p_[a-f0-9]{32}$/),
        ]);
        expect(s.rlWorldIp.calls).toEqual(['wops:ip:ip:203.0.113.30']);

        expect(
          (
            await handleWorld(
              makeOpReq('walker-ops-2', 's2-op-2'),
              makeSpyEnv(db, { denyWorldIp: 'wops:ip:' }).env,
            )
          ).status,
        ).toBe(429);
        expect(
          (
            await handleWorld(
              makeOpReq('walker-ops', 's2-op-3'),
              makeSpyEnv(db, { denyWorldId: 'wops:id:' }).env,
            )
          ).status,
        ).toBe(429);
      }

      // 4. POST /_/w/:ringKey/edits
      {
        const s = makeSpyEnv(db);
        const makeEditReq = (authorId: string, clientOpId: string) =>
          new Request('https://arcward.app/_/w/amber-hollow/edits', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.40' },
            body: JSON.stringify({
              kind: 'dig',
              action: 'carve',
              entityId: `d-${clientOpId}`,
              clientOpId,
              authorId,
              authorKind: 'human',
              simTimeS: 20,
              payload: { pos: { ts0: 6, s: 48, u: 120, h: 12 }, radiusM: 1.5, strength: 0.7 },
            }),
          });
        expect((await handleSharedEdits(makeEditReq('walker-ed', 's2-ed-1'), s.env)).status).toBe(
          201,
        );
        expect(s.rlWorldId.calls).toEqual([
          expect.stringMatching(/^edits:id:human:p_[a-f0-9]{32}$/),
        ]);
        expect(s.rlWorldIp.calls).toEqual(['edits:ip:ip:203.0.113.40']);

        expect(
          (
            await handleSharedEdits(
              makeEditReq('walker-ed-2', 's2-ed-2'),
              makeSpyEnv(db, { denyWorldIp: 'edits:ip:' }).env,
            )
          ).status,
        ).toBe(429);
        expect(
          (
            await handleSharedEdits(
              makeEditReq('walker-ed', 's2-ed-3'),
              makeSpyEnv(db, { denyWorldId: 'edits:id:' }).env,
            )
          ).status,
        ).toBe(429);
      }

      // 5. POST /_/w/:ringKey/echo-stones
      {
        const s = makeSpyEnv(db);
        const makeStoneReq = (authorId: string, objectId: string) =>
          new Request('https://arcward.app/_/w/amber-hollow/echo-stones', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.50' },
            body: JSON.stringify({
              objectId,
              authorId,
              authorKind: 'human',
              timbre: 'crystal',
              cadence: 'welcome',
              pos: { ts0: 15, s: 64, u: 130, h: 8 },
              normal: [0, 1, 0],
              transcript: 'Shelter ahead.',
              createdSimS: 22,
            }),
          });
        expect((await handleEchoStones(makeStoneReq('walker-ec', 's2-ec-1'), s.env)).status).toBe(
          201,
        );
        expect(s.rlWorldId.calls).toEqual([
          expect.stringMatching(/^echo:id:human:p_[a-f0-9]{32}$/),
        ]);
        expect(s.rlWorldIp.calls).toEqual(['echo:ip:ip:203.0.113.50']);

        expect(
          (
            await handleEchoStones(
              makeStoneReq('walker-ec-2', 's2-ec-2'),
              makeSpyEnv(db, { denyWorldIp: 'echo:ip:' }).env,
            )
          ).status,
        ).toBe(429);
        expect(
          (
            await handleEchoStones(
              makeStoneReq('walker-ec', 's2-ec-3'),
              makeSpyEnv(db, { denyWorldId: 'echo:id:' }).env,
            )
          ).status,
        ).toBe(429);
      }

      // 6. PUT /_/w/:ringKey/echo-stones/audio (both identity and IP even when CF-Connecting-IP is present)
      {
        const s = makeSpyEnv(db);
        const makeAudioReq = (authorId: string) =>
          new Request('https://arcward.app/_/w/amber-hollow/echo-stones/audio', {
            method: 'PUT',
            headers: {
              'Content-Type': 'audio/ogg',
              'CF-Connecting-IP': '203.0.113.60',
              'X-Arcward-Author-Id': authorId,
            },
            body: makeOgg(),
          });
        expect((await handleEchoStones(makeAudioReq('walker-au'), s.env)).status).toBe(201);
        expect(s.rlWorldId.calls).toEqual([
          expect.stringMatching(/^echo-audio:id:author:p_[a-f0-9]{32}$/),
        ]);
        expect(s.rlWorldIp.calls).toEqual(['echo-audio:ip:ip:203.0.113.60']);

        expect(
          (
            await handleEchoStones(
              makeAudioReq('walker-au-2'),
              makeSpyEnv(db, { denyWorldIp: 'echo-audio:ip:' }).env,
            )
          ).status,
        ).toBe(429);
        expect(
          (
            await handleEchoStones(
              makeAudioReq('walker-au'),
              makeSpyEnv(db, { denyWorldId: 'echo-audio:id:' }).env,
            )
          ).status,
        ).toBe(429);
      }

      // 7. POST /_/w/:ringKey/echo-stones/:objectId/report
      {
        const s = makeSpyEnv(db);
        const makeReportStoneReq = (reporterId: string) =>
          new Request('https://arcward.app/_/w/amber-hollow/echo-stones/s2-target-stone/report', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.70' },
            body: JSON.stringify({ reporterId, reason: 'spam' }),
          });
        expect((await handleEchoStones(makeReportStoneReq('rep-s2-1'), s.env)).status).toBe(200);
        expect(s.rlWorldId.calls).toEqual([
          expect.stringMatching(/^echo-report:id:p_[a-f0-9]{32}$/),
        ]);
        expect(s.rlWorldIp.calls).toEqual(['echo-report:ip:ip:203.0.113.70']);

        // Blocked by identity or IP does NOT increment report_count in D1
        expect(
          (
            await handleEchoStones(
              makeReportStoneReq('rep-s2-2'),
              makeSpyEnv(db, { denyWorldIp: 'echo-report:ip:' }).env,
            )
          ).status,
        ).toBe(429);
        expect(
          (
            await handleEchoStones(
              makeReportStoneReq('rep-s2-3'),
              makeSpyEnv(db, { denyWorldId: 'echo-report:id:' }).env,
            )
          ).status,
        ).toBe(429);
        const stoneRow = await db
          .prepare('SELECT report_count FROM echo_stones WHERE object_id = ?')
          .bind('s2-target-stone')
          .first<{ report_count: number }>();
        expect(stoneRow?.report_count).toBe(1);
      }

      // 7b. Expedition traces (#5986): publish, removal and report each ask both bindings first,
      //     and a denial stores nothing.
      for (const [label, method, path, scope] of [
        ['publish', 'POST', '/_/w/amber-hollow/traces', 'trace-write'],
        ['remove', 'DELETE', '/_/w/amber-hollow/traces/s2-trace-0001', 'trace-write'],
        ['report', 'POST', '/_/w/amber-hollow/traces/s2-trace-0001/report', 'trace-report'],
      ] as const) {
        const makeReq = () =>
          new Request(`https://arcward.app${path}`, {
            method,
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.80' },
            ...(method === 'POST' ? { body: JSON.stringify({ reason: 'spam' }) } : {}),
          });
        const s = makeSpyEnv(db);
        const allowed = await handleSharedTraces(makeReq(), s.env);
        expect([400, 404], label).toContain(allowed.status);
        expect(s.rlWorldId.calls, label).toEqual([
          expect.stringMatching(new RegExp(`^${scope}:id:p_[a-f0-9]{32}$`)),
        ]);
        expect(s.rlWorldIp.calls, label).toEqual([`${scope}:ip:ip:203.0.113.80`]);
        for (const deny of [{ denyWorldIp: `${scope}:ip:` }, { denyWorldId: `${scope}:id:` }]) {
          expect(
            (await handleSharedTraces(makeReq(), makeSpyEnv(db, deny).env)).status,
            label,
          ).toBe(429);
        }
      }
      expect(
        await db.prepare('SELECT COUNT(*) AS n FROM shared_traces').first<{ n: number }>(),
      ).toEqual({ n: 0 });
      expect(
        await db.prepare('SELECT COUNT(*) AS n FROM shared_trace_reports').first<{ n: number }>(),
      ).toEqual({ n: 0 });

      // 8. All 3 MCP write tools (`place_cairn`, `place_echo_stone`, `submit_shared_edit`)
      const mcpWritePayloads: Record<string, Record<string, unknown>> = {
        place_cairn: {
          ringKey: 'amber-hollow',
          pos: { ts0: 2, s: 14, u: 2, h: 100 },
          cairnKind: 'trail',
          phrase: { direction: 'spinward', subject: 'overlook', distance: '200m', glyph: 'arch' },
          clientOpId: 'mcp-s2-cairn',
        },
        place_echo_stone: {
          ringKey: 'amber-hollow',
          pos: { ts0: 3, s: 18, u: 4, h: 100 },
          timbre: 'crystal',
          cadence: 'beacon',
          phrase: { direction: 'here', subject: 'overlook', distance: 'near', glyph: 'arch' },
          clientOpId: 'mcp-s2-echo',
        },
        submit_shared_edit: {
          ringKey: 'amber-hollow',
          worldPath: '/w/amber-hollow',
          kind: 'dig',
          action: 'carve',
          clientOpId: 'mcp-s2-edit',
          payload: { pos: { ts0: 8, s: 44, u: 88, h: 12 }, radiusM: 1.5, strength: 0.7 },
        },
      };
      expect(Object.keys(mcpWritePayloads).sort()).toEqual([...MCP_WRITE_TOOL_NAMES].sort());

      for (const denied of [{}, { denyWorldIp: 'delegate:ip:' }, { denyWorldId: 'delegate:id:' }]) {
        const s = makeSpyEnv(db, denied);
        const response = await issueAgentToken(
          new Request('https://arcward.app/_/mcp/token', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer test-write-token',
              'CF-Connecting-IP': '203.0.113.77',
            },
          }),
          s.env,
        );
        expect(response.status).toBe(Object.keys(denied).length ? 429 : 200);
        if (response.ok) {
          expect(s.rlWorldId.calls).toEqual([
            expect.stringMatching(/^delegate:id:p_[a-f0-9]{32}$/),
          ]);
          expect(s.rlWorldIp.calls).toEqual(['delegate:ip:ip:203.0.113.77']);
        }
      }
      for (const toolName of MCP_WRITE_TOOL_NAMES) {
        const s = makeSpyEnv(db);
        const { agentId, agent } = await testSession(makeSpyEnv(db).env);
        const makeMcpReq = (idHeader: string) =>
          new Request('https://arcward.app/mcp', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...agent,
              'X-Arcward-Agent-Id': idHeader,
              'CF-Connecting-IP': '203.0.113.80',
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name: toolName, arguments: mcpWritePayloads[toolName] },
            }),
          });
        const okRes = await handleMcp(makeMcpReq(agentId), s.env);
        expect(okRes.status, toolName).toBe(200);
        expect(s.rlWorldId.calls).toEqual([`mcp-w:id:${agentId}`]);
        expect(s.rlWorldIp.calls).toEqual(['mcp-w:ip:ip:203.0.113.80']);

        expect(
          (
            await handleMcp(
              makeMcpReq(`agent:s2:rot-${toolName}`),
              makeSpyEnv(db, { denyWorldIp: 'mcp-w:ip:' }).env,
            )
          ).status,
        ).toBe(429);
        expect(
          (await handleMcp(makeMcpReq(agentId), makeSpyEnv(db, { denyWorldId: 'mcp-w:id:' }).env))
            .status,
        ).toBe(429);
      }

      // 9. MCP read tools + resources/read
      {
        const s = makeSpyEnv(db);
        const readRes = await handleMcp(
          new Request('https://arcward.app/mcp', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Arcward-Agent-Id': 'agent:s2:reader',
              'CF-Connecting-IP': '203.0.113.90',
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 2,
              method: 'tools/call',
              params: { name: 'list_world_generators', arguments: {} },
            }),
          }),
          s.env,
        );
        expect(readRes.status).toBe(200);
        expect(s.rlMcpReadId.calls).toEqual(['mcp-r:id:agent:s2:reader']);
        expect(s.rlMcpReadIp.calls).toEqual(['mcp-r:ip:ip:203.0.113.90']);

        const blockedReadIp = await handleMcp(
          new Request('https://arcward.app/mcp', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'CF-Connecting-IP': '203.0.113.90',
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 3,
              method: 'resources/read',
              params: { uri: 'arcward://world/catalog' },
            }),
          }),
          makeSpyEnv(db, { denyMcpReadIp: 'mcp-r:ip:' }).env,
        );
        expect(blockedReadIp.status).toBe(429);
      }

      // 10. Ring of the Day shared atlas write routes (`POST /day/:date/survey` & `POST /day/:date/postcard`, #4922)
      {
        const dayDate = '2026-12-11';
        const dayNow = () => Date.UTC(2026, 11, 11, 12, 0, 0);

        const sSurvey = makeSpyEnv(db);
        const surveyRes = await handleDayAtlas(
          new Request(`https://arcward.app/day/${dayDate}/survey`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.95' },
            body: JSON.stringify({ sectorId: '0/0' }),
          }),
          sSurvey.env,
          { now: dayNow },
        );
        expect(surveyRes.status).toBe(201);
        expect(sSurvey.rlWorldId.calls).toHaveLength(1);
        expect(sSurvey.rlWorldId.calls[0]).toMatch(/^day-survey:id:p_[0-9a-f]{32}$/);
        expect(sSurvey.rlWorldIp.calls).toEqual(['day-survey:ip:ip:203.0.113.95']);

        expect(
          (
            await handleDayAtlas(
              new Request(`https://arcward.app/day/${dayDate}/survey`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.95' },
                body: JSON.stringify({ sectorId: '0/0' }),
              }),
              makeSpyEnv(db, { denyWorldIp: 'day-survey:ip:' }).env,
              { now: dayNow },
            )
          ).status,
        ).toBe(429);
        expect(
          (
            await handleDayAtlas(
              new Request(`https://arcward.app/day/${dayDate}/survey`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.95' },
                body: JSON.stringify({ sectorId: '0/0' }),
              }),
              makeSpyEnv(db, { denyWorldId: 'day-survey:id:' }).env,
              { now: dayNow },
            )
          ).status,
        ).toBe(429);

        const pngBuf = new ArrayBuffer(33);
        const png = new Uint8Array(pngBuf);
        const pngView = new DataView(pngBuf);
        png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
        pngView.setUint32(8, 13, false);
        png.set([0x49, 0x48, 0x44, 0x52], 12);
        pngView.setUint32(16, 240, false);
        pngView.setUint32(20, 135, false);

        const sCard = makeSpyEnv(db);
        const cardRes = await handleDayAtlas(
          new Request(`https://arcward.app/day/${dayDate}/postcard`, {
            method: 'POST',
            headers: { 'Content-Type': 'image/png', 'CF-Connecting-IP': '203.0.113.96' },
            body: png,
          }),
          sCard.env,
          { now: dayNow },
        );
        expect(cardRes.status).toBe(201);
        expect(sCard.rlWorldId.calls).toHaveLength(1);
        expect(sCard.rlWorldId.calls[0]).toMatch(/^day-postcard:id:p_[0-9a-f]{32}$/);
        expect(sCard.rlWorldIp.calls).toEqual(['day-postcard:ip:ip:203.0.113.96']);

        expect(
          (
            await handleDayAtlas(
              new Request(`https://arcward.app/day/${dayDate}/postcard`, {
                method: 'POST',
                headers: { 'Content-Type': 'image/png', 'CF-Connecting-IP': '203.0.113.96' },
                body: png,
              }),
              makeSpyEnv(db, { denyWorldIp: 'day-postcard:ip:' }).env,
              { now: dayNow },
            )
          ).status,
        ).toBe(429);
        expect(
          (
            await handleDayAtlas(
              new Request(`https://arcward.app/day/${dayDate}/postcard`, {
                method: 'POST',
                headers: { 'Content-Type': 'image/png', 'CF-Connecting-IP': '203.0.113.96' },
                body: png,
              }),
              makeSpyEnv(db, { denyWorldId: 'day-postcard:id:' }).env,
              { now: dayNow },
            )
          ).status,
        ).toBe(429);
      }

      // 11. POST /r/:ring/fires and POST /r/:ring/fires/:id/feed (#4927)
      {
        const s = makeSpyEnv(db);
        const lightRes = await handleSignalFires(
          new Request('https://arcward.app/r/amber-hollow/fires', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'CF-Connecting-IP': '203.0.113.95',
            },
            body: JSON.stringify({ pos: { ts0: 5, s: 12, u: 0, h: 14 } }),
          }),
          s.env,
        );
        expect(lightRes.status).toBe(201);
        expect(s.rlWorldId.calls).toHaveLength(1);
        expect(s.rlWorldId.calls[0]).toMatch(/^fires:id:p_[0-9a-f]{32}$/);
        expect(s.rlWorldIp.calls).toEqual(['fires:ip:ip:203.0.113.95']);
        const issuedCookie = (lightRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
        expect(issuedCookie).toMatch(/^arcward_id=p_[0-9a-f]{32}\.[0-9a-f]{64}$/);
        const fireId = ((await lightRes.json()) as { fire: { id: string } }).fire.id;

        expect(
          (
            await handleSignalFires(
              new Request('https://arcward.app/r/amber-hollow/fires', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'CF-Connecting-IP': '203.0.113.95',
                },
                body: JSON.stringify({ pos: { ts0: 8, s: 12, u: 0, h: 14 } }),
              }),
              makeSpyEnv(db, { denyWorldIp: 'fires:ip:' }).env,
            )
          ).status,
        ).toBe(429);

        expect(
          (
            await handleSignalFires(
              new Request(`https://arcward.app/r/amber-hollow/fires/${fireId}/feed`, {
                method: 'POST',
                headers: {
                  Cookie: issuedCookie,
                  'CF-Connecting-IP': '203.0.113.95',
                },
              }),
              makeSpyEnv(db, { denyWorldId: 'fires:id:' }).env,
            )
          ).status,
        ).toBe(429);
      }

      // 12. Shared ring repairs write route (`POST /r/:ring/repairs/:fault/work`, #4937)
      {
        const sRepair = makeSpyEnv(db);
        const members = await repairMembers(sRepair.env);
        sRepair.env.RING_REPAIR_GRANTS = members.grants;
        sRepair.env.RING_REPAIRS_DO = testCoordinator(sRepair.env).namespace;
        const repairRes = await handleRingRepairs(
          new Request('https://arcward.app/r/amber-hollow/repairs/tl-0/work?class=small', {
            method: 'POST',
            headers: {
              Cookie: members.owner,
              'Content-Type': 'application/json',
              'CF-Connecting-IP': '203.0.113.97',
            },
            body: JSON.stringify({ amount: 4 }),
          }),
          sRepair.env,
        );
        expect(repairRes.status).toBe(201);
        expect(sRepair.rlWorldId.calls).toHaveLength(1);
        expect(sRepair.rlWorldId.calls[0]).toMatch(/^ring-repairs:id:p_[0-9a-f]{32}$/);
        expect(sRepair.rlWorldIp.calls).toEqual(['ring-repairs:ip:ip:203.0.113.97']);

        expect(
          (
            await handleRingRepairs(
              new Request('https://arcward.app/r/amber-hollow/repairs/tl-0/work?class=small', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.97' },
                body: JSON.stringify({ amount: 4 }),
              }),
              makeSpyEnv(db, { denyWorldIp: 'ring-repairs:ip:' }).env,
            )
          ).status,
        ).toBe(429);
        expect(
          (
            await handleRingRepairs(
              new Request('https://arcward.app/r/amber-hollow/repairs/tl-0/work?class=small', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.97' },
                body: JSON.stringify({ amount: 4 }),
              }),
              makeSpyEnv(db, { denyWorldId: 'ring-repairs:id:' }).env,
            )
          ).status,
        ).toBe(429);
      }

      // 13. Timed push notification write routes (`/_/push/subscribe`, `/schedule`, `/schedule/:id`, `/subscription`, #4906 / #5277)
      {
        const p256dhRaw = new Uint8Array(65);
        p256dhRaw[0] = 0x04;
        p256dhRaw[1] = 1;
        const p256dh = Buffer.from(p256dhRaw)
          .toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/g, '');
        const auth = Buffer.from(new Uint8Array(16).fill(7))
          .toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/g, '');
        const endpoint = 'https://fcm.googleapis.com/fcm/send/s2-coverage-sub';

        const sPush = makeSpyEnv(db);
        const subRes = await handlePush(
          new Request('https://arcward.app/_/push/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.98' },
            body: JSON.stringify({ endpoint, keys: { p256dh, auth } }),
          }),
          sPush.env,
        );
        expect(subRes.status).toBe(201);
        expect(sPush.rlWorldId.calls).toHaveLength(1);
        expect(sPush.rlWorldId.calls[0]).toMatch(/^push:id:[0-9a-f]{32}$/);
        expect(sPush.rlWorldIp.calls).toEqual(['push:ip:ip:203.0.113.98']);

        const schedBody = {
          endpoint,
          auth,
          atMs: Date.now() + 600_000,
          template: 'eclipse',
          ring: 'amber-hollow',
          place: { kind: 'camp' },
        };
        const schedRes = await handlePush(
          new Request('https://arcward.app/_/push/schedule', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.98' },
            body: JSON.stringify(schedBody),
          }),
          makeSpyEnv(db).env,
        );
        expect(schedRes.status).toBe(201);
        const alertId = ((await schedRes.json()) as { id: string }).id;

        for (const [method, path, payload] of [
          ['POST', '/_/push/subscribe', { endpoint, keys: { p256dh, auth } }],
          ['POST', '/_/push/schedule', schedBody],
          ['DELETE', `/_/push/schedule/${alertId}`, { endpoint, auth }],
          ['DELETE', '/_/push/subscription', { endpoint, auth }],
        ] as const) {
          expect(
            (
              await handlePush(
                new Request(`https://arcward.app${path}`, {
                  method,
                  headers: {
                    'Content-Type': 'application/json',
                    'CF-Connecting-IP': '203.0.113.98',
                  },
                  body: JSON.stringify(payload),
                }),
                makeSpyEnv(db, { denyWorldIp: 'push:ip:' }).env,
              )
            ).status,
          ).toBe(429);
          expect(
            (
              await handlePush(
                new Request(`https://arcward.app${path}`, {
                  method,
                  headers: {
                    'Content-Type': 'application/json',
                    'CF-Connecting-IP': '203.0.113.98',
                  },
                  body: JSON.stringify(payload),
                }),
                makeSpyEnv(db, { denyWorldId: 'push:id:' }).env,
              )
            ).status,
          ).toBe(429);
        }
      }
    } finally {
      close();
    }
  });

  it('guarantees zero D1 writes when bindings reject on /_/obs and /_/reports', async () => {
    const batchSpy = vi.fn(async () => []);
    const obsEnv: Env = {
      ASSETS: { fetch: async () => new Response('') },
      OBS_DB: { prepare: vi.fn(), batch: batchSpy } as unknown as D1Database,
      RL_TELEMETRY_ID: {
        async limit() {
          return { success: false };
        },
      },
      RL_TELEMETRY_IP: {
        async limit() {
          return { success: true };
        },
      },
      ISOLATION_MODE: 'enforce',
      ENV: 'prod',
    };
    const obsRes = await handleObs(
      new Request('https://arcward.app/_/obs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.99' },
        body: JSON.stringify(batch([{ k: 'count', n: 'c', th: 'main', t: 1, v: 1 }], 's')),
      }),
      obsEnv,
    );
    expect(obsRes.status).toBe(429);
    expect(batchSpy).not.toHaveBeenCalled();

    const repRes = await handleReports(
      new Request('https://arcward.app/_/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/reports+json', 'CF-Connecting-IP': '203.0.113.99' },
        body: JSON.stringify([crash]),
      }),
      obsEnv,
    );
    expect(repRes.status).toBe(429);
    expect(batchSpy).not.toHaveBeenCalled();
  });
});

describe('costly public reads', () => {
  it('rejects by IP before fetching assets or rendering, but serves cached cards', async () => {
    const ip = '203.0.113.78';
    const { env, rlMcpReadIp } = makeSpyEnv({} as D1Database, { denyMcpReadIp: ip });
    const assets = vi.spyOn(env.ASSETS, 'fetch');
    const render = vi.spyOn(renderer, 'renderOgCardPng');
    const card = '/_/og/card.png';
    const get = (path: string, method = 'GET') =>
      route(
        new Request(`https://arcward.app${path}`, {
          method,
          headers: { 'CF-Connecting-IP': ip },
        }),
        env,
      );
    try {
      for (const path of ['/_fabric/source/live/README.md', '/_fabric/fork/bundle/0', card]) {
        for (const method of ['GET', 'HEAD']) {
          expect((await get(path, method)).status, path).toBe(429);
        }
      }
      expect(assets).not.toHaveBeenCalled();
      expect(render).not.toHaveBeenCalled();
      vi.stubGlobal('caches', { default: { match: async () => new Response('cached') } });
      expect(await (await get(card)).text()).toBe('cached');
      expect(rlMcpReadIp.calls).toHaveLength(6);
    } finally {
      render.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('Fabric write routes consult both bindings', () => {
  const code = '00000000-0000-4000-8000-000000000000';
  it.each([
    ['/_fabric/pull-requests', 'fabric:new:ip:203.0.113.61'],
    ['/_fabric/inbox', 'fabric:new:ip:203.0.113.61'],
    [`/_fabric/inbox/${code}`, `fabric:thread:${code}`],
  ])('POST %s stops before D1 when either binding denies', async (path, identity) => {
    const { db, close } = makeFullSqliteD1();
    try {
      const prepare = vi.spyOn(db, 'prepare');
      for (const deny of [{ denyWorldId: 'fabric:' }, { denyWorldIp: 'fabric:' }]) {
        const { env, rlWorldId, rlWorldIp } = makeSpyEnv(db, deny);
        const response = await route(
          new Request(`https://arcward.app${path}`, {
            method: 'POST',
            headers: { 'CF-Connecting-IP': '203.0.113.61' },
            body: 'hello',
          }),
          env,
        );
        expect(response.status).toBe(429);
        expect(rlWorldId.calls).toEqual([identity]);
        expect(rlWorldIp.calls).toEqual(['fabric:ip:203.0.113.61']);
        expect(prepare).not.toHaveBeenCalled();
      }
    } finally {
      close();
    }
  });
});

describe('POST /_/report (player reports, #5898) consults both bindings', () => {
  const seedBuild = async (db: D1Database) => {
    await db
      .prepare(
        `INSERT INTO shared_edit_ops (ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action,
           entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
         VALUES ('amber-hollow', 1, 1, 0, 0, 0, 'build', 'place', 'wall-1', 'op-1', 'p_x', 'human', 1, 1, 0, '{}')`,
      )
      .run();
  };
  const report = (env: Env, ip: string) =>
    handlePlayerReport(
      new Request('https://arcward.app/_/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({
          kind: 'build',
          ringKey: 'amber-hollow',
          targetId: 'wall-1',
          reason: 'spam',
        }),
      }),
      env,
    );
  const count = async (db: D1Database) =>
    Number(
      (await db.prepare('SELECT COUNT(*) AS n FROM player_reports').first<{ n: number }>())?.n ?? 0,
    );

  it('asks the identity and IP bindings, and stores nothing when either says no', async () => {
    for (const deny of [undefined, 'id', 'ip'] as const) {
      const { db, close } = makeFullSqliteD1();
      try {
        await seedBuild(db);
        const spy = makeSpyEnv(db, {
          ...(deny === 'id' ? { denyWorldId: 'player-report:id:' } : {}),
          ...(deny === 'ip' ? { denyWorldIp: 'player-report:ip:' } : {}),
        });
        const res = await report(
          spy.env,
          `203.0.113.${deny === undefined ? 1 : deny === 'id' ? 2 : 3}`,
        );
        expect(spy.rlWorldId.calls.some((k) => k.startsWith('player-report:id:p_'))).toBe(true);
        expect(spy.rlWorldIp.calls.some((k) => k.startsWith('player-report:ip:'))).toBe(true);
        expect(res.status).toBe(deny === undefined ? 201 : 429);
        expect(await count(db)).toBe(deny === undefined ? 1 : 0);
      } finally {
        close();
      }
    }
  });
});

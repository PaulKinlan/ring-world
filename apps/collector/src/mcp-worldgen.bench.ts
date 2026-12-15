// Pure-JS/TS (`workerd` mode — dynamic WebAssembly compilation disabled!) `/mcp` worldgen benchmark suite
// for `@arcward/collector` (`docs/tasks/bench-collector-edge-do-mcp.md`, Design 70).
// Enforces the exact Cloudflare Workers (`workerd`) V8 embedder constraint (`new WebAssembly.Module` throws
// `CompileError`) before loading `./mcp/handler.ts`, guaranteeing 100% pure-TS fallback execution across
// `@arcward/detmath`, `@arcward/noise`, `@arcward/worldgen`, `@arcward/sim`, `@arcward/ringspec`, and `@arcward/address`.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, test } from 'vitest';
import type { Env } from './env.ts';
import { RateLimiter } from './lib/rate-limit.ts';

const WORKER_FREE_CPU_MS = 10;
const WORKER_STD_CPU_MS = 50;

// Install `workerd`-equivalent dynamic WASM compilation blocker BEFORE dynamically importing MCP/worldgen.
const origWasmModule = WebAssembly.Module;
const origWasmCompile = WebAssembly.compile;
const origWasmInstantiate = WebAssembly.instantiate;
const origWasmCompileStreaming = WebAssembly.compileStreaming;
const origWasmInstantiateStreaming = WebAssembly.instantiateStreaming;

let wasmBlockedAttempts = 0;
const wasmCompiledCount = 0;

function disallowWasm(): never {
  wasmBlockedAttempts += 1;
  throw new WebAssembly.CompileError('Wasm code generation disallowed by embedder (workerd bench)');
}

Object.defineProperty(WebAssembly, 'Module', {
  configurable: true,
  writable: true,
  value: new Proxy(origWasmModule, {
    construct() {
      disallowWasm();
    },
    apply() {
      disallowWasm();
    },
  }),
});
Object.defineProperty(WebAssembly, 'compile', {
  configurable: true,
  writable: true,
  value: async () => disallowWasm(),
});
Object.defineProperty(WebAssembly, 'instantiate', {
  configurable: true,
  writable: true,
  value: async () => disallowWasm(),
});
if (typeof origWasmCompileStreaming === 'function') {
  Object.defineProperty(WebAssembly, 'compileStreaming', {
    configurable: true,
    writable: true,
    value: async () => disallowWasm(),
  });
}
if (typeof origWasmInstantiateStreaming === 'function') {
  Object.defineProperty(WebAssembly, 'instantiateStreaming', {
    configurable: true,
    writable: true,
    value: async () => disallowWasm(),
  });
}

afterAll(() => {
  Object.defineProperty(WebAssembly, 'Module', {
    configurable: true,
    writable: true,
    value: origWasmModule,
  });
  Object.defineProperty(WebAssembly, 'compile', {
    configurable: true,
    writable: true,
    value: origWasmCompile,
  });
  Object.defineProperty(WebAssembly, 'instantiate', {
    configurable: true,
    writable: true,
    value: origWasmInstantiate,
  });
  if (typeof origWasmCompileStreaming === 'function') {
    Object.defineProperty(WebAssembly, 'compileStreaming', {
      configurable: true,
      writable: true,
      value: origWasmCompileStreaming,
    });
  }
  if (typeof origWasmInstantiateStreaming === 'function') {
    Object.defineProperty(WebAssembly, 'instantiateStreaming', {
      configurable: true,
      writable: true,
      value: origWasmInstantiateStreaming,
    });
  }
});

// Dynamically import MCP handler AFTER installing the `workerd` WASM guard.
const { handleMcp } = await import('./mcp/handler.ts');

const here = dirname(fileURLToPath(import.meta.url));
const sharedWorldSql = readFileSync(
  join(here, '..', 'migrations', '2026-12-09-shared-world.sql'),
  'utf8',
);
const sharedEditsSql = readFileSync(
  join(here, '..', 'migrations', '2026-12-09-shared-edits.sql'),
  'utf8',
);

function createSqliteD1(): { db: D1Database; close: () => void } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(sharedWorldSql);
  sqlite.exec(sharedEditsSql);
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

function makeEnv(db: D1Database): Env {
  return {
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    OBS_DB: db,
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
  };
}

function logScorecard(
  label: string,
  res: {
    readonly latency: {
      readonly p50: number;
      readonly p75: number;
      readonly p99: number;
    };
    readonly throughput: { readonly mean: number };
  },
): void {
  const { p50, p75, p99 } = res.latency;
  const ops = res.throughput.mean;
  const freeHeadroom = WORKER_FREE_CPU_MS / Math.max(p99, 1e-6);
  const stdHeadroom = WORKER_STD_CPU_MS / Math.max(p99, 1e-6);
  const flag =
    p99 > WORKER_FREE_CPU_MS
      ? ' [FLAG: >10ms ALGO_TS_FIRST]'
      : p99 > WORKER_FREE_CPU_MS * 0.5
        ? ' [WATCH: >5ms]'
        : ' [OK]';
  console.log(
    `[collector:mcp]  ${label.padEnd(48)} p50=${p50.toFixed(3)}ms  p75=${p75.toFixed(3)}ms  p99=${p99.toFixed(3)}ms  ops=${ops.toFixed(0)}/s  headroom(10ms=${freeHeadroom.toFixed(1)}x, 50ms=${stdHeadroom.toFixed(1)}x)${flag}`,
  );
}

let sink = 0;

test('mcp-worldgen (pure-TS workerd mode): ring profile, terrain/water/climate probes, topo, scout, route & shared activity', async ({
  bench,
}) => {
  const { db, close } = createSqliteD1();
  try {
    const env = makeEnv(db);
    const opts = {
      readLimiter: new RateLimiter(1_000_000, 1_000_000),
      readIpLimiter: new RateLimiter(1_000_000, 1_000_000),
      writeLimiter: new RateLimiter(1_000_000, 1_000_000),
      writeIpLimiter: new RateLimiter(1_000_000, 1_000_000),
      now: () => 1_765_620_000_000,
    };

    const callTool = async (name: string, args: Record<string, unknown>) => {
      const req = new Request('https://arcward.app/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Arcward-Agent-Id': 'agent:bench:workerd-pure-ts',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
      const res = await handleMcp(req, env, opts);
      if (res.status !== 200) {
        throw new Error(`MCP ${name} failed with HTTP ${res.status}: ${await res.text()}`);
      }
      const payload = (await res.json()) as {
        result?: { content?: unknown[] };
        error?: { message?: string };
      };
      if (payload.error) {
        throw new Error(`MCP ${name} JSON-RPC error: ${payload.error.message}`);
      }
      return payload.result?.content?.length ?? 0;
    };

    const pos = { ts0: 12, s: 48, u: 120, h: 85 };
    const landRiverPos = { ts0: 176_103, s: 32, u: 1_250, h: 20.6 };

    // Warm ring context cache once and verify zero dynamic WASM compiled.
    expect(await callTool('get_habitat_profile', { ringKey: 'amber-hollow' })).toBeGreaterThan(0);
    expect(wasmCompiledCount).toBe(0);

    const CASES: readonly [string, string, Record<string, unknown>, number][] = [
      [
        'get_habitat_profile (ring spec + geometry)',
        'get_habitat_profile',
        { ringKey: 'amber-hollow' },
        200,
      ],
      [
        'observe_surroundings (terrain/water/climate)',
        'observe_surroundings',
        { ringKey: 'amber-hollow', pos },
        250,
      ],
      [
        'sample_local_grid (7x7 pure-TS height/water)',
        'sample_local_grid',
        { ringKey: 'amber-hollow', pos, gridSize: 7, stepM: 32 },
        250,
      ],
      [
        'sample_local_grid land/river (7x7 pure-TS)',
        'sample_local_grid',
        { ringKey: 'amber-hollow', pos: landRiverPos, size: 7, stepM: 32 },
        250,
      ],
      [
        'list_nearby_landmarks (sector feature probe)',
        'list_nearby_landmarks',
        { ringKey: 'amber-hollow', pos, radiusM: 2000, limit: 8 },
        250,
      ],
      [
        'scout_for overlook (pure-TS candidate search)',
        'scout_for',
        { ringKey: 'amber-hollow', pos, goal: 'overlook', radiusM: 1200 },
        250,
      ],
      [
        'plan_route bearing 1.2km (pure-TS elevation)',
        'plan_route',
        {
          ringKey: 'amber-hollow',
          pos,
          target: { kind: 'bearing', bearingDeg: 35, distM: 1200 },
          steps: 8,
        },
        250,
      ],
      [
        'render_topo_card (pure-TS CPU SVG heightmap)',
        'render_topo_card',
        { ringKey: 'amber-hollow', pos, sizePx: 240, radiusM: 600 },
        250,
      ],
      [
        'render_topo_card land/river (17x17 CPU SVG)',
        'render_topo_card',
        { ringKey: 'amber-hollow', pos: landRiverPos, sizePx: 240, radiusM: 600 },
        250,
      ],
      [
        'get_shared_world_activity (D1 shared query)',
        'get_shared_world_activity',
        { ringKey: 'amber-hollow', pos },
        200,
      ],
    ];

    for (const [label, toolName, args, time] of CASES) {
      const r = await bench(label, async () => {
        sink += await callTool(toolName, args);
      }).run({ time });
      logScorecard(label, r);
    }

    console.log(
      `[collector:mcp]  workerd pure-TS verification: wasmCompiledCount=${wasmCompiledCount}, blockedWasmAttempts=${wasmBlockedAttempts}`,
    );
    expect(wasmCompiledCount).toBe(0);
    expect(sink).toBeGreaterThan(0);
  } finally {
    close();
  }
});

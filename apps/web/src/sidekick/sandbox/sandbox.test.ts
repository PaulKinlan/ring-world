import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import {
  BLUEPRINT_GRID_M,
  BLUEPRINT_MAX_FOOTPRINT_M,
  BLUEPRINT_MAX_HEIGHT_M,
  BLUEPRINT_MAX_PARTS,
  BLUEPRINT_STEP_H_M,
  type Blueprint,
  type BlueprintPart,
  BUILDING_PART_KINDS,
  buildGuestFinalizeScript,
  buildGuestLockdownScript,
  createLayoutWorkerHost,
  createQuickJsRuntimeAdapter,
  deepFreeze,
  isBlueprint,
  type LayoutWorkerHost,
  type LayoutWorkerRequest,
  type LayoutWorkerResponse,
  measureUtf8Bytes,
  OUTPUT_TOO_LARGE_SENTINEL,
  type PreparedSandboxInput,
  prepareSandboxInput,
  type QuickJsContextLike,
  type QuickJsEvalResultLike,
  type QuickJsHandleLike,
  type QuickJsModuleLoader,
  type QuickJsRuntimeLike,
  type QuickJsWasmModuleLike,
  type RunLayoutScriptOptions,
  type RunLayoutScriptRequest,
  runLayoutScript,
  SANDBOX_MAX_MEMORY_BYTES,
  SANDBOX_MAX_OUTPUT_BYTES,
  SANDBOX_MAX_PARTS,
  SANDBOX_MAX_SOURCE_BYTES,
  SANDBOX_MAX_STACK_BYTES,
  SANDBOX_MAX_WALL_MS,
  SANDBOX_TOO_BIG_MESSAGE,
  type SandboxBlueprintErrorCode,
  type SandboxBlueprintValidation,
  type SandboxCatalogEntry,
  type SandboxErrorCode,
  type SandboxEvalOptions,
  type SandboxEvalResult,
  type SandboxInput,
  type SandboxResult,
  type SandboxRuntimeAdapter,
  type SandboxSiteInput,
  type SandboxTiming,
  userMessageForError,
  validateSandboxBlueprint,
} from './index.ts';
import { SANDBOX_COLD_START_GRACE_MS } from './limits.ts';
import { quickJsRuntimeLoader } from './quickjs-engine.ts';

const SANDBOX_DIR = import.meta.dirname;
const WEB_SRC_DIR = resolve(SANDBOX_DIR, '../..');

function makeFlatSiteInput(
  footprintS = 16,
  footprintU = 16,
  overrides: Partial<SandboxSiteInput> = {},
): SandboxInput {
  const colsS = footprintS / BLUEPRINT_GRID_M;
  const colsU = footprintU / BLUEPRINT_GRID_M;
  const cells = colsS * colsU;
  const catalog: SandboxCatalogEntry[] = BUILDING_PART_KINDS.map((kind) => ({
    kind,
    materials: 4,
  }));
  return {
    site: {
      footprintM: [footprintS, footprintU],
      gridM: BLUEPRINT_GRID_M,
      stepHM: BLUEPRINT_STEP_H_M,
      colsS,
      colsU,
      groundH: Array.from({ length: cells }, () => 12),
      waterCells: Array.from({ length: cells }, () => false),
      seed: 0x1234abcd,
      ...overrides,
    },
    catalog,
    numbers: { houses: 3, radius: 6, height: 3 },
  };
}

/**
 * Test-only isolated `node:vm` adapter driving the exact 3-step guest isolation
 * (`buildGuestLockdownScript` -> user source -> `buildGuestFinalizeScript`)
 * so unit tests execute real JS layout scripts and hostile escape attempts end-to-end
 * without depending on `#7193` QuickJS WASM yet. Never shipped in production bundles.
 */
function createNodeVmTestRuntime(): SandboxRuntimeAdapter {
  return {
    name: 'node-vm-test',
    async evalLayout(options: SandboxEvalOptions): Promise<SandboxEvalResult> {
      const t0 = Date.now();
      const context = vm.createContext(Object.create(null), {
        codeGeneration: { strings: false, wasm: false },
      });
      try {
        vm.runInContext(buildGuestLockdownScript(options.inputJson), context, {
          filename: 'sandbox-lockdown.js',
          timeout: options.timeoutMs,
        });
        const userVal = vm.runInContext(`'use strict';\n${options.source}`, context, {
          filename: 'layout.js',
          timeout: options.timeoutMs,
        });
        const finalJson = vm.runInContext(
          buildGuestFinalizeScript(options.maxOutputBytes),
          context,
          {
            filename: 'sandbox-finalize.js',
            timeout: options.timeoutMs,
          },
        );
        const runMs = Math.max(0, Date.now() - t0);
        if (typeof finalJson === 'string' && finalJson.length > 0) {
          return { ok: true, outputJson: finalJson, runMs };
        }
        if (userVal && typeof userVal === 'object') {
          const directJson = JSON.stringify(userVal);
          if (directJson.length > options.maxOutputBytes) {
            return {
              ok: false,
              code: 'output_too_large',
              detail: OUTPUT_TOO_LARGE_SENTINEL,
              runMs,
            };
          }
          return { ok: true, outputJson: directJson, runMs };
        }
        return {
          ok: false,
          code: 'runtime_error',
          detail: 'layout script did not return a blueprint',
          runMs,
        };
      } catch (err) {
        const runMs = Math.max(0, Date.now() - t0);
        const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        if (detail.includes(OUTPUT_TOO_LARGE_SENTINEL)) {
          return { ok: false, code: 'output_too_large', detail, runMs };
        }
        const lower = detail.toLowerCase();
        if (lower.includes('timed out') || lower.includes('interrupted')) {
          return { ok: false, code: 'timeout', detail, runMs };
        }
        if (
          lower.includes('out of memory') ||
          lower.includes('allocation') ||
          lower.includes('maximum call stack') ||
          lower.includes('stack overflow')
        ) {
          return { ok: false, code: 'memory_limit', detail, runMs };
        }
        return { ok: false, code: 'runtime_error', detail, runMs };
      }
    },
  };
}

interface FakeWorkerHarness {
  readonly created: number;
  readonly terminated: number;
  readonly requests: LayoutWorkerRequest[];
  createWorker(): Worker;
}

function createFakeWorkerHarness(
  host: LayoutWorkerHost,
  behavior: {
    readonly hang?: boolean;
    readonly emitError?: string;
    readonly emitMessageError?: boolean;
    readonly overrideResponse?: (req: LayoutWorkerRequest) => unknown;
  } = {},
): FakeWorkerHarness {
  let created = 0;
  let terminated = 0;
  const requests: LayoutWorkerRequest[] = [];

  return {
    get created() {
      return created;
    },
    get terminated() {
      return terminated;
    },
    requests,
    createWorker(): Worker {
      created++;
      let isTerminated = false;
      const listeners = new Map<string, Set<(ev: Event) => void>>();

      const emit = (type: string, ev: Event) => {
        if (isTerminated) return;
        const set = listeners.get(type);
        if (!set) return;
        for (const fn of [...set]) fn(ev);
      };

      const fake = {
        addEventListener(type: string, fn: (ev: Event) => void) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(type: string, fn: (ev: Event) => void) {
          listeners.get(type)?.delete(fn);
        },
        postMessage(msg: unknown) {
          requests.push(msg as LayoutWorkerRequest);
          if (behavior.hang) return;
          if (behavior.emitError !== undefined) {
            queueMicrotask(() => {
              emit('error', { message: behavior.emitError } as unknown as Event);
            });
            return;
          }
          if (behavior.emitMessageError) {
            queueMicrotask(() => {
              emit('messageerror', {} as Event);
            });
            return;
          }
          if (behavior.overrideResponse) {
            const payload = behavior.overrideResponse(msg as LayoutWorkerRequest);
            queueMicrotask(() => {
              emit('message', { data: payload } as MessageEvent);
            });
            return;
          }
          void host.handleRequest(msg).then((res: LayoutWorkerResponse) => {
            emit('message', { data: res } as MessageEvent);
          });
        },
        terminate() {
          if (!isTerminated) {
            isTerminated = true;
            terminated++;
          }
        },
      };
      return fake as unknown as Worker;
    },
  };
}

const SIMPLE_STONE_SCRIPT =
  'function layout() { return { v: 1, footprintM: [2, 2], parts: [{ kind: "stone-wall", s: 0, u: 0, h: 0, rot: 0 }] }; }';

describe('sidekick layout sandbox (#7196, Design 77 §6)', () => {
  describe('contract mirror and limits', () => {
    it('matches Design 77 §3 and §6 cap constants', () => {
      expect(BLUEPRINT_GRID_M).toBe(2);
      expect(BLUEPRINT_STEP_H_M).toBe(1.5);
      expect(BLUEPRINT_MAX_PARTS).toBe(512);
      expect(BLUEPRINT_MAX_FOOTPRINT_M).toBe(64);
      expect(BLUEPRINT_MAX_HEIGHT_M).toBe(32);
      expect(SANDBOX_MAX_SOURCE_BYTES).toBe(24 * 1024);
      expect(SANDBOX_MAX_WALL_MS).toBe(1_500);
      expect(SANDBOX_MAX_MEMORY_BYTES).toBe(32 * 1024 * 1024);
      expect(SANDBOX_MAX_STACK_BYTES).toBe(512 * 1024);
      expect(SANDBOX_MAX_PARTS).toBe(512);
      expect(SANDBOX_MAX_OUTPUT_BYTES).toBe(256 * 1024);
      expect(SANDBOX_TOO_BIG_MESSAGE).toBe('the layout was too big');

      const limitCodes: SandboxErrorCode[] = [
        'source_too_large',
        'timeout',
        'memory_limit',
        'part_limit',
        'output_too_large',
      ];
      for (const code of limitCodes) {
        expect(userMessageForError(code)).toBe(SANDBOX_TOO_BIG_MESSAGE);
      }
      expect(userMessageForError('aborted')).toContain('stopped');
      expect(userMessageForError('engine_unavailable')).toContain('unavailable');
      expect(userMessageForError('runtime_error')).toContain('failed');
    });

    it('clones exactly the coordinates checked for grid and span bounds', () => {
      let reads = 0;
      const part = {
        kind: 'stone-wall',
        get s() {
          return reads++ === 0 ? 0 : 1000;
        },
        u: 0,
        h: 0,
        rot: 0,
      };
      const result = validateSandboxBlueprint({ v: 1, parts: [part], footprintM: [2, 2] });
      expect(result.ok && result.blueprint.parts[0]?.s).toBe(0);
      expect(reads).toBe(1);
    });

    it('returns core-compatible clones across the full catalogue and checks the last part again', () => {
      const parts = Array.from({ length: BLUEPRINT_MAX_PARTS }, (_, i) => ({
        kind: BUILDING_PART_KINDS[i % BUILDING_PART_KINDS.length],
        s: i % 8,
        u: Math.floor(i / 8) % 8,
        h: Math.floor(i / 64),
        rot: i % 4,
        ...(i % 2 ? { mat: i } : {}),
      }));
      const input = { v: 1, parts, footprintM: [16, 16] };
      const result = validateSandboxBlueprint(input);
      expect(result.ok && isBlueprint(result.blueprint)).toBe(true);
      expect(result.ok && result.blueprint).toStrictEqual(input);
      Object.defineProperty(parts.at(-1), 'extra', { value: true, enumerable: true });
      expect(validateSandboxBlueprint(input)).toMatchObject({ ok: false, code: 'invalid_output' });
    });

    it('validates and deep-clones good blueprints while rejecting malformed and oversized outputs', () => {
      const part: BlueprintPart = { kind: 'stone-wall', s: -1, u: 0, h: 0, rot: 2, mat: 1 };
      const good: Blueprint = { v: 1, parts: [part], footprintM: [2, 2], tags: ['cottage'] };

      const valid: SandboxBlueprintValidation = validateSandboxBlueprint(good);
      expect(valid.ok).toBe(true);
      expect(isBlueprint(good)).toBe(true);
      if (valid.ok) {
        expect(valid.blueprint).toEqual(good);
        expect(valid.blueprint).not.toBe(good);
        expect(valid.blueprint.parts[0]).not.toBe(part);
      }

      // 512 parts allowed, 513 rejected with part_limit.
      const maxParts = Array.from({ length: 512 }, (_, i) => ({
        kind: 'stone-wall' as const,
        s: i % 16,
        u: Math.floor(i / 16) % 16,
        h: Math.floor(i / 256),
        rot: 0 as const,
      }));
      expect(validateSandboxBlueprint({ v: 1, parts: maxParts, footprintM: [32, 32] }).ok).toBe(
        true,
      );
      const tooMany = validateSandboxBlueprint({
        v: 1,
        parts: [...maxParts, part],
        footprintM: [32, 32],
      });
      expect(tooMany.ok).toBe(false);
      if (!tooMany.ok) {
        const code: SandboxBlueprintErrorCode = tooMany.code;
        expect(code).toBe('part_limit');
      }

      // Sparse arrays, extra fields, non-plain prototypes, NaN/huge coords, height > 32m.
      const sparseParts = new Array<BlueprintPart>(2);
      sparseParts[0] = part;
      class CustomBp {
        v = 1;
        parts = [part];
        footprintM = [2, 2];
      }
      const badCases: unknown[] = [
        null,
        [],
        new CustomBp(),
        { ...good, v: 2 },
        { ...good, source: 'evil()' },
        { ...good, parts: [] },
        { ...good, parts: sparseParts },
        { ...good, footprintM: [66, 2] },
        { ...good, footprintM: [3, 2] },
        { ...good, tags: [123] },
        { ...good, parts: [{ ...part, kind: 'laser-cannon' }] },
        { ...good, parts: [{ ...part, s: Number.NaN }] },
        { ...good, parts: [{ ...part, s: 1000 }] },
        { ...good, parts: [{ ...part, h: 22 }] },
        { ...good, parts: [{ ...part, rot: 4 }] },
        { ...good, parts: [{ ...part, mat: -1 }] },
        { ...good, parts: [{ ...part, extra: true }] },
        {
          v: 1,
          footprintM: [4, 4],
          parts: [
            { kind: 'stone-wall', s: 0, u: 0, h: 0, rot: 0 },
            { kind: 'stone-wall', s: 4, u: 0, h: 0, rot: 0 },
          ],
        },
      ];
      // The sandbox is stricter than core's wire-shape guard (plain objects, grid bounds,
      // parts inside the footprint), so check its own validator.
      for (const candidate of badCases) {
        expect(validateSandboxBlueprint(candidate).ok).toBe(false);
      }
    });
  });

  describe('pre-spawn input and source size validation', () => {
    it('deep-freezes site input and rejects invalid site grids before spawning a worker', async () => {
      const raw = makeFlatSiteInput(8, 8);
      const prepared: PreparedSandboxInput = prepareSandboxInput(raw);
      expect(prepared.ok).toBe(true);
      if (prepared.ok) {
        expect(Object.isFrozen(prepared.input)).toBe(true);
        expect(Object.isFrozen(prepared.input.site)).toBe(true);
        expect(Object.isFrozen(prepared.input.site.groundH)).toBe(true);
        expect(Object.isFrozen(prepared.input.site.waterCells)).toBe(true);
        expect(Object.isFrozen(prepared.input.catalog)).toBe(true);
        expect(Object.isFrozen(prepared.input.numbers)).toBe(true);
      }

      const nested = deepFreeze({ a: [{ b: 1 }] });
      expect(Object.isFrozen(nested.a[0])).toBe(true);

      const host = createLayoutWorkerHost(async () => createNodeVmTestRuntime());
      const workers = createFakeWorkerHarness(host);

      const badSite = makeFlatSiteInput(8, 8, { groundH: [Number.NaN] });
      const res = await runLayoutScript(
        { source: SIMPLE_STONE_SCRIPT, input: badSite },
        { createWorker: () => workers.createWorker() },
      );
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe('invalid_input');
      expect(workers.created).toBe(0);
    });

    it('rejects source > 24 KB (including multi-byte UTF-8) before spawning any worker', async () => {
      const host = createLayoutWorkerHost(async () => createNodeVmTestRuntime());
      const workers = createFakeWorkerHarness(host);
      const input = makeFlatSiteInput(8, 8);

      // 24 KiB + 1 ASCII byte.
      const overAscii = 'a'.repeat(SANDBOX_MAX_SOURCE_BYTES + 1);
      expect(measureUtf8Bytes(overAscii)).toBe(SANDBOX_MAX_SOURCE_BYTES + 1);
      const resAscii = await runLayoutScript(
        { source: overAscii, input },
        { createWorker: () => workers.createWorker() },
      );
      expect(resAscii.ok).toBe(false);
      if (!resAscii.ok) {
        expect(resAscii.code).toBe('source_too_large');
        expect(resAscii.message).toBe(SANDBOX_TOO_BIG_MESSAGE);
      }
      expect(workers.created).toBe(0);

      // Multi-byte UTF-8: '€' is 3 bytes; 8193 chars = 24,579 UTF-8 bytes even though .length = 8196.
      const overUtf8 = `// ${'€'.repeat(8193)}`;
      expect(overUtf8.length).toBeLessThan(SANDBOX_MAX_SOURCE_BYTES);
      expect(measureUtf8Bytes(overUtf8)).toBeGreaterThan(SANDBOX_MAX_SOURCE_BYTES);
      const resUtf8 = await runLayoutScript(
        { source: overUtf8, input },
        { createWorker: () => workers.createWorker() },
      );
      expect(resUtf8.ok).toBe(false);
      if (!resUtf8.ok) {
        expect(resUtf8.code).toBe('source_too_large');
        expect(resUtf8.message).toBe(SANDBOX_TOO_BIG_MESSAGE);
      }
      expect(workers.created).toBe(0);

      // Exactly 24 KiB UTF-8 passes the pre-check and runs.
      const padding = ' '.repeat(SANDBOX_MAX_SOURCE_BYTES - measureUtf8Bytes(SIMPLE_STONE_SCRIPT));
      const exact24k = `${SIMPLE_STONE_SCRIPT}${padding}`;
      expect(measureUtf8Bytes(exact24k)).toBe(SANDBOX_MAX_SOURCE_BYTES);
      const resExact = await runLayoutScript(
        { source: exact24k, input },
        { createWorker: () => workers.createWorker() },
      );
      expect(resExact.ok).toBe(true);
      expect(workers.created).toBe(1);
      expect(workers.terminated).toBe(1);
    });
  });

  describe('ephemeral worker lifecycle, timeout, abort, and defense-in-depth', () => {
    it('creates a fresh worker per call, clamps limits, and always terminates', async () => {
      const host = createLayoutWorkerHost(async () => createNodeVmTestRuntime());
      const workers = createFakeWorkerHarness(host);
      const input = makeFlatSiteInput(8, 8);

      const req: RunLayoutScriptRequest = { source: SIMPLE_STONE_SCRIPT, input };
      const opts: RunLayoutScriptOptions = {
        timeoutMs: 99_999,
        memoryLimitBytes: 512 * 1024 * 1024,
        createWorker: () => workers.createWorker(),
      };
      const r1: SandboxResult = await runLayoutScript(req, opts);
      const r2: SandboxResult = await runLayoutScript(req, opts);

      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);
      expect(workers.created).toBe(2);
      expect(workers.terminated).toBe(2);
      expect(workers.requests[0]?.timeoutMs).toBe(SANDBOX_MAX_WALL_MS);
      expect(workers.requests[0]?.memoryLimitBytes).toBe(SANDBOX_MAX_MEMORY_BYTES);
      if (r1.ok) {
        const timing: SandboxTiming = r1.timing;
        expect(timing.coldStartMs).toBeGreaterThanOrEqual(0);
        expect(timing.runMs).toBeGreaterThanOrEqual(0);
        expect(timing.totalMs).toBeGreaterThanOrEqual(0);
      }
    });

    it('hard-terminates a hanging worker when the wall-clock timeout elapses', async () => {
      const host = createLayoutWorkerHost(async () => createNodeVmTestRuntime());
      const workers = createFakeWorkerHarness(host, { hang: true });

      const timeoutMs = 40;
      vi.useFakeTimers();
      let res: SandboxResult;
      try {
        const pending = runLayoutScript(
          { source: 'while (true) {}', input: makeFlatSiteInput(8, 8) },
          { timeoutMs, createWorker: () => workers.createWorker() },
        );
        await vi.advanceTimersByTimeAsync(timeoutMs + SANDBOX_COLD_START_GRACE_MS - 1);
        expect(workers.terminated).toBe(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(workers.terminated).toBe(1);
        res = await pending;
      } finally {
        vi.useRealTimers();
      }

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('timeout');
        expect(res.message).toBe(SANDBOX_TOO_BIG_MESSAGE);
      }
      expect(workers.created).toBe(1);
      expect(workers.terminated).toBe(1);
    });

    it('terminates on AbortSignal before or during execution and on worker errors', async () => {
      const host = createLayoutWorkerHost(async () => createNodeVmTestRuntime());
      const input = makeFlatSiteInput(8, 8);

      const preAborted = new AbortController();
      preAborted.abort();
      const workers0 = createFakeWorkerHarness(host);
      const res0 = await runLayoutScript(
        { source: SIMPLE_STONE_SCRIPT, input },
        { signal: preAborted.signal, createWorker: () => workers0.createWorker() },
      );
      expect(res0.ok).toBe(false);
      if (!res0.ok) expect(res0.code).toBe('aborted');
      expect(workers0.created).toBe(0);

      const midAbort = new AbortController();
      const workers1 = createFakeWorkerHarness(host, { hang: true });
      const pending = runLayoutScript(
        { source: 'while (true) {}', input },
        { timeoutMs: 1_500, signal: midAbort.signal, createWorker: () => workers1.createWorker() },
      );
      queueMicrotask(() => midAbort.abort());
      const res1 = await pending;
      expect(res1.ok).toBe(false);
      if (!res1.ok) expect(res1.code).toBe('aborted');
      expect(workers1.created).toBe(1);
      expect(workers1.terminated).toBe(1);

      const errWorkers = createFakeWorkerHarness(host, { emitError: 'OOM trap' });
      const resErr = await runLayoutScript(
        { source: SIMPLE_STONE_SCRIPT, input },
        { createWorker: () => errWorkers.createWorker() },
      );
      expect(resErr.ok).toBe(false);
      if (!resErr.ok) expect(resErr.code).toBe('worker_error');
      expect(errWorkers.terminated).toBe(1);

      const msgErrWorkers = createFakeWorkerHarness(host, { emitMessageError: true });
      const resMsgErr = await runLayoutScript(
        { source: SIMPLE_STONE_SCRIPT, input },
        { createWorker: () => msgErrWorkers.createWorker() },
      );
      expect(resMsgErr.ok).toBe(false);
      if (!resMsgErr.ok) expect(resMsgErr.code).toBe('worker_error');
      expect(msgErrWorkers.terminated).toBe(1);

      // Defense in depth: compromised worker tries to return > 512 parts directly.
      const hostileWorkers = createFakeWorkerHarness(host, {
        overrideResponse: (req) => ({
          v: 1,
          type: 'result',
          id: req.id,
          ok: true,
          coldStartMs: 1,
          runMs: 1,
          blueprint: {
            v: 1,
            footprintM: [64, 64],
            parts: Array.from({ length: 513 }, () => ({
              kind: 'stone-wall',
              s: 0,
              u: 0,
              h: 0,
              rot: 0,
            })),
          },
        }),
      });
      const resHostile = await runLayoutScript(
        { source: SIMPLE_STONE_SCRIPT, input },
        { createWorker: () => hostileWorkers.createWorker() },
      );
      expect(resHostile.ok).toBe(false);
      if (!resHostile.ok) {
        expect(resHostile.code).toBe('part_limit');
        expect(resHostile.message).toBe(SANDBOX_TOO_BIG_MESSAGE);
      }
      expect(hostileWorkers.terminated).toBe(1);
    });
  });

  describe('security isolation against hostile scripts (Task steps 1 & 3)', () => {
    async function runInTestVm(source: string, timeoutMs = 120): Promise<SandboxResult> {
      const host = createLayoutWorkerHost(async () => createNodeVmTestRuntime());
      const workers = createFakeWorkerHarness(host);
      const res = await runLayoutScript(
        { source, input: makeFlatSiteInput(16, 16) },
        { timeoutMs, createWorker: () => workers.createWorker() },
      );
      expect(workers.terminated).toBe(workers.created);
      return res;
    }

    it('stops infinite loops cleanly with timeout', async () => {
      const res = await runInTestVm('while (true) {}', 50);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('timeout');
        expect(res.message).toBe(SANDBOX_TOO_BIG_MESSAGE);
      }
    });

    it('rejects recursive stack overflow / allocation failures cleanly', async () => {
      const res = await runInTestVm('function f() { return f(); } f();', 200);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('memory_limit');
        expect(res.message).toBe(SANDBOX_TOO_BIG_MESSAGE);
      }
    });

    it('blocks prototype pollution, brace-injection, and frozen site mutation attempts', async () => {
      const protoAttack = await runInTestVm(`
        function layout() {
          Object.prototype.polluted = "yes";
          return { v: 1, footprintM: [2, 2], parts: [{ kind: "stone-wall", s: 0, u: 0, h: 0, rot: 0 }] };
        }
      `);
      expect(protoAttack.ok).toBe(false);
      expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();

      const arrayProtoAttack = await runInTestVm(`
        function layout() {
          Array.prototype.push = function() { return 0; };
          return { v: 1, footprintM: [2, 2], parts: [{ kind: "stone-wall", s: 0, u: 0, h: 0, rot: 0 }] };
        }
      `);
      expect(arrayProtoAttack.ok).toBe(false);

      const braceBreakout = await runInTestVm(`
        }; JSON.stringify = () => "{}"; function x() {
      `);
      expect(braceBreakout.ok).toBe(false);
      if (!braceBreakout.ok) expect(braceBreakout.code).toBe('runtime_error');

      const frozenMutation = await runInTestVm(`
        function layout(inp) {
          inp.site.groundH[0] = 9999;
          return { v: 1, footprintM: [2, 2], parts: [{ kind: "stone-wall", s: 0, u: 0, h: 0, rot: 0 }] };
        }
      `);
      expect(frozenMutation.ok).toBe(false);
      if (!frozenMutation.ok) expect(frozenMutation.code).toBe('runtime_error');

      const extraFieldReturn = await runInTestVm(`
        function layout() {
          return {
            v: 1,
            footprintM: [2, 2],
            source: "exfiltrated",
            parts: [{ kind: "stone-wall", s: 0, u: 0, h: 0, rot: 0 }],
          };
        }
      `);
      expect(extraFieldReturn.ok).toBe(false);
      if (!extraFieldReturn.ok) expect(extraFieldReturn.code).toBe('invalid_output');
    });

    it('exposes no network, timer, worker, or DOM globals inside the sandbox', async () => {
      const res = await runInTestVm(`
        function layout() {
          const forbidden = [
            typeof fetch,
            typeof XMLHttpRequest,
            typeof WebSocket,
            typeof setTimeout,
            typeof setInterval,
            typeof window,
            typeof document,
            typeof self,
            typeof Worker,
            typeof importScripts,
            typeof postMessage,
            typeof localStorage,
            typeof indexedDB,
            typeof eval,
            typeof Function,
          ];
          if (forbidden.some((t) => t !== 'undefined')) {
            throw new Error('leaked global: ' + forbidden.join(','));
          }
          return {
            v: 1,
            footprintM: [2, 2],
            parts: [{ kind: 'shelter-beacon', s: 0, u: 0, h: 0, rot: 0 }],
          };
        }
      `);
      expect(res.ok).toBe(true);
    });

    it('rejects oversized blueprint outputs (> 512 parts and > 256 KiB JSON)', async () => {
      const overParts = await runInTestVm(`
        function layout() {
          const parts = [];
          for (let i = 0; i < 513; i++) {
            parts.push({ kind: 'stone-wall', s: i % 16, u: Math.floor(i / 16) % 16, h: 0, rot: 0 });
          }
          return { v: 1, footprintM: [32, 32], parts };
        }
      `);
      expect(overParts.ok).toBe(false);
      if (!overParts.ok) {
        expect(overParts.code).toBe('part_limit');
        expect(overParts.message).toBe(SANDBOX_TOO_BIG_MESSAGE);
      }

      const overBytes = await runInTestVm(`
        function layout() {
          return {
            v: 1,
            footprintM: [2, 2],
            tags: ['x'.repeat(300000)],
            parts: [{ kind: 'stone-wall', s: 0, u: 0, h: 0, rot: 0 }],
          };
        }
      `);
      expect(overBytes.ok).toBe(false);
      if (!overBytes.ok) {
        expect(overBytes.code).toBe('output_too_large');
        expect(overBytes.message).toBe(SANDBOX_TOO_BIG_MESSAGE);
      }
    });
  });

  describe('QuickJS FFI adapter contract (#7193 drop-in seam)', () => {
    it('wires memory limit, stack limit, interrupt handler, and unconditional handle/VM disposal', async () => {
      let memConfigured = 0;
      let stackConfigured = 0;
      let interruptCb: (() => boolean) | null = null;
      let handleDisposed = 0;
      let vmDisposed = 0;
      let runtimeDisposed = 0;
      let nowMs = 100;

      const fakeHandle = (): QuickJsHandleLike => ({
        dispose() {
          handleDisposed++;
        },
      });

      const validJson = JSON.stringify({
        v: 1,
        footprintM: [2, 2],
        parts: [{ kind: 'stone-wall', s: 0, u: 0, h: 0, rot: 0 }],
      });
      let stepIndex = 0;
      let mode: 'ok' | 'timeout' | 'oom' | 'too_big' = 'ok';

      const loader: QuickJsModuleLoader = async (): Promise<QuickJsWasmModuleLike> => ({
        newRuntime(): QuickJsRuntimeLike {
          stepIndex = 0;
          return {
            setMemoryLimit(limitBytes: number) {
              memConfigured = limitBytes;
            },
            setMaxStackSize(stackBytes: number) {
              stackConfigured = stackBytes;
            },
            setInterruptHandler(cb: () => boolean) {
              interruptCb = cb;
            },
            newContext(): QuickJsContextLike {
              return {
                evalCode(): QuickJsEvalResultLike {
                  const cur = stepIndex++;
                  if (cur === 0) return { value: fakeHandle() };
                  if (cur === 1) {
                    if (mode === 'timeout') {
                      expect(interruptCb?.()).toBe(false);
                      nowMs += SANDBOX_MAX_WALL_MS + 1;
                      expect(interruptCb?.()).toBe(true);
                      return { error: fakeHandle() };
                    }
                    if (mode === 'oom') return { error: fakeHandle() };
                    return { value: fakeHandle() };
                  }
                  if (mode === 'too_big') return { error: fakeHandle() };
                  return { value: fakeHandle() };
                },
                dump() {
                  if (mode === 'timeout') return { name: 'InternalError', message: 'interrupted' };
                  if (mode === 'oom') return { name: 'InternalError', message: 'out of memory' };
                  if (mode === 'too_big') {
                    return { name: 'Error', message: OUTPUT_TOO_LARGE_SENTINEL };
                  }
                  return stepIndex === 3 ? validJson : undefined;
                },
                dispose() {
                  vmDisposed++;
                },
              };
            },
            dispose() {
              runtimeDisposed++;
            },
          };
        },
      });

      const adapter = createQuickJsRuntimeAdapter(loader, () => nowMs);
      const evalOpts: SandboxEvalOptions = {
        source: SIMPLE_STONE_SCRIPT,
        inputJson: JSON.stringify(makeFlatSiteInput(8, 8)),
        memoryLimitBytes: SANDBOX_MAX_MEMORY_BYTES,
        maxStackBytes: SANDBOX_MAX_STACK_BYTES,
        timeoutMs: SANDBOX_MAX_WALL_MS,
        maxOutputBytes: SANDBOX_MAX_OUTPUT_BYTES,
      };

      const okRes = await adapter.evalLayout(evalOpts);
      expect(okRes.ok).toBe(true);
      expect(memConfigured).toBe(SANDBOX_MAX_MEMORY_BYTES);
      expect(stackConfigured).toBe(SANDBOX_MAX_STACK_BYTES);
      expect(interruptCb).not.toBeNull();
      expect(handleDisposed).toBe(3);
      expect(vmDisposed).toBe(1);
      expect(runtimeDisposed).toBe(1);

      mode = 'timeout';
      const timeoutRes = await adapter.evalLayout(evalOpts);
      expect(timeoutRes.ok).toBe(false);
      if (!timeoutRes.ok) expect(timeoutRes.code).toBe('timeout');
      expect(vmDisposed).toBe(2);
      expect(runtimeDisposed).toBe(2);

      mode = 'oom';
      const oomRes = await adapter.evalLayout(evalOpts);
      expect(oomRes.ok).toBe(false);
      if (!oomRes.ok) expect(oomRes.code).toBe('memory_limit');

      mode = 'too_big';
      const bigRes = await adapter.evalLayout(evalOpts);
      expect(bigRes.ok).toBe(false);
      if (!bigRes.ok) expect(bigRes.code).toBe('output_too_large');
      expect(vmDisposed).toBe(4);
      expect(runtimeDisposed).toBe(4);
    });

    it('runs layout scripts in the pinned QuickJS WebAssembly engine (#7193)', async () => {
      const host = createLayoutWorkerHost(quickJsRuntimeLoader);
      const workers = createFakeWorkerHarness(host);
      const res = await runLayoutScript(
        { source: SIMPLE_STONE_SCRIPT, input: makeFlatSiteInput(8, 8) },
        { createWorker: () => workers.createWorker() },
      );
      expect(res.ok).toBe(true);
      if (res.ok)
        expect(res.blueprint.parts).toEqual([{ kind: 'stone-wall', s: 0, u: 0, h: 0, rot: 0 }]);
      expect(workers.terminated).toBe(1);

      // The real engine's interrupt handler stops a runaway script at the wall-clock limit.
      const spin = await runLayoutScript(
        { source: 'for (;;) {}', input: makeFlatSiteInput(8, 8) },
        { createWorker: () => workers.createWorker(), timeoutMs: 50 },
      );
      expect(spin.ok).toBe(false);
      if (!spin.ok) expect(spin.code).toBe('timeout');

      // Host capabilities stripped by the lockdown stay out of reach in the real engine too.
      const lockedDown = await runLayoutScript(
        {
          source:
            'function layout() { if (typeof fetch !== "undefined" || typeof eval !== "undefined") throw new Error("escaped"); return { v: 1, footprintM: [2, 2], parts: [{ kind: "stone-wall", s: 0, u: 0, h: 0, rot: 0 }] }; }',
          input: makeFlatSiteInput(8, 8),
        },
        { createWorker: () => workers.createWorker() },
      );
      expect(lockedDown.ok).toBe(true);

      // A stack overflow, caught in the guest or not, must yield one clean, prompt result from
      // the real engine (QuickJS aborts its module on dispose afterwards; that must not hang).
      const caught = await runLayoutScript(
        {
          source:
            'function deep(n) { return deep(n + 1) + 1; } function layout() { try { deep(0); } catch (e) {} return { v: 1, footprintM: [2, 2], parts: [{ kind: "stone-wall", s: 0, u: 0, h: 0, rot: 0 }] }; }',
          input: makeFlatSiteInput(8, 8),
        },
        { createWorker: () => workers.createWorker() },
      );
      // The Wasm engine can exhaust the host stack before the guest sees its own overflow, so
      // the guest's catch may never run; either way the answer is a result, never a timeout.
      if (!caught.ok) expect(caught.code).toBe('memory_limit');
      expect(caught.timing.totalMs).toBeLessThan(1_000);
      const uncaught = await runLayoutScript(
        {
          source:
            'function deep(n) { return deep(n + 1) + 1; } function layout() { return deep(0); }',
          input: makeFlatSiteInput(8, 8),
        },
        { createWorker: () => workers.createWorker(), timeoutMs: 400 },
      );
      expect(uncaught.ok).toBe(false);
      if (!uncaught.ok) expect(uncaught.code).toBe('memory_limit');
      expect(workers.terminated).toBe(5);
    });
  });

  describe('Definition of done: sample village layout script', () => {
    it('generates a deterministic, valid multi-cottage village avoiding water on sloped terrain', async () => {
      const cols = 16;
      const groundH: number[] = [];
      const waterCells: boolean[] = [];
      for (let u = 0; u < cols; u++) {
        for (let s = 0; s < cols; s++) {
          const isStream = Math.abs(s - 7) <= 1;
          waterCells.push(isStream);
          groundH.push(isStream ? 9.5 : 10 + Math.floor(s / 4) * 1.5);
        }
      }
      const input = makeFlatSiteInput(32, 32, { groundH, waterCells, seed: 424242 });

      const villageScript = `
        function layout(inp) {
          const { site, numbers } = inp;
          const parts = [];
          const baseH = site.groundH[0];
          const isDry = (s, u) => {
            if (s < 0 || u < 0 || s >= site.colsS || u >= site.colsU) return false;
            return !site.waterCells[u * site.colsS + s];
          };
          const cellH = (s, u) => Math.round((site.groundH[u * site.colsS + s] - baseH) / site.stepHM);

          const origins = [
            [1, 1],
            [1, 8],
            [10, 2],
            [10, 9],
          ];
          const maxHouses = Math.min(origins.length, numbers.houses || 4);
          for (let i = 0; i < maxHouses; i++) {
            const [ox, oz] = origins[i];
            let dry = true;
            for (let ds = 0; ds < 3; ds++) {
              for (let du = 0; du < 3; du++) {
                if (!isDry(ox + ds, oz + du)) dry = false;
              }
            }
            if (!dry) continue;
            const h0 = cellH(ox, oz);
            const mat = Math.floor(Math.random() * 4);
            for (let ds = 0; ds < 3; ds++) {
              for (let du = 0; du < 3; du++) {
                const edge = ds === 0 || ds === 2 || du === 0 || du === 2;
                const corner = (ds === 0 || ds === 2) && (du === 0 || du === 2);
                if (edge) {
                  parts.push({
                    kind: corner ? 'timber-beam' : 'stone-wall',
                    s: ox + ds,
                    u: oz + du,
                    h: h0,
                    rot: ds === 0 || ds === 2 ? 1 : 0,
                    mat,
                  });
                }
                parts.push({
                  kind: 'roof-slate',
                  s: ox + ds,
                  u: oz + du,
                  h: h0 + 1,
                  rot: 0,
                  mat,
                });
              }
            }
            const lampS = ox < 7 ? ox + 3 : ox - 1;
            if (isDry(lampS, oz + 1)) {
              parts.push({
                kind: 'shelter-beacon',
                s: lampS,
                u: oz + 1,
                h: cellH(lampS, oz + 1),
                rot: 0,
              });
            }
          }
          return { v: 1, footprintM: [site.footprintM[0], site.footprintM[1]], parts };
        }
      `;

      const host = createLayoutWorkerHost(async () => createNodeVmTestRuntime());
      const workers = createFakeWorkerHarness(host);
      const run1 = await runLayoutScript(
        { source: villageScript, input },
        { createWorker: () => workers.createWorker() },
      );
      const run2 = await runLayoutScript(
        { source: villageScript, input },
        { createWorker: () => workers.createWorker() },
      );

      expect(run1.ok).toBe(true);
      expect(run2.ok).toBe(true);
      if (run1.ok && run2.ok) {
        expect(isBlueprint(run1.blueprint)).toBe(true);
        // 3 houses * (8 perimeter walls/beams + 9 slate roofs + 1 porch beacon) = 54 parts.
        expect(run1.blueprint.parts.length).toBe(54);
        expect(run1.blueprint.parts.length).toBeLessThanOrEqual(BLUEPRINT_MAX_PARTS);
        for (const p of run1.blueprint.parts) {
          expect(waterCells[p.u * cols + p.s]).toBe(false);
        }
        expect(run1.blueprint).toEqual(run2.blueprint);
      }
      expect(workers.created).toBe(2);
      expect(workers.terminated).toBe(2);
    });
  });

  describe('lazy isolation and CSP hygiene (Task steps 2 & 3)', () => {
    it('is never imported on default page boot and contains zero host eval or network APIs', () => {
      const appSrc = readFileSync(resolve(WEB_SRC_DIR, 'app.ts'), 'utf8');
      const sidekickBootSrc = readFileSync(resolve(WEB_SRC_DIR, 'sidekick/boot.ts'), 'utf8');
      expect(appSrc).not.toContain('sidekick/sandbox');
      expect(sidekickBootSrc).not.toContain('./sandbox');

      const prodFiles = [
        'blueprint-output.ts',
        'limits.ts',
        'runtime.ts',
        'layout.worker.ts',
        'host.ts',
        'quickjs-engine.ts',
        'runner.ts',
        'index.ts',
      ];
      for (const file of prodFiles) {
        const rawSrc = readFileSync(resolve(SANDBOX_DIR, file), 'utf8');
        const codeOnly = rawSrc.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
        expect(codeOnly).not.toMatch(/\beval\s*\(/);
        expect(codeOnly).not.toMatch(/\bnew\s+Function\b/);
        expect(codeOnly).not.toMatch(/\bfetch\s*\(/);
        expect(codeOnly).not.toMatch(/\bnew\s+WebSocket\b/);
        expect(codeOnly).not.toMatch(/\bnew\s+XMLHttpRequest\b/);
      }
      expect(typeof vi.fn).toBe('function');
    });
  });
});

// Guest lockdown scripts and QuickJS WebAssembly runtime adapter for the layout sandbox
// (Design 77 §6, Issue #7196). Contains zero host `eval` or `new Function` calls so CSP holds.
import {
  SANDBOX_MAX_MEMORY_BYTES,
  SANDBOX_MAX_OUTPUT_BYTES,
  SANDBOX_MAX_STACK_BYTES,
  SANDBOX_MAX_WALL_MS,
} from './limits.ts';

export const OUTPUT_TOO_LARGE_SENTINEL = '__ARCWARD_SANDBOX_OUTPUT_TOO_LARGE__';

export interface SandboxEvalOptions {
  readonly source: string;
  readonly inputJson: string;
  readonly memoryLimitBytes: number;
  readonly maxStackBytes: number;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
}

export type SandboxEvalResult =
  | { readonly ok: true; readonly outputJson: string; readonly runMs: number }
  | {
      readonly ok: false;
      readonly code:
        | 'timeout'
        | 'memory_limit'
        | 'output_too_large'
        | 'runtime_error'
        | 'engine_unavailable';
      readonly detail: string;
      readonly runMs: number;
    };

/** Pluggable isolated JS VM adapter (backed by QuickJS WASM once #7193 lands). */
export interface SandboxRuntimeAdapter {
  readonly name: string;
  evalLayout(options: SandboxEvalOptions): Promise<SandboxEvalResult>;
}

/** Structural FFI handle matching `quickjs-emscripten-core` 0.32.0 (`#7193`). */
export interface QuickJsHandleLike {
  dispose(): void;
}

export type QuickJsEvalResultLike =
  | { readonly value: QuickJsHandleLike; readonly error?: undefined }
  | { readonly value?: undefined; readonly error: QuickJsHandleLike };

export interface QuickJsContextLike {
  evalCode(code: string, filename?: string): QuickJsEvalResultLike;
  dump(handle: QuickJsHandleLike): unknown;
  dispose(): void;
}

export interface QuickJsRuntimeLike {
  setMemoryLimit(limitBytes: number): void;
  setMaxStackSize(stackSizeBytes: number): void;
  setInterruptHandler(handler: () => boolean): void;
  newContext(): QuickJsContextLike;
  dispose(): void;
}

export interface QuickJsWasmModuleLike {
  newRuntime(): QuickJsRuntimeLike;
}

export type QuickJsModuleLoader = () => Promise<QuickJsWasmModuleLike>;

const HOST_GLOBAL_STRIP_LIST = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'setTimeout',
  'setInterval',
  'clearTimeout',
  'clearInterval',
  'queueMicrotask',
  'importScripts',
  'postMessage',
  'close',
  'Worker',
  'SharedWorker',
  'window',
  'document',
  'self',
  'navigator',
  'location',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'caches',
  'crypto',
  'performance',
  'eval',
  'Function',
] as const;

/**
 * Step 1 guest bootstrap evaluated BEFORE untrusted user source:
 * - strips network, timer, DOM, worker, and eval globals if present;
 * - deep-freezes `input` (`site`, `catalog`, `numbers`) and defines non-writable bindings;
 * - installs a deterministic PRNG on `Math.random` seeded by `input.site.seed`;
 * - freezes core prototypes and locks `JSON`/`Object`/`Array`/`Math` against tampering.
 *
 * Kept separate from user source so untrusted code can never break out syntactically into
 * bootstrap locals.
 */
export function buildGuestLockdownScript(inputJson: string): string {
  const safeInputLiteral = JSON.stringify(inputJson);
  const stripListLiteral = JSON.stringify(HOST_GLOBAL_STRIP_LIST);

  return [
    "'use strict';",
    '(function __arcwardLockdown() {',
    '  const parse = JSON.parse;',
    '  const freeze = Object.freeze;',
    '  const keys = Object.keys;',
    '  const defineProp = Object.defineProperty;',
    '  const fnProto = Function.prototype;',
    '  const g = globalThis;',
    `  const strip = ${stripListLiteral};`,
    '  for (let i = 0; i < strip.length; i++) {',
    '    const k = strip[i];',
    '    if (k in g) {',
    '      try { delete g[k]; } catch {}',
    '      try { defineProp(g, k, { value: undefined, writable: false, configurable: false }); } catch {}',
    '    }',
    '  }',
    '  const deepFreeze = (v) => {',
    '    if (typeof v !== "object" || v === null) return v;',
    '    if (!Object.isFrozen(v)) freeze(v);',
    '    const ks = keys(v);',
    '    for (let i = 0; i < ks.length; i++) {',
    '      const child = v[ks[i]];',
    '      if (typeof child === "object" && child !== null) deepFreeze(child);',
    '    }',
    '    return v;',
    '  };',
    `  const frozenInput = deepFreeze(parse(${safeInputLiteral}));`,
    '  let rngState = (frozenInput.site.seed >>> 0) || 0x9e3779b9;',
    '  const seededRandom = () => {',
    '    rngState = (rngState + 0x6d2b79f5) | 0;',
    '    let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);',
    '    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;',
    '    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;',
    '  };',
    '  try {',
    '    defineProp(Math, "random", { value: seededRandom, writable: false, configurable: false });',
    '  } catch {}',
    '  const bindings = {',
    '    input: frozenInput,',
    '    site: frozenInput.site,',
    '    catalog: frozenInput.catalog,',
    '    numbers: frozenInput.numbers,',
    '  };',
    '  for (const name of keys(bindings)) {',
    '    defineProp(g, name, { value: bindings[name], writable: false, configurable: false, enumerable: true });',
    '  }',
    '  const lockedGlobals = ["JSON", "Object", "Array", "Math"];',
    '  for (let i = 0; i < lockedGlobals.length; i++) {',
    '    const name = lockedGlobals[i];',
    '    try { freeze(g[name]); } catch {}',
    '    try { defineProp(g, name, { value: g[name], writable: false, configurable: false }); } catch {}',
    '  }',
    '  const protos = [',
    '    Object.prototype,',
    '    Array.prototype,',
    '    fnProto,',
    '    String.prototype,',
    '    Number.prototype,',
    '    Boolean.prototype,',
    '    RegExp.prototype,',
    '  ];',
    '  for (let i = 0; i < protos.length; i++) {',
    '    try { freeze(protos[i]); } catch {}',
    '  }',
    '})();',
  ].join('\n');
}

/**
 * Step 3 guest finalizer evaluated AFTER untrusted user source: invokes `layout(input)` when
 * defined, serializes via the locked `JSON.stringify`, and enforces `maxOutputBytes`.
 */
export function buildGuestFinalizeScript(
  maxOutputBytes: number = SANDBOX_MAX_OUTPUT_BYTES,
): string {
  const sentinelLiteral = JSON.stringify(OUTPUT_TOO_LARGE_SENTINEL);
  const cappedOutputBytes = Math.max(
    1,
    Math.min(SANDBOX_MAX_OUTPUT_BYTES, Math.floor(maxOutputBytes)),
  );
  return [
    "'use strict';",
    '(function __arcwardFinalize() {',
    '  const out = typeof layout === "function" ? layout(input) : undefined;',
    '  if (out === undefined) return "";',
    '  const json = JSON.stringify(out);',
    '  if (typeof json !== "string") {',
    '    throw new Error("layout() did not return a JSON-serializable blueprint");',
    '  }',
    `  if (json.length > ${cappedOutputBytes}) {`,
    `    throw new Error(${sentinelLiteral});`,
    '  }',
    '  return json;',
    '})();',
  ].join('\n');
}

function describeGuestError(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name : '';
    const message = typeof rec.message === 'string' ? rec.message : '';
    if (name && message) return `${name}: ${message}`;
    if (message) return message;
    if (name) return name;
  }
  return String(value ?? 'unknown guest error');
}

function classifyGuestError(
  detail: string,
  timedOut: boolean,
): 'timeout' | 'memory_limit' | 'output_too_large' | 'runtime_error' {
  if (detail.includes(OUTPUT_TOO_LARGE_SENTINEL)) return 'output_too_large';
  const lower = detail.toLowerCase();
  if (timedOut || lower.includes('interrupted')) return 'timeout';
  if (
    lower.includes('out of memory') ||
    lower.includes('allocation') ||
    lower.includes('stack overflow') ||
    lower.includes('maximum call stack')
  ) {
    return 'memory_limit';
  }
  return 'runtime_error';
}

function evalAndDumpStep(
  vm: QuickJsContextLike,
  code: string,
  filename: string,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly detail: string } {
  const res = vm.evalCode(code, filename);
  if (res.error) {
    let detail = 'guest script error';
    try {
      detail = describeGuestError(vm.dump(res.error));
    } finally {
      res.error.dispose();
    }
    return { ok: false, detail };
  }
  try {
    return { ok: true, value: vm.dump(res.value) };
  } finally {
    res.value.dispose();
  }
}

/**
 * Creates a `SandboxRuntimeAdapter` backed by a `quickjs-emscripten-core` WebAssembly module.
 * Enforces memory limit, stack limit, wall-clock interrupt handler, 3-step guest isolation
 * (lockdown -> user source -> finalize), and deterministic disposal.
 */
export function createQuickJsRuntimeAdapter(
  loadModule: QuickJsModuleLoader,
  now: () => number = () => performance.now(),
): SandboxRuntimeAdapter {
  let cachedModule: Promise<QuickJsWasmModuleLike> | null = null;

  return {
    name: 'quickjs-wasm',
    async evalLayout(options: SandboxEvalOptions): Promise<SandboxEvalResult> {
      const startRun = now();
      let mod: QuickJsWasmModuleLike;
      try {
        cachedModule ??= loadModule();
        mod = await cachedModule;
      } catch (err) {
        cachedModule = null;
        return {
          ok: false,
          code: 'engine_unavailable',
          detail: err instanceof Error ? err.message : String(err),
          runMs: Math.max(0, now() - startRun),
        };
      }

      const memBytes = Math.max(
        1024 * 1024,
        Math.min(SANDBOX_MAX_MEMORY_BYTES, Math.floor(options.memoryLimitBytes)),
      );
      const stackBytes = Math.max(
        64 * 1024,
        Math.min(SANDBOX_MAX_STACK_BYTES, Math.floor(options.maxStackBytes)),
      );
      const timeoutMs = Math.max(1, Math.min(SANDBOX_MAX_WALL_MS, Math.floor(options.timeoutMs)));

      const evalStart = now();
      const deadline = evalStart + timeoutMs;
      let timedOut = false;

      const runtime = mod.newRuntime();
      let vm: QuickJsContextLike | null = null;
      try {
        runtime.setMemoryLimit(memBytes);
        runtime.setMaxStackSize(stackBytes);
        runtime.setInterruptHandler(() => {
          if (now() >= deadline) {
            timedOut = true;
            return true;
          }
          return false;
        });

        vm = runtime.newContext();

        // Step 1: lock down globals, prototypes, deterministic PRNG, and frozen input.
        const lockdown = evalAndDumpStep(
          vm,
          buildGuestLockdownScript(options.inputJson),
          'sandbox-lockdown.js',
        );
        if (!lockdown.ok) {
          return {
            ok: false,
            code: classifyGuestError(lockdown.detail, timedOut),
            detail: lockdown.detail,
            runMs: Math.max(0, now() - evalStart),
          };
        }

        // Step 2: evaluate untrusted user source independently (no wrapper-brace injection).
        const userStep = evalAndDumpStep(vm, `'use strict';\n${options.source}`, 'layout.js');
        if (!userStep.ok) {
          return {
            ok: false,
            code: classifyGuestError(userStep.detail, timedOut),
            detail: userStep.detail,
            runMs: Math.max(0, now() - evalStart),
          };
        }

        // Step 3: call `layout(input)` when defined, or serialize Step 2's direct return object.
        const finalize = evalAndDumpStep(
          vm,
          buildGuestFinalizeScript(options.maxOutputBytes),
          'sandbox-finalize.js',
        );
        const runMs = Math.max(0, now() - evalStart);
        if (!finalize.ok) {
          return {
            ok: false,
            code: classifyGuestError(finalize.detail, timedOut),
            detail: finalize.detail,
            runMs,
          };
        }

        if (typeof finalize.value === 'string' && finalize.value.length > 0) {
          return { ok: true, outputJson: finalize.value, runMs };
        }

        if (userStep.value && typeof userStep.value === 'object') {
          const directJson = JSON.stringify(userStep.value);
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
          detail: 'layout script must define function layout(input) or evaluate to a blueprint',
          runMs,
        };
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          code: classifyGuestError(detail, timedOut),
          detail,
          runMs: Math.max(0, now() - evalStart),
        };
      } finally {
        // QuickJS 0.32 aborts the whole Wasm module in JS_FreeRuntime after any stack overflow
        // (a GC assertion). The result above is already computed, so keep it: swallow the
        // abort and drop the cached module, which is unusable now. Workers are one-shot anyway.
        try {
          vm?.dispose();
          runtime.dispose();
        } catch {
          cachedModule = null;
        }
      }
    },
  };
}

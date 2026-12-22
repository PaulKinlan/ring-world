// Message handler for the sidekick layout sandbox worker (Design 77 §6, Issue #7196).
// Pure and engine-agnostic: `layout.worker.ts` mounts it with the QuickJS loader.
import { validateSandboxBlueprint } from './blueprint-output.ts';
import {
  type LayoutWorkerRequest,
  type LayoutWorkerResponse,
  measureUtf8Bytes,
  prepareSandboxInput,
  SANDBOX_MAX_MEMORY_BYTES,
  SANDBOX_MAX_OUTPUT_BYTES,
  SANDBOX_MAX_SOURCE_BYTES,
  SANDBOX_MAX_STACK_BYTES,
  SANDBOX_MAX_WALL_MS,
} from './limits.ts';
import type { SandboxRuntimeAdapter } from './runtime.ts';

export type LayoutRuntimeLoader = () => Promise<SandboxRuntimeAdapter>;

export interface LayoutWorkerHost {
  handleRequest(raw: unknown): Promise<LayoutWorkerResponse>;
}

function isWorkerRequest(raw: unknown): raw is LayoutWorkerRequest {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const msg = raw as Record<string, unknown>;
  return (
    msg.v === 1 &&
    msg.type === 'run' &&
    typeof msg.id === 'number' &&
    Number.isSafeInteger(msg.id) &&
    typeof msg.source === 'string' &&
    typeof msg.timeoutMs === 'number' &&
    Number.isFinite(msg.timeoutMs) &&
    typeof msg.memoryLimitBytes === 'number' &&
    Number.isFinite(msg.memoryLimitBytes)
  );
}

/**
 * Pure worker message handler (directly unit-testable in Node and mounted inside dedicated workers).
 */
export function createLayoutWorkerHost(
  loadRuntime: LayoutRuntimeLoader,
  now: () => number = () => performance.now(),
): LayoutWorkerHost {
  return {
    async handleRequest(raw: unknown): Promise<LayoutWorkerResponse> {
      if (!isWorkerRequest(raw)) {
        return {
          v: 1,
          type: 'result',
          id: 0,
          ok: false,
          code: 'invalid_input',
          detail: 'malformed layout worker request',
          coldStartMs: 0,
          runMs: 0,
        };
      }

      if (raw.source.length > SANDBOX_MAX_SOURCE_BYTES) {
        return {
          v: 1,
          type: 'result',
          id: raw.id,
          ok: false,
          code: 'source_too_large',
          detail: `source length ${raw.source.length} exceeds ${SANDBOX_MAX_SOURCE_BYTES} B limit`,
          coldStartMs: 0,
          runMs: 0,
        };
      }

      const sourceBytes = measureUtf8Bytes(raw.source);
      if (sourceBytes > SANDBOX_MAX_SOURCE_BYTES) {
        return {
          v: 1,
          type: 'result',
          id: raw.id,
          ok: false,
          code: 'source_too_large',
          detail: `source size ${sourceBytes} B exceeds ${SANDBOX_MAX_SOURCE_BYTES} B limit`,
          coldStartMs: 0,
          runMs: 0,
        };
      }

      if (raw.source.trim().length === 0) {
        return {
          v: 1,
          type: 'result',
          id: raw.id,
          ok: false,
          code: 'invalid_input',
          detail: 'layout script source must be non-empty',
          coldStartMs: 0,
          runMs: 0,
        };
      }

      const prepared = prepareSandboxInput(raw.input);
      if (!prepared.ok) {
        return {
          v: 1,
          type: 'result',
          id: raw.id,
          ok: false,
          code: 'invalid_input',
          detail: prepared.reason,
          coldStartMs: 0,
          runMs: 0,
        };
      }

      const timeoutMs = Math.max(1, Math.min(SANDBOX_MAX_WALL_MS, Math.floor(raw.timeoutMs)));
      const memoryLimitBytes = Math.max(
        1024 * 1024,
        Math.min(SANDBOX_MAX_MEMORY_BYTES, Math.floor(raw.memoryLimitBytes)),
      );

      const initStart = now();
      let runtime: SandboxRuntimeAdapter;
      try {
        runtime = await loadRuntime();
      } catch (err) {
        return {
          v: 1,
          type: 'result',
          id: raw.id,
          ok: false,
          code: 'engine_unavailable',
          detail: err instanceof Error ? err.message : String(err),
          coldStartMs: Math.max(0, now() - initStart),
          runMs: 0,
        };
      }
      const coldStartMs = Math.max(0, now() - initStart);

      const inputJson = JSON.stringify(prepared.input);
      const evalResult = await runtime.evalLayout({
        source: raw.source,
        inputJson,
        memoryLimitBytes,
        maxStackBytes: SANDBOX_MAX_STACK_BYTES,
        timeoutMs,
        maxOutputBytes: SANDBOX_MAX_OUTPUT_BYTES,
      });

      if (!evalResult.ok) {
        return {
          v: 1,
          type: 'result',
          id: raw.id,
          ok: false,
          code: evalResult.code,
          detail: evalResult.detail,
          coldStartMs,
          runMs: evalResult.runMs,
        };
      }

      const outBytes = measureUtf8Bytes(evalResult.outputJson);
      if (outBytes > SANDBOX_MAX_OUTPUT_BYTES) {
        return {
          v: 1,
          type: 'result',
          id: raw.id,
          ok: false,
          code: 'output_too_large',
          detail: `serialized output ${outBytes} B exceeds ${SANDBOX_MAX_OUTPUT_BYTES} B limit`,
          coldStartMs,
          runMs: evalResult.runMs,
        };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(evalResult.outputJson);
      } catch {
        return {
          v: 1,
          type: 'result',
          id: raw.id,
          ok: false,
          code: 'invalid_output',
          detail: 'sandbox output was not valid JSON',
          coldStartMs,
          runMs: evalResult.runMs,
        };
      }

      const validation = validateSandboxBlueprint(parsed);
      if (!validation.ok) {
        return {
          v: 1,
          type: 'result',
          id: raw.id,
          ok: false,
          code: validation.code,
          detail: validation.reason,
          coldStartMs,
          runMs: evalResult.runMs,
        };
      }

      return {
        v: 1,
        type: 'result',
        id: raw.id,
        ok: true,
        blueprint: validation.blueprint,
        coldStartMs,
        runMs: evalResult.runMs,
      };
    },
  };
}

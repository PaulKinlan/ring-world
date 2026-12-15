import type { GenJob, GenResult, RingKey } from '@arcward/core';
import type { JobOutput } from '@arcward/transport';
import type { RingContext } from './context/ring-context.ts';

/** Contract implemented by every `./**\/job.ts` handler module inside `@arcward/worldgen`. */
export interface WorldgenJobHandler<
  J extends { kind: string; ringKey: RingKey } = GenJob,
  R = GenResult,
> {
  readonly kind: J['kind'];
  handle(ctx: RingContext, job: J): JobOutput<R> | Promise<JobOutput<R>>;
}

export interface JobModule {
  jobHandler?: WorldgenJobHandler<GenJob, GenResult>;
  default?: WorldgenJobHandler<GenJob, GenResult>;
}

export function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function extractJobHandler(
  file: string,
  mod: unknown,
  expectedKind?: string,
): WorldgenJobHandler<GenJob, GenResult> {
  const handler = isPlainRecord(mod) ? (mod.jobHandler ?? mod.default) : undefined;
  if (
    !isPlainRecord(handler) ||
    typeof handler.kind !== 'string' ||
    handler.kind.trim().length === 0 ||
    typeof handler.handle !== 'function' ||
    (expectedKind !== undefined && handler.kind !== expectedKind)
  ) {
    throw new Error(`${file} does not export \`jobHandler\` (or default) with kind and handle`);
  }
  return handler as unknown as WorldgenJobHandler<GenJob, GenResult>;
}

/**
 * Build a deterministic `kind -> handler` registry from discovered job modules.
 * Exported for unit testing.
 */
export function registerJobHandlers(
  modules: Record<string, JobModule>,
): Map<string, WorldgenJobHandler<GenJob, GenResult>> {
  if (!isPlainRecord(modules)) {
    throw new RangeError('registerJobHandlers: modules must be an object');
  }
  const registry = new Map<string, WorldgenJobHandler<GenJob, GenResult>>();
  // Explicit path sort (plan section 3, rule 4).
  for (const file of Object.keys(modules).sort()) {
    const typedHandler = extractJobHandler(file, modules[file]);
    if (registry.has(typedHandler.kind)) {
      throw new Error(`duplicate worldgen job handler for kind "${typedHandler.kind}" (${file})`);
    }
    registry.set(typedHandler.kind, typedHandler);
  }
  return registry;
}

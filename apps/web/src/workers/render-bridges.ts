// Auto-discovers per-feature `render-bridge.ts` MessagePort adapters for `workers/render.ts`
// via `import.meta.glob` (#1494), matching `packages/sim`, `packages/render`, and
// `apps/web/src/skeleton/flags.ts`. Eliminates cross-PR merge conflicts when adding new
// opt-in render bridges while preserving zero runtime overhead when flags are dormant.
//
// Convention: `apps/web/src/<feature>/render-bridge.ts` exports `attachRenderBridge` (or a
// named `attach<Feature>RenderBridge(scope, baseHooks) -> RenderWorkerHooks` function).
import type { WorkerScope } from '@arcward/core';
import type { RenderWorkerHooks } from '@arcward/render';

export type RenderWorkerBridgeAttach = (
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks?: RenderWorkerHooks,
  rootHooks?: RenderWorkerHooks,
) => RenderWorkerHooks;

const ATTACH_EXPORT_RE = /^attach[A-Za-z0-9]*RenderBridge$/;

const DISCOVERED_BRIDGE_MODULES = import.meta.glob<Record<string, unknown>>(
  '../*/render-bridge.ts',
  {
    eager: true,
  },
);

/**
 * Extracts deterministic sorted `attach*RenderBridge` functions from discovered
 * `../*\/render-bridge.ts` modules. Throws loudly if a bridge module exports zero valid hooks.
 */
export function collectRenderWorkerBridgeAttachers(
  modules: Readonly<Record<string, Readonly<Record<string, unknown>>>> = DISCOVERED_BRIDGE_MODULES,
): RenderWorkerBridgeAttach[] {
  if (!modules || typeof modules !== 'object') return [];
  const attachers: RenderWorkerBridgeAttach[] = [];
  const paths = Object.keys(modules).sort();
  for (const path of paths) {
    const mod = modules[path];
    if (!mod || typeof mod !== 'object') continue;
    if (Object.hasOwn(mod, 'attachRenderBridge') && typeof mod.attachRenderBridge === 'function') {
      attachers.push(mod.attachRenderBridge as RenderWorkerBridgeAttach);
      continue;
    }
    const matchingKeys = Object.keys(mod)
      .filter((key) => ATTACH_EXPORT_RE.test(key) && typeof mod[key] === 'function')
      .sort();
    if (matchingKeys.length === 0) {
      throw new Error(
        `render-bridge module "${path}" must export attachRenderBridge or attach*RenderBridge`,
      );
    }
    for (const key of matchingKeys) {
      attachers.push(mod[key] as RenderWorkerBridgeAttach);
    }
  }
  return attachers;
}

/** Composes all discovered render bridges atop `baseHooks` in sorted deterministic order. */
export function composeRenderWorkerBridges(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
  modules: Readonly<Record<string, Readonly<Record<string, unknown>>>> = DISCOVERED_BRIDGE_MODULES,
): RenderWorkerHooks {
  const attachers = collectRenderWorkerBridgeAttachers(modules);
  const rootHooks = baseHooks && typeof baseHooks === 'object' ? baseHooks : {};
  let hooks: RenderWorkerHooks = rootHooks;
  for (const attach of attachers) {
    try {
      const next = attach(scope, hooks, rootHooks);
      if (next && typeof next === 'object') {
        hooks = next;
      }
    } catch {
      // Isolate a failing opt-in bridge so render worker boot and sibling bridges continue.
    }
  }
  return hooks;
}

// Auto-discovers per-feature `render-bridge.ts` MessagePort adapters for `workers/render.ts`
// via `import.meta.glob` (#1494), matching `packages/sim`, `packages/render`, and
// `apps/web/src/skeleton/flags.ts`. Eliminates cross-PR merge conflicts when adding new
// opt-in render bridges while preserving zero runtime overhead when flags are dormant.
//
// Convention: `apps/web/src/<feature>/render-bridge.ts` exports `attachRenderBridge` (or a
// named `attach<Feature>RenderBridge(scope, baseHooks) -> RenderWorkerHooks` function).
import type { WorkerScope } from '@arcward/core';
import type { RenderWorkerHooks } from '@arcward/render';
import {
  collectRenderWorkerBridgeLoaders,
  composeLazyRenderWorkerBridges,
  extractRenderWorkerBridgeAttachers,
  PORT_FLAG_TO_BRIDGE_PATH,
  type RenderWorkerBridgeAttach,
  type RenderWorkerBridgeLoader,
  resolveBridgePathForPortMessage,
} from './render-bridges-lazy.ts';

export {
  collectRenderWorkerBridgeLoaders,
  composeLazyRenderWorkerBridges,
  extractRenderWorkerBridgeAttachers,
  PORT_FLAG_TO_BRIDGE_PATH,
  type RenderWorkerBridgeAttach,
  type RenderWorkerBridgeLoader,
  resolveBridgePathForPortMessage,
};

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
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return [];
  const attachers: RenderWorkerBridgeAttach[] = [];
  const paths = Object.keys(modules).sort();
  for (const path of paths) {
    attachers.push(...extractRenderWorkerBridgeAttachers(path, modules[path]));
  }
  return attachers;
}

interface RegisteredMessageListener {
  readonly raw: unknown;
  readonly fn: (ev: MessageEvent) => void;
  readonly once: boolean;
}

/**
 * Multiplexes all bridge `'message'` registrations onto one `scope` listener so composing
 * ~45 discovered bridges on an `EventTarget` never exceeds Node's 10-listener limit (#5784).
 */
function createMultiplexedMessageScope(
  scope: Pick<WorkerScope, 'addEventListener'>,
): Pick<WorkerScope, 'addEventListener'> {
  const listeners: RegisteredMessageListener[] = [];
  let attached = false;

  const dispatch = (ev: MessageEvent): void => {
    for (const entry of [...listeners]) {
      if (entry.once) {
        const idx = listeners.indexOf(entry);
        if (idx !== -1) listeners.splice(idx, 1);
      }
      try {
        entry.fn(ev);
      } catch {
        // Isolate a failing bridge listener so sibling bridges continue receiving messages.
      }
    }
  };

  return {
    addEventListener(type: string, listener: unknown, options?: unknown): void {
      if (type !== 'message') {
        if (typeof scope?.addEventListener === 'function') {
          scope.addEventListener(type as 'message', listener as (ev: MessageEvent) => void);
        }
        return;
      }
      let fn: ((ev: MessageEvent) => void) | null = null;
      if (typeof listener === 'function') {
        fn = listener as (ev: MessageEvent) => void;
      } else if (
        listener &&
        typeof listener === 'object' &&
        typeof (listener as { handleEvent?: unknown }).handleEvent === 'function'
      ) {
        fn = (ev: MessageEvent) =>
          (listener as { handleEvent: (event: MessageEvent) => void }).handleEvent(ev);
      }
      if (!fn || listeners.some((e) => e.raw === listener)) return;
      if (!attached && typeof scope?.addEventListener === 'function') {
        attached = true;
        scope.addEventListener('message', dispatch);
      }
      const once =
        typeof options === 'object' &&
        options !== null &&
        (options as { once?: unknown }).once === true;
      listeners.push({ raw: listener, fn, once });
    },
  } as unknown as Pick<WorkerScope, 'addEventListener'>;
}

/** Composes all discovered render bridges atop `baseHooks` in sorted deterministic order. */
export function composeRenderWorkerBridges(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
  modules: Readonly<Record<string, Readonly<Record<string, unknown>>>> = DISCOVERED_BRIDGE_MODULES,
): RenderWorkerHooks {
  const attachers = collectRenderWorkerBridgeAttachers(modules);
  const subScope = createMultiplexedMessageScope(scope);
  let hooks: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  for (const attach of attachers) {
    try {
      const next = attach(subScope, hooks);
      if (next && typeof next === 'object' && !Array.isArray(next)) {
        hooks = next;
      }
    } catch {
      // Isolate a failing opt-in bridge so render worker boot and sibling bridges continue.
    }
  }
  return hooks;
}

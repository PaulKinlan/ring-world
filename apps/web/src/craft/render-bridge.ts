// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`, #1494) so
// `workers/render.ts` connects velocity-predictive craft look-ahead without manual imports.
import type { WorkerScope } from '@arcward/core';
import type { RenderWorkerHooks } from '@arcward/render';
import {
  attachCraftLookaheadRenderBridge,
  type CraftLookaheadTelemetryTarget,
} from './lookahead.ts';

/** Auto-discovered worker hook adapter forwarding craft telemetry messages to `worldgenHooks`. */
export function attachRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
  rootHooks: RenderWorkerHooks = baseHooks,
): RenderWorkerHooks {
  const rootTarget = rootHooks as Partial<CraftLookaheadTelemetryTarget> | undefined;
  const baseTarget = baseHooks as Partial<CraftLookaheadTelemetryTarget> | undefined;
  const target =
    rootTarget && typeof rootTarget.setCraftLookaheadTelemetry === 'function'
      ? rootTarget
      : baseTarget;
  if (target && typeof target.setCraftLookaheadTelemetry === 'function') {
    attachCraftLookaheadRenderBridge(scope, target as CraftLookaheadTelemetryTarget);
  }
  return baseHooks;
}

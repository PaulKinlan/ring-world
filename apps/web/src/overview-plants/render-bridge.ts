// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`, #1494) so
// `workers/render.ts` connects overview plant tint toggles without manual imports.
import type { WorkerScope } from '@arcward/core';
import type { RenderWorkerHooks } from '@arcward/render';
import { attachOverviewPlantsRenderBridge, type OverviewPlantsToggleTarget } from './tinter.ts';

/** Auto-discovered worker hook adapter forwarding overview-plant toggles to `worldgenHooks`. */
export function attachRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
  rootHooks: RenderWorkerHooks = baseHooks,
): RenderWorkerHooks {
  const rootTarget = rootHooks as Partial<OverviewPlantsToggleTarget> | undefined;
  const baseTarget = baseHooks as Partial<OverviewPlantsToggleTarget> | undefined;
  const target =
    rootTarget && typeof rootTarget.setOverviewPlantsEnabled === 'function'
      ? rootTarget
      : baseTarget;
  if (target && typeof target.setOverviewPlantsEnabled === 'function') {
    attachOverviewPlantsRenderBridge(scope, target as OverviewPlantsToggleTarget);
  }
  return baseHooks;
}

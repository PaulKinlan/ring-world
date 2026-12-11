// Lightweight render-worker control bridge for `?flags=overview-plants` (#593 / #1181 / #4765).
// Kept free of `@arcward/worldgen` imports so `workers/render-boot.ts` never pulls ecology or
// tree-of-life bundles onto bare `/` when `?flags=overview-plants` is inactive.

export interface OverviewPlantsControlMessage {
  readonly __arcwardOverviewPlants: true;
  readonly enabled: boolean;
}

/** Type guard for the private render-worker toggle sent by `apps/web/src/flags/overview-plants.ts`. */
export function isOverviewPlantsControlMessage(
  value: unknown,
): value is OverviewPlantsControlMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    Object.hasOwn(rec, '__arcwardOverviewPlants') &&
    rec.__arcwardOverviewPlants === true &&
    Object.hasOwn(rec, 'enabled') &&
    typeof rec.enabled === 'boolean'
  );
}

export interface OverviewPlantsToggleTarget {
  setOverviewPlantsEnabled(enabled: boolean): void;
}

export interface OverviewPlantsMessageScope {
  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  removeEventListener?(type: 'message', listener: (ev: MessageEvent) => void): void;
}

/**
 * Listens on the render-worker `scope` for `{ __arcwardOverviewPlants: true, enabled }`
 * control messages from `apps/web/src/flags/overview-plants.ts` and forwards them to
 * `worldgenHooks.setOverviewPlantsEnabled`. Inert when the flag is off.
 */
export function attachOverviewPlantsRenderBridge(
  scope: OverviewPlantsMessageScope,
  target: OverviewPlantsToggleTarget,
): () => void {
  if (
    !scope ||
    typeof scope.addEventListener !== 'function' ||
    !target ||
    typeof target.setOverviewPlantsEnabled !== 'function'
  ) {
    return () => {};
  }
  const onMessage = (ev: MessageEvent): void => {
    if (!isOverviewPlantsControlMessage(ev?.data)) return;
    try {
      target.setOverviewPlantsEnabled(ev.data.enabled);
    } catch {
      // Isolate target toggle errors from the worker message loop.
    }
  };
  try {
    scope.addEventListener('message', onMessage);
  } catch {
    return () => {};
  }
  let detached = false;
  return () => {
    if (detached) return;
    detached = true;
    try {
      scope.removeEventListener?.('message', onMessage);
    } catch {
      // Ignore listener teardown errors.
    }
  };
}

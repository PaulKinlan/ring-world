interface RenderGpuAdapterLike {
  requestAdapter(options?: { readonly powerPreference?: string }): Promise<unknown>;
}

interface RenderPrewarmHandle<TBoot> {
  loadBoot(): Promise<TBoot>;
  cancel(): void;
}

interface StartRenderPrewarmOptions {
  readonly isStopped?: () => boolean;
  readonly gpu?: RenderGpuAdapterLike | null;
}

const PREWARMED_SCOPES = Symbol.for('arcward.renderWorker.prewarmedScopes');

function scopeRegistry(): WeakMap<object, RenderPrewarmHandle<unknown>> {
  const g = globalThis as unknown as Record<
    symbol,
    WeakMap<object, RenderPrewarmHandle<unknown>> | undefined
  >;
  let map = g[PREWARMED_SCOPES];
  if (!map) {
    map = new WeakMap();
    g[PREWARMED_SCOPES] = map;
  }
  return map;
}

/**
 * Starts a single speculative `requestAdapter({ powerPreference: 'high-performance' })` IPC call
 * and wraps `gpu.requestAdapter` with a self-restoring one-shot handoff so `createGpu()` reuses the
 * already in-flight adapter promise without leaking a second adapter or calling `requestDevice()`.
 */
export function prewarmGpuAdapter(gpu: RenderGpuAdapterLike | null | undefined): () => void {
  if (!gpu || typeof gpu !== 'object' || typeof gpu.requestAdapter !== 'function') {
    return () => {};
  }
  const target = gpu as RenderGpuAdapterLike & Record<string, unknown>;
  const origRequestAdapter = gpu.requestAdapter;
  const ownDesc = Object.getOwnPropertyDescriptor(target, 'requestAdapter');
  if (ownDesc && !ownDesc.configurable) return () => {};

  let restored = false;
  let warmed: Promise<unknown> | null = null;

  const restore = (): void => {
    if (restored) return;
    restored = true;
    try {
      if (ownDesc) Object.defineProperty(target, 'requestAdapter', ownDesc);
      else Reflect.deleteProperty(target, 'requestAdapter');
    } catch {
      // Ignore frozen or non-configurable host descriptors on teardown.
    }
  };

  function oneShotRequestAdapter(
    this: unknown,
    options?: { readonly powerPreference?: string },
  ): Promise<unknown> {
    restore();
    if (warmed && options?.powerPreference === 'high-performance') {
      const hit = warmed;
      warmed = null;
      return hit;
    }
    warmed = null;
    return origRequestAdapter.call(this ?? target, options);
  }

  try {
    Object.defineProperty(target, 'requestAdapter', {
      value: oneShotRequestAdapter,
      configurable: true,
      writable: true,
    });
  } catch {
    return () => {};
  }

  try {
    warmed = Promise.resolve(
      origRequestAdapter.call(target, { powerPreference: 'high-performance' }),
    );
    // Attach a fallback sink so an early worker shutdown before `createGpu()` never logs unhandledrejection.
    warmed.catch(() => {});
  } catch {
    warmed = null;
    restore();
  }

  return restore;
}

/**
 * Immediately kicks off dynamic `render-boot.ts` fetching and WebGPU adapter enumeration when the
 * render worker evaluates instead of idling behind the main-thread `init` round-trip. Idempotent
 * per worker `scope` so WebKit's second entry evaluation reuses the single warm handle cleanly.
 */
export function prewarmRenderWorker<TBoot>(
  scope: object | null | undefined,
  loadBoot: () => Promise<TBoot>,
  opts: StartRenderPrewarmOptions = {},
): RenderPrewarmHandle<TBoot> {
  const registry = scope ? scopeRegistry() : null;
  if (scope && registry) {
    const existing = registry.get(scope) as RenderPrewarmHandle<TBoot> | undefined;
    if (existing) return existing;
  }

  let canceled = Boolean(opts.isStopped?.());
  let bootPromise: Promise<TBoot> | null = null;
  let cancelAdapter: () => void = () => {};

  if (!canceled) {
    bootPromise = loadBoot();
    bootPromise.catch(() => {});
    const gpu =
      opts.gpu !== undefined
        ? opts.gpu
        : (globalThis.navigator as { gpu?: RenderGpuAdapterLike } | undefined)?.gpu;
    cancelAdapter = prewarmGpuAdapter(gpu);
  }

  const handle: RenderPrewarmHandle<TBoot> = {
    loadBoot() {
      if (bootPromise) return bootPromise;
      bootPromise = loadBoot();
      return bootPromise;
    },
    cancel() {
      if (canceled) return;
      canceled = true;
      cancelAdapter();
    },
  };

  if (scope && registry) {
    registry.set(scope, handle as RenderPrewarmHandle<unknown>);
  }
  return handle;
}

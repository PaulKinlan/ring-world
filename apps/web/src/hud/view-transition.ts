// Progressive Document View Transitions helper (`document.startViewTransition`, Refs #4799).
//
// Strictly feature-detected: falls back to running the DOM update synchronously when
// `startViewTransition` is unavailable, `document.visibilityState === 'hidden'`,
// `prefers-reduced-motion: reduce` or `forced-colors: active` is active, or another
// HUD transition update is already executing re-entrantly on the same document.

export interface HudViewTransitionLike {
  readonly ready?: Promise<unknown>;
  readonly updateCallbackDone?: Promise<unknown>;
  readonly finished?: Promise<unknown>;
  skipTransition?: () => void;
}

export type HudStartViewTransitionFn = (
  callbackOrOptions:
    | (() => void | Promise<void>)
    | { update: () => void | Promise<void>; types?: string[] },
) => HudViewTransitionLike;

export type HudViewTransitionDocument = Pick<Document, 'visibilityState'> & {
  readonly defaultView?: Pick<Window, 'matchMedia'> | null;
  readonly documentElement?: Pick<Element, 'classList'> | null;
  readonly body?: Pick<Element, 'classList'> | null;
  startViewTransition?: HudStartViewTransitionFn;
};

export type HudViewTransitionSkippedReason =
  | 'disabled'
  | 'unsupported'
  | 'hidden'
  | 'reduced-motion'
  | 'forced-colors'
  | 'reentrant'
  | 'active'
  | 'error';

export interface HudViewTransitionOptions {
  readonly doc?: HudViewTransitionDocument | null;
  readonly win?: Pick<Window, 'matchMedia'> | null;
  readonly disabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly forcedColors?: boolean;
  readonly types?: readonly string[];
  readonly overlap?: 'fallback' | 'skip-previous';
  readonly onError?: (err: unknown) => void;
}

export interface HudViewTransitionResult {
  readonly usedTransition: boolean;
  readonly skippedReason?: HudViewTransitionSkippedReason;
  readonly finished: Promise<void>;
  skipTransition(): void;
}

const activeTransitions = new WeakMap<object, HudViewTransitionLike>();
const runningUpdates = new WeakSet<object>();

function safeMatchMedia(
  win: Pick<Window, 'matchMedia'> | null | undefined,
  query: string,
): boolean {
  try {
    return Boolean(win?.matchMedia?.(query)?.matches);
  } catch {
    return false;
  }
}

function resolveDocWindow(opts?: HudViewTransitionOptions): {
  doc: HudViewTransitionDocument | null;
  win: Pick<Window, 'matchMedia'> | null;
} {
  const doc =
    opts?.doc !== undefined
      ? opts.doc
      : ((typeof globalThis.document !== 'undefined'
          ? globalThis.document
          : null) as HudViewTransitionDocument | null);
  const win =
    opts?.win !== undefined
      ? opts.win
      : (doc?.defaultView ??
        ((typeof globalThis.window !== 'undefined' ? globalThis.window : null) as Pick<
          Window,
          'matchMedia'
        > | null));
  return { doc, win };
}

function hasReducedMotion(
  doc: HudViewTransitionDocument | null,
  win: Pick<Window, 'matchMedia'> | null,
  opts?: HudViewTransitionOptions,
): boolean {
  if (opts?.reducedMotion === true) return true;
  if (opts?.reducedMotion === false) return false;
  try {
    if (
      doc?.documentElement?.classList?.contains?.('aw-reduced-motion') ||
      doc?.body?.classList?.contains?.('aw-reduced-motion')
    ) {
      return true;
    }
  } catch {
    // Ignore detached DOM classList failures.
  }
  return safeMatchMedia(win, '(prefers-reduced-motion: reduce)');
}

function hasForcedColors(
  win: Pick<Window, 'matchMedia'> | null,
  opts?: HudViewTransitionOptions,
): boolean {
  if (opts?.forcedColors === true) return true;
  if (opts?.forcedColors === false) return false;
  return safeMatchMedia(win, '(forced-colors: active)');
}

function sanitizeTypes(types: readonly string[] | undefined): string[] {
  if (!types || types.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of types) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function settleSafely(
  promise: Promise<unknown> | undefined,
  onError?: (err: unknown) => void,
): Promise<void> {
  if (!promise || typeof promise.then !== 'function') return Promise.resolve();
  return promise.then(
    () => undefined,
    (err: unknown) => {
      onError?.(err);
    },
  );
}

/**
 * Checks whether a HUD View Transition can start on `doc` right now, enforcing
 * `prefers-reduced-motion`, `forced-colors`, visibility, capability, and re-entrancy guards.
 */
export function evaluateHudViewTransition(
  opts?: HudViewTransitionOptions,
):
  | { readonly enabled: true; readonly doc: HudViewTransitionDocument }
  | { readonly enabled: false; readonly reason: HudViewTransitionSkippedReason } {
  if (opts?.disabled) return { enabled: false, reason: 'disabled' };
  const { doc, win } = resolveDocWindow(opts);
  if (!doc || typeof doc.startViewTransition !== 'function') {
    return { enabled: false, reason: 'unsupported' };
  }
  if (hasReducedMotion(doc, win, opts)) {
    return { enabled: false, reason: 'reduced-motion' };
  }
  if (hasForcedColors(win, opts)) {
    return { enabled: false, reason: 'forced-colors' };
  }
  if (doc.visibilityState === 'hidden') {
    return { enabled: false, reason: 'hidden' };
  }
  if (runningUpdates.has(doc)) {
    return { enabled: false, reason: 'reentrant' };
  }
  if (activeTransitions.has(doc) && opts?.overlap !== 'skip-previous') {
    return { enabled: false, reason: 'active' };
  }
  return { enabled: true, doc };
}

/** Returns true when a HUD `ViewTransition` is currently active on `doc`. */
export function isHudViewTransitionActive(doc?: HudViewTransitionDocument | null): boolean {
  const target =
    doc !== undefined
      ? doc
      : ((typeof globalThis.document !== 'undefined'
          ? globalThis.document
          : null) as HudViewTransitionDocument | null);
  return Boolean(target && activeTransitions.has(target));
}

/** Skips and clears any active HUD `ViewTransition` tracked on `doc`. */
export function cancelActiveHudViewTransition(doc?: HudViewTransitionDocument | null): void {
  const target =
    doc !== undefined
      ? doc
      : ((typeof globalThis.document !== 'undefined'
          ? globalThis.document
          : null) as HudViewTransitionDocument | null);
  if (!target) return;
  const active = activeTransitions.get(target);
  if (!active) return;
  activeTransitions.delete(target);
  try {
    active.skipTransition?.();
  } catch {
    // Ignore already-finished or aborted transitions.
  }
}

/**
 * Wraps a HUD DOM update in `document.startViewTransition` when safe and supported, or runs `fn`
 * synchronously with full reduced-motion, forced-colors, hidden-tab, and re-entrancy fallbacks.
 */
export function runHudViewTransition(
  fn: () => void | Promise<void>,
  opts?: HudViewTransitionOptions,
): HudViewTransitionResult {
  const gate = evaluateHudViewTransition(opts);
  if (!gate.enabled) {
    const syncOut = fn();
    return {
      usedTransition: false,
      skippedReason: gate.reason,
      finished: settleSafely(
        syncOut && typeof (syncOut as Promise<void>).then === 'function' ? syncOut : undefined,
        opts?.onError,
      ),
      skipTransition: () => undefined,
    };
  }

  const { doc } = gate;
  if (opts?.overlap === 'skip-previous') {
    cancelActiveHudViewTransition(doc);
  }

  let ran = false;
  let updateError: unknown;
  let hasUpdateError = false;
  const runUpdate = (): void | Promise<void> => {
    if (ran) return;
    ran = true;
    runningUpdates.add(doc);
    try {
      const out = fn();
      if (out && typeof (out as Promise<void>).then === 'function') {
        return out.then(
          () => {
            runningUpdates.delete(doc);
          },
          (err: unknown) => {
            runningUpdates.delete(doc);
            hasUpdateError = true;
            updateError = err;
            opts?.onError?.(err);
          },
        );
      }
      runningUpdates.delete(doc);
      return out;
    } catch (err: unknown) {
      runningUpdates.delete(doc);
      hasUpdateError = true;
      updateError = err;
      opts?.onError?.(err);
      return undefined;
    }
  };

  let transition: HudViewTransitionLike | undefined;
  const types = sanitizeTypes(opts?.types);
  try {
    const start = doc.startViewTransition as HudStartViewTransitionFn;
    if (types.length > 0) {
      try {
        transition = start.call(doc, { update: runUpdate, types });
      } catch {
        if (!ran) {
          transition = start.call(doc, runUpdate);
        }
      }
    } else {
      transition = start.call(doc, runUpdate);
    }
  } catch {
    // Only fall back to synchronous execution if `startViewTransition` did not already invoke `fn`.
    let syncFallback: void | Promise<void>;
    if (!ran) {
      syncFallback = runUpdate();
    }
    return {
      usedTransition: false,
      skippedReason: 'error',
      finished: settleSafely(
        syncFallback && typeof (syncFallback as Promise<void>).then === 'function'
          ? syncFallback
          : undefined,
        opts?.onError,
      ),
      skipTransition: () => undefined,
    };
  }

  if (!transition || typeof transition !== 'object') {
    if (!ran) runUpdate();
    return {
      usedTransition: false,
      skippedReason: 'unsupported',
      finished: Promise.resolve(),
      skipTransition: () => undefined,
    };
  }

  activeTransitions.set(doc, transition);
  // Silence internal rejections on skipped/aborted ViewTransition promises cleanly.
  void settleSafely(transition.ready);
  void settleSafely(transition.updateCallbackDone, (err) => {
    if (!hasUpdateError) opts?.onError?.(err);
  });

  const finished = settleSafely(transition.finished, (err) => {
    if (!hasUpdateError && updateError === undefined) {
      // Aborted/skipped ViewTransitions reject `.finished` with AbortError in browsers; ignore unless unexpected?
      void err;
    }
  }).finally(() => {
    if (activeTransitions.get(doc) === transition) {
      activeTransitions.delete(doc);
    }
  });

  return {
    usedTransition: true,
    finished,
    skipTransition: () => {
      if (activeTransitions.get(doc) === transition) {
        activeTransitions.delete(doc);
      }
      try {
        transition?.skipTransition?.();
      } catch {
        // Ignore already-finished or aborted transitions.
      }
    },
  };
}

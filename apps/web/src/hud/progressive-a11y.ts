// Progressive HTML Accessibility attribute helpers (`focusgroup` roving focus and
// `interestfor` tooltip/hint invokers, Refs #4799).
//
// Strictly feature-detected: when the host runtime lacks native support (Safari, Firefox, older
// Chromium, SSR/Node), helpers are clean no-ops that leave `title`, `aria-describedby`, and
// standard keyboard navigation untouched. All attribute and listener additions return idempotent
// cleanup callbacks restoring the exact previous DOM state.

export const FOCUSGROUP_BEHAVIORS = [
  'toolbar',
  'tablist',
  'radiogroup',
  'listbox',
  'menu',
  'menubar',
  'grid',
] as const;

export type FocusgroupBehavior = (typeof FOCUSGROUP_BEHAVIORS)[number];
export type FocusgroupAxis = 'inline' | 'block' | 'both';

export interface FocusgroupConfig {
  readonly behavior: FocusgroupBehavior;
  readonly axis?: FocusgroupAxis;
  readonly wrap?: boolean;
  readonly noMemory?: boolean;
  readonly supported?: boolean;
  readonly force?: boolean;
  readonly doc?: Document | null;
  readonly win?: Window | null;
}

export interface ProgressiveA11yFeatureOptions {
  readonly supported?: boolean;
  readonly force?: boolean;
  readonly doc?: Document | null;
  readonly win?: Window | null;
}

export interface InterestForOptions extends ProgressiveA11yFeatureOptions {
  readonly popoverHint?: boolean;
  readonly onInterest?: EventListener;
  readonly onLoseInterest?: EventListener;
}

export interface ProgressiveA11yScope {
  add(cleanup: () => void): () => void;
  focusgroup(el: Element | null | undefined, config: FocusgroupConfig): () => void;
  focusgroupNone(el: Element | null | undefined, opts?: ProgressiveA11yFeatureOptions): () => void;
  interestFor(
    invoker: Element | null | undefined,
    target: Element | string | null | undefined,
    opts?: InterestForOptions,
  ): () => void;
  dispose(): void;
}

let generatedInterestIdSeq = 0;

function hasDomProp(target: unknown, prop: string): boolean {
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) return false;
  try {
    return prop in (target as object);
  } catch {
    return false;
  }
}

function captureAttribute(
  el: Element,
  name: string,
): { readonly had: boolean; readonly value: string | null } {
  try {
    if (typeof el.hasAttribute === 'function') {
      return el.hasAttribute(name)
        ? { had: true, value: el.getAttribute(name) }
        : { had: false, value: null };
    }
    const val = el.getAttribute(name);
    return { had: val !== null, value: val };
  } catch {
    return { had: false, value: null };
  }
}

function makeAttributeRestorer(el: Element, name: string): () => void {
  const prev = captureAttribute(el, name);
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    try {
      if (prev.had && prev.value !== null) {
        el.setAttribute(name, prev.value);
      } else {
        el.removeAttribute(name);
      }
    } catch {
      // Ignore detached/mocked DOM cleanup errors.
    }
  };
}

/**
 * Returns true when the browser/DOM supports HTML `focusgroup` roving-focus reflection.
 */
export function supportsFocusgroup(
  elOrDoc?: Element | Document | null,
  win?: Window | null,
): boolean {
  if (elOrDoc && !('createElement' in elOrDoc)) {
    if (hasDomProp(elOrDoc, 'focusgroup') || hasDomProp(elOrDoc, 'focusGroup')) return true;
  }
  const resolvedWin =
    win !== undefined
      ? win
      : ((typeof globalThis.window !== 'undefined' ? globalThis.window : null) as Window | null);
  const proto =
    (resolvedWin as { HTMLElement?: { prototype?: object } } | null)?.HTMLElement?.prototype ??
    (typeof HTMLElement !== 'undefined' ? HTMLElement.prototype : undefined);
  if (hasDomProp(proto, 'focusgroup') || hasDomProp(proto, 'focusGroup')) return true;

  const doc =
    elOrDoc && 'createElement' in elOrDoc
      ? elOrDoc
      : typeof globalThis.document !== 'undefined'
        ? globalThis.document
        : null;
  try {
    const probe = doc?.createElement?.('div');
    return hasDomProp(probe, 'focusgroup') || hasDomProp(probe, 'focusGroup');
  } catch {
    return false;
  }
}

/**
 * Formats a normalized HTML `focusgroup` attribute token string.
 */
export function buildFocusgroupValue(config: FocusgroupConfig): string {
  const tokens: string[] = [config.behavior];
  if (config.axis === 'inline' || config.axis === 'block') {
    tokens.push(config.axis);
  }
  if (config.wrap) tokens.push('wrap');
  if (config.noMemory) tokens.push('nomemory');
  return tokens.join(' ');
}

/**
 * Progressively applies HTML `focusgroup` roving-focus attributes when supported (`config.force`
 * bypasses capability checks for tests), returning an idempotent cleanup restoring prior state.
 */
export function applyFocusgroup(
  el: Element | null | undefined,
  config: FocusgroupConfig,
): () => void {
  if (!el || typeof el.setAttribute !== 'function') return () => undefined;
  const supported =
    config.force === true ||
    (config.supported !== undefined
      ? config.supported
      : supportsFocusgroup(config.doc ?? el, config.win));
  if (!supported) return () => undefined;

  const restore = makeAttributeRestorer(el, 'focusgroup');
  try {
    el.setAttribute('focusgroup', buildFocusgroupValue(config));
  } catch {
    return () => undefined;
  }
  return restore;
}

/**
 * Progressively opts a descendant sub-container out via `focusgroup="none"` when supported.
 */
export function applyFocusgroupNone(
  el: Element | null | undefined,
  opts?: ProgressiveA11yFeatureOptions,
): () => void {
  if (!el || typeof el.setAttribute !== 'function') return () => undefined;
  const supported =
    opts?.force === true ||
    (opts?.supported !== undefined
      ? opts.supported
      : supportsFocusgroup(opts?.doc ?? el, opts?.win));
  if (!supported) return () => undefined;

  const restore = makeAttributeRestorer(el, 'focusgroup');
  try {
    el.setAttribute('focusgroup', 'none');
  } catch {
    return () => undefined;
  }
  return restore;
}

/**
 * Returns true when the browser/DOM supports HTML Interest Invokers (`interestfor` /
 * `interestForElement`).
 */
export function supportsInterestFor(
  elOrDoc?: Element | Document | null,
  win?: Window | null,
): boolean {
  if (elOrDoc && !('createElement' in elOrDoc)) {
    if (hasDomProp(elOrDoc, 'interestForElement') || hasDomProp(elOrDoc, 'interestfor')) {
      return true;
    }
  }
  const resolvedWin =
    win !== undefined
      ? win
      : ((typeof globalThis.window !== 'undefined' ? globalThis.window : null) as Window | null);
  const w = resolvedWin as {
    HTMLButtonElement?: { prototype?: object };
    HTMLAnchorElement?: { prototype?: object };
    HTMLElement?: { prototype?: object };
  } | null;

  for (const proto of [
    w?.HTMLButtonElement?.prototype ??
      (typeof HTMLButtonElement !== 'undefined' ? HTMLButtonElement.prototype : undefined),
    w?.HTMLAnchorElement?.prototype ??
      (typeof HTMLAnchorElement !== 'undefined' ? HTMLAnchorElement.prototype : undefined),
    w?.HTMLElement?.prototype ??
      (typeof HTMLElement !== 'undefined' ? HTMLElement.prototype : undefined),
  ]) {
    if (hasDomProp(proto, 'interestForElement') || hasDomProp(proto, 'interestfor')) return true;
  }

  const doc =
    elOrDoc && 'createElement' in elOrDoc
      ? elOrDoc
      : typeof globalThis.document !== 'undefined'
        ? globalThis.document
        : null;
  try {
    const probe = doc?.createElement?.('button');
    return hasDomProp(probe, 'interestForElement') || hasDomProp(probe, 'interestfor');
  } catch {
    return false;
  }
}

/**
 * Progressively wires an Interest Invoker (`interestfor="<id>"`) from `invoker` to `target`
 * (optionally setting `popover="hint"` on `target` and attaching `interest` / `loseinterest`
 * listeners), returning an idempotent cleanup that restores all attributes and removes listeners.
 */
export function applyInterestFor(
  invoker: Element | null | undefined,
  target: Element | string | null | undefined,
  opts?: InterestForOptions,
): () => void {
  if (!invoker || typeof invoker.setAttribute !== 'function' || !target) return () => undefined;

  const supported =
    opts?.force === true ||
    (opts?.supported !== undefined
      ? opts.supported
      : supportsInterestFor(opts?.doc ?? invoker, opts?.win));
  if (!supported) return () => undefined;

  const cleanups: Array<() => void> = [];
  let targetId = '';

  if (typeof target === 'string') {
    targetId = target.trim();
    if (!targetId) return () => undefined;
  } else {
    const existingId = typeof target.getAttribute === 'function' ? target.getAttribute('id') : null;
    if (existingId?.trim()) {
      targetId = existingId.trim();
    } else if (typeof target.setAttribute === 'function') {
      generatedInterestIdSeq += 1;
      targetId = `aw-interest-target-${generatedInterestIdSeq}`;
      cleanups.push(makeAttributeRestorer(target, 'id'));
      try {
        target.setAttribute('id', targetId);
      } catch {
        for (const fn of cleanups.reverse()) fn();
        return () => undefined;
      }
    } else {
      return () => undefined;
    }

    if (opts?.popoverHint && (opts.force === true || hasDomProp(target, 'popover'))) {
      cleanups.push(makeAttributeRestorer(target, 'popover'));
      try {
        target.setAttribute('popover', 'hint');
      } catch {
        // Ignore if runtime rejects popover hint values.
      }
    }
  }

  cleanups.push(makeAttributeRestorer(invoker, 'interestfor'));
  try {
    invoker.setAttribute('interestfor', targetId);
  } catch {
    for (const fn of cleanups.reverse()) fn();
    return () => undefined;
  }

  if (opts?.onInterest && typeof invoker.addEventListener === 'function') {
    const onInterest = opts.onInterest;
    invoker.addEventListener('interest', onInterest);
    cleanups.push(() => {
      try {
        invoker.removeEventListener('interest', onInterest);
      } catch {
        // Ignore cleanup failures.
      }
    });
  }

  if (opts?.onLoseInterest && typeof invoker.addEventListener === 'function') {
    const onLoseInterest = opts.onLoseInterest;
    invoker.addEventListener('loseinterest', onLoseInterest);
    cleanups.push(() => {
      try {
        invoker.removeEventListener('loseinterest', onLoseInterest);
      } catch {
        // Ignore cleanup failures.
      }
    });
  }

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      cleanups[i]?.();
    }
  };
}

/**
 * Creates a lifecycle-scoped tracker for progressive `focusgroup` & `interestfor` bindings that
 * tears down in reverse order when a HUD controller stops.
 */
export function createProgressiveA11yScope(): ProgressiveA11yScope {
  const cleanups: Array<() => void> = [];
  let disposed = false;

  const add = (cleanup: () => void): (() => void) => {
    if (disposed) {
      cleanup();
      return () => undefined;
    }
    cleanups.push(cleanup);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      const idx = cleanups.indexOf(cleanup);
      if (idx >= 0) cleanups.splice(idx, 1);
      cleanup();
    };
  };

  return {
    add,
    focusgroup(el, config) {
      return add(applyFocusgroup(el, config));
    },
    focusgroupNone(el, opts) {
      return add(applyFocusgroupNone(el, opts));
    },
    interestFor(invoker, target, opts) {
      return add(applyInterestFor(invoker, target, opts));
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (let i = cleanups.length - 1; i >= 0; i -= 1) {
        try {
          cleanups[i]?.();
        } catch {
          // Ensure every remaining cleanup still executes.
        }
      }
      cleanups.length = 0;
    },
  };
}

// Tracks visible HUD DOM panels (`[data-panel], .aw-pill`) for shader-composited HTML-in-Canvas
// glass rendering (`#5378`, Design 66): DPR-scaled pixel rects, normalized screen bounds, border
// radii, Clean View suppression, `prefers-reduced-motion`, and `forced-colors` bypass.

export const GLASS_HUD_MAX_PANELS = 8;
export const GLASS_HUD_DEFAULT_CORNER_RADIUS_PX = 14;
export const GLASS_HUD_MAX_CORNER_RADIUS_PX = 32;
export const DEFAULT_HUD_PANEL_SELECTOR = '[data-panel], .aw-pill';

export interface GlassHudPixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GlassHudNormalizedBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GlassHudAccessibilityPrefs {
  readonly reducedMotion: boolean;
  readonly highContrast: boolean;
  readonly forcedColors: boolean;
}

export interface TrackedHudPanel {
  readonly id: string;
  readonly element: HTMLElement;
  readonly index: number;
  readonly rectPx: Readonly<GlassHudPixelRect>;
  readonly normalizedBounds: Readonly<GlassHudNormalizedBounds>;
  readonly cssRect: Readonly<GlassHudPixelRect>;
  readonly cornerRadiusPx: number;
  readonly opacity: number;
  readonly visorCurvature: number;
  readonly priority: number;
  readonly isPill: boolean;
}

export interface PanelTrackerSnapshot {
  readonly panels: readonly TrackedHudPanel[];
  readonly cleanView: boolean;
  readonly prefs: GlassHudAccessibilityPrefs;
  readonly viewportCssWidth: number;
  readonly viewportCssHeight: number;
  readonly dpr: number;
  readonly changed: boolean;
}

export interface GlassHudPanelTrackerOptions {
  readonly doc?: Document;
  readonly root?: ParentNode | null;
  readonly selector?: string;
  readonly maxPanels?: number;
  readonly prefersReducedMotion?: boolean;
  readonly prefersHighContrast?: boolean;
  readonly forcedColors?: boolean;
  readonly onChange?: (snapshot: PanelTrackerSnapshot) => void;
}

export interface GlassHudPanelTracker {
  sync(force?: boolean): PanelTrackerSnapshot;
  getSnapshot(): PanelTrackerSnapshot;
  markDirty(): void;
  dispose(): void;
}

interface MutablePanelSlot {
  id: string;
  element: HTMLElement;
  index: number;
  rectPx: GlassHudPixelRect;
  normalizedBounds: GlassHudNormalizedBounds;
  cssRect: GlassHudPixelRect;
  cornerRadiusPx: number;
  opacity: number;
  visorCurvature: number;
  priority: number;
  isPill: boolean;
}

const CLEAN_CLASSES = ['aw-clean', 'aw-hud-hidden', 'aw-photo-mode'] as const;
const MUTATION_ATTR_FILTER = [
  'hidden',
  'class',
  'style',
  'aria-hidden',
  'data-panel',
  'data-glass-visor',
  'data-glass-priority',
  'data-chud-active',
  'data-chud-peek',
  'data-chud-thermals',
  'data-chud-caves',
  'data-chud-weather',
  'data-chud-craft',
  'data-chud-flight-deck',
  'data-aw-clean',
  'data-aw-photo-mode',
] as const;

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

function hasAnyCleanClass(el: Element | null | undefined): boolean {
  if (!el?.classList) return false;
  for (let i = 0; i < CLEAN_CLASSES.length; i++) {
    const cls = CLEAN_CLASSES[i];
    if (cls && el.classList.contains(cls)) return true;
  }
  return false;
}

/** Detects `.aw-clean`, `.aw-hud-hidden`, or `.aw-photo-mode` suppression on the document. */
export function isCleanViewActive(doc: Document): boolean {
  try {
    if (hasAnyCleanClass(doc.documentElement) || hasAnyCleanClass(doc.body)) return true;
    if (
      doc.documentElement?.hasAttribute?.('data-aw-clean') ||
      doc.documentElement?.hasAttribute?.('data-aw-photo-mode') ||
      doc.body?.hasAttribute?.('data-aw-clean') ||
      doc.body?.hasAttribute?.('data-aw-photo-mode')
    ) {
      return true;
    }
    if (typeof doc.querySelector === 'function') {
      return (
        doc.querySelector(
          '.aw-ui.aw-clean, .aw-clean, [data-aw-clean], .aw-photo-mode, [data-aw-photo-mode], .aw-hud-hidden',
        ) != null
      );
    }
  } catch {
    // Ignore detached-document query failures.
  }
  return false;
}

/** Reads `prefers-reduced-motion`, `prefers-contrast: more`, and `forced-colors` with test overrides. */
export function readGlassHudAccessibilityPrefs(
  doc: Document,
  overrides: {
    readonly prefersReducedMotion?: boolean;
    readonly prefersHighContrast?: boolean;
    readonly forcedColors?: boolean;
  } = {},
): GlassHudAccessibilityPrefs {
  const win = doc.defaultView;
  const queryMatch = (query: string): boolean => {
    try {
      return Boolean(win?.matchMedia?.(query)?.matches);
    } catch {
      return false;
    }
  };
  return {
    reducedMotion:
      typeof overrides.prefersReducedMotion === 'boolean'
        ? overrides.prefersReducedMotion
        : queryMatch('(prefers-reduced-motion: reduce)'),
    highContrast:
      typeof overrides.prefersHighContrast === 'boolean'
        ? overrides.prefersHighContrast
        : queryMatch('(prefers-contrast: more)'),
    forcedColors:
      typeof overrides.forcedColors === 'boolean'
        ? overrides.forcedColors
        : queryMatch('(forced-colors: active)'),
  };
}

function safeComputedStyle(doc: Document, el: HTMLElement): CSSStyleDeclaration | null {
  try {
    return doc.defaultView?.getComputedStyle?.(el) ?? null;
  } catch {
    return null;
  }
}

function parseCornerRadiusPx(
  style: CSSStyleDeclaration | null,
  cssW: number,
  cssH: number,
  dpr: number,
): number {
  const minCssSide = Math.max(2, Math.min(cssW, cssH));
  const raw = style?.borderTopLeftRadius || style?.borderRadius || '';
  let cssRadius = GLASS_HUD_DEFAULT_CORNER_RADIUS_PX;
  if (raw) {
    const firstToken = raw.trim().split(/\s+/)[0] ?? '';
    if (firstToken.endsWith('%')) {
      const pct = Number.parseFloat(firstToken);
      if (Number.isFinite(pct) && pct >= 0) {
        cssRadius = minCssSide * (pct / 100);
      }
    } else if (firstToken.endsWith('px')) {
      const px = Number.parseFloat(firstToken);
      if (Number.isFinite(px) && px >= 0) {
        cssRadius = Math.min(px, minCssSide * 0.5);
      }
    }
  }
  const scaled = Math.round(cssRadius * dpr);
  return clamp(
    scaled,
    0,
    Math.min(GLASS_HUD_MAX_CORNER_RADIUS_PX, Math.round(minCssSide * 0.5 * dpr)),
  );
}

function resolvePanelId(el: HTMLElement, seen: Set<string>, slotIndex: number): string {
  const rawDataPanel = el.getAttribute?.('data-panel')?.trim();
  const rawId = el.id?.trim();
  const base = rawDataPanel || rawId || `hud-panel-${slotIndex}`;
  if (!seen.has(base)) {
    seen.add(base);
    return base;
  }
  let suffix = 2;
  while (seen.has(`${base}-${suffix}`)) suffix++;
  const deduped = `${base}-${suffix}`;
  seen.add(deduped);
  return deduped;
}

function createMutableSlot(): MutablePanelSlot {
  return {
    id: '',
    element: undefined as unknown as HTMLElement,
    index: 0,
    rectPx: { x: 0, y: 0, width: 0, height: 0 },
    normalizedBounds: { x: 0, y: 0, width: 0, height: 0 },
    cssRect: { x: 0, y: 0, width: 0, height: 0 },
    cornerRadiusPx: GLASS_HUD_DEFAULT_CORNER_RADIUS_PX,
    opacity: 1,
    visorCurvature: 0,
    priority: 0,
    isPill: false,
  };
}

interface CandidatePanel {
  readonly element: HTMLElement;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly style: CSSStyleDeclaration | null;
  readonly opacity: number;
  readonly priority: number;
  readonly isPill: boolean;
  readonly domOrder: number;
}

export function createGlassHudPanelTracker(
  options: GlassHudPanelTrackerOptions = {},
): GlassHudPanelTracker {
  const doc = options.doc ?? globalThis.document;
  const maxPanels = clamp(options.maxPanels ?? GLASS_HUD_MAX_PANELS, 1, GLASS_HUD_MAX_PANELS);
  const selector = options.selector ?? DEFAULT_HUD_PANEL_SELECTOR;
  const slots: MutablePanelSlot[] = Array.from({ length: GLASS_HUD_MAX_PANELS }, createMutableSlot);
  // Pre-sized view prefixes `[0..maxPanels]` avoid per-frame slice allocations in steady state.
  const panelViewSlices: readonly (readonly TrackedHudPanel[])[] = Array.from(
    { length: GLASS_HUD_MAX_PANELS + 1 },
    (_, count) => slots.slice(0, count),
  );
  const candidateScratch: CandidatePanel[] = [];
  const seenIdsScratch = new Set<string>();
  const nextObservedScratch = new Set<HTMLElement>();
  const observedEls = new Set<HTMLElement>();

  let activeCount = 0;
  let dirty = true;
  let disposed = false;
  let lastSnapshot: PanelTrackerSnapshot = {
    panels: panelViewSlices[0] ?? [],
    cleanView: false,
    prefs: { reducedMotion: false, highContrast: false, forcedColors: false },
    viewportCssWidth: 0,
    viewportCssHeight: 0,
    dpr: 1,
    changed: false,
  };

  const resolveRoot = (): ParentNode | null => {
    if (options.root) return options.root;
    if (!doc) return null;
    return (doc.querySelector?.('.aw-ui') as ParentNode | null) ?? doc.body ?? doc.documentElement;
  };

  let resizeObs: ResizeObserver | null = null;
  if (typeof ResizeObserver === 'function') {
    resizeObs = new ResizeObserver(() => {
      if (disposed) return;
      dirty = true;
    });
  }

  let mutationObs: MutationObserver | null = null;
  if (doc && typeof MutationObserver === 'function') {
    const observeTarget = doc.documentElement ?? doc.body ?? resolveRoot();
    if (observeTarget) {
      mutationObs = new MutationObserver((records) => {
        if (disposed) return;
        for (let i = 0; i < records.length; i++) {
          const rec = records[i];
          if (!rec) continue;
          if (rec.type === 'attributes' && rec.attributeName?.startsWith('data-aw-glass-hud')) {
            continue;
          }
          dirty = true;
          return;
        }
      });
      mutationObs.observe(observeTarget, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [...MUTATION_ATTR_FILTER],
      });
    }
  }

  const win = doc?.defaultView;
  const mediaQueries: MediaQueryList[] = [];
  const onEnvChange = (): void => {
    if (!disposed) dirty = true;
  };
  win?.addEventListener?.('resize', onEnvChange);
  for (const mq of [
    '(prefers-reduced-motion: reduce)',
    '(prefers-contrast: more)',
    '(forced-colors: active)',
  ]) {
    try {
      const mql = win?.matchMedia?.(mq);
      if (mql && typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onEnvChange);
        mediaQueries.push(mql);
      }
    } catch {
      // Ignore matchMedia subscription failures on minimal mocks.
    }
  }

  const syncObservedElements = (count: number): void => {
    if (!resizeObs) return;
    nextObservedScratch.clear();
    for (let i = 0; i < count; i++) {
      const slot = slots[i];
      if (slot?.element) nextObservedScratch.add(slot.element);
    }
    for (const el of observedEls) {
      if (!nextObservedScratch.has(el)) {
        resizeObs.unobserve(el);
        observedEls.delete(el);
      }
    }
    for (const el of nextObservedScratch) {
      if (!observedEls.has(el)) {
        resizeObs.observe(el);
        observedEls.add(el);
      }
    }
  };

  const sync = (force = false): PanelTrackerSnapshot => {
    if (disposed || !doc) return lastSnapshot;
    if (!dirty && !force) {
      if (lastSnapshot.changed) {
        lastSnapshot = { ...lastSnapshot, changed: false };
      }
      return lastSnapshot;
    }
    dirty = false;

    const cleanView = isCleanViewActive(doc);
    const prefs = readGlassHudAccessibilityPrefs(doc, options);
    const dpr = clamp(win?.devicePixelRatio ?? 1, 0.5, 4);
    const viewportCssWidth = Math.max(
      1,
      Math.round(win?.innerWidth ?? doc.documentElement?.clientWidth ?? 1280),
    );
    const viewportCssHeight = Math.max(
      1,
      Math.round(win?.innerHeight ?? doc.documentElement?.clientHeight ?? 720),
    );

    let changed =
      cleanView !== lastSnapshot.cleanView ||
      prefs.reducedMotion !== lastSnapshot.prefs.reducedMotion ||
      prefs.highContrast !== lastSnapshot.prefs.highContrast ||
      prefs.forcedColors !== lastSnapshot.prefs.forcedColors ||
      viewportCssWidth !== lastSnapshot.viewportCssWidth ||
      viewportCssHeight !== lastSnapshot.viewportCssHeight ||
      dpr !== lastSnapshot.dpr;

    let nextCount = 0;
    candidateScratch.length = 0;
    seenIdsScratch.clear();

    if (!cleanView && !prefs.forcedColors) {
      const root = resolveRoot();
      const rawNodes =
        root && typeof root.querySelectorAll === 'function' ? root.querySelectorAll(selector) : [];
      for (let i = 0; i < rawNodes.length; i++) {
        const el = rawNodes[i] as HTMLElement | undefined;
        if (!el || el.hidden || el.getAttribute?.('aria-hidden') === 'true') continue;
        const style = safeComputedStyle(doc, el);
        if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
        const opacity = style?.opacity ? clamp(Number.parseFloat(style.opacity), 0, 1) : 1;
        if (opacity <= 0.001) continue;
        const rect = el.getBoundingClientRect?.();
        if (!rect || rect.width < 2 || rect.height < 2) continue;
        if (
          rect.left + rect.width <= 0 ||
          rect.top + rect.height <= 0 ||
          rect.left >= viewportCssWidth ||
          rect.top >= viewportCssHeight
        ) {
          continue;
        }
        const isPill = Boolean(el.classList?.contains?.('aw-pill'));
        const explicitPrio = el.getAttribute?.('data-glass-priority');
        const parsedPrio = explicitPrio != null ? Number.parseFloat(explicitPrio) : Number.NaN;
        const priority = Number.isFinite(parsedPrio) ? parsedPrio : isPill ? 0 : 10;
        candidateScratch.push({
          element: el,
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          style,
          opacity,
          priority,
          isPill,
          domOrder: i,
        });
      }

      if (candidateScratch.length > maxPanels) {
        candidateScratch.sort((a, b) => b.priority - a.priority || a.domOrder - b.domOrder);
      }

      nextCount = Math.min(candidateScratch.length, maxPanels);
      for (let i = 0; i < nextCount; i++) {
        const cand = candidateScratch[i];
        const slot = slots[i];
        if (!cand || !slot) continue;
        const id = resolvePanelId(cand.element, seenIdsScratch, i);
        const rx = Math.round(cand.left * dpr);
        const ry = Math.round(cand.top * dpr);
        const rw = Math.max(2, Math.round(cand.width * dpr));
        const rh = Math.max(2, Math.round(cand.height * dpr));
        const nx = clamp(cand.left / viewportCssWidth, 0, 1);
        const ny = clamp(cand.top / viewportCssHeight, 0, 1);
        const nw = clamp(cand.width / viewportCssWidth, 0, 1);
        const nh = clamp(cand.height / viewportCssHeight, 0, 1);
        const cx = Math.round(cand.left);
        const cy = Math.round(cand.top);
        const cw = Math.max(2, Math.round(cand.width));
        const ch = Math.max(2, Math.round(cand.height));
        const radiusPx = parseCornerRadiusPx(cand.style, cand.width, cand.height, dpr);
        const isVisor =
          cand.element.hasAttribute?.('data-glass-visor') ||
          Boolean(cand.element.classList?.contains?.('aw-flight-deck'));
        const visorCurvature = !prefs.reducedMotion && isVisor ? 0.18 : 0;

        if (
          i >= activeCount ||
          slot.id !== id ||
          slot.element !== cand.element ||
          slot.rectPx.x !== rx ||
          slot.rectPx.y !== ry ||
          slot.rectPx.width !== rw ||
          slot.rectPx.height !== rh ||
          slot.cornerRadiusPx !== radiusPx ||
          Math.abs(slot.opacity - cand.opacity) > 0.005 ||
          slot.visorCurvature !== visorCurvature ||
          slot.isPill !== cand.isPill
        ) {
          changed = true;
        }
        slot.id = id;
        slot.element = cand.element;
        slot.index = i;
        slot.rectPx.x = rx;
        slot.rectPx.y = ry;
        slot.rectPx.width = rw;
        slot.rectPx.height = rh;
        slot.normalizedBounds.x = nx;
        slot.normalizedBounds.y = ny;
        slot.normalizedBounds.width = nw;
        slot.normalizedBounds.height = nh;
        slot.cssRect.x = cx;
        slot.cssRect.y = cy;
        slot.cssRect.width = cw;
        slot.cssRect.height = ch;
        slot.cornerRadiusPx = radiusPx;
        slot.opacity = cand.opacity;
        slot.visorCurvature = visorCurvature;
        slot.priority = cand.priority;
        slot.isPill = cand.isPill;
      }
    }

    if (nextCount !== activeCount) {
      changed = true;
    }
    activeCount = nextCount;
    syncObservedElements(activeCount);

    if (changed) {
      lastSnapshot = {
        panels: panelViewSlices[activeCount] ?? [],
        cleanView,
        prefs,
        viewportCssWidth,
        viewportCssHeight,
        dpr,
        changed: true,
      };
      options.onChange?.(lastSnapshot);
    } else if (lastSnapshot.changed) {
      lastSnapshot = { ...lastSnapshot, changed: false };
    }
    return lastSnapshot;
  };

  return {
    sync,
    getSnapshot: () => lastSnapshot,
    markDirty: () => {
      if (!disposed) dirty = true;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      resizeObs?.disconnect();
      resizeObs = null;
      mutationObs?.disconnect();
      mutationObs = null;
      observedEls.clear();
      nextObservedScratch.clear();
      win?.removeEventListener?.('resize', onEnvChange);
      for (let i = 0; i < mediaQueries.length; i++) {
        mediaQueries[i]?.removeEventListener?.('change', onEnvChange);
      }
      mediaQueries.length = 0;
      activeCount = 0;
    },
  };
}

// Lazy-loaded `?flags=arch-lens` Ringworld Arch Astronomy Lens controller (issue #736).
// Zero default-bundle impact (dynamically imported only when `?flags=arch-lens` is active).
// Evaluates exact `docs/design/01-physics-and-scale.md` formulas at 4 Hz, dispatches
// `arcward:arch-lens` CustomEvents, guards `Shift+X` across Shadow DOM / IME / modals / Clean View,
// and records `obs.event` telemetry cleanly.

import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  type ArchAstronomySnapshot,
  computeArchAstronomy,
  type SpeedProfileId,
} from './physics.ts';
import { type ArchLensUi, createArchLensUi } from './ui.ts';

/** CustomEvent name dispatched whenever the Arch Astronomy Lens readout updates. */
export const ARCH_LENS_EVENT = 'arcward:arch-lens';

/** Default poll cadence (250 ms = 4 Hz). */
export const ARCH_LENS_POLL_MS = 250;

const FALLBACK_POS: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

export interface ArchLensControllerSnapshot extends ArchAstronomySnapshot {
  readonly ringKey: string;
  readonly visible: boolean;
  readonly collapsed: boolean;
  readonly profile: SpeedProfileId;
}

export interface ArchLensController {
  readonly visible: boolean;
  readonly collapsed: boolean;
  readonly profile: SpeedProfileId;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  setCollapsed(collapsed: boolean): void;
  setProfile(profile: SpeedProfileId): void;
  sampleNow(): ArchLensControllerSnapshot | null;
  stop(): void;
}

export interface AttachArchLensOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly initialVisible?: boolean;
  readonly initialCollapsed?: boolean;
  readonly initialProfile?: SpeedProfileId;
}

/**
 * Guards `Shift+X` against IME composition (`isComposing` / `keyCode === 229`), Shadow DOM &
 * light DOM editable controls (`composedPath()[0]`), `[aria-modal="true"]:not([hidden])`,
 * `<dialog open>`, repeats, wrong modifiers, and Clean View (`.aw-clean` / `.aw-ui.aw-clean`).
 */
export function shouldIgnoreArchLensHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== 'KeyX') return true;
  const composedTarget = typeof e.composedPath === 'function' ? e.composedPath()[0] : undefined;
  const primaryTarget = (composedTarget ?? e.target) as EventTarget | null;
  if (isEditableKeyTarget(primaryTarget) || isEditableKeyTarget(doc.activeElement)) return true;
  if (hasOpenModalDialog(doc)) return true;
  try {
    if (doc.querySelector?.('[aria-modal="true"]:not([hidden])') != null) return true;
    if (
      doc.documentElement?.classList?.contains('aw-clean') ||
      doc.querySelector?.('.aw-ui.aw-clean') != null
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function safeObsEvent(name: string, fields?: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, fields);
  } catch {
    // Isolate telemetry errors so HUD controls keep working cleanly.
  }
}

/** Attaches the Arch Astronomy Lens HUD controller cleanly to `app`. */
export function attachArchLens(app: App, opts: AttachArchLensOptions = {}): ArchLensController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const intervalMs = opts.intervalMs ?? ARCH_LENS_POLL_MS;

  let stopped = false;
  let visible = opts.initialVisible ?? true;
  let collapsed = opts.initialCollapsed ?? false;
  let profile: SpeedProfileId = opts.initialProfile ?? 'flycycle';
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = app.address?.ring ?? '';
  let ui: ArchLensUi | null = null;

  function setVisible(next: boolean): void {
    const coerced = Boolean(next);
    if (coerced !== visible) {
      visible = coerced;
      safeObsEvent('arch_lens.toggle', { visible });
    }
    ui?.setVisible(visible, collapsed);
  }

  function toggleVisible(): void {
    setVisible(!visible);
  }

  function setCollapsed(next: boolean): void {
    collapsed = Boolean(next);
    ui?.setVisible(visible, collapsed);
  }

  function setProfile(next: SpeedProfileId): void {
    if (next !== 'walk' && next !== 'flycycle' && next !== 'ship') return;
    if (next !== profile) {
      profile = next;
      safeObsEvent('arch_lens.profile', { profile });
    }
    sampleNow();
  }

  if (doc) {
    ui = createArchLensUi({
      doc,
      initialVisible: visible,
      initialCollapsed: collapsed,
      initialProfile: profile,
      onToggleVisible: toggleVisible,
      onToggleCollapsed: () => setCollapsed(!collapsed),
      onSelectProfile: setProfile,
    });
  }

  function sampleNow(): ArchLensControllerSnapshot | null {
    if (stopped) return null;
    if (activeSpec !== app.spec) {
      activeSpec = app.spec;
      activeRingKey = app.address?.ring ?? '';
    }
    if (!activeSpec) return null;

    const curView = app.readCurrentView?.() ?? null;
    const liveView = curView ? null : app.readLiveView?.();
    const rawPos = curView?.pos ?? liveView?.pos ?? null;
    const rawLook = curView?.look ?? liveView?.look ?? null;
    const pos = isFinitePos(rawPos) ? rawPos : FALLBACK_POS;
    const pitchRad = rawLook && Number.isFinite(rawLook[1]) ? rawLook[1] : 0.4;

    const astronomy = computeArchAstronomy(activeSpec, pos, pitchRad);
    ui?.update(astronomy, visible, collapsed, profile);

    const snap: ArchLensControllerSnapshot = {
      ...astronomy,
      ringKey: activeRingKey,
      visible,
      collapsed,
      profile,
    };

    if (win && typeof CustomEvent !== 'undefined') {
      win.dispatchEvent(
        new CustomEvent<ArchLensControllerSnapshot>(ARCH_LENS_EVENT, { detail: snap }),
      );
    }
    return snap;
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!doc || shouldIgnoreArchLensHotkey(e, doc)) return;
    e.preventDefault();
    toggleVisible();
  };
  win?.addEventListener('keydown', onKeyDown);

  const unsubRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    activeSpec = next.spec;
    activeRingKey = next.address?.ring ?? '';
    sampleNow();
  });

  const timer =
    intervalMs > 0
      ? setInterval(() => {
          sampleNow();
        }, intervalMs)
      : null;

  sampleNow();

  return {
    get visible() {
      return visible;
    },
    get collapsed() {
      return collapsed;
    },
    get profile() {
      return profile;
    },
    setVisible,
    toggleVisible,
    setCollapsed,
    setProfile,
    sampleNow,
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) clearInterval(timer);
      win?.removeEventListener('keydown', onKeyDown);
      unsubRing?.();
      ui?.destroy();
      ui = null;
      activeSpec = undefined;
    },
  };
}

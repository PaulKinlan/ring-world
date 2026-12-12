// Lightweight resting pill & discovery triggers for `?flags=field-guide` (#4765).
// Loaded lazily inside flag `apply()` so bare `/` skips `boot.ts` (53.9 kB) and its
// 500 ms idle polling interval until clicked, Alt+Shift+3 pressed, discovery fired, or moving.
import type { RingPos } from '@arcward/core';
import type { App } from '../app.ts';
import {
  hasOpenModalDialog,
  isCleanViewActive,
  isEditableKeyTarget,
  localizeShortcutLabel,
} from '../keyboard-guards.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';
import type { FieldGuideController } from './boot.ts';

const STYLE_ID = 'aw-field-guide-stub-style';
const STORAGE_KEY = 'arcward.fieldguide.v1';
const MAX_STORAGE_BYTES = 16_384;
const MILESTONE_TOTAL = 7;
const WEATHER_EVENT = 'arcward:weather';
const WAKE_DIST_SQ_M = 25 * 25;
const WAKE_ALT_DELTA_M = 15;
const WAKE_HIGHLAND_M = 400;

const DISCOVERY_EVENTS = [
  'arcward:fauna-call',
  'arcward:ecology',
  'arcward:transit-relay-repaired',
  'arcward:building-enclosure',
  'arcward:dig-salvage-yield',
  'arcward:craft-flight-envelope',
  'arcward:system-space-render',
] as const;

const VALID_MILESTONES = new Set([
  'coastline',
  'highland-overlook',
  'high-cruise',
  'oneill-visit',
  'axial-low-g',
  'dusk-archlight',
  'living-storm',
]);

const STUB_CSS = `
.aw-fg-host {
  position: fixed;
  top: 12px;
  left: 388px;
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  pointer-events: none;
  font: 500 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6ff;
}
@media (max-width: 1280px) {
  .aw-fg-host {
    top: 60px;
    left: 252px;
  }
}
@media (max-width: 820px) {
  .aw-fg-host {
    top: 368px;
    left: 14px;
  }
}
.aw-fg-pill {
  pointer-events: auto;
  appearance: none;
  border: 1px solid rgba(176, 222, 255, 0.36);
  border-radius: 999px;
  background: rgba(10, 16, 26, 0.88);
  color: #f0f6ff;
  font: inherit;
  padding: 6px 12px;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.32);
  backdrop-filter: blur(8px);
}
.aw-fg-pill:hover,
.aw-fg-pill:focus-visible {
  background: rgba(18, 28, 44, 0.94);
  outline: 2px solid #93d5ff;
  outline-offset: 2px;
}
.aw-fg-pill:disabled {
  opacity: 0.7;
  cursor: wait;
}
@media (forced-colors: active) {
  .aw-fg-pill,
  .aw-fg-pill:hover,
  .aw-fg-pill:focus-visible {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-fg-pill:disabled,
  .aw-fg-pill:disabled:hover {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-fg-pill:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
html.aw-clean .aw-fg-host,
body.aw-clean .aw-fg-host,
body:has(.aw-ui.aw-clean) .aw-fg-host,
.aw-clean .aw-fg-host {
  display: none;
}
`;

function readSavedMilestoneCount(): number {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(STORAGE_KEY) : null;
    if (!raw || raw.length > MAX_STORAGE_BYTES) return 0;
    const parsed = JSON.parse(raw) as { discovered?: unknown } | null;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.discovered)) return 0;
    const seen = new Set<string>();
    for (const id of parsed.discovered) {
      if (typeof id === 'string' && VALID_MILESTONES.has(id)) seen.add(id);
    }
    return seen.size;
  } catch {
    return 0;
  }
}

export interface AttachFieldGuideStubOptions {
  readonly mountTrigger?: boolean;
}

export function attachFieldGuideStub(app: App, opts: AttachFieldGuideStubOptions = {}): () => void {
  const mountTrigger = opts?.mountTrigger !== false;
  let stopped = false;
  let upgrading = false;
  let ctrl: FieldGuideController | null = null;
  let hostEl: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let styleEl: HTMLStyleElement | null = null;
  let offRing: (() => void) | undefined;
  let offView: (() => void) | undefined;
  let spawnPos: RingPos | null = null;
  const seenEvents = new WeakSet<Event>();
  const bufferedEvents: Array<{ readonly type: string; readonly detail: unknown }> = [];

  const cleanupStubDom = () => {
    hostEl?.remove?.();
    hostEl = null;
    pillBtn = null;
    styleEl?.remove?.();
    styleEl = null;
  };

  const cleanupStubListeners = () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener(WEATHER_EVENT, onBufferedEvent);
      for (const name of DISCOVERY_EVENTS) {
        window.removeEventListener(name, onBufferedEvent);
      }
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('arcward:open-field-guide', onStubOpenEvent);
      document.removeEventListener(WEATHER_EVENT, onBufferedEvent);
      for (const name of DISCOVERY_EVENTS) {
        document.removeEventListener(name, onBufferedEvent);
      }
    }
    try {
      offRing?.();
    } catch {
      // Ignore ring listener cleanup throws.
    }
    offRing = undefined;
    try {
      offView?.();
    } catch {
      // Ignore view listener cleanup throws.
    }
    offView = undefined;
  };

  const upgrade = (startOpen: boolean) => {
    if (stopped || ctrl || upgrading) return;
    upgrading = true;
    if (pillBtn) pillBtn.disabled = true;
    cleanupStubListeners();
    void import('./boot.ts')
      .then(({ attachFieldGuide }) => {
        if (stopped) {
          cleanupStubDom();
          return;
        }
        const events = bufferedEvents.splice(0);
        cleanupStubDom();
        ctrl = attachFieldGuide(
          app,
          startOpen ? { startOpen: true, mountTrigger } : { mountTrigger },
        );
        if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
          for (const ev of events) {
            try {
              document.dispatchEvent(new CustomEvent(ev.type, { detail: ev.detail }));
            } catch {
              // Ignore replay errors on synthetic documents.
            }
          }
        }
      })
      .catch((err: unknown) => {
        upgrading = false;
        if (pillBtn) pillBtn.disabled = false;
        if (!stopped) {
          reportLazyImportError(err, 'field-guide-flag');
        }
      });
  };

  function onBufferedEvent(ev: Event) {
    if (stopped || ctrl || seenEvents.has(ev)) return;
    seenEvents.add(ev);
    bufferedEvents.push({ type: ev.type, detail: (ev as CustomEvent<unknown>).detail });
    if (!upgrading) upgrade(false);
  }

  function onKeyDown(ev: Event) {
    if (stopped || ctrl || upgrading) return;
    const ke = ev as KeyboardEvent;
    const doc = typeof document !== 'undefined' ? document : null;
    if (
      ke.defaultPrevented ||
      ke.repeat ||
      ke.isComposing ||
      ke.keyCode === 229 ||
      !ke.altKey ||
      !ke.shiftKey ||
      ke.ctrlKey ||
      ke.metaKey ||
      ke.code !== 'Digit3'
    ) {
      return;
    }
    if (isEditableKeyTarget(ke, doc)) return;
    if (hasOpenModalDialog(doc)) return;
    if (isCleanViewActive(doc)) return;
    ke.preventDefault?.();
    upgrade(true);
  }

  const onStubOpenEvent = (ev: Event) => {
    if (stopped) return;
    ev.preventDefault?.();
    if (ctrl) {
      ctrl.toggleOpen();
      return;
    }
    upgrade(true);
  };

  if (app.spec?.ends === 'caps') {
    upgrade(false);
  } else {
    if (
      mountTrigger &&
      typeof document !== 'undefined' &&
      typeof document.createElement === 'function'
    ) {
      if (document.head && !document.getElementById(STYLE_ID)) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ID;
        styleEl.textContent = STUB_CSS;
        document.head.appendChild(styleEl);
      }
      const parent = document.body ?? document.documentElement;
      if (parent && typeof parent.appendChild === 'function') {
        hostEl = document.createElement('div');
        hostEl.className = 'aw-fg-host';
        pillBtn = document.createElement('button');
        pillBtn.type = 'button';
        pillBtn.className = 'aw-fg-pill';
        pillBtn.setAttribute('aria-expanded', 'false');
        pillBtn.setAttribute('aria-haspopup', 'dialog');
        pillBtn.textContent = `Field Guide · ${readSavedMilestoneCount()}/${MILESTONE_TOTAL} (${localizeShortcutLabel('Alt+Shift+3')})`;
        pillBtn.addEventListener('click', () => upgrade(true));
        hostEl.appendChild(pillBtn);
        parent.appendChild(hostEl);
      }
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener(WEATHER_EVENT, onBufferedEvent, { passive: true });
      for (const name of DISCOVERY_EVENTS) {
        window.addEventListener(name, onBufferedEvent, { passive: true });
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('arcward:open-field-guide', onStubOpenEvent);
      document.addEventListener(WEATHER_EVENT, onBufferedEvent, { passive: true });
      for (const name of DISCOVERY_EVENTS) {
        document.addEventListener(name, onBufferedEvent, { passive: true });
      }
    }

    if (typeof app.onRingChange === 'function') {
      try {
        offRing = app.onRingChange(() => upgrade(false));
      } catch {
        offRing = undefined;
      }
    }

    if (app.sim && typeof app.sim.on === 'function') {
      try {
        offView = app.sim.on('view', (m) => {
          if (stopped || ctrl || upgrading || !m?.pos) return;
          if (!spawnPos) spawnPos = m.pos;
          if (m.mode === 'fly' || m.pos.h > WAKE_HIGHLAND_M) {
            upgrade(false);
            return;
          }
          const ds = (m.pos.ts0 - spawnPos.ts0) * 64 + (m.pos.s - spawnPos.s);
          const du = m.pos.u - spawnPos.u;
          const dh = Math.abs(m.pos.h - spawnPos.h);
          if (ds * ds + du * du >= WAKE_DIST_SQ_M || dh >= WAKE_ALT_DELTA_M) {
            upgrade(false);
          }
        });
      } catch {
        offView = undefined;
      }
    }
  }

  return () => {
    if (stopped) return;
    stopped = true;
    bufferedEvents.length = 0;
    cleanupStubListeners();
    cleanupStubDom();
    ctrl?.stop();
    ctrl = null;
  };
}

// Contextual first-light & shared-link controls hint (docs/design/31-onboarding.md).
// Shows one short dismissible prompt at a time (no text walls), persisted across visits.
import { h } from '../../dom.ts';
import { phoneLayoutApplies } from '../../mobile-layout.ts';
import type { Panel } from '../../types.ts';

export const HINTS_DISMISSED_KEY = 'arcward.ui.dismissedHints';
export const MAX_DISMISSED_STORAGE_CHARS = 4096;

interface Hint {
  readonly id: string;
  readonly text: string;
}

const FRESH_HINTS: readonly Hint[] = [
  {
    id: 'look-up',
    text: 'Look up — drag or click to look around (Tab shows the cursor) and spot the ring arch overhead.',
  },
  {
    id: 'move',
    text: 'Move with W A S D (Shift sprints) · press F to fly (Space up, C down · Scroll / [ ] speed · Shift 10x) · H hides UI.',
  },
  {
    id: 'survey',
    text: 'Aim at the ground or arch to survey what you see and how far it is.',
  },
];

const SHARED_HINTS: readonly Hint[] = [
  {
    id: 'shared-controls',
    text: 'Click to look · W A S D move (Shift sprints) · F fly (Scroll / [ ] speed · Shift 10x) · aim to survey · H hides UI.',
  },
];

// On a phone with the phone layout on (task ui-mobile-layout): touch wording, shown once.
const TOUCH_FRESH_HINTS: readonly Hint[] = [
  {
    id: 'touch-look-up',
    text: 'Drag your right thumb to look around. Look up to see the ring arch overhead.',
  },
  {
    id: 'touch-move',
    text: 'Left thumb moves (push edge to sprint). Fly takes off, Up/Down climb, slider scrubs speed. Menu has time, ring and share.',
  },
  {
    id: 'touch-survey',
    text: 'Aim at the ground or the arch and tap Survey to see what it is and how far.',
  },
];

const TOUCH_SHARED_HINTS: readonly Hint[] = [
  {
    id: 'touch-shared-controls',
    text: 'Left thumb moves (push edge to sprint), right thumb looks. Fly takes off (slider scrubs speed), Survey reads aim, Menu has the rest.',
  },
];

export const KNOWN_HINT_IDS: ReadonlySet<string> = new Set([
  ...FRESH_HINTS.map((h) => h.id),
  ...SHARED_HINTS.map((h) => h.id),
  ...TOUCH_FRESH_HINTS.map((h) => h.id),
  ...TOUCH_SHARED_HINTS.map((h) => h.id),
]);

export const CONTROLS_HINT_STYLE_ID = 'aw-controls-hint-style';

export const CONTROLS_HINT_CSS = `
.aw-panel.aw-p-controls-hint {
  max-width: min(27.5em, calc(100dvw - 24px));
}
.aw-panel.aw-p-controls-hint[hidden],
html.aw-clean .aw-panel.aw-p-controls-hint,
body.aw-clean .aw-panel.aw-p-controls-hint,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-controls-hint,
.aw-ui.aw-clean .aw-panel.aw-p-controls-hint,
.aw-clean .aw-panel.aw-p-controls-hint {
  display: none;
}
.aw-hint-text {
  margin: 0 0 0.4em;
  color: var(--aw-text);
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.aw-p-controls-hint .aw-row {
  justify-content: flex-end;
}
.aw-p-controls-hint button:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-controls-hint,
  .aw-p-controls-hint * {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-controls-hint {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-p-controls-hint .aw-hint-text {
    color: CanvasText;
  }
  .aw-p-controls-hint button,
  .aw-p-controls-hint button:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-p-controls-hint button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-controls-hint button:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(CONTROLS_HINT_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = CONTROLS_HINT_STYLE_ID;
  style.textContent = CONTROLS_HINT_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(CONTROLS_HINT_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

function safeStorage(
  custom?: Pick<Storage, 'getItem' | 'setItem'>,
): Pick<Storage, 'getItem' | 'setItem'> {
  return {
    getItem(k: string): string | null {
      try {
        return (custom ?? globalThis.localStorage)?.getItem(k) ?? null;
      } catch {
        return null;
      }
    },
    setItem(k: string, v: string): void {
      try {
        (custom ?? globalThis.localStorage)?.setItem(k, v);
      } catch {
        // Ignore blocked or throwing storage.
      }
    },
  };
}

export function parseDismissedHints(raw: string | null | undefined): Set<string> {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_DISMISSED_STORAGE_CHARS) {
    return new Set();
  }
  const out = new Set<string>();
  for (const part of raw.split(',')) {
    const id = part.trim();
    if (id && KNOWN_HINT_IDS.has(id)) out.add(id);
  }
  return out;
}

function loadDismissed(store: Pick<Storage, 'getItem'>): Set<string> {
  return parseDismissedHints(store.getItem(HINTS_DISMISSED_KEY));
}

function saveDismissed(store: Pick<Storage, 'setItem'>, ids: ReadonlySet<string>): void {
  const valid = [...ids].filter((id) => KNOWN_HINT_IDS.has(id)).sort();
  store.setItem(HINTS_DISMISSED_KEY, valid.join(','));
}

const FIRST_LIGHT_EVENT = 'arcward:first-light';

function hasExplicitFirstLightFlag(flags: readonly string[] | undefined): boolean {
  if (!Array.isArray(flags)) return false;
  return (
    flags.includes('first-light') &&
    !flags.includes('no-first-light') &&
    !flags.includes('-first-light')
  );
}

function hasVisibleFirstLightBanner(doc: Document): boolean {
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('.aw-first-light:not([hidden])') !== null;
  } catch {
    return false;
  }
}

const panel: Panel = {
  id: 'controls-hint',
  area: 'top-left',
  order: 10,
  mount({ api, state, el }) {
    const store = safeStorage(api.storage);
    const arrival = api.arrival ?? 'fresh';
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    // Touch wording while the phone layout applies; it can start or stop on a rotation or
    // resize, so the list is chosen each time it is drawn.
    const touch = () => {
      if (api.mobileLayout !== true || win === null) return false;
      try {
        return phoneLayoutApplies(win);
      } catch {
        return false;
      }
    };
    let list = currentList();
    function currentList(): readonly Hint[] {
      if (touch()) return arrival === 'shared' ? TOUCH_SHARED_HINTS : TOUCH_FRESH_HINTS;
      return arrival === 'shared' ? SHARED_HINTS : FRESH_HINTS;
    }
    const dismissed = loadDismissed(store);
    let firstLightFromEvent: boolean | null = null;
    let suppressedInitialLookUp = false;
    const isFirstLightActive = () => {
      if (firstLightFromEvent !== null) {
        return firstLightFromEvent || hasVisibleFirstLightBanner(doc);
      }
      return hasVisibleFirstLightBanner(doc) || hasExplicitFirstLightFlag(state.address?.flags);
    };

    let styleAcquired = false;
    const setStyleActive = (need: boolean) => {
      if (need === styleAcquired) return;
      styleAcquired = need;
      if (need) acquireStyle(doc);
      else releaseStyle(doc);
    };

    const textEl = h('p', { class: 'aw-hint-text' });
    const dismissBtn = h('button', { type: 'button', 'data-action': 'dismiss' }, 'Dismiss');
    const hideAllBtn = h('button', { type: 'button', 'data-action': 'dismiss-all' }, 'Hide hints');
    const row = h('div', { class: 'aw-row' }, hideAllBtn, dismissBtn);

    const remaining = () => {
      const suppressLookUp = suppressedInitialLookUp || isFirstLightActive();
      return list.filter(
        (hint) =>
          !dismissed.has(hint.id) &&
          !(suppressLookUp && (hint.id === 'look-up' || hint.id === 'touch-look-up')),
      );
    };

    const draw = () => {
      if (isFirstLightActive()) {
        suppressedInitialLookUp = true;
        setStyleActive(false);
        el.replaceChildren();
        el.hidden = true;
        return;
      }
      const left = remaining();
      const current = left[0];
      if (!current) {
        setStyleActive(false);
        el.replaceChildren();
        el.hidden = true;
        return;
      }
      setStyleActive(true);
      el.hidden = false;
      textEl.textContent = current.text;
      if (left.length > 1) {
        if (!hideAllBtn.isConnected) row.prepend(hideAllBtn);
      } else {
        hideAllBtn.remove();
      }
      if (!textEl.isConnected) el.replaceChildren(textEl, row);
    };

    let destroyed = false;

    const onFirstLightState = (ev: Event) => {
      if (destroyed) return;
      const detail = (ev as CustomEvent<{ dismissed?: unknown }> | undefined)?.detail;
      const active = !(detail && typeof detail === 'object' && detail.dismissed === true);
      firstLightFromEvent = active;
      if (active) suppressedInitialLookUp = true;
      draw();
    };
    try {
      win?.addEventListener?.(FIRST_LIGHT_EVENT, onFirstLightState as EventListener);
    } catch {
      // Ignore detached or restricted window listener failures.
    }
    try {
      doc.addEventListener?.(FIRST_LIGHT_EVENT, onFirstLightState as EventListener);
    } catch {
      // Ignore detached or synthetic document listener failures.
    }

    dismissBtn.addEventListener('click', () => {
      if (destroyed) return;
      const current = remaining()[0];
      if (!current) return;
      dismissed.add(current.id);
      saveDismissed(store, dismissed);
      draw();
    });

    hideAllBtn.addEventListener('click', () => {
      if (destroyed) return;
      for (const hint of list) dismissed.add(hint.id);
      saveDismissed(store, dismissed);
      draw();
    });

    draw();
    if (!api.mobileLayout || win === null) {
      return {
        render() {
          draw();
        },
        destroy() {
          if (destroyed) return;
          destroyed = true;
          try {
            win?.removeEventListener?.(FIRST_LIGHT_EVENT, onFirstLightState as EventListener);
          } catch {
            // Ignore teardown errors on detached windows.
          }
          try {
            doc.removeEventListener?.(FIRST_LIGHT_EVENT, onFirstLightState as EventListener);
          } catch {
            // Ignore teardown errors on synthetic documents.
          }
          setStyleActive(false);
        },
      };
    }
    let coarse: MediaQueryList | undefined;
    try {
      coarse = win.matchMedia?.('(pointer: coarse)');
    } catch {
      coarse = undefined;
    }
    const onLayout = () => {
      if (destroyed) return;
      const next = currentList();
      if (next === list) return;
      list = next;
      draw();
    };
    try {
      win.addEventListener?.('resize', onLayout);
    } catch {
      // Ignore detached or restricted window listener failures.
    }
    try {
      coarse?.addEventListener?.('change', onLayout);
    } catch {
      // Ignore non-standard MediaQueryList implementations.
    }
    return {
      render() {
        draw();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        try {
          win.removeEventListener?.(FIRST_LIGHT_EVENT, onFirstLightState as EventListener);
        } catch {
          // Ignore teardown errors on detached windows.
        }
        try {
          doc.removeEventListener?.(FIRST_LIGHT_EVENT, onFirstLightState as EventListener);
        } catch {
          // Ignore teardown errors on synthetic documents.
        }
        try {
          win.removeEventListener?.('resize', onLayout);
        } catch {
          // Ignore teardown errors on detached windows.
        }
        try {
          coarse?.removeEventListener?.('change', onLayout);
        } catch {
          // Ignore teardown errors on custom MediaQueryList implementations.
        }
        setStyleActive(false);
      },
    };
  },
};

export default panel;

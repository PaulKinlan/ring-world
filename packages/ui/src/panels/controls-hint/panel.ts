// Contextual first-light & shared-link controls hint (docs/design/31-onboarding.md).
// Shows one short dismissible prompt at a time (no text walls), persisted across visits.
import { h } from '../../dom.ts';
import { phoneLayoutApplies } from '../../mobile-layout.ts';
import type { Panel } from '../../types.ts';

export const HINTS_DISMISSED_KEY = 'arcward.ui.dismissedHints';

interface Hint {
  readonly id: string;
  readonly text: string;
}

const FRESH_HINTS: readonly Hint[] = [
  {
    id: 'look-up',
    text: 'Look up — drag or click to look around (Tab frees cursor) and spot the ring arch overhead.',
  },
  {
    id: 'move',
    text: 'Move with W A S D · press F to fly (Space up, C down · Scroll / [ ] speed · Shift 10x) · H hides UI.',
  },
  {
    id: 'survey',
    text: 'Aim at the ground or arch to survey what you see and how far it is.',
  },
];

const SHARED_HINTS: readonly Hint[] = [
  {
    id: 'shared-controls',
    text: 'Click to look · W A S D move · F fly (Scroll / [ ] speed · Shift 10x) · aim to survey · H hides UI.',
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
    text: 'Left thumb moves. Fly takes off, Up and Down climb. Menu has time, ring and share.',
  },
  {
    id: 'touch-survey',
    text: 'Aim at the ground or the arch and tap Survey to see what it is and how far.',
  },
];

const TOUCH_SHARED_HINTS: readonly Hint[] = [
  {
    id: 'touch-shared-controls',
    text: 'Left thumb moves, right thumb looks. Fly takes off, Survey reads what you aim at, Menu has the rest.',
  },
];

const CSS = `
.aw-panel.aw-p-controls-hint {
  max-width: min(26em, calc(100dvw - 24px));
}
.aw-hint-text {
  margin: 0 0 0.5em;
  color: var(--aw-text);
  line-height: 1.4;
}
.aw-p-controls-hint .aw-row {
  justify-content: flex-end;
}
`;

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

function loadDismissed(store: Pick<Storage, 'getItem'>): Set<string> {
  const raw = store.getItem(HINTS_DISMISSED_KEY);
  if (!raw) return new Set();
  return new Set(raw.split(',').filter(Boolean));
}

function saveDismissed(store: Pick<Storage, 'setItem'>, ids: ReadonlySet<string>): void {
  store.setItem(HINTS_DISMISSED_KEY, [...ids].sort().join(','));
}

const panel: Panel = {
  id: 'controls-hint',
  area: 'top-left',
  order: 10,
  mount({ api, el }) {
    const store = safeStorage(api.storage);
    const arrival = api.arrival ?? 'fresh';
    const win = el.ownerDocument.defaultView;
    // Touch wording while the phone layout applies; it can start or stop on a rotation or
    // resize, so the list is chosen each time it is drawn.
    const touch = () => api.mobileLayout === true && win !== null && phoneLayoutApplies(win);
    let list = currentList();
    function currentList(): readonly Hint[] {
      if (touch()) return arrival === 'shared' ? TOUCH_SHARED_HINTS : TOUCH_FRESH_HINTS;
      return arrival === 'shared' ? SHARED_HINTS : FRESH_HINTS;
    }
    const dismissed = loadDismissed(store);

    const style = h('style', {}, CSS);
    const textEl = h('p', { class: 'aw-hint-text' });
    const dismissBtn = h('button', { type: 'button', 'data-action': 'dismiss' }, 'Dismiss');
    const hideAllBtn = h('button', { type: 'button', 'data-action': 'dismiss-all' }, 'Hide hints');
    const row = h('div', { class: 'aw-row' }, hideAllBtn, dismissBtn);

    const remaining = () => list.filter((hint) => !dismissed.has(hint.id));

    const draw = () => {
      const left = remaining();
      const current = left[0];
      if (!current) {
        el.replaceChildren();
        el.hidden = true;
        return;
      }
      el.hidden = false;
      textEl.textContent = current.text;
      if (left.length > 1) {
        if (!hideAllBtn.isConnected) row.prepend(hideAllBtn);
      } else {
        hideAllBtn.remove();
      }
      if (!textEl.isConnected) el.replaceChildren(style, textEl, row);
    };

    let destroyed = false;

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
        destroy() {
          destroyed = true;
        },
      };
    }
    const coarse = win.matchMedia?.('(pointer: coarse)');
    const onLayout = () => {
      if (destroyed) return;
      const next = currentList();
      if (next === list) return;
      list = next;
      draw();
    };
    win.addEventListener('resize', onLayout);
    coarse?.addEventListener?.('change', onLayout);
    return {
      destroy() {
        destroyed = true;
        win.removeEventListener('resize', onLayout);
        coarse?.removeEventListener?.('change', onLayout);
      },
    };
  },
};

export default panel;

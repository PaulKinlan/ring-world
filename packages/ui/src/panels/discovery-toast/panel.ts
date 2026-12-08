// Discovery toast (`?flags=ui-atlas-and-waypoints`, design 20): briefly presents a newly
// discovered feature's name and kind for 4 seconds without stealing focus or pointer lock,
// announced once through a polite live region. Strictly driven by `state.latestDiscovery`
// so hydrating historical entries via `state.atlas` on boot never triggers announcements.
import { featureName } from '@arcward/address';
import type { AtlasEntry } from '@arcward/core';
import { h, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import { formatFeatureKind, isExploreEnabled, safeFeatureRefKey } from '../atlas/helpers.ts';

/** How long a discovery toast stays visible, in milliseconds (task `ui-atlas-and-waypoints`). */
export const DISCOVERY_TOAST_MS = 4000;

const CSS = `
.aw-panel.aw-p-discovery-toast {
  position: fixed;
  top: 18px;
  left: 50%;
  transform: translateX(-50%);
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  backdrop-filter: none;
  box-shadow: none;
  pointer-events: none;
  z-index: 16;
  max-width: min(26em, calc(100dvw - 32px));
}
.aw-panel.aw-p-discovery-toast:empty { display: none; }
.aw-disc-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.16em;
  padding: 0.62em 1.25em;
  border-radius: var(--aw-radius);
  background: rgb(10 13 20 / 0.96);
  border: 1px solid rgb(255 200 114 / 0.55);
  border-top: 2px solid var(--aw-accent);
  box-shadow: 0 10px 28px rgb(0 0 0 / 0.48);
  text-align: center;
  opacity: 0;
  transform: translateY(-6px);
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.aw-disc-card.aw-disc-visible {
  opacity: 1;
  transform: translateY(0);
}
.aw-disc-card[hidden] { display: none; }
.aw-disc-kicker {
  font-size: 0.76em;
  font-weight: 650;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--aw-accent);
}
.aw-disc-name {
  font-size: 1.18em;
  font-weight: 650;
  color: var(--aw-text);
  overflow-wrap: anywhere;
}
@media (prefers-reduced-motion: reduce) {
  .aw-disc-card {
    transform: none;
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-disc-card {
    background: Canvas;
    color: CanvasText;
    border-color: Highlight;
  }
  .aw-disc-kicker { color: Highlight; }
  .aw-disc-name { color: CanvasText; }
}
`;

function discoveryKey(entry: AtlasEntry): string {
  return `${safeFeatureRefKey(entry.ref)}:${entry.how}:${entry.atMs}`;
}

const panel: Panel = {
  id: 'discovery-toast',
  area: 'top-left',
  order: 54,
  mount({ api, state, el }) {
    const styleEl = h('style', {}, CSS);
    const kicker = h('span', { class: 'aw-disc-kicker' });
    const nameEl = h('span', { class: 'aw-disc-name' });
    const card = h(
      'div',
      { class: 'aw-disc-card', hidden: true, 'aria-hidden': 'true' },
      kicker,
      nameEl,
    );
    const live = h('span', {
      class: 'aw-sr-only',
      role: 'status',
      'aria-live': 'polite',
      'aria-atomic': 'true',
    });

    let mountedDom = false;
    let destroyed = false;
    let lastEntry: AtlasEntry | null | undefined;
    let lastAnnouncedKey: string | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;

    const ensureDom = () => {
      if (mountedDom) return;
      mountedDom = true;
      el.append(styleEl, card, live);
    };

    const clearHide = () => {
      if (hideTimer !== undefined) {
        clearTimeout(hideTimer);
        hideTimer = undefined;
      }
    };

    const hideCard = () => {
      clearHide();
      card.classList.remove('aw-disc-visible');
      card.hidden = true;
    };

    return {
      render(changed) {
        if (destroyed) return;
        if (changed.size > 0 && !changed.has('latestDiscovery') && !changed.has('address')) return;
        if (!isExploreEnabled(api.explore, state.address.flags)) {
          if (mountedDom) {
            hideCard();
            setText(live, '');
          }
          return;
        }
        ensureDom();
        const entry = state.latestDiscovery ?? null;
        if (entry === lastEntry) return;
        lastEntry = entry;
        if (!entry) {
          hideCard();
          return;
        }
        const key = discoveryKey(entry);
        if (key === lastAnnouncedKey) return;
        lastAnnouncedKey = key;

        const name = featureName(entry.kind, entry.nameSeed);
        const kindLabel = formatFeatureKind(entry.kind);
        setText(kicker, `Discovered · ${kindLabel}`);
        setText(nameEl, name);
        card.hidden = false;
        card.classList.add('aw-disc-visible');
        setText(live, `Discovered ${kindLabel}: ${name}`);

        clearHide();
        hideTimer = setTimeout(() => {
          hideTimer = undefined;
          if (destroyed) return;
          card.classList.remove('aw-disc-visible');
          card.hidden = true;
        }, DISCOVERY_TOAST_MS);
      },
      destroy() {
        destroyed = true;
        clearHide();
      },
    };
  },
};

export default panel;

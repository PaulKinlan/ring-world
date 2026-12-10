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

export const DISCOVERY_TOAST_STYLE_ID = 'aw-discovery-toast-style';

export const DISCOVERY_TOAST_CSS = `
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
.aw-panel.aw-p-discovery-toast:empty,
.aw-panel.aw-p-discovery-toast[hidden],
html.aw-clean .aw-panel.aw-p-discovery-toast,
body.aw-clean .aw-panel.aw-p-discovery-toast,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-discovery-toast,
.aw-ui.aw-clean .aw-panel.aw-p-discovery-toast,
.aw-clean .aw-panel.aw-p-discovery-toast { display: none; }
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
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: Highlight;
  }
  .aw-disc-kicker { color: Highlight; }
  .aw-disc-name { color: CanvasText; }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(DISCOVERY_TOAST_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = DISCOVERY_TOAST_STYLE_ID;
  style.textContent = DISCOVERY_TOAST_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(DISCOVERY_TOAST_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

function discoveryKey(entry: AtlasEntry): string {
  const how = typeof entry.how === 'string' ? entry.how : '';
  const atMs = typeof entry.atMs === 'number' && Number.isFinite(entry.atMs) ? entry.atMs : 0;
  return `${safeFeatureRefKey(entry.ref)}:${how}:${atMs}`;
}

const panel: Panel = {
  id: 'discovery-toast',
  area: 'top-left',
  order: 54,
  mount({ api, state, el }) {
    const doc = el.ownerDocument;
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
    let styleAcquired = false;
    let destroyed = false;
    let lastEntry: AtlasEntry | null | undefined;
    let lastAnnouncedKey: string | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;

    const ensureDom = () => {
      if (mountedDom) return;
      mountedDom = true;
      if (!styleAcquired) {
        styleAcquired = true;
        acquireStyle(doc);
      }
      el.append(card, live);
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
        if (!isExploreEnabled(api.explore, state.address?.flags)) {
          if (mountedDom) {
            hideCard();
            setText(live, '');
          }
          return;
        }
        ensureDom();
        const rawEntry = state.latestDiscovery;
        const entry =
          rawEntry && typeof rawEntry === 'object' && !Array.isArray(rawEntry) ? rawEntry : null;
        if (entry === lastEntry) return;
        lastEntry = entry;
        if (!entry) {
          hideCard();
          return;
        }
        const key = discoveryKey(entry);
        if (key === lastAnnouncedKey) return;
        lastAnnouncedKey = key;

        const safeSeed =
          typeof entry.nameSeed === 'number' && Number.isFinite(entry.nameSeed)
            ? entry.nameSeed
            : 0;
        const name = featureName(entry.kind, safeSeed);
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
        if (destroyed) return;
        destroyed = true;
        clearHide();
        if (styleAcquired) {
          styleAcquired = false;
          releaseStyle(doc);
        }
      },
    };
  },
};

export default panel;

// Dormant Wave M3-D subterranean depth, skylight shaft, flooded-chamber & headlamp HUD
// (`?flags=caves-lighting`, docs/tasks/ui-caves-hud.md).
// Starts completely hidden (`el.hidden = true`, 0 DOM nodes, 0 `<style>` tags, 0 per-frame work).
// Zero `innerHTML`; WCAG 2.2 AA (>= 4.5:1), `forced-colors`, `prefers-reduced-motion`, `--aw-scale`,
// and Clean View (`.aw-clean`).
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import {
  CAVES_HUD_ACTION_EVENT,
  CAVES_HUD_EVENT,
  CAVES_HUD_READY_EVENT,
  type CavesHudActionDetail,
  deriveCaveHazard,
  formatCaveDepthReadout,
  formatChamberSummary,
  formatShaftDistance,
  type NormalizedCavesHudDetail,
  normalizeCavesHudDetail,
} from './types.ts';

export const CAVES_HUD_CSS = `
.aw-panel.aw-p-caves-hud {
  min-width: 14.5em;
  max-width: min(19.5em, calc(100vw - 24px));
  max-width: min(19.5em, calc(100dvw - 24px));
  max-height: calc(100dvh - 140px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.52em 0.74em;
  border-radius: var(--aw-radius, 0.8em);
  background: #0e1420;
  background-color: #0e1420;
  color: #f4f7fc;
  border: 1px solid #6b88b0;
  font-size: calc(0.84rem * clamp(0.75, var(--aw-scale, 1), 2));
}
.aw-panel.aw-p-caves-hud[hidden],
html.aw-clean .aw-panel.aw-p-caves-hud,
body.aw-clean .aw-panel.aw-p-caves-hud,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-caves-hud,
.aw-ui.aw-clean .aw-panel.aw-p-caves-hud,
.aw-clean .aw-panel.aw-p-caves-hud {
  display: none;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-caves-hud,
:where(body:has(.aw-toast.aw-show)) .aw-panel.aw-p-caves-hud {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-caves-hud,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-caves-hud {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-caves-hud {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-panel.aw-p-caves-hud {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-caves-hud,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-caves-hud {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-caves-hud {
  max-height: calc(100dvh - 328px);
}
.aw-p-caves-hud .aw-ch-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.55em;
}
.aw-p-caves-hud .aw-ch-depth {
  font-size: 0.96em;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #f4f7fc;
  white-space: nowrap;
}
.aw-p-caves-hud .aw-ch-status {
  font-size: 0.80em;
  font-weight: 700;
  color: #7ef2a6;
  white-space: nowrap;
}
.aw-p-caves-hud .aw-ch-status[data-hazard="deep"] {
  color: #93e5ff;
}
.aw-p-caves-hud .aw-ch-status[data-hazard="low-lamp"] {
  color: #ffd07b;
}
.aw-p-caves-hud .aw-ch-status[data-hazard="flooded"] {
  color: #ff9f9f;
}
.aw-p-caves-hud .aw-ch-meter {
  position: relative;
  height: 0.44em;
  margin-top: 0.38em;
  border-radius: 999px;
  background: #1b2538;
  border: 1px solid #485b7a;
  overflow: hidden;
}
.aw-p-caves-hud .aw-ch-fill {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  width: 100%;
  transform-origin: left center;
  transform: scaleX(0);
  transition: transform 0.12s linear;
  background: #7ef2a6;
}
.aw-p-caves-hud .aw-ch-fill[data-hazard="deep"] {
  background: #93e5ff;
}
.aw-p-caves-hud .aw-ch-fill[data-hazard="low-lamp"] {
  background: #ffd07b;
}
.aw-p-caves-hud .aw-ch-fill[data-hazard="flooded"] {
  background: #ff9f9f;
}
.aw-p-caves-hud .aw-ch-shaft,
.aw-p-caves-hud .aw-ch-sub {
  margin-top: 0.30em;
  font-size: 0.78em;
  font-variant-numeric: tabular-nums;
  color: #cfe0f5;
}
.aw-p-caves-hud .aw-ch-actions {
  display: flex;
  gap: 0.4em;
  margin-top: 0.44em;
}
.aw-ui button.aw-ch-btn,
button.aw-ch-btn {
  min-height: 26px;
  padding: 0.22em 0.55em;
  border-radius: 0.45em;
  border: 1px solid #597299;
  background: #182336;
  background-color: #182336;
  color: #f4f7fc;
  font-size: 0.76em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-ch-btn:hover:not(:disabled),
button.aw-ch-btn:hover:not(:disabled) {
  background: #23334e;
  background-color: #23334e;
  border-color: #93e5ff;
}
.aw-ui button.aw-ch-btn:focus-visible,
button.aw-ch-btn:focus-visible {
  outline: 2px solid #93e5ff;
  outline-offset: 2px;
}
.aw-ui button.aw-ch-btn[aria-pressed="true"],
button.aw-ch-btn[aria-pressed="true"] {
  background: #273752;
  background-color: #273752;
  border-color: #93e5ff;
  color: #cfefff;
}
.aw-p-caves-hud .aw-ch-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-caves-hud .aw-ch-fill {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-caves-hud,
  .aw-p-caves-hud .aw-ch-meter {
    forced-color-adjust: auto;
    background: Canvas;
    background-color: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-panel.aw-p-caves-hud {
    border-color: Highlight;
  }
  .aw-p-caves-hud .aw-ch-depth,
  .aw-p-caves-hud .aw-ch-status,
  .aw-p-caves-hud .aw-ch-shaft,
  .aw-p-caves-hud .aw-ch-sub {
    color: CanvasText;
  }
  .aw-p-caves-hud .aw-ch-fill {
    forced-color-adjust: none;
    background: Highlight;
  }
  .aw-ui button.aw-ch-btn,
  .aw-ui button.aw-ch-btn:hover:not(:disabled),
  button.aw-ch-btn,
  button.aw-ch-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    background-color: ButtonFace;
    color: ButtonText;
    border: 2px solid ButtonText;
  }
  .aw-ui button.aw-ch-btn[aria-pressed="true"],
  .aw-ui button.aw-ch-btn[aria-pressed="true"]:hover:not(:disabled),
  button.aw-ch-btn[aria-pressed="true"],
  button.aw-ch-btn[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    background-color: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-ch-btn:disabled,
  button.aw-ch-btn:disabled {
    background: ButtonFace;
    background-color: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-ch-btn:focus-visible,
  button.aw-ch-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const CSS = CAVES_HUD_CSS;

const HAZARD_LABELS = {
  safe: 'Sheltered',
  deep: 'Deep Cavern',
  'low-lamp': 'Darkness Alert',
  flooded: 'Flooded Chamber',
} as const;

const panel: Panel = {
  id: 'caves-hud',
  area: 'bottom-left',
  order: 35,
  mount({ el }) {
    const doc = el.ownerDocument ?? document;
    el.hidden = true;

    let destroyed = false;
    let built = false;
    let headlampOn = false;
    let styleEl: HTMLStyleElement | null = null;
    let depthEl: HTMLElement | null = null;
    let statusEl: HTMLElement | null = null;
    let meterEl: HTMLElement | null = null;
    let fillEl: HTMLElement | null = null;
    let shaftEl: HTMLElement | null = null;
    let subEl: HTMLElement | null = null;
    let lampBtn: HTMLButtonElement | null = null;
    let pingBtn: HTMLButtonElement | null = null;
    let liveEl: HTMLElement | null = null;

    let lastScaleTransform = '';
    let lastAnnounceKey = '';

    const emitAction = (action: CavesHudActionDetail['action']): void => {
      if (destroyed) return;
      try {
        if (typeof CustomEvent === 'function') {
          doc.dispatchEvent(
            new CustomEvent<CavesHudActionDetail>(CAVES_HUD_ACTION_EVENT, {
              detail: { action, headlampOn },
            }),
          );
        }
      } catch {
        // Isolate throwing host listeners so HUD buttons remain responsive.
      }
    };

    const ensureDom = (): void => {
      if (built) return;
      built = true;

      styleEl = h('style', {}, CSS);
      depthEl = h('span', { class: 'aw-ch-depth' }, 'Surface · 0 m');
      statusEl = h('span', { class: 'aw-ch-status', 'data-hazard': 'safe' }, 'Sheltered');
      const head = h('div', { class: 'aw-ch-head' }, depthEl, statusEl);

      fillEl = h('div', { class: 'aw-ch-fill', 'data-hazard': 'safe' });
      meterEl = h(
        'div',
        {
          class: 'aw-ch-meter',
          role: 'meter',
          'aria-label': 'Cave enclosure depth ratio',
          'aria-valuemin': '0',
          'aria-valuemax': '100',
          'aria-valuenow': '0',
          'aria-valuetext': '0% enclosed',
        },
        fillEl,
      );

      shaftEl = h('div', { class: 'aw-ch-shaft' }, 'Sealed Rock · 0% enclosed');
      subEl = h('div', { class: 'aw-ch-sub' }, 'Sky 50% · Lamp Off');

      lampBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-ch-btn',
          'data-action': 'toggle-headlamp',
          'aria-pressed': 'false',
        },
        'Headlamp Off',
      ) as HTMLButtonElement;
      pingBtn = h(
        'button',
        { type: 'button', class: 'aw-ch-btn', 'data-action': 'ping-shaft' },
        'Ping Shaft',
      ) as HTMLButtonElement;

      lampBtn.addEventListener('click', () => {
        if (destroyed) return;
        headlampOn = !headlampOn;
        if (lampBtn) {
          setAttr(lampBtn, 'aria-pressed', headlampOn ? 'true' : 'false');
          setText(lampBtn, headlampOn ? 'Headlamp On' : 'Headlamp Off');
        }
        emitAction('toggle-headlamp');
      });
      pingBtn.addEventListener('click', () => {
        if (!destroyed) emitAction('ping-shaft');
      });

      const actions = h('div', { class: 'aw-ch-actions' }, lampBtn, pingBtn);
      liveEl = h('div', { class: 'aw-ch-live', 'aria-live': 'polite', 'aria-atomic': 'true' });

      el.setAttribute('aria-label', 'Subterranean cavern depth and headlamp status');
      el.append(styleEl, head, meterEl, shaftEl, subEl, actions, liveEl);
    };

    const applySnapshot = (detail: NormalizedCavesHudDetail): void => {
      if (destroyed) return;
      if (!detail.active || !detail.visible) {
        el.hidden = true;
        return;
      }

      ensureDom();
      el.hidden = false;
      headlampOn = detail.headlampOn;

      const hazard = deriveCaveHazard(detail);
      const hazardLabel = HAZARD_LABELS[hazard];
      const depthStr = formatCaveDepthReadout(detail);
      const shaftStr = formatShaftDistance(detail);
      const subStr = formatChamberSummary(detail);
      const enclosedPct = Math.round(detail.enclosure * 100);

      if (depthEl) setText(depthEl, depthStr);
      if (statusEl) {
        setText(statusEl, hazardLabel);
        setAttr(statusEl, 'data-hazard', hazard);
      }
      if (meterEl) {
        setAttr(meterEl, 'aria-valuenow', String(enclosedPct));
        setAttr(meterEl, 'aria-valuetext', `${enclosedPct}% enclosed ${hazardLabel}`);
      }
      if (fillEl) {
        setAttr(fillEl, 'data-hazard', hazard);
        const transform = `scaleX(${Number(detail.enclosure.toFixed(3))})`;
        if (transform !== lastScaleTransform) {
          fillEl.style.transform = transform;
          lastScaleTransform = transform;
        }
      }
      if (shaftEl) setText(shaftEl, shaftStr);
      if (subEl) setText(subEl, subStr);
      if (lampBtn) {
        setAttr(lampBtn, 'aria-pressed', headlampOn ? 'true' : 'false');
        setText(lampBtn, headlampOn ? 'Headlamp On' : 'Headlamp Off');
      }

      const announceKey = `${hazard}:${detail.shaftKind}:${detail.flooded}`;
      if (liveEl && announceKey !== lastAnnounceKey) {
        lastAnnounceKey = announceKey;
        setText(liveEl, `${hazardLabel}, ${depthStr}, ${shaftStr}`);
      }
    };

    const onCavesEvent = (ev: Event): void => {
      if (destroyed || !ev || typeof ev !== 'object') return;
      const custom = ev as CustomEvent<unknown>;
      const detail = normalizeCavesHudDetail(custom.detail);
      if (!detail) return;
      applySnapshot(detail);
    };

    try {
      doc.addEventListener(CAVES_HUD_EVENT, onCavesEvent);
    } catch {
      // Isolate minimal host documents without event listener support.
    }
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(CAVES_HUD_READY_EVENT));
      }
    } catch {
      // Isolate throwing replay listeners on mount.
    }

    return {
      // Event-driven: render() performs zero work during regular UI flushes.
      render() {},
      destroy() {
        if (destroyed) return;
        destroyed = true;
        built = false;
        lastScaleTransform = '';
        lastAnnounceKey = '';
        try {
          doc.removeEventListener(CAVES_HUD_EVENT, onCavesEvent);
        } catch {
          // Ignore teardown errors on minimal host documents.
        }
        styleEl?.remove();
        el.replaceChildren();
        el.removeAttribute('aria-label');
        el.hidden = true;
        styleEl = null;
        depthEl = null;
        statusEl = null;
        meterEl = null;
        fillEl = null;
        shaftEl = null;
        subEl = null;
        lampBtn = null;
        pingBtn = null;
        liveEl = null;
      },
    };
  },
};

export default panel;

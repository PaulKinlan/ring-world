// Lazy-injected DOM integrations for M5 Survival (`?flags=survival`, #5967, Design 75):
// - New-ring mode selector inside `[data-panel="ring-picker"]` (never on first landing screen)
// - Settings controls inside `dialog.aw-opt-dialog` / `[data-panel="options"]`
// - Sector danger readout line inside `[data-panel="survey-readout"]`
// - Dropped-pack markers on `[data-panel="compass"]` and `[data-panel="ring-minimap"]`
// - Three one-time dismissible hints (`check-yourself`, `make-camp`, `danger-rating`).
import type { RingSpec } from '@arcward/core';
import { projectTacticalPinToSvg } from '../ring-minimap/pins.ts';
import { formatSurvivalHintCopy } from './helpers.ts';
import type {
  SurvivalHintId,
  SurvivalPackMarkerReadout,
  SurvivalPlayMode,
  SurvivalPreferences,
  SurvivalSharedSwitchState,
  SurvivalSurveyDangerReadout,
} from './types.ts';

const OVERLAY_STYLE_ID = 'aw-survival-overlays-style';
const SVG_NS = 'http://www.w3.org/2000/svg';

const OVERLAY_CSS = `
.aw-surv-newring,
.aw-surv-opt-section {
  display: flex;
  flex-direction: column;
  gap: 0.45em;
  margin-top: 0.6em;
  padding-top: 0.55em;
  border-top: 1px solid var(--aw-line, rgba(160, 175, 195, 0.25));
}
.aw-surv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  flex-wrap: wrap;
}
.aw-surv-label {
  font-size: 0.82em;
  font-weight: 600;
  color: var(--aw-text, #f4f7fb);
}
.aw-surv-seg {
  display: inline-flex;
  gap: 0.35em;
}
.aw-surv-btn {
  padding: 0.28em 0.65em;
  border-radius: 6px;
  border: 1px solid var(--aw-line, rgba(160, 175, 195, 0.35));
  background: rgba(15, 22, 34, 0.85);
  color: #f4f7fb;
  font: inherit;
  font-size: 0.8em;
  cursor: pointer;
}
.aw-surv-btn[aria-pressed='true'] {
  background: #f59e0b;
  color: #111827;
  border-color: #fbbf24;
  font-weight: 700;
}
.aw-surv-btn:focus-visible {
  outline: 2px solid #fbbf24;
  outline-offset: 2px;
}
.aw-surv-hint-note {
  font-size: 0.78em;
  color: #d1d5db;
}
.aw-surv-tip {
  position: fixed;
  right: max(14px, env(safe-area-inset-right, 0px));
  bottom: max(64px, env(safe-area-inset-bottom, 0px));
  z-index: var(--aw-z-hud-popover, 50);
  max-width: min(320px, calc(100vw - 28px));
  padding: 0.7em 0.85em;
  border-radius: 10px;
  background: rgba(12, 18, 28, 0.94);
  color: #f8fafc;
  border: 1px solid rgba(251, 191, 36, 0.45);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  display: flex;
  flex-direction: column;
  gap: 0.4em;
  font-size: 0.84em;
}
@media (max-width: 760px), (max-height: 560px) {
  .aw-surv-tip {
    left: 50%;
    right: auto;
    transform: translateX(-50%);
    bottom: max(172px, calc(env(safe-area-inset-bottom, 0px) + 168px));
  }
}
@media (pointer: coarse) {
  .aw-surv-btn {
    min-height: 44px;
    padding: 0.48em 0.85em;
  }
}
.aw-surv-tip[hidden] {
  display: none;
}
.aw-surv-tip-title {
  font-weight: 700;
  color: #fde68a;
}
.aw-surv-pack-compass {
  position: absolute;
  top: 2px;
  transform: translateX(-50%);
  padding: 0 4px;
  border-radius: 999px;
  background: #f59e0b;
  color: #111827;
  font-size: 0.66em;
  font-weight: 800;
  line-height: 1.35;
  white-space: nowrap;
  pointer-events: none;
}
.aw-surv-survey-danger {
  color: #fde68a;
  font-weight: 600;
}
html.aw-clean .aw-surv-tip,
body.aw-clean .aw-surv-tip,
body:has(.aw-ui.aw-clean) .aw-surv-tip,
.aw-ui.aw-clean .aw-surv-tip {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-surv-tip,
  .aw-surv-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-surv-tip {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-surv-btn {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-surv-btn[aria-pressed='true'],
  .aw-surv-pack-compass {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-surv-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

interface SurvivalOverlayCallbacks {
  readonly onSelectNewRingMode: (mode: SurvivalPlayMode) => void;
  readonly onRequestModeSwitch: (mode: SurvivalPlayMode) => void;
  readonly onToggleAlwaysMeters: () => void;
  readonly onToggleScreenCues: () => void;
  readonly onDismissHint: (id: SurvivalHintId) => void;
}

interface SurvivalOverlayState {
  readonly active: boolean;
  readonly visible: boolean;
  readonly spec: RingSpec | undefined;
  readonly sharedSwitch: SurvivalSharedSwitchState;
  readonly preferences: SurvivalPreferences;
  readonly activeHintId: SurvivalHintId | null;
  readonly surveyDanger: SurvivalSurveyDangerReadout | null;
  readonly droppedPackMarker: SurvivalPackMarkerReadout | null;
}

interface SurvivalOverlaysHandle {
  update(state: SurvivalOverlayState): void;
  stop(): void;
}

function el(
  doc: Document,
  tag: string,
  attrs: Record<string, string>,
  ...children: (Node | string)[]
): HTMLElement {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of children) {
    node.append(typeof c === 'string' ? doc.createTextNode(c) : c);
  }
  return node;
}

export function mountSurvivalOverlays(
  doc: Document | null | undefined,
  callbacks: SurvivalOverlayCallbacks,
): SurvivalOverlaysHandle {
  if (!doc || typeof doc.createElement !== 'function') {
    return { update() {}, stop() {} };
  }

  let stopped = false;
  let lastState: SurvivalOverlayState | null = null;
  let observer: MutationObserver | null = null;
  let syncing = false;

  const head = doc.head ?? doc.documentElement;
  let styleEl: HTMLStyleElement | null = null;
  if (head && !doc.getElementById(OVERLAY_STYLE_ID)) {
    styleEl = doc.createElement('style');
    styleEl.id = OVERLAY_STYLE_ID;
    styleEl.textContent = OVERLAY_CSS;
    head.append(styleEl);
  }

  // Persistent one-time corner hint host.
  const tipTitle = el(doc, 'div', { class: 'aw-surv-tip-title' });
  const tipText = el(doc, 'div', {});
  const tipBtn = el(
    doc,
    'button',
    { type: 'button', class: 'aw-surv-btn', 'data-survival-hint-dismiss': 'none' },
    'Got it',
  ) as HTMLButtonElement;
  const tipHost = el(
    doc,
    'aside',
    { class: 'aw-surv-tip', role: 'status', 'aria-live': 'polite', hidden: 'true' },
    tipTitle,
    tipText,
    el(doc, 'div', { class: 'aw-surv-row' }, tipBtn),
  );
  tipHost.hidden = true;
  if (doc.body && typeof doc.body.append === 'function') {
    doc.body.append(tipHost);
  }

  let currentHintId: SurvivalHintId | null = null;
  tipBtn.addEventListener('click', () => {
    if (!stopped && currentHintId) callbacks.onDismissHint(currentHintId);
  });

  const syncRingPicker = (state: SurvivalOverlayState): void => {
    const host = doc.querySelector('[data-panel="ring-picker"]');
    if (!host) return;
    const mountTarget = host.querySelector('.aw-body') ?? host;
    let box = mountTarget.querySelector<HTMLElement>('[data-survival-new-ring="true"]');
    if (!box) {
      const exploreBtn = el(
        doc,
        'button',
        { type: 'button', class: 'aw-surv-btn', 'data-survival-mode': 'explore' },
        'Explore',
      );
      const survivalBtn = el(
        doc,
        'button',
        { type: 'button', class: 'aw-surv-btn', 'data-survival-mode': 'survival' },
        'Survival',
      );
      exploreBtn.addEventListener('click', () => {
        if (!stopped) callbacks.onSelectNewRingMode('explore');
      });
      survivalBtn.addEventListener('click', () => {
        if (!stopped) callbacks.onSelectNewRingMode('survival');
      });
      box = el(
        doc,
        'div',
        { class: 'aw-surv-newring', 'data-survival-new-ring': 'true' },
        el(
          doc,
          'div',
          { class: 'aw-surv-row' },
          el(doc, 'span', { class: 'aw-surv-label' }, 'Start new ring in'),
          el(
            doc,
            'div',
            { class: 'aw-surv-seg', role: 'group', 'aria-label': 'New ring mode' },
            exploreBtn,
            survivalBtn,
          ),
        ),
      );
      mountTarget.append(box);
    }
    const btns = box.querySelectorAll<HTMLButtonElement>('button[data-survival-mode]');
    for (const btn of btns) {
      const m = btn.getAttribute('data-survival-mode');
      btn.setAttribute('aria-pressed', m === state.preferences.newRingMode ? 'true' : 'false');
    }
  };

  const syncSettings = (state: SurvivalOverlayState): void => {
    const optTarget =
      doc.querySelector('dialog.aw-opt-dialog .aw-opt-grid') ??
      doc.querySelector('[data-panel="options"]');
    if (!optTarget) return;
    let sec = optTarget.querySelector<HTMLElement>('[data-survival-settings="true"]');
    if (!sec) {
      const exploreBtn = el(
        doc,
        'button',
        { type: 'button', class: 'aw-surv-btn', 'data-survival-switch': 'explore' },
        'Explore',
      );
      const survivalBtn = el(
        doc,
        'button',
        { type: 'button', class: 'aw-surv-btn', 'data-survival-switch': 'survival' },
        'Survival',
      );
      const alwaysBtn = el(
        doc,
        'button',
        { type: 'button', class: 'aw-surv-btn', 'data-survival-always-meters': 'true' },
        'Always show meters',
      );
      const cuesBtn = el(
        doc,
        'button',
        { type: 'button', class: 'aw-surv-btn', 'data-survival-screen-cues': 'true' },
        'Screen edge cues',
      );
      const sharedNote = el(doc, 'div', {
        class: 'aw-surv-hint-note',
        'data-survival-switch-note': 'true',
      });

      exploreBtn.addEventListener('click', () => {
        if (!stopped) callbacks.onRequestModeSwitch('explore');
      });
      survivalBtn.addEventListener('click', () => {
        if (!stopped) callbacks.onRequestModeSwitch('survival');
      });
      alwaysBtn.addEventListener('click', () => {
        if (!stopped) callbacks.onToggleAlwaysMeters();
      });
      cuesBtn.addEventListener('click', () => {
        if (!stopped) callbacks.onToggleScreenCues();
      });

      sec = el(
        doc,
        'section',
        { class: 'aw-surv-opt-section aw-opt-section', 'data-survival-settings': 'true' },
        el(doc, 'h3', { class: 'aw-opt-section-title' }, 'Survival Mode'),
        el(
          doc,
          'div',
          { class: 'aw-surv-row' },
          el(doc, 'span', { class: 'aw-surv-label' }, 'This ring'),
          el(
            doc,
            'div',
            { class: 'aw-surv-seg', role: 'group', 'aria-label': 'Play mode' },
            exploreBtn,
            survivalBtn,
          ),
        ),
        sharedNote,
        el(doc, 'div', { class: 'aw-surv-row' }, alwaysBtn, cuesBtn),
      );
      optTarget.append(sec);
    }

    const sw = state.sharedSwitch;
    const shownMode = sw.pendingMode ?? sw.activeMode;
    for (const btn of sec.querySelectorAll<HTMLButtonElement>('button[data-survival-switch]')) {
      btn.setAttribute(
        'aria-pressed',
        btn.getAttribute('data-survival-switch') === shownMode ? 'true' : 'false',
      );
    }
    const alwaysBtn = sec.querySelector<HTMLButtonElement>('button[data-survival-always-meters]');
    alwaysBtn?.setAttribute('aria-pressed', state.preferences.alwaysMeters ? 'true' : 'false');
    const cuesBtn = sec.querySelector<HTMLButtonElement>('button[data-survival-screen-cues]');
    cuesBtn?.setAttribute('aria-pressed', state.preferences.screenCuesEnabled ? 'true' : 'false');

    const noteEl = sec.querySelector<HTMLElement>('[data-survival-switch-note]');
    if (noteEl) {
      const nextNote =
        sw.isSharedWorld && sw.pendingMode
          ? `Shared world: ${sw.pendingMode === 'survival' ? 'Survival' : 'Explore'} takes effect at your next camp or arrival.`
          : sw.isSharedWorld
            ? 'Shared world: mode changes apply at camp or arrival.'
            : 'Saves in its own survival slot alongside Explore.';
      if (noteEl.textContent !== nextNote) noteEl.textContent = nextNote;
    }
  };

  const syncSurveyDanger = (state: SurvivalOverlayState): void => {
    const panel = doc.querySelector('[data-panel="survey-readout"]');
    if (!panel) return;
    const danger = state.surveyDanger;
    const dl = panel.querySelector('dl');
    if (!danger || !state.active) {
      panel.querySelector('[data-survival-survey-dt="true"]')?.remove();
      panel.querySelector('[data-survival-survey-danger="true"]')?.remove();
      return;
    }
    const text = danger.lensDetail ? `${danger.label} · ${danger.lensDetail}` : danger.label;
    if (dl) {
      let dt = dl.querySelector<HTMLElement>('[data-survival-survey-dt="true"]');
      let dd = dl.querySelector<HTMLElement>('[data-survival-survey-danger="true"]');
      if (!dt || !dd) {
        dt = el(doc, 'dt', { 'data-survival-survey-dt': 'true' }, 'Danger');
        dd = el(doc, 'dd', {
          class: 'aw-surv-survey-danger',
          'data-survival-survey-danger': 'true',
        });
        dl.append(dt, dd);
      }
      if (dd.textContent !== text) dd.textContent = text;
    } else {
      let box = panel.querySelector<HTMLElement>('[data-survival-survey-danger="true"]');
      if (!box) {
        box = el(doc, 'div', {
          class: 'aw-surv-survey-danger',
          'data-survival-survey-danger': 'true',
        });
        panel.append(box);
      }
      if (box.textContent !== text) box.textContent = text;
    }
  };

  const syncPackMarkers = (state: SurvivalOverlayState): void => {
    const marker = state.active && state.droppedPackMarker ? state.droppedPackMarker : null;

    // 1. Compass window marker
    const compassHost =
      doc.querySelector<HTMLElement>('[data-panel="compass"] .aw-compass-window') ??
      doc.querySelector<HTMLElement>('[data-panel="compass"]');
    if (compassHost) {
      let cPin = compassHost.querySelector<HTMLElement>('[data-survival-pack-compass="true"]');
      if (!marker) {
        cPin?.remove();
      } else {
        if (!cPin) {
          cPin = el(doc, 'span', {
            class: 'aw-surv-pack-compass',
            'data-survival-pack-compass': 'true',
          });
          compassHost.append(cPin);
        }
        const pct = Math.max(6, Math.min(94, 50 + (marker.relativeAzimuthDeg / 90) * 50));
        const leftVal = `${pct.toFixed(1)}%`;
        if (cPin.style.left !== leftVal) cPin.style.left = leftVal;
        const nextPackText = `Pack ${Math.round(marker.distanceM)}m`;
        if (cPin.textContent !== nextPackText) cPin.textContent = nextPackText;
        if (cPin.title !== marker.label) cPin.title = marker.label;
      }
    }

    // 2. Minimap SVG or host marker
    const mapHost = doc.querySelector<HTMLElement>('[data-panel="ring-minimap"]');
    const fallbackSvg = mapHost ? null : doc.querySelector<SVGSVGElement>('svg.aw-rm-svg');
    const scopeRoot: ParentNode | null = mapHost ?? fallbackSvg;
    if (scopeRoot) {
      const svg = mapHost?.querySelector<SVGSVGElement>('svg.aw-rm-svg, svg') ?? fallbackSvg;
      const existingSvgPin = scopeRoot.querySelector('[data-survival-pack-map="true"]');
      if (!marker || !state.spec) {
        existingSvgPin?.remove();
      } else if (svg && typeof doc.createElementNS === 'function') {
        const pt = projectTacticalPinToSvg(state.spec, marker.pos);
        let circle = existingSvgPin as SVGCircleElement | null;
        if (!circle || circle.namespaceURI !== SVG_NS) {
          existingSvgPin?.remove();
          circle = doc.createElementNS(SVG_NS, 'circle');
          circle.setAttribute('data-survival-pack-map', 'true');
          circle.setAttribute('r', '4.5');
          circle.setAttribute('fill', '#f59e0b');
          circle.setAttribute('stroke', '#111827');
          circle.setAttribute('stroke-width', '1.5');
          svg.append(circle);
        }
        const cx = String(pt.svgX);
        const cy = String(pt.svgY);
        if (circle.getAttribute('cx') !== cx) circle.setAttribute('cx', cx);
        if (circle.getAttribute('cy') !== cy) circle.setAttribute('cy', cy);
        if (circle.getAttribute('aria-label') !== marker.label) {
          circle.setAttribute('aria-label', marker.label);
        }
      } else if (mapHost) {
        let htmlPin = existingSvgPin as HTMLElement | null;
        if (!htmlPin) {
          htmlPin = el(doc, 'span', {
            class: 'aw-surv-pack-compass',
            'data-survival-pack-map': 'true',
          });
          mapHost.append(htmlPin);
        }
        if (htmlPin.textContent !== marker.label) htmlPin.textContent = marker.label;
      }
    }
  };

  const syncHint = (state: SurvivalOverlayState): void => {
    const id = state.active && state.visible ? state.activeHintId : null;
    currentHintId = id;
    if (!id) {
      if (!tipHost.hidden) tipHost.hidden = true;
      if (tipHost.hasAttribute('data-survival-hint')) tipHost.removeAttribute('data-survival-hint');
      return;
    }
    const copy = formatSurvivalHintCopy(id);
    if (tipHost.getAttribute('data-survival-hint') !== id) {
      tipHost.setAttribute('data-survival-hint', id);
    }
    if (tipBtn.getAttribute('data-survival-hint-dismiss') !== id) {
      tipBtn.setAttribute('data-survival-hint-dismiss', id);
    }
    if (tipTitle.textContent !== copy.title) tipTitle.textContent = copy.title;
    if (tipText.textContent !== copy.text) tipText.textContent = copy.text;
    if (tipHost.hidden) tipHost.hidden = false;
  };

  const isOwnSurvivalNode = (node: Node | null | undefined): boolean => {
    let cur: Node | null = node ?? null;
    while (cur) {
      if (cur === tipHost) return true;
      if (
        cur.nodeType === 1 &&
        ((cur as Element).hasAttribute('data-survival-new-ring') ||
          (cur as Element).hasAttribute('data-survival-settings') ||
          (cur as Element).hasAttribute('data-survival-survey-dt') ||
          (cur as Element).hasAttribute('data-survival-survey-danger') ||
          (cur as Element).hasAttribute('data-survival-pack-compass') ||
          (cur as Element).hasAttribute('data-survival-pack-map'))
      ) {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  };

  const syncAll = (state: SurvivalOverlayState): void => {
    if (stopped || syncing) return;
    syncing = true;
    try {
      syncRingPicker(state);
      syncSettings(state);
      syncSurveyDanger(state);
      syncPackMarkers(state);
      syncHint(state);
    } finally {
      observer?.takeRecords();
      syncing = false;
    }
  };

  if (typeof MutationObserver === 'function' && doc.body) {
    observer = new MutationObserver((records) => {
      if (!stopped && lastState && records.some((r) => !isOwnSurvivalNode(r.target))) {
        syncAll(lastState);
      }
    });
    observer.observe(doc.body, { childList: true, subtree: true });
  }

  return {
    update(state) {
      if (stopped) return;
      lastState = state;
      syncAll(state);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      observer?.disconnect();
      observer = null;
      for (const sel of [
        '[data-survival-new-ring]',
        '[data-survival-settings]',
        '[data-survival-survey-dt]',
        '[data-survival-survey-danger]',
        '[data-survival-pack-compass]',
        '[data-survival-pack-map]',
      ]) {
        for (const n of doc.querySelectorAll(sel)) n.remove();
      }
      tipHost.remove();
      styleEl?.remove();
    },
  };
}

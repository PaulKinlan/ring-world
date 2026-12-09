// Safe-DOM Photo Mode framing viewfinder & Ring-Day Timelapse drawer (`0` `innerHTML`, #5106 compliant).
import { formatPostcardClock } from '../postcard/compose.ts';
import {
  PHOTO_MODE_GUIDES,
  PHOTO_MODE_TIMELAPSE_SPEEDS,
  type PhotoModeGuide,
  type PhotoModeState,
} from './state.ts';

const STYLE_CSS = `
.aw-photo-overlay {
  position: fixed;
  inset: 0;
  z-index: 12;
  pointer-events: none;
  font: 13px/1.35 system-ui, -apple-system, sans-serif;
  color: #f4f6f8;
}
.aw-photo-overlay[hidden] {
  display: none;
}
.aw-photo-guides {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.aw-photo-guides[hidden] {
  display: none;
}
.aw-photo-line-v,
.aw-photo-line-h {
  position: absolute;
  background: rgba(255, 255, 255, 0.28);
}
.aw-photo-line-v {
  top: 0;
  bottom: 0;
  width: 1px;
}
.aw-photo-line-h {
  left: 0;
  right: 0;
  height: 1px;
}
.aw-photo-bar-top,
.aw-photo-bar-bottom {
  position: absolute;
  left: 0;
  right: 0;
  height: max(0px, calc((100vh - (100vw / 2.39)) * 0.5));
  background: rgba(5, 8, 12, 0.88);
}
.aw-photo-bar-top {
  top: 0;
}
.aw-photo-bar-bottom {
  bottom: 0;
}
.aw-photo-drawer {
  position: absolute;
  left: 50%;
  bottom: 1rem;
  transform: translateX(-50%);
  width: min(22rem, calc(100vw - 2rem));
  padding: 0.85rem 1rem;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(14, 18, 24, 0.92);
  pointer-events: auto;
  display: grid;
  gap: 0.65rem;
  box-sizing: border-box;
  font: 13px/1.35 system-ui, -apple-system, sans-serif;
  color: #f4f6f8;
}
.aw-photo-drawer[hidden] {
  display: none;
}
html.aw-photo-hide-hud .aw-ui .aw-area > :not(.aw-photo-drawer),
html.aw-photo-hide-hud .aw-ui .aw-lock-hint,
html.aw-photo-hide-hud .aw-ui .aw-restore {
  display: none;
}
.aw-photo-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.aw-photo-title {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 600;
}
.aw-photo-clock {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: #f2b33d;
}
.aw-photo-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}
.aw-photo-slider {
  width: 100%;
  accent-color: #f2b33d;
}
.aw-ui button.aw-photo-btn,
.aw-photo-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: #f4f6f8;
  font: inherit;
  padding: 0.3rem 0.55rem;
  cursor: pointer;
}
.aw-ui button.aw-photo-btn[aria-pressed='true'],
.aw-photo-btn[aria-pressed='true'] {
  background: #f2b33d;
  color: #101418;
  border-color: #f2b33d;
  font-weight: 600;
}
.aw-ui button.aw-photo-btn-primary,
.aw-photo-btn-primary {
  background: #f2b33d;
  color: #101418;
  border-color: #f2b33d;
  font-weight: 600;
}
.aw-photo-btn:focus-visible,
.aw-photo-slider:focus-visible {
  outline: 2px solid #f2b33d;
  outline-offset: 2px;
}
.aw-photo-status {
  margin: 0;
  min-height: 1.2em;
  font-size: 0.8rem;
  color: #c9d4e0;
}
@media (prefers-reduced-motion: reduce) {
  .aw-photo-overlay,
  .aw-photo-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-photo-drawer {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-photo-btn {
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-photo-btn[aria-pressed='true'],
  .aw-photo-btn-primary {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-photo-btn:focus-visible,
  .aw-photo-slider:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-photo-line-v,
  .aw-photo-line-h {
    background: CanvasText;
  }
  .aw-photo-bar-top,
  .aw-photo-bar-bottom {
    background: Canvas;
    border-color: CanvasText;
  }
}
`;

export interface PhotoModeUiCallbacks {
  onSetDayFraction(t: number): void;
  onSetSpeed(speed: number): void;
  onSetGuide(guide: PhotoModeGuide): void;
  onSetHideHud(hideHud: boolean): void;
  onExport(): void;
  onClose(): void;
}

export interface PhotoModeUi {
  sync(state: PhotoModeState): void;
  setStatus(message: string): void;
  dispose(): void;
}

const SOLAR_PRESETS: readonly { readonly label: string; readonly t: number }[] = [
  { label: 'Midnight', t: 0 },
  { label: 'Dawn', t: 0.25 },
  { label: 'Noon', t: 0.5 },
  { label: 'Dusk', t: 0.75 },
];

const GUIDE_LABELS: Readonly<Record<PhotoModeGuide, string>> = {
  none: 'Off',
  thirds: 'Thirds',
  golden: 'Golden',
  'cinema-239': '2.39:1',
};

function makeEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  if (text !== undefined) el.textContent = text;
  return el;
}

function buildGuidesLayer(doc: Document): {
  root: HTMLDivElement;
  update(guide: PhotoModeGuide): void;
} {
  const root = makeEl(doc, 'div', { class: 'aw-photo-guides', 'aria-hidden': 'true' });

  const renderLines = (guide: PhotoModeGuide): void => {
    if (guide === 'none') {
      root.hidden = true;
      root.replaceChildren();
      return;
    }
    root.hidden = false;
    if (guide === 'cinema-239') {
      const topBar = makeEl(doc, 'div', { class: 'aw-photo-bar-top' });
      const botBar = makeEl(doc, 'div', { class: 'aw-photo-bar-bottom' });
      root.replaceChildren(topBar, botBar);
      return;
    }
    const pcts = guide === 'golden' ? [38.2, 61.8] : [33.333, 66.667];
    const children: HTMLElement[] = [];
    for (const p of pcts) {
      const v = makeEl(doc, 'div', { class: 'aw-photo-line-v' });
      v.style.left = `${p}%`;
      const h = makeEl(doc, 'div', { class: 'aw-photo-line-h' });
      h.style.top = `${p}%`;
      children.push(v, h);
    }
    root.replaceChildren(...children);
  };

  return { root, update: renderLines };
}

/** Mounts the safe-DOM Photo Mode overlay & drawer onto `doc.body`, returning clean `sync` & `dispose` hooks. */
export function createPhotoModeUi(doc: Document, cb: PhotoModeUiCallbacks): PhotoModeUi {
  const styleEl = doc.createElement('style');
  styleEl.textContent = STYLE_CSS;
  doc.head?.appendChild(styleEl);

  const overlay = makeEl(doc, 'div', {
    class: 'aw-photo-overlay',
    'data-photo-mode': 'overlay',
  });
  overlay.hidden = true;

  const guides = buildGuidesLayer(doc);

  const drawer = makeEl(doc, 'section', {
    class: 'aw-photo-drawer',
    role: 'region',
    'data-panel': 'photo-mode',
    'aria-label': 'Photo and Ring-Day Timelapse controls',
  });
  drawer.hidden = true;

  const header = makeEl(doc, 'div', { class: 'aw-photo-header' });
  const title = makeEl(doc, 'h2', { class: 'aw-photo-title' }, 'Photo & Timelapse');
  const clockEl = makeEl(doc, 'span', { class: 'aw-photo-clock' }, '00:00');
  const closeBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-photo-btn', 'aria-label': 'Close photo mode' },
    'Close (Esc)',
  );
  closeBtn.addEventListener('click', () => cb.onClose());
  header.append(title, clockEl, closeBtn);

  const sliderLabel = makeEl(doc, 'label', { for: 'aw-photo-time-slider' }, 'Ring-Day solar phase');
  const slider = makeEl(doc, 'input', {
    id: 'aw-photo-time-slider',
    type: 'range',
    min: '0',
    max: '999',
    step: '1',
    class: 'aw-photo-slider',
    'aria-label': 'Ring-Day solar phase',
  }) as HTMLInputElement;
  slider.addEventListener('input', () => {
    const val = Number(slider.value);
    if (Number.isFinite(val)) cb.onSetDayFraction(val / 1000);
  });

  const solarRow = makeEl(doc, 'div', { class: 'aw-photo-row' });
  for (const preset of SOLAR_PRESETS) {
    const btn = makeEl(doc, 'button', { type: 'button', class: 'aw-photo-btn' }, preset.label);
    btn.addEventListener('click', () => cb.onSetDayFraction(preset.t));
    solarRow.append(btn);
  }

  const speedRow = makeEl(doc, 'div', { class: 'aw-photo-row' });
  const speedButtons = new Map<number, HTMLButtonElement>();
  for (const sp of PHOTO_MODE_TIMELAPSE_SPEEDS) {
    const btn = makeEl(
      doc,
      'button',
      { type: 'button', class: 'aw-photo-btn', 'aria-pressed': 'false' },
      sp === 0 ? 'Pause' : `${sp}×`,
    );
    btn.addEventListener('click', () => cb.onSetSpeed(sp));
    speedButtons.set(sp, btn);
    speedRow.append(btn);
  }

  const toolsRow = makeEl(doc, 'div', { class: 'aw-photo-row' });
  const guideButtons = new Map<PhotoModeGuide, HTMLButtonElement>();
  for (const g of PHOTO_MODE_GUIDES) {
    const btn = makeEl(
      doc,
      'button',
      { type: 'button', class: 'aw-photo-btn', 'aria-pressed': 'false' },
      GUIDE_LABELS[g],
    );
    btn.addEventListener('click', () => cb.onSetGuide(g));
    guideButtons.set(g, btn);
    toolsRow.append(btn);
  }

  const actionRow = makeEl(doc, 'div', { class: 'aw-photo-row' });
  const hudBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-photo-btn', 'aria-pressed': 'true' },
    'Hide HUD',
  );
  let latestHideHud = true;
  hudBtn.addEventListener('click', () => cb.onSetHideHud(!latestHideHud));

  const exportBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-photo-btn aw-photo-btn-primary' },
    'Save Postcard PNG',
  );
  exportBtn.addEventListener('click', () => cb.onExport());
  actionRow.append(hudBtn, exportBtn);

  const statusEl = makeEl(doc, 'p', {
    class: 'aw-photo-status',
    role: 'status',
    'aria-live': 'polite',
  });

  drawer.append(header, sliderLabel, slider, solarRow, speedRow, toolsRow, actionRow, statusEl);
  overlay.append(guides.root, drawer);
  doc.body?.appendChild(overlay);

  let disposed = false;

  const onDrawerKeyDown = (e: KeyboardEvent): void => {
    const isEsc = e.code === 'Escape' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    const isToggle = e.code === 'KeyP' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!isEsc && !isToggle) {
      e.stopPropagation();
    }
  };
  drawer.addEventListener('keydown', onDrawerKeyDown);

  return {
    sync(state: PhotoModeState): void {
      if (disposed) return;
      overlay.hidden = !state.active;
      drawer.hidden = !state.active;
      doc.documentElement?.classList?.toggle('aw-photo-hide-hud', state.active && state.hideHud);
      latestHideHud = state.hideHud;
      hudBtn.setAttribute('aria-pressed', state.hideHud ? 'true' : 'false');
      clockEl.textContent = formatPostcardClock(state.dayFraction) || '00:00';
      slider.value = String(Math.min(999, Math.max(0, Math.round(state.dayFraction * 1000))));
      for (const [sp, btn] of speedButtons) {
        btn.setAttribute('aria-pressed', state.timeSpeed === sp ? 'true' : 'false');
      }
      for (const [g, btn] of guideButtons) {
        btn.setAttribute('aria-pressed', state.guide === g ? 'true' : 'false');
      }
      guides.update(state.active ? state.guide : 'none');
    },
    setStatus(message: string): void {
      if (disposed) return;
      statusEl.textContent = message;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      doc.documentElement?.classList?.remove('aw-photo-hide-hud');
      drawer.removeEventListener('keydown', onDrawerKeyDown);
      try {
        overlay.remove();
      } catch {
        // Ignore DOM removal errors.
      }
      try {
        styleEl.remove();
      } catch {
        // Ignore style removal errors.
      }
    },
  };
}

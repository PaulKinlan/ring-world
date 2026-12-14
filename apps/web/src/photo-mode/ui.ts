// Safe-DOM Photo Mode framing viewfinder & Ring-Day Timelapse drawer (`0` `innerHTML`, #5106 compliant).
import { formatPostcardClock } from '../postcard/compose.ts';
import { PHOTO_MODE_HUD_BASE_CSS } from './hud-css.ts';
import {
  PHOTO_MODE_GUIDES,
  PHOTO_MODE_TIMELAPSE_SPEEDS,
  type PhotoModeGuide,
  type PhotoModeState,
} from './state.ts';

export const PHOTO_MODE_STYLE_ID = 'aw-photo-mode-style';

const PHOTO_MODE_CLEAN_VIEW_CSS = `
html.aw-clean:not(.aw-photo-hide-hud) .aw-photo-overlay,
body.aw-clean .aw-photo-overlay,
.aw-clean:not(.aw-photo-hide-hud) .aw-photo-overlay,
html:not(.aw-photo-hide-hud):has(.aw-ui.aw-clean) .aw-photo-overlay {
  display: none;
}
`;

export const PHOTO_MODE_HUD_CSS = `${PHOTO_MODE_HUD_BASE_CSS}\n${PHOTO_MODE_CLEAN_VIEW_CSS}`;

const styleRefs = new WeakMap<Document, { el: HTMLStyleElement; refs: number }>();

function acquirePhotoModeStyle(doc: Document): () => void {
  let entry = styleRefs.get(doc);
  if (entry) {
    entry.refs += 1;
  } else {
    const existing =
      typeof doc.getElementById === 'function'
        ? (doc.getElementById(PHOTO_MODE_STYLE_ID) as HTMLStyleElement | null)
        : null;
    const styleEl = existing ?? doc.createElement('style');
    if (!existing) {
      if (typeof styleEl.setAttribute === 'function') {
        styleEl.setAttribute('id', PHOTO_MODE_STYLE_ID);
      } else {
        (styleEl as { id?: string }).id = PHOTO_MODE_STYLE_ID;
      }
      styleEl.textContent = PHOTO_MODE_HUD_CSS;
      doc.head?.appendChild(styleEl);
    }
    entry = { el: styleEl, refs: 1 };
    styleRefs.set(doc, entry);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = styleRefs.get(doc);
    if (!cur) return;
    cur.refs -= 1;
    if (cur.refs <= 0) {
      styleRefs.delete(doc);
      try {
        cur.el.remove();
      } catch {
        // Ignore style removal errors.
      }
    }
  };
}

export interface PhotoModeViewpointItem {
  readonly id: string;
  readonly label: string;
  readonly dayFraction: number;
  readonly imageBytes: number;
  readonly imageMissing?: boolean;
}

export interface PhotoModeUiCallbacks {
  onSetDayFraction(t: number): void;
  onSetSpeed(speed: number): void;
  onSetGuide(guide: PhotoModeGuide): void;
  onSetHideHud(hideHud: boolean): void;
  onApplyBestLight?(): void;
  onSaveViewpoint?(): void;
  onCompareViewpoint?(id: string): void;
  onDeleteViewpoint?(id: string): void;
  onExport(): void;
  onClose(): void;
}

export interface PhotoModeUi {
  sync(state: PhotoModeState): void;
  syncViewpoints?(items: readonly PhotoModeViewpointItem[]): void;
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
  const releaseStyle = acquirePhotoModeStyle(doc);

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

  const biomeBox = makeEl(doc, 'div', { class: 'aw-photo-biome', 'data-photo-biome': '1' });
  biomeBox.hidden = true;
  const biomeCopy = makeEl(doc, 'div', { class: 'aw-photo-biome-copy' });
  const biomeLabel = makeEl(doc, 'span', { class: 'aw-photo-biome-label' }, '');
  const biomeNote = makeEl(doc, 'p', { class: 'aw-photo-biome-note' }, '');
  biomeCopy.append(biomeLabel, biomeNote);
  const bestLightBtn = makeEl(
    doc,
    'button',
    {
      type: 'button',
      class: 'aw-photo-btn',
      'data-photo-best-light': '1',
      'aria-label': 'Apply recommended biome lighting and framing guide',
    },
    'Best Light',
  );
  bestLightBtn.addEventListener('click', () => cb.onApplyBestLight?.());
  biomeBox.append(biomeCopy, bestLightBtn);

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

  const saveViewpointBtn = makeEl(
    doc,
    'button',
    {
      type: 'button',
      class: 'aw-photo-btn',
      'data-photo-save-viewpoint': '1',
      'aria-label': 'Save this viewpoint for Then and Now comparison',
    },
    'Save this viewpoint',
  );
  saveViewpointBtn.addEventListener('click', () => cb.onSaveViewpoint?.());
  actionRow.append(hudBtn, saveViewpointBtn, exportBtn);

  const viewpointsBox = makeEl(doc, 'div', {
    class: 'aw-photo-viewpoints',
    'data-photo-viewpoints': '1',
  });
  viewpointsBox.hidden = true;
  const viewpointsHead = makeEl(doc, 'div', { class: 'aw-photo-vp-head' }, 'Saved Viewpoints');
  const viewpointsList = makeEl(doc, 'ul', { class: 'aw-photo-vp-list' });
  viewpointsBox.append(viewpointsHead, viewpointsList);

  const statusEl = makeEl(doc, 'p', {
    class: 'aw-photo-status',
    role: 'status',
    'aria-live': 'polite',
  });

  drawer.append(
    header,
    biomeBox,
    sliderLabel,
    slider,
    solarRow,
    speedRow,
    toolsRow,
    actionRow,
    viewpointsBox,
    statusEl,
  );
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
      const hasScene = Boolean(state.sceneLabel);
      biomeBox.hidden = !hasScene;
      if (hasScene) {
        biomeLabel.textContent = state.sceneLabel ?? '';
        biomeNote.textContent = state.sceneTip ?? '';
      }
      for (const [sp, btn] of speedButtons) {
        btn.setAttribute('aria-pressed', state.timeSpeed === sp ? 'true' : 'false');
      }
      for (const [g, btn] of guideButtons) {
        btn.setAttribute('aria-pressed', state.guide === g ? 'true' : 'false');
      }
      guides.update(state.active ? state.guide : 'none');
    },
    syncViewpoints(items: readonly PhotoModeViewpointItem[]): void {
      if (disposed) return;
      if (!items || items.length === 0) {
        viewpointsBox.hidden = true;
        viewpointsList.replaceChildren();
        return;
      }
      viewpointsBox.hidden = false;
      viewpointsHead.textContent = `Saved Viewpoints (${items.length})`;
      const rows: HTMLElement[] = [];
      for (const vp of items) {
        const li = makeEl(doc, 'li', {
          class: 'aw-photo-vp-item',
          'data-viewpoint-id': vp.id,
        });
        const clock = formatPostcardClock(vp.dayFraction) || 'saved';
        const kb = Math.max(1, Math.round(vp.imageBytes / 1024));
        const meta = makeEl(
          doc,
          'span',
          { class: 'aw-photo-vp-meta' },
          `${vp.label} · ${clock} · ${kb} KiB${vp.imageMissing ? ' (image missing)' : ''}`,
        );
        const btns = makeEl(doc, 'div', { class: 'aw-photo-vp-actions' });
        const cmpBtn = makeEl(
          doc,
          'button',
          {
            type: 'button',
            class: 'aw-photo-btn',
            'data-photo-compare-viewpoint': vp.id,
          },
          vp.imageMissing ? 'Inspect' : 'Compare',
        );
        cmpBtn.addEventListener('click', () => cb.onCompareViewpoint?.(vp.id));
        const delBtn = makeEl(
          doc,
          'button',
          {
            type: 'button',
            class: 'aw-photo-btn',
            'data-photo-delete-viewpoint': vp.id,
            'aria-label': `Delete viewpoint ${vp.label}`,
          },
          'Delete',
        );
        delBtn.addEventListener('click', () => cb.onDeleteViewpoint?.(vp.id));
        btns.append(cmpBtn, delBtn);
        li.append(meta, btns);
        rows.push(li);
      }
      viewpointsList.replaceChildren(...rows);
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
      releaseStyle();
    },
  };
}

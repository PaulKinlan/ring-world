// The "HDR sky" row in Options: Auto or Off, and a strength slider. The Options drawer has
// no way to register a row, so this adds one section to its dialog when the dialog exists
// and takes it away again on stop. Nothing here touches the drawer's own code or storage.
import { HDR_HEADROOM_MAX, HDR_HEADROOM_OFF } from '@arcward/core';
import {
  clampStrength,
  HDR_STRENGTH_STEP,
  type HdrSkyMode,
  type HdrSkySettings,
} from './settings.ts';

export const HDR_SKY_ROW_ID = 'aw-hdr-sky-row';
const DIALOG_SELECTOR = 'dialog.aw-opt-dialog';

export interface HdrSkyRowState {
  readonly settings: HdrSkySettings;
  readonly screenIsHdr: boolean;
  /** True when the picture on screen is HDR right now. */
  readonly active: boolean;
  /** Low quality never uses HDR. */
  readonly qualityAllows: boolean;
}

export interface HdrSkyRow {
  update(state: HdrSkyRowState): void;
  stop(): void;
}

/** One sentence that says what is happening and why. */
export function hdrSkyStatusText(state: HdrSkyRowState): string {
  if (state.settings.mode === 'off') return 'Off. The sky uses the standard picture.';
  if (!state.screenIsHdr) return 'This screen is not showing HDR, so the sky is standard.';
  if (!state.qualityAllows) return 'Low quality always uses the standard picture.';
  if (state.active) return 'On. Bright highlights use the extra range of this screen.';
  return 'Strength 1 is the standard picture.';
}

export function mountHdrSkyRow(
  doc: Document,
  initial: HdrSkyRowState,
  onChange: (next: Partial<HdrSkySettings>) => void,
): HdrSkyRow {
  let state = initial;
  let section: HTMLElement | undefined;
  let status: HTMLElement | undefined;
  let slider: HTMLInputElement | undefined;
  let value: HTMLElement | undefined;
  const modeButtons = new Map<HdrSkyMode, HTMLButtonElement>();

  const paint = (): void => {
    for (const [mode, btn] of modeButtons) {
      btn.setAttribute('aria-pressed', String(state.settings.mode === mode));
    }
    if (slider) {
      slider.value = String(state.settings.strength);
      slider.disabled = state.settings.mode === 'off';
    }
    if (value) value.textContent = `${state.settings.strength.toFixed(1)}x`;
    if (status) status.textContent = hdrSkyStatusText(state);
  };

  const build = (dialog: Element): void => {
    if (section?.isConnected) return;
    const el = doc.createElement('section');
    el.id = HDR_SKY_ROW_ID;
    el.className = 'aw-opt-section';
    const heading = doc.createElement('h3');
    heading.className = 'aw-opt-section-title';
    heading.textContent = 'HDR sky';
    const row = doc.createElement('div');
    row.className = 'aw-opt-quick-row';
    modeButtons.clear();
    for (const [mode, label] of [
      ['auto', 'Auto'],
      ['off', 'Off'],
    ] as const) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-opt-btn';
      btn.dataset.hdrMode = mode;
      btn.textContent = label;
      btn.addEventListener('click', () => onChange({ mode }));
      modeButtons.set(mode, btn);
      row.appendChild(btn);
    }
    const label = doc.createElement('label');
    label.style.cssText = 'display:inline-flex;align-items:center;gap:8px;';
    const labelText = doc.createElement('span');
    labelText.textContent = 'Strength';
    slider = doc.createElement('input');
    slider.type = 'range';
    slider.min = String(HDR_HEADROOM_OFF);
    slider.max = String(HDR_HEADROOM_MAX);
    slider.step = String(HDR_STRENGTH_STEP);
    const input = slider;
    input.addEventListener('input', () =>
      onChange({ strength: clampStrength(Number(input.value)) }),
    );
    value = doc.createElement('span');
    label.append(labelText, slider, value);
    row.appendChild(label);
    status = doc.createElement('p');
    status.className = 'aw-opt-item-desc';
    status.setAttribute('role', 'status');
    el.append(heading, row, status);
    const sections = dialog.querySelectorAll(':scope > .aw-opt-section');
    const last = sections.item(sections.length - 1);
    if (last) last.after(el);
    else dialog.appendChild(el);
    section = el;
    paint();
  };

  const tryMount = (): void => {
    const dialog = doc.querySelector(DIALOG_SELECTOR);
    if (dialog) build(dialog);
  };

  // The drawer may be mounted after this flag, or mounted again; watch for its dialog.
  let observer: MutationObserver | undefined;
  tryMount();
  if (typeof MutationObserver === 'function' && doc.body) {
    observer = new MutationObserver(tryMount);
    observer.observe(doc.body, { childList: true });
  }

  return {
    update(next) {
      state = next;
      paint();
    },
    stop() {
      observer?.disconnect();
      observer = undefined;
      section?.remove();
      section = undefined;
    },
  };
}

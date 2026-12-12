// Lazy Guided 5-Preset Tour controls for `panels/ring-picker` (#279, #5374).
import type { WorldAddress } from '@arcward/core';
import { h, setText } from '../../dom.ts';
import type { UiApi, UiState } from '../../types.ts';
import { RING_PICKER_CSS } from './css.ts';
import {
  activeTourTimeId,
  adjacentTourPreset,
  detectTourView,
  formatTourPath,
  setTourStored,
  TOUR_TIMES,
  TOUR_VIEWS,
  tourStepLabel,
} from './tour.ts';
import { upgradeRingPickerStyle } from './trigger-style.ts';

interface TourUiOpts {
  readonly api: UiApi;
  readonly doc: Document;
  readonly win: Window | null;
  readonly tourBox: HTMLElement;
  readonly getState: () => UiState;
  readonly set: (patch: Partial<UiState>) => void;
  readonly safeFlags: (flags: unknown) => string[];
  readonly isDestroyed: () => boolean;
  readonly onExit: () => void;
}

export interface HydratedTourUi {
  sync(state: UiState): void;
}

function goTour(api: UiApi, a: WorldAddress, win: Window | null = null): void {
  setTourStored(true);
  const path = formatTourPath(a);
  try {
    if (api.navigate) api.navigate(path);
    else (win ?? globalThis).location?.assign(path);
  } catch {
    // ignore host tour navigation failures
  }
}

/** Populates the Guided Tour region lazily when Tour activates and returns a sync updater. */
export function hydrateTourUi(opts: TourUiOpts): HydratedTourUi {
  const { api, doc, win, tourBox, getState, set, safeFlags, isDestroyed, onExit } = opts;
  upgradeRingPickerStyle(doc, RING_PICKER_CSS);

  const tourStepEl = h('span', {
    class: 'aw-grow',
    'data-tour-step': '1',
    style: 'font-weight:600;text-align:center',
  });
  const prevBtn = h('button', { type: 'button', 'aria-label': 'Previous preset' }, '< Prev');
  const nextBtn = h('button', { type: 'button', 'aria-label': 'Next preset' }, 'Next >');
  const exitBtn = h('button', { type: 'button', 'aria-label': 'Exit guided tour' }, 'Exit');

  const viewButtons = new Map<string, HTMLButtonElement>();
  const viewRow = h('div', { class: 'aw-row', style: 'flex-wrap:wrap;gap:0.4em' });
  for (const v of TOUR_VIEWS) {
    const btn = h(
      'button',
      { type: 'button', 'data-tour-view': v.id, 'aria-pressed': 'false' },
      v.label,
    );
    btn.addEventListener('click', () => {
      if (isDestroyed()) return;
      const state = getState();
      const addr = state.address;
      goTour(
        api,
        {
          ring: state.ring.name,
          ...(addr?.shared ? { shared: true } : {}),
          ...(addr?.gen !== undefined ? { gen: addr.gen } : {}),
          overrides: { ...(addr?.overrides ?? {}), ringClass: state.ring.ringClass },
          look: [...v.look],
          t: state.dayFraction,
          flags: safeFlags(addr?.flags),
        },
        win,
      );
    });
    viewButtons.set(v.id, btn);
    viewRow.append(btn);
  }

  const timeButtons = new Map<string, HTMLButtonElement>();
  const timeRow = h('div', { class: 'aw-row', style: 'flex-wrap:wrap;gap:0.4em' });
  for (const tb of TOUR_TIMES) {
    const btn = h(
      'button',
      { type: 'button', 'data-tour-time': tb.id, 'aria-pressed': 'false' },
      tb.label,
    );
    btn.addEventListener('click', () => {
      if (isDestroyed()) return;
      try {
        api.setTimeOfDay(tb.fraction);
      } catch {
        // ignore host time-of-day callback failures
      }
      try {
        set({ dayFraction: tb.fraction });
      } catch {
        // ignore state update callback failures
      }
    });
    timeButtons.set(tb.id, btn);
    timeRow.append(btn);
  }

  const stepPreset = (delta: -1 | 1) => {
    if (isDestroyed()) return;
    const state = getState();
    const next = adjacentTourPreset(api.presets, state.ring.ringClass, delta);
    if (!next) return;
    const addr = state.address;
    goTour(
      api,
      {
        ring: state.ring.name,
        ...(addr?.shared ? { shared: true } : {}),
        ...(addr?.gen !== undefined ? { gen: addr.gen } : {}),
        overrides: { ringClass: next.id },
        look: addr?.look ?? [0, 40],
        t: state.dayFraction,
        flags: safeFlags(addr?.flags),
      },
      win,
    );
  };
  prevBtn.addEventListener('click', () => stepPreset(-1));
  nextBtn.addEventListener('click', () => stepPreset(1));
  exitBtn.addEventListener('click', onExit);

  tourBox.replaceChildren(
    h(
      'div',
      { class: 'aw-row', style: 'flex-wrap:wrap;gap:0.4em' },
      prevBtn,
      tourStepEl,
      nextBtn,
      exitBtn,
    ),
    viewRow,
    timeRow,
  );

  return {
    sync(state) {
      const look = state.address?.look;
      setText(tourStepEl, tourStepLabel(api.presets, state.ring.ringClass, look));
      const activeView = detectTourView(look);
      for (const [id, btn] of viewButtons) {
        btn.setAttribute('aria-pressed', id === activeView ? 'true' : 'false');
      }
      const activeTime = activeTourTimeId(state.dayFraction);
      for (const [id, btn] of timeButtons) {
        btn.setAttribute('aria-pressed', id === activeTime ? 'true' : 'false');
      }
    },
  };
}

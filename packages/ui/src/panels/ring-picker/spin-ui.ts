// Spin and gravity controls for `panels/ring-picker` (task spin-gravity). The host sends the
// world's live spin as `arcward:spin-state`; a control answers with `arcward:set-spin`.
import {
  MAX_SPIN_GRAVITY_G,
  spinGravityG,
  spinRotationPeriodS,
  spinRpmFromSpeed,
  spinSpeedForGravity,
} from '@arcward/core';
import { h, setText, uid } from '../../dom.ts';
import { formatDuration, formatGravity } from '../../format.ts';

/** The live spin of the world, as the host reports it. */
export interface SpinState {
  readonly radiusM: number;
  readonly circumferenceM: number;
  /** Floor speed now, m/s; 0 when the world has stopped turning. */
  readonly spinMps: number;
  /** Floor speed the world was made with, m/s. */
  readonly nominalSpinMps: number;
  /** Apparent gravity where the player is, g. */
  readonly effectiveG: number;
}

export interface HydratedSpinUi {
  sync(state: SpinState): void;
}

/** What the host sends as `arcward:spin-state`: the live spin and the builder of its controls. */
export interface SpinReport extends SpinState {
  readonly hydrate: typeof hydrateSpinUi;
}

/** Gravities offered as one-press choices, g. */
const SPIN_GRAVITY_CHOICES: readonly number[] = [0, 0.5, 1, 2];

/** Builds the controls in `box`. `setSpin` takes a floor speed in m/s. */
export function hydrateSpinUi(
  box: HTMLElement,
  setSpin: (spinMps: number) => void,
): HydratedSpinUi {
  let state: SpinState | null = null;
  // While the slider is being dragged the player's value wins over the world's older one.
  let dragging = false;

  const sliderId = uid('spin-gravity');
  const slider = h('input', {
    id: sliderId,
    type: 'range',
    class: 'aw-grow',
    min: '0',
    max: String(MAX_SPIN_GRAVITY_G),
    step: '0.01',
    'data-role': 'spin-slider',
  });
  const value = h('output', { for: sliderId, 'data-role': 'spin-gravity' });
  const facts = { speed: h('dd'), rate: h('dd'), period: h('dd'), here: h('dd') };

  const setGravity = (gravityG: number) => {
    if (state) setSpin(spinSpeedForGravity(state.radiusM, gravityG));
  };
  const choice = (label: string, title: string, onClick: () => void) => {
    const btn = h('button', { type: 'button', class: 'aw-habitat-btn', title }, label);
    btn.addEventListener('click', onClick);
    return btn;
  };

  slider.addEventListener('input', () => {
    dragging = true;
    const g = Number(slider.value);
    setText(value, formatGravity(g));
    setGravity(g);
  });
  slider.addEventListener('change', () => {
    dragging = false;
  });

  box.replaceChildren(
    h('div', { class: 'aw-row' }, h('label', { for: sliderId }, 'Spin gravity'), slider, value),
    h(
      'div',
      { class: 'aw-habitat-row' },
      ...SPIN_GRAVITY_CHOICES.map((g) =>
        choice(formatGravity(g), `Spin for ${formatGravity(g)} at the floor`, () => setGravity(g)),
      ),
      choice('Reset', 'The spin this world was made with', () => {
        if (state) setSpin(state.nominalSpinMps);
      }),
    ),
    h(
      'dl',
      { class: 'aw-facts' },
      h('dt', {}, 'Floor speed'),
      facts.speed,
      h('dt', {}, 'Spin rate'),
      facts.rate,
      h('dt', {}, 'One turn'),
      facts.period,
      h('dt', {}, 'Gravity here'),
      facts.here,
    ),
  );

  return {
    sync(next) {
      state = next;
      const floorG = spinGravityG(next.radiusM, next.spinMps);
      if (!dragging) {
        slider.value = String(floorG);
        setText(value, formatGravity(floorG));
        slider.setAttribute('aria-valuetext', formatGravity(floorG));
      }
      const turning = next.spinMps > 0;
      setText(facts.speed, `${Math.round(next.spinMps)} m/s`);
      setText(
        facts.rate,
        `${spinRpmFromSpeed(next.radiusM, next.spinMps).toPrecision(turning ? 3 : 1)} rpm`,
      );
      setText(
        facts.period,
        turning
          ? formatDuration(spinRotationPeriodS(next.circumferenceM, next.spinMps))
          : 'stopped',
      );
      setText(facts.here, formatGravity(next.effectiveG));
    },
  };
}

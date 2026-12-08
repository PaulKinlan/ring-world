// Time: pause, speed (1x to 100,000x on a log slider), and time of day.
import { h, setText, uid } from '../../dom.ts';
import { formatDayClock, formatScale, scaleToSlider, sliderToScale } from '../../format.ts';
import type { Panel } from '../../types.ts';

const panel: Panel = {
  id: 'time',
  area: 'bottom-left',
  order: 0,
  mount({ api, state, el, set }) {
    // The speed to return to when unpausing.
    let resume = state.timeScale > 0 ? state.timeScale : 1;
    const pause = h('button', { type: 'button', 'aria-pressed': 'false' }, 'Pause');
    const speedId = uid('speed');
    const speed = h('input', {
      id: speedId,
      type: 'range',
      min: 0,
      max: 5,
      step: 0.01,
      'aria-valuetext': '',
    });
    const speedOut = h('output', { for: speedId, class: 'aw-value' });
    const dayId = uid('day');
    const day = h('input', { id: dayId, type: 'range', min: 0, max: 1, step: 0.001 });
    const dayOut = h('output', { for: dayId, class: 'aw-value' });
    el.append(
      h('h2', {}, 'Time'),
      h('div', { class: 'aw-row' }, pause),
      h(
        'div',
        { class: 'aw-row' },
        h('label', { for: speedId, class: 'aw-label' }, 'Speed'),
        speed,
        speedOut,
      ),
      h(
        'div',
        { class: 'aw-row' },
        h('label', { for: dayId, class: 'aw-label' }, 'Time of day'),
        day,
        dayOut,
      ),
    );

    // While a slider is held, game updates must not move it under the pointer.
    let dragging: HTMLInputElement | null = null;
    for (const s of [speed, day]) {
      s.addEventListener('pointerdown', () => {
        dragging = s;
      });
      s.addEventListener('pointerup', () => {
        dragging = null;
      });
    }

    const setScale = (x: number) => {
      if (x > 0) resume = x;
      api.setTimeScale(x);
      set({ timeScale: x });
    };
    pause.addEventListener('click', () => {
      // The game may have changed the speed since the last slider move: resume to that.
      if (state.timeScale > 0) resume = state.timeScale;
      setScale(state.timeScale === 0 ? resume : 0);
    });
    speed.addEventListener('input', () => setScale(sliderToScale(Number(speed.value))));
    day.addEventListener('input', () => {
      const f = Number(day.value);
      api.setTimeOfDay(f);
      set({ dayFraction: f });
    });

    return {
      render(changed) {
        const all = changed.size === 0;
        if (all || changed.has('timeScale')) {
          const x = state.timeScale;
          const paused = x === 0;
          pause.setAttribute('aria-pressed', String(paused));
          setText(pause, paused ? 'Play' : 'Pause');
          const shown = paused ? resume : x;
          if (dragging !== speed) speed.value = String(scaleToSlider(shown));
          setText(speedOut, formatScale(shown));
          speed.setAttribute('aria-valuetext', formatScale(shown));
        }
        if (all || changed.has('dayFraction')) {
          if (dragging !== day) day.value = String(state.dayFraction);
          setText(dayOut, formatDayClock(state.dayFraction));
          day.setAttribute('aria-valuetext', formatDayClock(state.dayFraction));
        }
      },
    };
  },
};

export default panel;

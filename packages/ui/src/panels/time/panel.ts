// Time: pause, speed (1x to 100,000x on a log slider), and time of day.
import { collapsibleHeader, h, setAttr, setText, uid } from '../../dom.ts';
import { formatDayClock, formatScale, scaleToSlider, sliderToScale } from '../../format.ts';
import type { Panel } from '../../types.ts';

const panel: Panel = {
  id: 'time',
  area: 'bottom-left',
  order: 0,
  mount({ api, state, el, set, invalidate }) {
    // The speed to return to when unpausing.
    let resume = state.timeScale > 0 ? state.timeScale : 1;
    const pause = h(
      'button',
      { type: 'button', 'data-action': 'pause', 'aria-pressed': 'false' },
      'Pause',
    );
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
    const body = h(
      'div',
      { class: 'aw-body' },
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
    const header = collapsibleHeader('Time', body);
    el.append(header.heading, body);

    // While a slider is held, game updates must not move it under the pointer. Pointer
    // capture plus window fallbacks ensure releasing outside the input never locks updates.
    const win = el.ownerDocument.defaultView;
    let dragging: HTMLInputElement | null = null;
    let dragPointerId: number | null = null;
    const onGlobalEnd = (e: PointerEvent) => {
      if (dragging) endDrag(dragging, e.pointerId);
    };
    const detachGlobal = () => {
      win?.removeEventListener('pointerup', onGlobalEnd);
      win?.removeEventListener('pointercancel', onGlobalEnd);
    };
    const endDrag = (s: HTMLInputElement, pointerId?: number) => {
      if (dragging !== s) return;
      if (pointerId !== undefined && dragPointerId !== null && pointerId !== dragPointerId) return;
      if (dragPointerId !== null && typeof s.hasPointerCapture === 'function') {
        try {
          if (s.hasPointerCapture(dragPointerId)) s.releasePointerCapture(dragPointerId);
        } catch {
          // Ignore if the browser already released capture.
        }
      }
      dragging = null;
      dragPointerId = null;
      detachGlobal();
      invalidate();
    };
    for (const s of [speed, day]) {
      s.addEventListener('pointerdown', (e) => {
        dragging = s;
        dragPointerId = e.pointerId;
        if (typeof s.setPointerCapture === 'function') {
          try {
            s.setPointerCapture(e.pointerId);
          } catch {
            // Synthetic PointerEvents have no active pointer to capture; global listeners handle them.
          }
        }
        win?.addEventListener('pointerup', onGlobalEnd);
        win?.addEventListener('pointercancel', onGlobalEnd);
      });
      s.addEventListener('pointerup', (e) => endDrag(s, e.pointerId));
      s.addEventListener('pointercancel', (e) => endDrag(s, e.pointerId));
      s.addEventListener('lostpointercapture', (e) => endDrag(s, e.pointerId));
      s.addEventListener('blur', () => endDrag(s));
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
        let summaryDirty = all;
        if (all || changed.has('timeScale')) {
          summaryDirty = true;
          const x = state.timeScale;
          const paused = x === 0;
          setAttr(pause, 'aria-pressed', String(paused));
          setText(pause, paused ? 'Play' : 'Pause');
          const shown = paused ? resume : x;
          if (dragging !== speed) speed.value = String(scaleToSlider(shown));
          const scaleText = formatScale(shown);
          setText(speedOut, scaleText);
          setAttr(speed, 'aria-valuetext', scaleText);
        }
        if (all || changed.has('dayFraction')) {
          summaryDirty = true;
          if (dragging !== day) day.value = String(state.dayFraction);
          const clockText = formatDayClock(state.dayFraction);
          setText(dayOut, clockText);
          setAttr(day, 'aria-valuetext', clockText);
        }
        if (summaryDirty) {
          setText(
            header.summary,
            `${formatDayClock(state.dayFraction)} · ${formatScale(state.timeScale)}`,
          );
        }
      },
      destroy() {
        detachGlobal();
      },
    };
  },
};

export default panel;

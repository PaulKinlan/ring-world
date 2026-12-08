// Time: pause, speed (1x to 100,000x on a log slider), and time of day.
import { collapsibleHeader, h, uid } from '../../dom.ts';
import { formatDayClock, formatScale, scaleToSlider, sliderToScale } from '../../format.ts';
import type { Panel } from '../../types.ts';

function sanitizeTimeScale(x: number): number {
  return Number.isFinite(x) && x > 0 ? x : 0;
}

function wrapDayFraction(f: number): number {
  if (!Number.isFinite(f)) return 0;
  return ((f % 1) + 1) % 1;
}

const panel: Panel = {
  id: 'time',
  area: 'bottom-left',
  order: 0,
  mount({ api, state, el, set, invalidate }) {
    // The speed to return to when unpausing.
    let resume = sanitizeTimeScale(state.timeScale) || 1;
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
    let lastSpeedVal = '';
    let lastScaleText = '';
    let lastPaused: boolean | null = null;
    let lastDayVal = '';
    let lastClockText = '';
    let lastSummaryText = '';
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
      if (s === speed) lastSpeedVal = '';
      else lastDayVal = '';
      dragging = null;
      dragPointerId = null;
      detachGlobal();
      invalidate();
    };
    for (const s of [speed, day]) {
      s.addEventListener('pointerdown', (e) => {
        if (dragging && dragging !== s) endDrag(dragging);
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
      const safe = sanitizeTimeScale(x);
      if (safe > 0) resume = safe;
      api.setTimeScale(safe);
      set({ timeScale: safe });
    };
    pause.addEventListener('click', () => {
      // The game may have changed the speed since the last slider move: resume to that.
      const current = sanitizeTimeScale(state.timeScale);
      if (current > 0) resume = current;
      setScale(current === 0 ? resume : 0);
    });
    speed.addEventListener('input', () => {
      const raw = Number(speed.value);
      if (!Number.isFinite(raw)) return;
      lastSpeedVal = '';
      setScale(sliderToScale(raw));
    });
    day.addEventListener('input', () => {
      const f = Number(day.value);
      if (!Number.isFinite(f)) return;
      lastDayVal = '';
      const wrapped = wrapDayFraction(f);
      api.setTimeOfDay(wrapped);
      set({ dayFraction: wrapped });
    });

    return {
      render(changed) {
        const all = changed.size === 0;
        if (!all && !changed.has('timeScale') && !changed.has('dayFraction')) return;
        let summaryDirty = all;
        const safeScale = sanitizeTimeScale(state.timeScale);
        if (all || changed.has('timeScale')) {
          summaryDirty = true;
          const paused = safeScale === 0;
          if (lastPaused !== paused) {
            lastPaused = paused;
            pause.setAttribute('aria-pressed', String(paused));
            pause.textContent = paused ? 'Play' : 'Pause';
          }
          const shown = paused ? resume : safeScale;
          if (dragging !== speed) {
            const v = String(scaleToSlider(shown));
            if (lastSpeedVal !== v) {
              lastSpeedVal = v;
              speed.value = v;
            }
          }
          const scaleText = formatScale(shown);
          if (lastScaleText !== scaleText) {
            lastScaleText = scaleText;
            speedOut.textContent = scaleText;
            speed.setAttribute('aria-valuetext', scaleText);
          }
        }
        if (all || changed.has('dayFraction')) {
          const wrapped = wrapDayFraction(state.dayFraction);
          if (dragging !== day) {
            const v = String(wrapped);
            if (lastDayVal !== v) {
              lastDayVal = v;
              day.value = v;
            }
          }
          const clockText = formatDayClock(wrapped);
          if (lastClockText !== clockText) {
            lastClockText = clockText;
            summaryDirty = true;
            dayOut.textContent = clockText;
            day.setAttribute('aria-valuetext', clockText);
          }
        }
        if (summaryDirty) {
          const clock = lastClockText || formatDayClock(state.dayFraction);
          const scale = safeScale === 0 ? 'paused' : lastScaleText || formatScale(safeScale);
          const summaryText = `${clock} · ${scale}`;
          if (lastSummaryText !== summaryText) {
            lastSummaryText = summaryText;
            header.summary.textContent = summaryText;
          }
        }
      },
      destroy() {
        detachGlobal();
      },
    };
  },
};

export default panel;

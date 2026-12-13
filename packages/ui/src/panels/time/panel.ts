// Time: pause, speed (1x to 100,000x on a log slider), and time of day.
import { collapsibleHeader, h, uid } from '../../dom.ts';
import { formatDayClock, formatScale, scaleToSlider, sliderToScale } from '../../format.ts';
import type { Panel, UiSpectacle } from '../../types.ts';

/** Maximum number of spectacle jump buttons rendered in the Time panel. */
export const MAX_TIME_SPECTACLES = 12;
/** Maximum length of a spectacle `kind` data attribute. */
export const MAX_TIME_SPECTACLE_KIND_LEN = 32;
/** Maximum length of a spectacle button label. */
export const MAX_TIME_SPECTACLE_LABEL_LEN = 64;

const MIN_SPEED_SLIDER = 0;
const MAX_SPEED_SLIDER = 5;

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function stripControlChars(text: string, maxLen: number): string {
  let out = '';
  let prevSpace = true;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) {
      if (!prevSpace) {
        out += ' ';
        prevSpace = true;
      }
      continue;
    }
    out += text[i];
    prevSpace = false;
  }
  const trimmed = out.trim();
  if (trimmed.length <= maxLen) return trimmed;
  const end =
    maxLen > 0 &&
    trimmed.charCodeAt(maxLen - 1) >= 0xd800 &&
    trimmed.charCodeAt(maxLen - 1) <= 0xdbff
      ? maxLen - 1
      : maxLen;
  return trimmed.slice(0, end);
}

function sanitizeTimeScale(x: number): number {
  return Number.isFinite(x) && x > 0 ? x : 0;
}

function wrapDayFraction(f: number): number {
  if (!Number.isFinite(f)) return 0;
  if (f >= 0 && f < 1) return f === 0 ? 0 : f;
  const wrapped = ((f % 1) + 1) % 1;
  return wrapped >= 1 || wrapped === 0 ? 0 : wrapped;
}

function filterValidSpectacles(items: readonly UiSpectacle[] | undefined): UiSpectacle[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const valid: UiSpectacle[] = [];
  for (let i = 0; i < items.length && valid.length < MAX_TIME_SPECTACLES; i++) {
    if (!Object.hasOwn(items, i)) continue;
    const item = items[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rawKind = own(item, 'kind');
    const rawLabel = own(item, 'label');
    const rawDayFraction = own(item, 'dayFraction');
    if (
      typeof rawKind !== 'string' ||
      typeof rawLabel !== 'string' ||
      typeof rawDayFraction !== 'number' ||
      !Number.isFinite(rawDayFraction)
    ) {
      continue;
    }
    const kind = stripControlChars(rawKind, MAX_TIME_SPECTACLE_KIND_LEN);
    const label = stripControlChars(rawLabel, MAX_TIME_SPECTACLE_LABEL_LEN);
    if (kind.length === 0 || label.length === 0) continue;
    const rawLead = own(item, 'leadS');
    const leadS =
      typeof rawLead === 'number' && Number.isFinite(rawLead) && rawLead > 0 ? rawLead : undefined;
    valid.push({
      kind: kind as UiSpectacle['kind'],
      label,
      dayFraction: wrapDayFraction(rawDayFraction),
      ...(leadS !== undefined ? { leadS } : {}),
    });
  }
  return valid;
}

export const TIME_STYLE_ID = 'aw-time-style';

export const TIME_CSS = `
.aw-panel.aw-p-time[hidden],
html.aw-clean .aw-panel.aw-p-time,
body.aw-clean .aw-panel.aw-p-time,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-time,
.aw-ui.aw-clean .aw-panel.aw-p-time,
.aw-clean .aw-panel.aw-p-time {
  display: none;
}
/* The phone sheet supplies a definite column width. Keep desktop panels
   intrinsically sized, including the compact collapsed clock. */
.aw-sheet-body > .aw-p-time { container: aw-time / inline-size; }
/* Allow for the label, value and two gaps (12.2em) plus a usable track. */
@container aw-time (width < calc(12.2em + 12rem)) {
  .aw-p-time .aw-time-slider {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 4px 0.5em;
  }
  .aw-time-slider .aw-label {
    min-width: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .aw-time-slider .aw-value {
    min-width: 0;
    font-weight: 600;
  }
  .aw-time-slider input[type="range"] {
    grid-column: 1 / -1;
    grid-row: 2;
    min-width: 0;
  }
}
.aw-p-time .aw-time-spectacles {
  min-width: 0;
  max-width: 100%;
}
.aw-p-time .aw-time-spectacles button {
  min-width: 24px;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.aw-ui.aw-phone .aw-p-time .aw-time-spectacles button {
  min-width: 44px;
  min-height: 44px;
}
.aw-p-time button:focus-visible,
.aw-p-time input[type="range"]:focus-visible {
  outline: 2px solid var(--aw-accent);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-time,
  .aw-p-time *,
  .aw-p-time input[type="range"]::-webkit-slider-thumb,
  .aw-p-time input[type="range"]::-moz-range-thumb {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-time {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-p-time button,
  .aw-p-time button:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-p-time button[aria-pressed="true"],
  .aw-p-time button[aria-pressed="true"]:hover:not(:disabled) {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-p-time button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-time .aw-value,
  .aw-p-time .aw-label {
    color: CanvasText;
  }
  .aw-p-time input[type="range"]::-webkit-slider-runnable-track {
    background: Canvas;
    border: 1px solid CanvasText;
  }
  .aw-p-time input[type="range"]::-moz-range-track {
    background: Canvas;
    border: 1px solid CanvasText;
  }
  .aw-p-time input[type="range"]::-webkit-slider-thumb {
    background: Highlight;
    border: 1px solid CanvasText;
    box-shadow: none;
  }
  .aw-p-time input[type="range"]::-moz-range-thumb {
    background: Highlight;
    border: 1px solid CanvasText;
    box-shadow: none;
  }
  .aw-p-time button:focus-visible,
  .aw-p-time input[type="range"]:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(TIME_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = TIME_STYLE_ID;
  style.textContent = TIME_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(TIME_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

function spectaclesKey(items: readonly UiSpectacle[]): string {
  if (items.length === 0) return '';
  let out = '';
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) continue;
    if (i > 0) out += '|';
    const safeLead = item.leadS !== undefined && Number.isFinite(item.leadS) ? item.leadS : 0;
    out += `${item.kind}:${item.label}:${wrapDayFraction(item.dayFraction).toFixed(6)}:${safeLead}`;
  }
  return out;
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
    const spectacleGroup = h('span', {
      class: 'aw-time-spectacles',
      role: 'group',
      'aria-label': 'Jump to next spectacle',
      hidden: true,
    });
    spectacleGroup.style.display = 'none';
    spectacleGroup.style.marginLeft = 'auto';
    spectacleGroup.style.gap = '4px';
    spectacleGroup.style.alignItems = 'center';
    spectacleGroup.style.flexWrap = 'wrap';
    const topRow = h('div', { class: 'aw-row' }, pause, spectacleGroup);
    topRow.style.flexWrap = 'wrap';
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
      topRow,
      h(
        'div',
        { class: 'aw-row aw-time-slider' },
        h('label', { for: speedId, class: 'aw-label' }, 'Speed'),
        speed,
        speedOut,
      ),
      h(
        'div',
        { class: 'aw-row aw-time-slider' },
        h('label', { for: dayId, class: 'aw-label' }, 'Time of day'),
        day,
        dayOut,
      ),
    );
    const header = collapsibleHeader('Time', body, false);
    el.append(header.heading, body);

    // While a slider is held, game updates must not move it under the pointer. Pointer
    // capture plus window fallbacks ensure releasing outside the input never locks updates.
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    let styleAcquired = true;
    acquireStyle(doc);
    let destroyed = false;
    let dragging: HTMLInputElement | null = null;
    let dragPointerId: number | null = null;
    let lastSpeedVal = '';
    let lastScaleText = '';
    let lastPaused: boolean | null = null;
    let lastDayVal = '';
    let lastClockText = '';
    let lastSummaryText = '';
    let lastSpectaclesRef: readonly UiSpectacle[] | undefined;
    let lastSpectaclesKey = '';
    const spectacleButtons: HTMLButtonElement[] = [];
    const spectacleTargets: number[] = [];
    const safeSetTimeOfDay = (f: number) => {
      try {
        api.setTimeOfDay(f);
      } catch {
        // ignore host time-of-day callback failures
      }
      try {
        set({ dayFraction: f });
      } catch {
        // ignore state update callback failures
      }
    };
    const safeSetTimeScale = (x: number) => {
      try {
        api.setTimeScale(x);
      } catch {
        // ignore host time-scale callback failures
      }
      try {
        set({ timeScale: x });
      } catch {
        // ignore state update callback failures
      }
    };
    const safeInvalidate = () => {
      try {
        invalidate();
      } catch {
        // ignore host invalidation callback failures
      }
    };
    const syncSpectacles = (items: readonly UiSpectacle[] | undefined) => {
      if (items === lastSpectaclesRef) return;
      lastSpectaclesRef = items;
      const list = filterValidSpectacles(items);
      const key = spectaclesKey(list);
      if (key === lastSpectaclesKey) return;
      lastSpectaclesKey = key;
      if (list.length === 0) {
        spectacleGroup.hidden = true;
        spectacleGroup.style.display = 'none';
        for (const extra of spectacleButtons) extra.hidden = true;
        spectacleTargets.length = 0;
        return;
      }
      spectacleGroup.hidden = false;
      spectacleGroup.style.display = 'inline-flex';
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item) continue;
        let btn = spectacleButtons[i];
        if (!btn) {
          const slot = i;
          btn = h('button', { type: 'button' });
          btn.style.padding = '0.22em 0.42em';
          btn.style.fontSize = '0.88em';
          btn.addEventListener('click', () => {
            if (destroyed) return;
            const target = spectacleTargets[slot];
            if (target === undefined) return;
            lastDayVal = '';
            safeSetTimeOfDay(target);
          });
          spectacleButtons.push(btn);
          spectacleGroup.append(btn);
        }
        const wrapped = wrapDayFraction(item.dayFraction);
        const clock = formatDayClock(wrapped);
        const lead =
          item.leadS !== undefined && Number.isFinite(item.leadS) && item.leadS > 0
            ? Math.round(item.leadS)
            : 0;
        spectacleTargets[i] = wrapped;
        btn.hidden = false;
        btn.dataset.spectacle = item.kind;
        btn.textContent = item.label;
        const lower = item.label.toLowerCase();
        btn.setAttribute(
          'aria-label',
          lead > 0
            ? `Jump to next ${lower}, ${lead} seconds before (${clock})`
            : `Jump to next ${lower} (${clock})`,
        );
        btn.title =
          lead > 0 ? `${item.label} · ${clock} (${lead} s lead)` : `${item.label} · ${clock}`;
      }
      for (let i = list.length; i < spectacleButtons.length; i++) {
        const extra = spectacleButtons[i];
        if (extra) extra.hidden = true;
      }
      spectacleTargets.length = list.length;
    };
    const onGlobalEnd = (e: PointerEvent) => {
      if (dragging) endDrag(dragging, e.pointerId);
    };
    const detachGlobal = () => {
      try {
        win?.removeEventListener('pointerup', onGlobalEnd);
        win?.removeEventListener('pointercancel', onGlobalEnd);
      } catch {
        // ignore detached window listener errors
      }
    };
    const endDrag = (s: HTMLInputElement, pointerId?: number) => {
      if (destroyed || dragging !== s) return;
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
      safeInvalidate();
    };
    for (const s of [speed, day]) {
      s.addEventListener('pointerdown', (e) => {
        if (destroyed) return;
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
        try {
          win?.addEventListener('pointerup', onGlobalEnd);
          win?.addEventListener('pointercancel', onGlobalEnd);
        } catch {
          // ignore detached window listener errors
        }
      });
      s.addEventListener('pointerup', (e) => endDrag(s, e.pointerId));
      s.addEventListener('pointercancel', (e) => endDrag(s, e.pointerId));
      s.addEventListener('lostpointercapture', (e) => endDrag(s, e.pointerId));
      s.addEventListener('blur', () => endDrag(s));
    }

    const setScale = (x: number) => {
      const safe = sanitizeTimeScale(x);
      if (safe > 0) resume = safe;
      safeSetTimeScale(safe);
    };
    pause.addEventListener('click', () => {
      if (destroyed) return;
      // The game may have changed the speed since the last slider move: resume to that.
      const current = sanitizeTimeScale(state.timeScale);
      if (current > 0) resume = current;
      setScale(current === 0 ? resume : 0);
    });
    speed.addEventListener('input', () => {
      if (destroyed) return;
      const raw = Number(speed.value);
      if (!Number.isFinite(raw)) return;
      const clamped = Math.min(MAX_SPEED_SLIDER, Math.max(MIN_SPEED_SLIDER, raw));
      lastSpeedVal = '';
      setScale(sliderToScale(clamped));
    });
    day.addEventListener('input', () => {
      if (destroyed) return;
      const f = Number(day.value);
      if (!Number.isFinite(f)) return;
      lastDayVal = '';
      const wrapped = wrapDayFraction(f);
      safeSetTimeOfDay(wrapped);
    });

    return {
      render(changed) {
        if (destroyed) return;
        const all = !changed || changed.size === 0;
        if (
          !all &&
          !changed.has('timeScale') &&
          !changed.has('dayFraction') &&
          !changed.has('ring')
        ) {
          return;
        }
        if (all || changed.has('ring')) {
          syncSpectacles(state.ring?.spectacles);
        }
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
          const clock = lastClockText || formatDayClock(wrapDayFraction(state.dayFraction));
          const scale = safeScale === 0 ? 'paused' : lastScaleText || formatScale(safeScale);
          const summaryText = `${clock} · ${scale}`;
          if (lastSummaryText !== summaryText) {
            lastSummaryText = summaryText;
            header.summary.textContent = summaryText;
          }
        }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        if (
          dragging &&
          dragPointerId !== null &&
          typeof dragging.hasPointerCapture === 'function'
        ) {
          try {
            if (dragging.hasPointerCapture(dragPointerId)) {
              dragging.releasePointerCapture(dragPointerId);
            }
          } catch {
            // Ignore if the browser already released capture.
          }
        }
        dragging = null;
        dragPointerId = null;
        detachGlobal();
        if (styleAcquired) {
          styleAcquired = false;
          releaseStyle(doc);
        }
      },
    };
  },
};

export default panel;

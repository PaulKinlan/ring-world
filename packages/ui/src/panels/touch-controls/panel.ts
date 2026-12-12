// On-screen touch controls for phones and tablets (task input-touch-and-drag-look, #381;
// designs 26 and 30). The left thumb moves on a floating stick and the right thumb looks,
// both handled by @arcward/input on the canvas; this panel adds the buttons a thumb cannot
// do by dragging (Survey, Jump / Up / Down, Fly / Walk) and draws the floating stick.
// It shows only when the page wires `setVirtualAction`, and only on touch screens.
import { h, RELEASE_GAME_INPUT_EVENT, setAttr } from '../../dom.ts';
import type { Panel, UiTouchStick, UiVirtualAction } from '../../types.ts';
import {
  clampFlySpeedLog10,
  DEFAULT_FLY_SPEED_LOG10,
  formatModeSpeed,
  MAX_FLY_SPEED_LOG10,
  MIN_FLY_SPEED_LOG10,
} from '../mode/format.ts';

export const TOUCH_PANEL_ID = 'touch-controls';
export const TOUCH_CONTROLS_STYLE_ID = 'aw-touch-controls-style';
export const MAX_STICK_RADIUS_PX = 256;

export const TOUCH_CONTROLS_CSS = `
.aw-panel.aw-p-touch-controls {
  padding: 0;
  border: 0;
  background: transparent;
  backdrop-filter: none;
  box-shadow: none;
  pointer-events: none;
  margin-bottom: env(safe-area-inset-bottom, 0px);
  margin-right: env(safe-area-inset-right, 0px);
}
/* .aw-ui.aw-phone .aw-bottom-right already applies max(8px, env(safe-area-inset-*)), so avoid 2x insets (#5290). */
.aw-ui.aw-phone .aw-panel.aw-p-touch-controls {
  margin-bottom: 0;
  margin-right: 0;
}
.aw-panel.aw-p-touch-controls[hidden],
html.aw-clean .aw-panel.aw-p-touch-controls,
body.aw-clean .aw-panel.aw-p-touch-controls,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-touch-controls,
.aw-ui.aw-clean .aw-panel.aw-p-touch-controls,
.aw-clean .aw-panel.aw-p-touch-controls {
  display: none;
}
.aw-p-touch-controls .aw-touch-pad {
  display: grid;
  grid-template-columns: repeat(2, auto);
  grid-template-areas: "fly jump" "down survey";
  gap: 12px;
  justify-content: end;
  align-items: end;
}
.aw-ui .aw-p-touch-controls .aw-touch-btn {
  pointer-events: auto;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  width: 64px;
  height: 64px;
  min-height: 64px;
  padding: 0;
  border-radius: 50%;
  border: 2px solid rgb(255 255 255 / 0.55);
  background: rgb(10 13 20 / 0.72);
  color: #ffffff;
  font: 600 13px/1.1 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.4);
  transition: none;
}
.aw-ui .aw-p-touch-controls .aw-touch-btn.aw-touch-main {
  width: 76px;
  height: 76px;
  min-height: 76px;
}
.aw-ui .aw-p-touch-controls .aw-touch-btn[data-down="true"],
.aw-ui .aw-p-touch-controls .aw-touch-btn[aria-pressed="true"] {
  background: rgb(255 200 114 / 0.9);
  border-color: #ffc872;
  color: #0a0d14;
}
.aw-ui .aw-p-touch-controls .aw-touch-btn[hidden] { display: none; }
.aw-p-touch-controls [data-action="fly"] { grid-area: fly; justify-self: center; }
.aw-p-touch-controls [data-action="jump"] { grid-area: jump; justify-self: center; }
.aw-p-touch-controls [data-action="crouch"] { grid-area: down; justify-self: center; }
.aw-p-touch-controls [data-action="run"] { grid-area: down; justify-self: center; }
.aw-p-touch-controls [data-action="survey"] { grid-area: survey; }
.aw-p-touch-controls .aw-touch-stick {
  position: fixed;
  left: 0;
  top: 0;
  pointer-events: none;
  z-index: 1;
  border-radius: 50%;
  border: 2px solid rgb(255 255 255 / 0.5);
  background: rgb(10 13 20 / 0.28);
  will-change: transform;
}
.aw-p-touch-controls .aw-touch-stick.aw-sprinting {
  border-color: #ffc872;
  box-shadow: 0 0 0 3px rgb(255 200 114 / 0.35);
}
.aw-p-touch-controls .aw-touch-stick[hidden] { display: none; }
.aw-p-touch-controls .aw-touch-knob {
  position: absolute;
  width: 44px;
  height: 44px;
  margin: -22px 0 0 -22px;
  left: 50%;
  top: 50%;
  border-radius: 50%;
  background: rgb(255 255 255 / 0.75);
  will-change: transform;
}
.aw-p-touch-controls .aw-touch-stick.aw-sprinting .aw-touch-knob {
  background: #ffc872;
}
.aw-p-touch-controls .aw-touch-speed {
  pointer-events: auto;
  touch-action: pan-x;
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid rgb(255 255 255 / 0.45);
  background: rgb(10 13 20 / 0.78);
  color: #ffffff;
  font: 600 12px/1.1 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.4);
}
.aw-p-touch-controls .aw-touch-speed[hidden] { display: none; }
.aw-p-touch-controls .aw-touch-speed input[type="range"] {
  width: 96px;
  min-height: 44px;
  margin: 0;
  accent-color: #ffc872;
  touch-action: pan-x;
}
.aw-p-touch-controls .aw-touch-speed input[type="range"]::-webkit-slider-thumb {
  width: 24px;
  height: 24px;
}
.aw-p-touch-controls .aw-touch-speed input[type="range"]::-moz-range-thumb {
  width: 24px;
  height: 24px;
}
.aw-p-touch-controls .aw-touch-speed-val {
  min-width: 5.5em;
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.aw-ui .aw-p-touch-controls .aw-touch-btn:focus-visible,
.aw-p-touch-controls .aw-touch-speed input[type="range"]:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-touch-controls,
  .aw-p-touch-controls * {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-ui .aw-p-touch-controls .aw-touch-btn,
  .aw-ui .aw-p-touch-controls .aw-touch-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    border-color: ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-ui .aw-p-touch-controls .aw-touch-btn[data-down="true"],
  .aw-ui .aw-p-touch-controls .aw-touch-btn[aria-pressed="true"],
  .aw-ui .aw-p-touch-controls .aw-touch-btn[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui .aw-p-touch-controls .aw-touch-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-touch-controls .aw-touch-stick {
    forced-color-adjust: auto;
    border-color: CanvasText;
  }
  .aw-p-touch-controls .aw-touch-stick.aw-sprinting {
    border-color: Highlight;
    box-shadow: none;
  }
  .aw-p-touch-controls .aw-touch-knob {
    background: CanvasText;
  }
  .aw-p-touch-controls .aw-touch-stick.aw-sprinting .aw-touch-knob {
    background: Highlight;
  }
  .aw-p-touch-controls .aw-touch-speed {
    forced-color-adjust: auto;
    border-color: CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-ui .aw-p-touch-controls .aw-touch-btn:focus-visible,
  .aw-p-touch-controls .aw-touch-speed input[type="range"]:focus-visible {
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
  if (!host || doc.getElementById(TOUCH_CONTROLS_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = TOUCH_CONTROLS_STYLE_ID;
  style.textContent = TOUCH_CONTROLS_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(TOUCH_CONTROLS_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

/** How long a keyboard or screen-reader activation holds a button down, ms. */
const TAP_MS = 60;

const panel: Panel = {
  id: TOUCH_PANEL_ID,
  area: 'bottom-right',
  order: 100,
  mount({ api, state, el, set, toast }) {
    const setVirtual = api.setVirtualAction;
    if (typeof setVirtual !== 'function') {
      el.hidden = true;
      return {};
    }
    const doc = el.ownerDocument;
    const win = doc.defaultView ?? window;
    let destroyed = false;
    let styleAcquired = true;
    acquireStyle(doc);

    /** A button held while pressed, sending `action` down and up. */
    const holdButton = (
      label: string,
      action: UiVirtualAction,
      ariaLabel: string,
      main = false,
    ): HTMLButtonElement => {
      const b = h(
        'button',
        {
          type: 'button',
          class: main ? 'aw-touch-btn aw-touch-main' : 'aw-touch-btn',
          'aria-label': ariaLabel,
          'data-action': action,
        },
        label,
      ) as HTMLButtonElement;
      let pointer = -1;
      let tapTimer: number | undefined;
      let tapActive = false;
      const clearTap = (releaseAction: boolean) => {
        if (tapTimer !== undefined) {
          win.clearTimeout(tapTimer);
          tapTimer = undefined;
        }
        if (tapActive) {
          tapActive = false;
          if (releaseAction) setVirtual(action, false);
        }
      };
      /** Ends the hold; with an event, only if it is the finger that holds it. */
      const up = (e?: PointerEvent) => {
        if (pointer === -1 || (e !== undefined && e.pointerId !== pointer)) return;
        const id = pointer;
        pointer = -1;
        b.dataset.down = 'false';
        try {
          if (b.hasPointerCapture(id)) b.releasePointerCapture(id);
        } catch {
          // Already gone.
        }
        setVirtual(action, false);
      };
      b.addEventListener('pointerdown', (e) => {
        if (destroyed) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault(); // no focus ring, no compatibility mouse events, no double-tap zoom
        if (pointer !== -1) return;
        // Cancel any pending keyboard tap release so it cannot end this finger hold early.
        clearTap(false);
        pointer = e.pointerId;
        try {
          b.setPointerCapture(e.pointerId);
        } catch {
          // Synthetic events in tests cannot be captured.
        }
        b.dataset.down = 'true';
        setVirtual(action, true);
      });
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('lostpointercapture', up);
      // Keyboard and screen-reader activation (a click with no pointer press behind it).
      b.addEventListener('click', (e) => {
        if (destroyed || pointer !== -1 || e.detail > 0) return;
        if (tapTimer !== undefined) win.clearTimeout(tapTimer);
        if (!tapActive) {
          tapActive = true;
          setVirtual(action, true);
        }
        tapTimer = win.setTimeout(() => {
          tapTimer = undefined;
          if (tapActive) {
            tapActive = false;
            setVirtual(action, false);
          }
        }, TAP_MS);
      });
      const releaseButton = () => {
        up();
        clearTap(true);
      };
      releasers.push(releaseButton);
      if (action === 'crouch') releaseDown = releaseButton;
      return b;
    };

    const releasers: Array<() => void> = [];
    let releaseDown: (() => void) | undefined;
    const survey = holdButton('Survey', 'survey', 'Survey what you are aiming at', true);
    const jump = holdButton('Jump', 'jump', 'Jump');
    const down = holdButton('Down', 'crouch', 'Fly down');
    let runLatched = false;
    const runBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-touch-btn',
        'aria-pressed': 'false',
        'aria-label': 'Toggle sprint',
        'data-action': 'run',
      },
      'Run',
    ) as HTMLButtonElement;
    const setRunLatched = (next: boolean) => {
      if (runLatched === next) return;
      runLatched = next;
      setAttr(runBtn, 'aria-pressed', String(next));
      runBtn.setAttribute('aria-label', next ? 'Stop sprinting' : 'Toggle sprint');
      setVirtual('run', next);
    };
    const releaseRun = () => setRunLatched(false);
    releasers.push(releaseRun);
    runBtn.addEventListener('pointerdown', (e) => e.preventDefault());
    runBtn.addEventListener('click', () => {
      if (destroyed || state.mode === 'fly') return;
      setRunLatched(!runLatched);
    });
    const fly = h(
      'button',
      { type: 'button', class: 'aw-touch-btn', 'aria-pressed': 'false', 'data-action': 'fly' },
      'Fly',
    ) as HTMLButtonElement;
    fly.addEventListener('pointerdown', (e) => e.preventDefault());
    fly.addEventListener('click', () => {
      if (destroyed) return;
      const next = state.mode === 'fly' ? 'walk' : 'fly';
      api.setMode(next);
      set({ mode: next });
      if (next === 'fly') toast('Flying: right thumb looks, left thumb moves, Up and Down climb.');
    });

    const speedInput = h('input', {
      type: 'range',
      min: String(MIN_FLY_SPEED_LOG10),
      max: String(MAX_FLY_SPEED_LOG10),
      step: '0.25',
      value: String(DEFAULT_FLY_SPEED_LOG10),
      'aria-label': 'Fly speed',
      'data-action': 'fly-speed',
    }) as HTMLInputElement;
    const speedVal = h('span', { class: 'aw-touch-speed-val' }, '10 m/s');
    const speedWrap = h(
      'div',
      { class: 'aw-touch-speed', role: 'group', 'aria-label': 'Touch fly speed' },
      speedInput,
      speedVal,
    );
    speedWrap.hidden = true;
    speedInput.addEventListener('input', () => {
      if (destroyed) return;
      const parsed = Number.parseFloat(speedInput.value);
      const clamped = clampFlySpeedLog10(parsed);
      const label = formatModeSpeed(10 ** clamped);
      speedVal.textContent = label;
      speedInput.setAttribute('aria-valuetext', label);
      api.setFlySpeedLog10?.(clamped);
      set({ flySpeedLog10: clamped });
    });

    const pad = h(
      'div',
      { class: 'aw-touch-pad', role: 'group', 'aria-label': 'Touch controls' },
      fly,
      down,
      runBtn,
      jump,
      survey,
    );

    const knob = h('div', { class: 'aw-touch-knob' });
    const stickEl = h('div', { class: 'aw-touch-stick', 'aria-hidden': 'true' }, knob);
    stickEl.hidden = true;
    el.append(speedWrap, pad, stickEl);

    const syncFlySpeed = () => {
      const canSetSpeed = typeof api.setFlySpeedLog10 === 'function';
      const showSpeed = state.mode === 'fly' && canSetSpeed;
      speedWrap.hidden = !showSpeed;
      if (!showSpeed) return;
      const log10 = clampFlySpeedLog10(state.flySpeedLog10 ?? DEFAULT_FLY_SPEED_LOG10);
      const nextVal = String(log10);
      if (speedInput.value !== nextVal) speedInput.value = nextVal;
      const label = formatModeSpeed(10 ** log10);
      if (speedVal.textContent !== label) speedVal.textContent = label;
      setAttr(speedInput, 'aria-valuetext', label);
    };

    const syncMode = () => {
      const flying = state.mode === 'fly';
      setAttr(fly, 'aria-pressed', String(flying));
      fly.textContent = flying ? 'Walk' : 'Fly';
      fly.setAttribute('aria-label', flying ? 'Stop flying and walk' : 'Fly');
      jump.textContent = flying ? 'Up' : 'Jump';
      jump.setAttribute('aria-label', flying ? 'Fly up' : 'Jump');
      if (!flying) releaseDown?.();
      else releaseRun();
      down.hidden = !flying;
      runBtn.hidden = flying;
      syncFlySpeed();
    };
    syncMode();

    // Show on touch screens: a coarse pointer, or the first touch seen anywhere.
    let coarse: MediaQueryList | undefined;
    try {
      coarse = win.matchMedia?.('(pointer: coarse)');
    } catch {
      coarse = undefined;
    }
    let touched = el.dataset?.awTouchSeen === '1';
    if (el.dataset) delete el.dataset.awTouchSeen;
    const syncVisible = () => {
      el.hidden = !(touched || coarse?.matches === true);
    };
    const onAnyPointer = (e: PointerEvent) => {
      if (destroyed || e.pointerType !== 'touch' || touched) return;
      touched = true;
      syncVisible();
    };
    doc.addEventListener('pointerdown', onAnyPointer, { capture: true, passive: true });
    try {
      coarse?.addEventListener?.('change', syncVisible);
    } catch {
      // Ignore non-standard MediaQueryList implementations.
    }
    syncVisible();

    let lastDiameter = 0;
    const drawStick = (s: UiTouchStick) => {
      if (destroyed) return;
      if (
        !s ||
        typeof s !== 'object' ||
        !s.active ||
        !Number.isFinite(s.radiusPx) ||
        s.radiusPx <= 0 ||
        s.radiusPx > MAX_STICK_RADIUS_PX ||
        !Number.isFinite(s.originX) ||
        !Number.isFinite(s.originY) ||
        !Number.isFinite(s.x) ||
        !Number.isFinite(s.y)
      ) {
        stickEl.hidden = true;
        stickEl.classList.remove('aw-sprinting');
        return;
      }
      const leftPx = s.originX - s.radiusPx;
      const topPx = s.originY - s.radiusPx;
      if (!Number.isFinite(leftPx) || !Number.isFinite(topPx)) {
        stickEl.hidden = true;
        stickEl.classList.remove('aw-sprinting');
        return;
      }
      const d = s.radiusPx * 2;
      if (stickEl.hidden || d !== lastDiameter) {
        stickEl.hidden = false;
        lastDiameter = d;
        stickEl.style.width = `${d}px`;
        stickEl.style.height = `${d}px`;
      }
      stickEl.classList.toggle('aw-sprinting', Boolean(s.sprinting));
      stickEl.style.transform = `translate(${leftPx}px, ${topPx}px)`;
      let kx = s.x - s.originX;
      let ky = s.y - s.originY;
      const m = Math.hypot(kx, ky);
      if (!Number.isFinite(kx) || !Number.isFinite(ky) || !Number.isFinite(m)) {
        kx = 0;
        ky = 0;
      } else if (m > s.radiusPx) {
        kx *= s.radiusPx / m;
        ky *= s.radiusPx / m;
      }
      knob.style.transform = `translate(${kx}px, ${ky}px)`;
    };
    const offStick = api.subscribeTouchStick?.(drawStick);
    const host = typeof el.closest === 'function' ? el.closest<HTMLElement>('.aw-ui') : null;
    // Release buttons on window blur (tab switch) and when an overlay requests releaseGameInput.
    const releaseAll = () => {
      for (const up of releasers) up();
    };
    win.addEventListener?.('blur', releaseAll);
    host?.addEventListener(RELEASE_GAME_INPUT_EVENT, releaseAll);

    return {
      render(changed) {
        if (destroyed) return;
        if (changed.size === 0 || changed.has('mode')) syncMode();
        else if (changed.has('flySpeedLog10')) syncFlySpeed();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        releaseAll();
        win.removeEventListener?.('blur', releaseAll);
        host?.removeEventListener(RELEASE_GAME_INPUT_EVENT, releaseAll);
        offStick?.();
        doc.removeEventListener('pointerdown', onAnyPointer, { capture: true });
        try {
          coarse?.removeEventListener?.('change', syncVisible);
        } catch {
          // Ignore teardown errors on non-standard MediaQueryList implementations.
        }
        if (styleAcquired) {
          styleAcquired = false;
          releaseStyle(doc);
        }
      },
    };
  },
};

export default panel;

// Runtime for `?flags=ring-real-time` (task web-ring-real-time, #5070, design 61): the ring
// keeps real time. The sim's clock is put in its `real` mode by the boot path in `app.ts`;
// this file shows when the view is a preview of another time and offers the way back.
//
// - A mark, "Previewing another time", with one button, "Return to now", whenever the sim
//   says the view is a preview (a time in the link, the Time panel, photo mode's dial).
// - The first arrival ever keeps first light's box-art moment: that preview is not marked,
//   and it eases to now when the first-light steps are done (or after a minute and a half).
// - `arcward:ring-time` on `window` whenever the preview starts or ends, so other parts of
//   the page (the Time panel's speed) can follow.
import { PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { dayLengthS } from '@arcward/light';
import { obs } from '@arcward/obs';
import { ringTimeS } from '@arcward/sim';
import type { App } from '../app.ts';
import { type ArrivalStorage, arrivedBeforeThisLoad, markArrived } from './arrival.ts';
import { createServerClock } from './server-clock.ts';

export const RING_TIME_EVENT = 'arcward:ring-time';
export const RING_TIME_STYLE_ID = 'aw-ring-time-style';
/** First light's progress event (`first-light/boot.ts`); named here to avoid loading it. */
const FIRST_LIGHT_EVENT = 'arcward:first-light';

/** The longest the first arrival's preview is left alone before it eases to now. */
export const ARRIVAL_PREVIEW_MAX_MS = 90_000;
/** How long the sky takes to run back to now. */
export const RETURN_EASE_MS = 1_400;

export interface RingTimeDetail {
  readonly previewing: boolean;
  /** Ring time now, seconds (the time that counts). */
  readonly ringNowS: number;
  /** The time on show, seconds. Equal to `ringNowS` unless previewing. */
  readonly timeS: number;
}

const CSS = `
.aw-ring-time{position:fixed;left:50%;top:calc(env(safe-area-inset-top, 0px) + 96px);
  transform:translateX(-50%);z-index:var(--aw-z-hud-pill, 15);pointer-events:auto;
  display:flex;align-items:center;gap:10px;box-sizing:border-box;max-width:calc(100dvw - 24px);
  padding:6px 8px 6px 14px;font:13px/1.4 system-ui,sans-serif;color:#fef3c7;
  background:rgb(11 15 22 / .88);border:1px solid rgb(251 191 36 / .55);border-radius:999px}
.aw-ring-time[hidden]{display:none}
.aw-ring-time button{min-height:30px;padding:4px 12px;font:inherit;font-weight:600;color:#0b0f16;
  cursor:pointer;background:#fbbf24;border:1px solid #fbbf24;border-radius:999px;white-space:nowrap}
.aw-ring-time button:hover{background:#fcd34d}
.aw-ring-time button:focus-visible{outline:2px solid #fff;outline-offset:2px}
html.aw-clean .aw-ring-time,.aw-clean .aw-ring-time,body.aw-clean .aw-ring-time,body:has(.aw-ui.aw-clean) .aw-ring-time{display:none}
@media (max-height:420px){.aw-ring-time{top:calc(env(safe-area-inset-top, 0px) + 52px)}}
@media (forced-colors: active){.aw-ring-time button:focus-visible{outline:2px solid Highlight}}
`;

export const PREVIEW_TEXT = 'Previewing another time';
export const RETURN_TEXT = 'Return to now';

export interface AttachRingRealTimeOptions {
  readonly doc?: Document;
  readonly win?: Pick<Window, 'addEventListener' | 'removeEventListener' | 'dispatchEvent'>;
  /** The clock on the wall, ms since 1970. Default `Date.now`. */
  readonly now?: () => number;
  /** Did the link the page was opened with carry a time (`?t=`)? Then its preview is the player's. */
  readonly linkHadTime?: boolean;
  /** Where the arrival record is kept. Default localStorage. `null`: none. */
  readonly storage?: ArrivalStorage | null;
  /** Frame callback for the ease. Default requestAnimationFrame; `null` returns at once. */
  readonly raf?: ((cb: () => void) => void) | null;
  readonly reducedMotion?: boolean;
  readonly arrivalPreviewMaxMs?: number;
}

export interface RingRealTimeController {
  readonly element: HTMLElement;
  readonly previewing: boolean;
  /** True while the first arrival's first-light preview is being left alone. */
  readonly arrivalPreview: boolean;
  /** Leave the preview: the sky runs back to now, then the sim's clock is at now. */
  returnToNow(): void;
  stop(): void;
}

function ensureStyle(doc: Document): void {
  if (doc.getElementById(RING_TIME_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = RING_TIME_STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}

function prefersReducedMotion(): boolean {
  try {
    return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

export function attachRingRealTime(
  app: App,
  options: AttachRingRealTimeOptions = {},
): RingRealTimeController {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const now = options.now ?? Date.now;
  const storage = options.storage;
  const raf =
    options.raf === undefined
      ? typeof requestAnimationFrame === 'function'
        ? (cb: () => void) => void requestAnimationFrame(cb)
        : null
      : options.raf;
  const reducedMotion = options.reducedMotion ?? prefersReducedMotion();

  let stopped = false;
  let previewing = false;
  let lastTimeS = Number.NaN;
  let lastRingNowS = Number.NaN;
  let easing = false;
  // Only a first arrival with no time in the link gets first light's unmarked preview.
  let arrivalPreview =
    options.linkHadTime !== true &&
    !(storage === undefined ? arrivedBeforeThisLoad() : arrivedBeforeThisLoad(storage));
  let arrivalTimer: ReturnType<typeof setTimeout> | undefined;

  ensureStyle(doc);
  const root = doc.createElement('div');
  root.className = 'aw-ring-time';
  root.setAttribute('role', 'status');
  root.hidden = true;
  const label = doc.createElement('span');
  label.textContent = PREVIEW_TEXT;
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = RETURN_TEXT;
  root.append(label, button);
  doc.body.append(root);

  const clock = app.setServerOffsetMs ? createServerClock(app.setServerOffsetMs) : undefined;
  clock?.setShared(app.address.shared === true);
  const offRing = app.onRingChange?.(({ address }) => clock?.setShared(address.shared === true));
  const spec = (): RingSpec | undefined => app.spec;

  const draw = (): void => {
    root.hidden = stopped || !previewing || arrivalPreview;
  };

  const announce = (): void => {
    try {
      win.dispatchEvent(
        new CustomEvent<RingTimeDetail>(RING_TIME_EVENT, {
          detail: { previewing, ringNowS: lastRingNowS, timeS: lastTimeS },
        }),
      );
    } catch {
      // A listener that throws must not stop the clock mark.
    }
  };

  const send = (msg: Parameters<NonNullable<App['sim']>['send']>[0]): void => {
    try {
      app.sim?.send(msg);
    } catch {
      // The sim channel is closed: the page is going away.
    }
  };

  const finishReturn = (): void => {
    easing = false;
    if (stopped) return;
    send({ v: PROTOCOL_VERSION, type: 'returnToNow' });
    // The sim confirms on its next `view`; show the result now.
    if (previewing) {
      previewing = false;
      lastTimeS = lastRingNowS;
      draw();
      announce();
    }
  };

  const returnToNow = (): void => {
    if (stopped || easing) return;
    endArrivalPreview();
    const ringSpec = spec();
    const offsetS = lastTimeS - lastRingNowS;
    const dayS = ringSpec ? dayLengthS(ringSpec) : 0;
    // Ease only a preview within a day of now; anything further away, or with reduced
    // motion, or with no frames to draw, goes back at once.
    if (
      reducedMotion ||
      !raf ||
      !ringSpec ||
      !Number.isFinite(offsetS) ||
      offsetS === 0 ||
      !(dayS > 0) ||
      Math.abs(offsetS) >= dayS
    ) {
      finishReturn();
      return;
    }
    easing = true;
    const startMs = now();
    // Hold the view still under the ease: only the offset below moves it.
    send({ v: PROTOCOL_VERSION, type: 'setTimeScale', x: 1 });
    const frame = (): void => {
      if (stopped) return;
      const k = Math.min(1, Math.max(0, (now() - startMs) / RETURN_EASE_MS));
      if (k >= 1) {
        finishReturn();
        return;
      }
      // Smoothstep: the sky starts and stops gently.
      const eased = k * k * (3 - 2 * k);
      send({
        v: PROTOCOL_VERSION,
        type: 'setTime',
        timeS: ringTimeS(ringSpec, (options.now ?? app.ringNowMs ?? now)()) + offsetS * (1 - eased),
      });
      raf(frame);
    };
    raf(frame);
  };

  function endArrivalPreview(): void {
    if (arrivalTimer !== undefined) clearTimeout(arrivalTimer);
    arrivalTimer = undefined;
    if (!arrivalPreview) return;
    arrivalPreview = false;
    draw();
  }

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !m || typeof m.ringNowS !== 'number') return;
    markArrived(now(), ...(storage === undefined ? [] : [storage]));
    lastRingNowS = m.ringNowS;
    lastTimeS = Number.isFinite(m.timeS) ? m.timeS : m.ringNowS;
    if (easing) return;
    const next = m.previewing === true;
    if (next === previewing) return;
    previewing = next;
    draw();
    announce();
  });

  const onFirstLight = (ev: Event): void => {
    if (stopped || !arrivalPreview) return;
    const detail = (ev as CustomEvent<{ step?: string; dismissed?: boolean } | undefined>).detail;
    if (detail?.step !== 'complete' && detail?.dismissed !== true) return;
    if (previewing) returnToNow();
    else endArrivalPreview();
  };
  win.addEventListener(FIRST_LIGHT_EVENT, onFirstLight);

  if (arrivalPreview) {
    arrivalTimer = setTimeout(() => {
      arrivalTimer = undefined;
      if (stopped || !arrivalPreview) return;
      if (previewing) returnToNow();
      else endArrivalPreview();
    }, options.arrivalPreviewMaxMs ?? ARRIVAL_PREVIEW_MAX_MS);
  }

  const onClick = (): void => {
    obs.event('ring-real-time.return', {});
    returnToNow();
  };
  button.addEventListener('click', onClick);

  return {
    element: root,
    get previewing() {
      return previewing;
    },
    get arrivalPreview() {
      return arrivalPreview;
    },
    returnToNow,
    stop() {
      if (stopped) return;
      stopped = true;
      if (arrivalTimer !== undefined) clearTimeout(arrivalTimer);
      offView?.();
      offRing?.();
      clock?.setShared(false);
      win.removeEventListener(FIRST_LIGHT_EVENT, onFirstLight);
      button.removeEventListener('click', onClick);
      root.remove();
    },
  };
}

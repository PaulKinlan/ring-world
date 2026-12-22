// The quiet arrival (design 82): on a fresh arrival the panels stay back for a few seconds while
// the ring says its own name over the view. Any key, click or scroll ends it at once.
import type { RingSpec } from '@arcward/core';
import { dayLengthS } from '@arcward/light';
import type { App } from '../app.ts';
import { isCleanViewActive } from '../keyboard-guards.ts';
import { ringTitle } from '../ring-of-the-day/model.ts';
import { openedLink } from './opened-link.ts';

export const ARRIVING_CLASS = 'aw-arriving';
const STYLE_ID = 'aw-arrival-style';
/** How long the name stays before it leaves by itself. */
export const ARRIVAL_HOLD_MS = 6500;
const FADE_MS = 900;
const ENDING_INPUT = ['keydown', 'pointerdown', 'wheel'] as const;

// The telemetry notice, alerts and dialogs are never held back.
const CSS = `
html.${ARRIVING_CLASS} .aw-ui .aw-panel:not(.aw-p-telemetry-notice, :has([role="alert"])),
html.${ARRIVING_CLASS} body > :not(canvas, #arcward-ui, #boot-message, .aw-arrival, dialog, [role="alert"], [role="alertdialog"], [role="dialog"], [aria-modal="true"]) {
  opacity: 0; transition: opacity ${FADE_MS}ms ease;
}
html[data-aw-arrived] .aw-ui .aw-panel, html[data-aw-arrived] .aw-first-light { transition: opacity ${FADE_MS}ms ease; }
.aw-arrival {
  position: fixed; left: 50%; top: 66dvh; transform: translateX(-50%); z-index: var(--aw-z-hud-pill, 15);
  width: max-content; max-width: calc(100dvw - 40px); text-align: center; pointer-events: none;
  color: #fff; text-shadow: 0 0 2px rgba(0,0,0,0.55), 0 2px 22px rgba(0,0,0,0.6);
  animation: aw-arrival-in 1800ms ease-out both; transition: opacity ${FADE_MS}ms ease;
}
.aw-arrival[data-leaving] { opacity: 0; animation: none; }
.aw-arrival strong {
  display: block; font: 300 clamp(30px, 5.4vw, 76px)/1.1 system-ui, -apple-system, sans-serif;
  letter-spacing: 0.04em; text-wrap: balance;
}
.aw-arrival span { display: block; margin-top: 12px; font: 400 clamp(14px, 1.4vw, 18px)/1.4 system-ui, -apple-system, sans-serif; }
html.aw-clean .aw-arrival, body.aw-clean .aw-arrival, .aw-clean .aw-arrival, body:has(.aw-ui.aw-clean) .aw-arrival { display: none; }
@keyframes aw-arrival-in { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .aw-arrival, html.${ARRIVING_CLASS} body *, html[data-aw-arrived] body * { animation: none !important; transition: none !important; }
}
@media (forced-colors: active) { .aw-arrival { background: Canvas; color: CanvasText; text-shadow: none; padding: 8px 16px; } }
`;

function lengthWords(m: number): string {
  const km = m / 1000;
  if (km >= 1e6) return `${Number((km / 1e6).toPrecision(3)).toLocaleString('en-GB')} million km`;
  const digits = Math.min(3, Math.max(1, Math.floor(Math.log10(km)) + 1));
  return `${Number(km.toPrecision(digits)).toLocaleString('en-GB')} km`;
}

function durationWords(s: number): string {
  const min = Math.round(s / 60);
  if (min < 90) return min === 1 ? '1 minute' : `${min} minutes`;
  const h = Number((s / 3600).toPrecision(s < 36_000 ? 2 : 3));
  return h < 72 ? `${h} hours` : `${Math.round(h / 24)} Earth days`;
}

/** "31,500 km round. A day lasts 72 minutes." */
export function arrivalFacts(spec: RingSpec): string {
  return `${lengthWords(spec.circumferenceM)} round. A day lasts ${durationWords(dayLengthS(spec))}.`;
}

export interface ArrivalTitle {
  stop(): void;
}

/** Shows the ring's name and holds the panels back until it leaves. */
export function showArrivalTitle(doc: Document, spec: RingSpec): ArrivalTitle {
  const win = doc.defaultView;
  const root = doc.documentElement;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);

  const host = doc.createElement('div');
  host.className = 'aw-arrival';
  host.setAttribute('role', 'status');
  const name = doc.createElement('strong');
  name.textContent = ringTitle(spec.name);
  const facts = doc.createElement('span');
  facts.textContent = arrivalFacts(spec);
  host.append(name, facts);
  doc.body.append(host);
  root.classList.add(ARRIVING_CLASS);

  let ended = false;
  let removeTimer: ReturnType<typeof setTimeout> | undefined;
  const clear = (): void => {
    host.remove();
    style.remove();
    root.removeAttribute('data-aw-arrived');
  };
  const end = (): void => {
    if (ended) return;
    ended = true;
    clearTimeout(holdTimer);
    for (const type of ENDING_INPUT) win?.removeEventListener(type, end, true);
    root.setAttribute('data-aw-arrived', '');
    root.classList.remove(ARRIVING_CLASS);
    host.setAttribute('data-leaving', '');
    removeTimer = setTimeout(clear, FADE_MS);
  };
  const holdTimer = setTimeout(end, ARRIVAL_HOLD_MS);
  for (const type of ENDING_INPUT)
    win?.addEventListener(type, end, { capture: true, passive: true });

  return {
    stop() {
      end();
      clearTimeout(removeTimer);
      clear();
    },
  };
}

/**
 * Shows the title once, when First Light starts (`startEvent`: after the phone start screen, if
 * there is one), unless the player has already acted or the link asked for a place.
 */
export function attachArrivalTitle(
  app: Pick<App, 'spec' | 'address' | 'onRingChange'>,
  startEvent: string,
  hasActed: () => boolean,
  doc: Document = document,
): ArrivalTitle {
  const win = doc.defaultView;
  const link = openedLink(win, app.address);
  const fresh = !link.time && !link.place && !link.look;
  let title: ArrivalTitle | undefined;
  const start = (): void => {
    if (!fresh || !app.spec || hasActed() || isCleanViewActive(doc)) return;
    title = showArrivalTitle(doc, app.spec);
  };
  win?.addEventListener(startEvent, start, { once: true });
  const offRing = app.onRingChange?.(() => title?.stop());
  return {
    stop() {
      win?.removeEventListener(startEvent, start);
      offRing?.();
      title?.stop();
    },
  };
}

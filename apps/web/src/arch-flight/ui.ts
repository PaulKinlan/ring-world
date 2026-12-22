// What an arch flight shows on the page: the offer under the crosshair, one line of words during
// the flight, and a ring round the place it began. Built with createElement and textContent only.

const STYLE_ID = 'aw-arch-flight-style';

const ARCH_FLIGHT_CSS = `
.aw-af { position: fixed; inset: 0; z-index: var(--aw-z-hud-world, 9); pointer-events: none;
  color: #fff; font: 500 14px/1.35 system-ui, -apple-system, sans-serif;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.75); }
.aw-af [hidden] { display: none; }
:is(html.aw-clean, body.aw-clean, .aw-clean, body:has(.aw-ui.aw-clean)) .aw-af:not([data-flying='true']) { display: none; }
.aw-af-offer { position: absolute; left: 50%; top: calc(50% + 34px); transform: translateX(-50%);
  display: flex; align-items: center; gap: 10px; max-width: calc(100vw - 32px); padding: 7px 14px 7px 8px;
  border: 0; border-radius: 999px; background: rgba(10, 13, 20, 0.55); color: inherit; font: inherit;
  text-align: left; text-shadow: inherit; cursor: pointer; pointer-events: auto; }
.aw-af-offer:focus-visible, .aw-af-skip:focus-visible { outline: 2px solid #ffc872; outline-offset: 2px; }
.aw-af-key { flex: none; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%;
  font-weight: 650;
  background: radial-gradient(closest-side, #0a0d14 84%, transparent 86%),
    conic-gradient(#ffc872 calc(var(--aw-af-held, 0) * 1turn), rgba(255, 255, 255, 0.28) 0); }
.aw-af-sub { display: block; font-size: 12px; font-weight: 400; opacity: 0.86;
  font-variant-numeric: tabular-nums; }
.aw-af-line { position: absolute; left: 50%; bottom: max(16vh, 96px); transform: translateX(-50%);
  width: max-content; max-width: calc(100vw - 48px); text-align: center; font-size: 17px;
  transition: opacity 600ms ease; }
.aw-af-line[data-shown='false'] { opacity: 0; }
.aw-af-skip { position: absolute; right: max(16px, env(safe-area-inset-right));
  bottom: max(16px, env(safe-area-inset-bottom)); min-width: 44px; min-height: 44px; padding: 0 16px;
  border: 0; border-radius: 999px; background: rgba(10, 13, 20, 0.45); color: inherit; font: inherit;
  cursor: pointer; pointer-events: auto; }
.aw-af-home { position: absolute; left: 0; top: 0; width: 34px; height: 34px; margin: -17px 0 0 -17px;
  border-radius: 50%; border: 2px solid #ffc872; box-shadow: 0 0 14px rgba(255, 200, 114, 0.7);
  opacity: 0; transition: opacity 700ms ease; }
.aw-af-home[data-shown='true'] { opacity: 1; }
.aw-af-veil { position: absolute; inset: 0; background: #0a0d14; opacity: 0; transition: opacity 260ms ease; }
.aw-af-veil[data-shown='true'] { opacity: 1; }
@media (prefers-reduced-motion: reduce) {
  .aw-af-line, .aw-af-home { transition: none; }
}
@media (forced-colors: active) {
  .aw-af-offer, .aw-af-skip { background: ButtonFace; color: ButtonText; border: 1px solid ButtonBorder; }
  .aw-af-offer:focus-visible, .aw-af-skip:focus-visible { outline-color: Highlight; }
  .aw-af-line { background: Canvas; color: CanvasText; }
  .aw-af-home { border-color: Highlight; box-shadow: none; }
}
`;

export interface Offer {
  readonly title: string;
  readonly detail: string;
  /** Label of the key to hold; empty on a touch screen. */
  readonly key: string;
}

interface ArchFlightUi {
  readonly root: HTMLElement;
  setOffer(offer: Offer | null): void;
  /** How far through the hold the player is, 0 to 1. */
  setHeld(part: number): void;
  setLine(text: string): void;
  setFlying(flying: boolean): void;
  setHome(point: { x: number; y: number } | null): void;
  setVeil(shown: boolean): void;
  dispose(): void;
}

export function createArchFlightUi(
  doc: Document,
  on: { accept(): void; skip(): void },
): ArchFlightUi {
  let style = doc.getElementById(STYLE_ID);
  if (!style) {
    style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = ARCH_FLIGHT_CSS;
    doc.head.append(style);
  }
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string) => {
    const el = doc.createElement(tag);
    el.className = cls;
    return el;
  };
  const root = make('div', 'aw-af');
  root.dataset.flag = 'arch-flight';
  const veil = make('div', 'aw-af-veil');
  const home = make('div', 'aw-af-home');
  home.setAttribute('aria-hidden', 'true');

  const offer = make('button', 'aw-af-offer');
  offer.type = 'button';
  offer.hidden = true;
  const key = make('span', 'aw-af-key');
  key.setAttribute('aria-hidden', 'true');
  const words = make('span', 'aw-af-words');
  const title = make('span', 'aw-af-title');
  const sub = make('span', 'aw-af-sub');
  words.append(title, sub);
  offer.append(key, words);
  offer.addEventListener('click', on.accept);

  const line = make('div', 'aw-af-line');
  line.setAttribute('role', 'status');
  line.dataset.shown = 'false';
  const skip = make('button', 'aw-af-skip');
  skip.type = 'button';
  skip.textContent = 'Skip';
  skip.hidden = true;
  skip.addEventListener('click', on.skip);
  root.append(veil, home, offer, line, skip);
  doc.body.append(root);

  return {
    root,
    setOffer(next) {
      offer.hidden = !next;
      if (!next) return;
      key.textContent = next.key;
      key.hidden = next.key === '';
      title.textContent = next.title;
      sub.textContent = next.detail;
    },
    setHeld(part) {
      key.style.setProperty('--aw-af-held', String(Math.min(1, Math.max(0, part))));
    },
    setLine(text) {
      if (text) line.textContent = text;
      line.dataset.shown = String(text !== '');
    },
    setFlying(flying) {
      skip.hidden = !flying;
    },
    setHome(point) {
      home.dataset.shown = String(point !== null);
      if (point) home.style.transform = `translate(${point.x}px, ${point.y}px)`;
    },
    setVeil(shown) {
      veil.dataset.shown = String(shown);
    },
    dispose() {
      root.remove();
      style?.remove();
    },
  };
}

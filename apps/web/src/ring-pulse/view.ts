// The ring pulse on screen (design 82): one line of caption with no box round it, and a button
// that offers the pulse until it has been sent once.

const STYLE_ID = 'aw-ring-pulse-style';
const CSS = `
.aw-ring-pulse {
  position: fixed; left: 50%; bottom: max(13dvh, 84px); transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15); width: max-content; max-width: min(560px, calc(100dvw - 32px));
  text-align: center; pointer-events: none;
}
.aw-ring-pulse p {
  margin: 0; color: #fff; font: 400 17px/1.45 system-ui, -apple-system, sans-serif;
  text-shadow: 0 0 3px rgba(0,0,0,0.9), 0 1px 14px rgba(0,0,0,0.75);
  opacity: 0; transition: opacity 700ms ease;
}
.aw-ring-pulse p[data-on] { opacity: 1; }
.aw-ring-pulse button {
  pointer-events: auto; min-height: 44px; padding: 0 18px; border-radius: 999px; cursor: pointer;
  border: 1px solid rgba(255,255,255,0.4); background: rgba(11,15,24,0.8); color: #fff;
  font: 500 14px/1 system-ui, -apple-system, sans-serif;
}
.aw-ring-pulse button:focus-visible { outline: 2px solid #fff; outline-offset: 3px; }
.aw-ring-pulse kbd { font: inherit; opacity: 0.75; margin-left: 8px; }
.aw-ring-pulse button[hidden], html.aw-clean .aw-ring-pulse, body.aw-clean .aw-ring-pulse,
.aw-clean .aw-ring-pulse, body:has(.aw-ui.aw-clean) .aw-ring-pulse { display: none; }
/* The arch flight's offer and words come first. */
body:has(.aw-af-offer:not([hidden])) .aw-ring-pulse button,
body:has(.aw-af-line[data-shown='true']) .aw-ring-pulse { display: none; }
/* On a narrow page the lower corners are full, so the words sit above them. */
@media (max-width: 1279px) { .aw-ring-pulse { bottom: auto; top: 50dvh; max-width: min(430px, calc(100dvw - 32px)); } }
@media (prefers-reduced-motion: reduce) { .aw-ring-pulse p { transition: none; } }
@media (forced-colors: active) {
  .aw-ring-pulse p { background: Canvas; color: CanvasText; text-shadow: none; }
  .aw-ring-pulse button { background: ButtonFace; color: ButtonText; border-color: ButtonText; }
  .aw-ring-pulse button:focus-visible { outline: 2px solid Highlight; }
}
`;

interface RingPulseView {
  /** Shows a line, or fades the current one out. */
  say(text: string | null): void;
  offer(shown: boolean): void;
  /** The button has the keyboard focus, so hiding it would lose the player's place. */
  readonly offerFocused: boolean;
  remove(): void;
}

export function mountRingPulseView(doc: Document, onSend: () => void): RingPulseView {
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);

  const host = doc.createElement('div');
  host.className = 'aw-ring-pulse';
  const line = doc.createElement('p');
  line.setAttribute('role', 'status');
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = 'Send light round the ring';
  const key = doc.createElement('kbd');
  key.textContent = 'Shift+O';
  button.append(key);
  button.addEventListener('click', onSend);
  host.append(line, button);
  doc.body.append(host);

  return {
    say(text) {
      if (text === null) {
        line.removeAttribute('data-on');
        return;
      }
      line.textContent = text;
      line.setAttribute('data-on', '');
    },
    get offerFocused() {
      return !button.hidden && doc.activeElement === button;
    },
    offer(shown) {
      if (button.hidden === shown) button.hidden = !shown;
    },
    remove() {
      host.remove();
      style.remove();
    },
  };
}

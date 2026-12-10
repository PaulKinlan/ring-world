// The card that offers lighter graphics (task lighter-graphics-offer). Small, top-center below
// the Compass in open sky, never modal: the game keeps running behind it and it takes no focus,
// so movement keys keep working. Esc dismisses it when the pointer is free, and Clean View hides it.
// Plain DOM, no innerHTML.
import { type KeyboardEventLike, shouldHandlePanelEscape } from '../keyboard-guards.ts';

export const OFFER_CARD_ID = 'aw-lighter-graphics-offer';
export const OFFER_CARD_STYLE_ID = 'aw-lighter-graphics-offer-style';

export const OFFER_TEXT = {
  title: 'Arcward is running slowly on this device',
  body: 'Lighter graphics show the same world and run much more smoothly. You can switch back at any time in Options.',
  accept: 'Use lighter graphics',
  keep: 'Keep current graphics',
  pointerHint: 'Press Esc to free the pointer, then choose.',
} as const;

export interface OfferCardHandlers {
  onAccept(): void;
  onKeep(): void;
  onDismiss?(): void;
}

export const OFFER_CARD_CSS = `
#${OFFER_CARD_ID} {
  position: fixed;
  left: 50%;
  top: max(64px, env(safe-area-inset-top, 0px));
  transform: translateX(-50%);
  z-index: 2147483000;
  box-sizing: border-box;
  width: min(440px, calc(100vw - 24px));
  max-height: calc(100dvh - 80px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(16, 20, 28, 0.94);
  color: #f2f4f8;
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
}
html.aw-clean #${OFFER_CARD_ID},
body.aw-clean #${OFFER_CARD_ID},
.aw-clean #${OFFER_CARD_ID},
body:has(.aw-ui.aw-clean) #${OFFER_CARD_ID},
.aw-ui.aw-clean #${OFFER_CARD_ID} {
  display: none;
}
#${OFFER_CARD_ID} .aw-lgo-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}
#${OFFER_CARD_ID} .aw-lgo-dismiss {
  flex: none;
  min-width: 28px;
  min-height: 28px;
  margin: -4px -4px 0 0;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: #c5cddb;
  font: 600 16px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  cursor: pointer;
}
#${OFFER_CARD_ID} .aw-lgo-dismiss:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
}
#${OFFER_CARD_ID} button:focus-visible {
  outline: 2px solid #ffc872;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  #${OFFER_CARD_ID},
  #${OFFER_CARD_ID} * {
    transition: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  #${OFFER_CARD_ID} {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: ButtonBorder;
  }
  #${OFFER_CARD_ID} p {
    color: CanvasText;
  }
  #${OFFER_CARD_ID} button {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  #${OFFER_CARD_ID} button[data-action="accept"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  #${OFFER_CARD_ID} button:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const CARD_CSS = [
  'position:fixed',
  'left:50%',
  'top:max(64px, env(safe-area-inset-top, 0px))',
  'transform:translateX(-50%)',
  'z-index:2147483000',
  'box-sizing:border-box',
  'width:min(440px, calc(100vw - 24px))',
  'max-height:calc(100dvh - 80px)',
  'overflow-y:auto',
  'overscroll-behavior:contain',
  'padding:14px 16px',
  'border-radius:12px',
  'border:1px solid rgba(255,255,255,0.22)',
  'background:rgba(16,20,28,0.94)',
  'color:#f2f4f8',
  'font:14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif',
  'box-shadow:0 8px 28px rgba(0,0,0,0.45)',
].join(';');
const BUTTON_CSS = [
  'font:inherit',
  'font-weight:600',
  'min-height:40px',
  'padding:8px 14px',
  'border-radius:8px',
  'cursor:pointer',
].join(';');

const styleRefCounts = new WeakMap<Document, number>();
const activeCardRemovers = new WeakMap<Document, () => void>();

function acquireOfferStyle(doc: Document): () => void {
  if (!doc?.head || typeof doc.createElement !== 'function') return () => undefined;
  const count = styleRefCounts.get(doc) ?? 0;
  if (count === 0 && !doc.getElementById(OFFER_CARD_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = OFFER_CARD_STYLE_ID;
    style.textContent = OFFER_CARD_CSS;
    doc.head.appendChild(style);
  }
  styleRefCounts.set(doc, count + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (styleRefCounts.get(doc) ?? 1) - 1;
    if (next <= 0) {
      styleRefCounts.delete(doc);
      doc.getElementById(OFFER_CARD_STYLE_ID)?.remove();
    } else {
      styleRefCounts.set(doc, next);
    }
  };
}

/** Shows the card. Returns its remover; a second card replaces the first. */
export function showOfferCard(doc: Document, handlers: OfferCardHandlers): () => void {
  activeCardRemovers.get(doc)?.();
  doc.getElementById(OFFER_CARD_ID)?.remove();
  const releaseStyle = acquireOfferStyle(doc);
  const card = doc.createElement('section');
  card.id = OFFER_CARD_ID;
  card.setAttribute('role', 'region');
  card.setAttribute('aria-label', 'Graphics performance');
  card.setAttribute('aria-live', 'polite');
  card.style.cssText = CARD_CSS;

  const head = doc.createElement('div');
  head.className = 'aw-lgo-head';
  const title = doc.createElement('h2');
  title.textContent = OFFER_TEXT.title;
  title.style.cssText = 'margin:0;font-size:15px;font-weight:700';
  const dismissBtn = doc.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'aw-lgo-dismiss';
  dismissBtn.dataset.action = 'dismiss';
  dismissBtn.setAttribute('aria-label', 'Dismiss graphics suggestion (Escape)');
  dismissBtn.title = 'Dismiss (Esc)';
  dismissBtn.textContent = '×';
  head.append(title, dismissBtn);

  const body = doc.createElement('p');
  body.textContent = OFFER_TEXT.body;
  body.style.cssText = 'margin:0 0 12px;color:#d5dae3';
  const hint = doc.createElement('p');
  hint.textContent = OFFER_TEXT.pointerHint;
  hint.dataset.role = 'pointer-hint';
  hint.style.cssText = 'margin:0 0 12px;color:#ffd58a';

  const row = doc.createElement('div');
  row.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px';
  const accept = doc.createElement('button');
  accept.type = 'button';
  accept.dataset.action = 'accept';
  accept.textContent = OFFER_TEXT.accept;
  accept.style.cssText = `${BUTTON_CSS};border:1px solid #8fc1ff;background:#8fc1ff;color:#0b1320`;
  const keep = doc.createElement('button');
  keep.type = 'button';
  keep.dataset.action = 'keep';
  keep.textContent = OFFER_TEXT.keep;
  keep.style.cssText = `${BUTTON_CSS};border:1px solid rgba(255,255,255,0.4);background:transparent;color:#f2f4f8`;
  row.append(accept, keep);
  card.append(head, body, hint, row);

  // While the pointer is locked to the game the buttons cannot be clicked: say how to get out.
  const syncHint = (): void => {
    hint.hidden = doc.pointerLockElement == null;
  };
  syncHint();

  const keyTarget: {
    addEventListener(type: string, fn: (ev: Event) => void, capture?: boolean): void;
    removeEventListener(type: string, fn: (ev: Event) => void, capture?: boolean): void;
  } = doc.defaultView ?? doc;

  let removed = false;
  const remove = (): void => {
    if (removed) return;
    removed = true;
    if (activeCardRemovers.get(doc) === remove) activeCardRemovers.delete(doc);
    doc.removeEventListener('pointerlockchange', syncHint);
    keyTarget.removeEventListener('keydown', onKeyDown, true);
    card.remove();
    releaseStyle();
  };
  activeCardRemovers.set(doc, remove);

  const dismiss = (): void => {
    remove();
    handlers.onDismiss?.();
  };

  const onKeyDown = (ev: Event): void => {
    if (removed || doc.pointerLockElement != null) return;
    if (!shouldHandlePanelEscape(ev as KeyboardEventLike, doc)) return;
    ev.preventDefault?.();
    ev.stopPropagation?.();
    dismiss();
  };

  // The game listens for keys and clicks on the window: keep the card's own from reaching it.
  const quiet = (ev: Event): void => ev.stopPropagation();
  for (const type of ['pointerdown', 'mousedown', 'click', 'keydown', 'keyup']) {
    card.addEventListener(type, quiet);
  }
  accept.addEventListener('click', () => {
    remove();
    handlers.onAccept();
  });
  keep.addEventListener('click', () => {
    remove();
    handlers.onKeep();
  });
  dismissBtn.addEventListener('click', dismiss);
  doc.addEventListener('pointerlockchange', syncHint);
  keyTarget.addEventListener('keydown', onKeyDown, true);
  (doc.body ?? doc.documentElement).append(card);
  return remove;
}

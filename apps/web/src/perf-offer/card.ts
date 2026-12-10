// The card that offers lighter graphics (task lighter-graphics-offer). Small, at the bottom
// of the screen, never modal: the game keeps running behind it and it takes no focus, so
// movement keys keep working. Plain DOM, no innerHTML.

export const OFFER_CARD_ID = 'aw-lighter-graphics-offer';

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
}

const CARD_CSS = [
  'position:fixed',
  'left:50%',
  'bottom:max(64px, env(safe-area-inset-bottom))',
  'transform:translateX(-50%)',
  'z-index:2147483000',
  'box-sizing:border-box',
  'width:min(440px, calc(100vw - 24px))',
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

/** Shows the card. Returns its remover; a second card replaces the first. */
export function showOfferCard(doc: Document, handlers: OfferCardHandlers): () => void {
  doc.getElementById(OFFER_CARD_ID)?.remove();
  const card = doc.createElement('section');
  card.id = OFFER_CARD_ID;
  card.setAttribute('role', 'region');
  card.setAttribute('aria-label', 'Graphics performance');
  card.setAttribute('aria-live', 'polite');
  card.style.cssText = CARD_CSS;

  const title = doc.createElement('h2');
  title.textContent = OFFER_TEXT.title;
  title.style.cssText = 'margin:0 0 4px;font-size:15px;font-weight:700';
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
  card.append(title, body, hint, row);

  // While the pointer is locked to the game the buttons cannot be clicked: say how to get out.
  const syncHint = (): void => {
    hint.hidden = doc.pointerLockElement == null;
  };
  syncHint();

  let removed = false;
  const remove = (): void => {
    if (removed) return;
    removed = true;
    doc.removeEventListener('pointerlockchange', syncHint);
    card.remove();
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
  doc.addEventListener('pointerlockchange', syncHint);
  (doc.body ?? doc.documentElement).append(card);
  return remove;
}

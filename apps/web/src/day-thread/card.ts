// The day thread's one card, low on the left, clear of what it talks about: the note on return, and the offer of a fire. One at a time, never modal, plain text only.

export const DAY_THREAD_STYLE_ID = 'aw-day-thread-style';

const CSS = `
section.aw-day-thread{position:fixed;left:12px;bottom:64px;
  z-index:var(--aw-z-hud-pill, 15);box-sizing:border-box;width:max-content;max-width:min(385px,calc(100dvw - 24px));padding:10px 14px 12px;
  font:14px/1.45 system-ui,sans-serif;color:#f6ead9;background:rgb(20 15 12 / .88);
  border:1px solid rgb(255 190 120 / .3);border-radius:14px;box-shadow:0 8px 22px rgb(0 0 0 / .38);pointer-events:auto}
.aw-day-thread .aw-day-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
.aw-day-thread h2{margin:0;font:600 14px/1.4 system-ui,sans-serif;color:#ffd9a8}
.aw-day-thread ul{list-style:none;margin:6px 0 0;padding:0;display:grid;gap:8px}
.aw-day-thread li{display:flex;align-items:center;justify-content:space-between;gap:14px}
.aw-day-thread p{margin:0}
.aw-day-thread button{flex:none;min-height:32px;padding:4px 12px;font:600 13px/1.3 system-ui,sans-serif;color:#fff1de;cursor:pointer;
  background:rgb(150 84 32 / .55);border:1px solid rgb(255 190 120 / .5);border-radius:999px}
.aw-day-thread button:hover{background:rgb(176 100 40 / .75)}
.aw-day-thread button.aw-day-close{min-width:32px;padding:0;background:transparent;border-color:transparent}
.aw-day-thread button.aw-day-close:hover{background:rgb(255 190 120 / .16)}
.aw-day-thread button:focus-visible{outline:2px solid #ffd9a8;outline-offset:2px}
.aw-day-thread kbd{font:inherit;opacity:.75}
html.aw-clean .aw-day-thread,body.aw-clean .aw-day-thread,body:has(.aw-ui.aw-clean) .aw-day-thread{display:none}
@media (pointer:coarse){section.aw-day-thread{top:12px;bottom:auto;max-width:285px}}
@media (max-width:640px){section.aw-day-thread{top:300px;bottom:auto;max-width:calc(100dvw - 24px)}}
@media (pointer:coarse),(max-width:640px){
  .aw-day-thread button,.aw-day-thread button.aw-day-close{min-height:44px;min-width:44px}
}
@media (prefers-reduced-motion:no-preference){
  section.aw-day-thread{animation:aw-day-in .5s ease-out}
  @keyframes aw-day-in{from{opacity:0}to{opacity:1}}
}
@media (forced-colors:active){
  section.aw-day-thread{background:Canvas;color:CanvasText;border-color:CanvasText}
  .aw-day-thread h2{color:CanvasText}
  .aw-day-thread button,.aw-day-thread button:hover,.aw-day-thread button.aw-day-close,.aw-day-thread button.aw-day-close:hover{background:ButtonFace;color:ButtonText;border-color:ButtonText}
  .aw-day-thread button:focus-visible{outline:2px solid Highlight}
}
`;

export interface CardRow<A> {
  readonly text: string;
  readonly action?: A & { readonly label: string };
}

export interface CardContent<A> {
  readonly title: string;
  readonly rows: readonly CardRow<A>[];
  /** Enter presses the first button while the pointer is locked to the view. */
  readonly enterKey?: boolean;
}

export interface DayCard<A> {
  readonly shown: boolean;
  show(content: CardContent<A>): void;
  hide(): void;
  remove(): void;
}

export function createDayCard<A extends object>(
  doc: Document,
  onAction: (action: A) => void,
  onClose: () => void,
): DayCard<A> {
  if (!doc.getElementById(DAY_THREAD_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = DAY_THREAD_STYLE_ID;
    style.textContent = CSS;
    doc.head.append(style);
  }
  let root: HTMLElement | null = null;
  let first: HTMLButtonElement | null = null;

  const hide = (): void => {
    root?.remove();
    root = null;
    first = null;
  };
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.code !== 'Enter' || ev.repeat || !first || !doc.pointerLockElement) return;
    ev.preventDefault();
    first.click();
  };
  doc.addEventListener('keydown', onKey);

  return {
    get shown() {
      return root !== null;
    },
    show(content) {
      hide();
      const section = doc.createElement('section');
      section.className = 'aw-day-thread';
      section.setAttribute('role', 'status');
      const head = doc.createElement('div');
      head.className = 'aw-day-head';
      const title = doc.createElement('h2');
      title.textContent = content.title;
      const close = doc.createElement('button');
      close.type = 'button';
      close.className = 'aw-day-close';
      close.setAttribute('aria-label', 'Close');
      close.textContent = '×';
      close.addEventListener('click', () => {
        hide();
        onClose();
      });
      head.append(title, close);
      const list = doc.createElement('ul');
      for (const row of content.rows) {
        const item = doc.createElement('li');
        const text = doc.createElement('p');
        text.textContent = row.text;
        item.append(text);
        const { action } = row;
        if (action) {
          const button = doc.createElement('button');
          button.type = 'button';
          button.textContent = action.label;
          button.addEventListener('click', () => onAction(action));
          if (content.enterKey && !first) {
            first = button;
            if (doc.pointerLockElement) {
              const key = doc.createElement('kbd');
              key.textContent = ' (Enter)';
              button.append(key);
            }
          }
          item.append(button);
        }
        list.append(item);
      }
      section.append(head, list);
      doc.body.append(section);
      root = section;
    },
    hide,
    remove() {
      hide();
      doc.removeEventListener('keydown', onKey);
      doc.getElementById(DAY_THREAD_STYLE_ID)?.remove();
    },
  };
}

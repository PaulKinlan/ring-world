// The telescope's controls: a button to raise it and, while it is up, the readout with zoom,
// pin and travel. Plain DOM, text only. (`?flags=arch-telescope`, task web-arch-telescope.)
export const ARCH_TELESCOPE_STYLE_ID = 'aw-arch-telescope-style';

const CSS = `
.aw-arch-telescope{pointer-events:auto;box-sizing:border-box;max-width:min(92vw,330px);padding:6px 10px;
  font:13px/1.4 system-ui,sans-serif;color:#e8f0f6;background:rgb(12 18 24 / .86);
  border:1px solid rgb(150 190 220 / .35);border-radius:10px}
.aw-arch-telescope.aw-arch-telescope-floating{position:fixed;left:50%;transform:translateX(-50%);
  bottom:calc(env(safe-area-inset-bottom, 0px) + 12px);z-index:var(--aw-z-hud-pill, 15)}
.aw-arch-telescope button{min-height:32px;min-width:32px;padding:4px 10px;font:inherit;color:inherit;cursor:pointer;
  background:rgb(40 70 96 / .6);border:1px solid rgb(150 190 220 / .5);border-radius:7px}
.aw-arch-telescope button:hover{background:rgb(52 90 122 / .75)}
.aw-arch-telescope button:disabled{opacity:.5;cursor:default}
.aw-arch-telescope button:focus-visible{outline:2px solid #cfe6f7;outline-offset:2px}
.aw-arch-telescope ul{list-style:none;margin:4px 0;padding:0}
.aw-arch-telescope .aw-arch-telescope-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:4px}
.aw-arch-telescope [role=status]{margin:4px 0 0;min-height:1.4em;color:#cfe6f7}
html.aw-clean .aw-arch-telescope,body.aw-clean .aw-arch-telescope,body:has(.aw-ui.aw-clean) .aw-arch-telescope{display:none}
@media (forced-colors: active){
  .aw-arch-telescope button:focus-visible{outline:2px solid Highlight;outline-offset:2px}
}
`;

export interface TelescopeUiHandlers {
  onToggle(): void;
  onZoom(notches: number): void;
  onPin(): void;
  onGo(): void;
}

export interface TelescopeUiState {
  readonly raised: boolean;
  readonly zoom: number;
  /** Readout lines, or null when the telescope points at open sky. */
  readonly lines: readonly string[] | null;
  readonly canPin: boolean;
  readonly canGo: boolean;
  /** Why travel is or is not on offer, in words. */
  readonly travelText: string;
}

export interface TelescopeUi {
  readonly root: HTMLElement;
  update(state: TelescopeUiState): void;
  say(text: string): void;
  remove(): void;
}

export function mountTelescopeUi(doc: Document, handlers: TelescopeUiHandlers): TelescopeUi {
  if (!doc.getElementById(ARCH_TELESCOPE_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = ARCH_TELESCOPE_STYLE_ID;
    style.textContent = CSS;
    doc.head.append(style);
  }
  const button = (label: string, action: string, aria?: string): HTMLButtonElement => {
    const b = doc.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset.action = action;
    if (aria) b.setAttribute('aria-label', aria);
    return b;
  };

  const root = doc.createElement('section');
  root.className = 'aw-arch-telescope';
  root.setAttribute('aria-label', 'Telescope');
  const toggle = button('Telescope (.)', 'toggle');
  toggle.setAttribute('aria-pressed', 'false');
  const body = doc.createElement('div');
  body.hidden = true;
  const list = doc.createElement('ul');
  list.setAttribute('aria-live', 'off');
  const zoomRow = doc.createElement('div');
  zoomRow.className = 'aw-arch-telescope-row';
  const zoomOut = button('−', 'zoom-out', 'Zoom out');
  const zoomText = doc.createElement('span');
  const zoomIn = button('+', 'zoom-in', 'Zoom in');
  zoomRow.append(zoomOut, zoomText, zoomIn);
  const actRow = doc.createElement('div');
  actRow.className = 'aw-arch-telescope-row';
  const pin = button('Pin this place', 'pin');
  const go = button('Go there', 'go');
  actRow.append(pin, go);
  const travel = doc.createElement('p');
  travel.className = 'aw-arch-telescope-travel';
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  body.append(list, zoomRow, actRow, travel, status);
  const head = doc.createElement('div');
  head.className = 'aw-arch-telescope-row';
  head.append(toggle);
  root.append(head, body);
  // With the play controls on the right when the game's layout is there; floating otherwise.
  const area = doc.querySelector<HTMLElement>('.aw-area.aw-top-right');
  if (area) {
    area.append(root);
  } else {
    root.classList.add('aw-arch-telescope-floating');
    doc.body.append(root);
  }

  root.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest?.('button[data-action]');
    const action = btn?.getAttribute('data-action');
    if (action === 'toggle') handlers.onToggle();
    else if (action === 'zoom-in') handlers.onZoom(1);
    else if (action === 'zoom-out') handlers.onZoom(-1);
    else if (action === 'pin') handlers.onPin();
    else if (action === 'go') handlers.onGo();
  });

  let lastKey = '';
  return {
    root,
    update(state) {
      const key = JSON.stringify(state);
      if (key === lastKey) return;
      lastKey = key;
      toggle.setAttribute('aria-pressed', state.raised ? 'true' : 'false');
      toggle.textContent = state.raised ? 'Lower telescope (Esc)' : 'Telescope (.)';
      body.hidden = !state.raised;
      root.dataset.raised = state.raised ? 'true' : 'false';
      zoomText.textContent = `${Math.round(state.zoom).toLocaleString('en-GB')}×`;
      const lines = state.lines ?? ['Open sky. Point at the arch.'];
      list.replaceChildren(
        ...lines.map((line) => {
          const li = doc.createElement('li');
          li.textContent = line;
          return li;
        }),
      );
      pin.disabled = !state.canPin;
      go.hidden = !state.canGo;
      travel.textContent = state.lines ? state.travelText : '';
    },
    say(text) {
      status.textContent = text;
    },
    remove() {
      root.remove();
    },
  };
}

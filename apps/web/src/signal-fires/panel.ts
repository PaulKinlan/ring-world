// The signal fires panel: one action (light a fire, or feed the one you stand at), a line
// of status, and the list of your fires. Plain DOM, text only.
import { type FireRow, formatDistance, formatTimeLeft } from './model.ts';

export const SIGNAL_FIRES_STYLE_ID = 'aw-signal-fires-style';

const CSS = `
.aw-signal-fires{pointer-events:auto;box-sizing:border-box;max-width:290px;padding:6px 10px;
  font:13px/1.4 system-ui,sans-serif;color:#f6ecdc;background:rgb(22 17 12 / .86);
  border:1px solid rgb(255 186 120 / .3);border-radius:10px}
.aw-signal-fires.aw-signal-fires-floating{position:fixed;top:12px;right:12px;z-index:var(--aw-z-hud-pill, 15)}
.aw-signal-fires summary{cursor:pointer;min-height:28px;display:flex;align-items:center;font-weight:600}
.aw-signal-fires button{min-height:30px;padding:4px 10px;font:inherit;color:inherit;cursor:pointer;
  background:rgb(120 62 20 / .55);border:1px solid rgb(255 186 120 / .45);border-radius:7px}
.aw-signal-fires button:hover{background:rgb(150 78 24 / .7)}
.aw-signal-fires button:focus-visible,.aw-signal-fires summary:focus-visible{outline:2px solid #ffd9a8;outline-offset:2px}
.aw-signal-fires [role=status]{margin:6px 0 0;min-height:1.4em;color:#ffd9a8}
.aw-signal-fires ul{list-style:none;margin:6px 0 2px;padding:0;display:grid;gap:6px}
.aw-signal-fires li{display:flex;gap:8px;align-items:center;justify-content:space-between}
.aw-signal-fires .aw-signal-fires-empty{margin:6px 0 2px;opacity:.85}
section.aw-signal-fires[hidden],.aw-clean .aw-signal-fires,html.aw-clean .aw-signal-fires,body.aw-clean .aw-signal-fires,body:has(.aw-ui.aw-clean) .aw-signal-fires{display:none}
@media (forced-colors: active){
  .aw-signal-fires button:focus-visible,.aw-signal-fires summary:focus-visible{outline:2px solid Highlight;outline-offset:2px}
}
`;

export interface PanelHandlers {
  onLight(): void;
  onFeed(): void;
  onWay(id: string): void;
}

export interface PanelState {
  /** True when the player stands at a fire: the action feeds it. */
  readonly atFire: boolean;
  readonly rows: readonly FireRow[];
}

export interface SignalFiresPanel {
  readonly root: HTMLElement;
  update(state: PanelState): void;
  setOpen(open: boolean): void;
  say(text: string): void;
  remove(): void;
}

export function mountSignalFiresPanel(doc: Document, handlers: PanelHandlers): SignalFiresPanel {
  if (!doc.getElementById(SIGNAL_FIRES_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = SIGNAL_FIRES_STYLE_ID;
    style.textContent = CSS;
    doc.head.append(style);
  }

  const root = doc.createElement('section');
  root.className = 'aw-signal-fires';
  root.setAttribute('aria-label', 'Signal fires');
  const details = doc.createElement('details');
  const summary = doc.createElement('summary');
  const action = doc.createElement('button');
  action.type = 'button';
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  const empty = doc.createElement('p');
  empty.className = 'aw-signal-fires-empty';
  empty.textContent =
    'No fires burning. Light one and it shows as a warm point on the arch, from anywhere on the ring.';
  const list = doc.createElement('ul');
  details.append(summary, action, status, empty, list);
  root.append(details);

  action.addEventListener('click', () => {
    if (action.dataset.action === 'feed') handlers.onFeed();
    else handlers.onLight();
  });
  list.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest?.('button[data-fire]');
    const id = btn?.getAttribute('data-fire');
    if (id) handlers.onWay(id);
  });

  // With the play controls on the right when the game's layout is there; floating otherwise.
  const area = doc.querySelector<HTMLElement>('.aw-area.aw-top-right');
  if (area) {
    area.append(root);
  } else {
    root.classList.add('aw-signal-fires-floating');
    doc.body.append(root);
  }

  let lastKey = '';
  return {
    root,
    update(state) {
      const n = state.rows.length;
      const key = `${state.atFire}|${state.rows
        .map((r) => `${r.id}:${Math.floor(r.timeLeftS / 60)}:${formatDistance(r.distanceM)}`)
        .join(',')}`;
      if (key === lastKey) return;
      lastKey = key;
      summary.textContent = n === 0 ? 'Fires' : `Fires (${n} burning)`;
      action.dataset.action = state.atFire ? 'feed' : 'light';
      action.textContent = state.atFire ? 'Feed the fire' : 'Light a fire';
      empty.hidden = n > 0;
      list.replaceChildren(
        ...state.rows.map((row, i) => {
          const li = doc.createElement('li');
          const text = doc.createElement('span');
          text.textContent = `Fire ${i + 1} · ${formatDistance(row.distanceM)} · ${formatTimeLeft(row.timeLeftS)}`;
          li.append(text);
          if (!row.canFeed) {
            const way = doc.createElement('button');
            way.type = 'button';
            way.dataset.action = 'way';
            way.dataset.fire = row.id;
            way.textContent = 'Show the way';
            way.setAttribute('aria-label', `Show the way to fire ${i + 1}`);
            li.append(way);
          }
          return li;
        }),
      );
    },
    say(text) {
      status.textContent = text;
    },
    setOpen(open) {
      details.open = Boolean(open);
    },
    remove() {
      root.remove();
    },
  };
}

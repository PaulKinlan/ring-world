// The seed carrying panel: a gather prompt and plant prompts that show only when the action
// would work, the seed pouch, and the list of your groves with how each is doing.
// Plain DOM, text only.
import { formatDistance, type GroveRow, type PouchRow, type SeedPrompts } from './model.ts';

export const SEED_CARRYING_STYLE_ID = 'aw-seed-carrying-style';

const CSS = `
.aw-seed-carrying{pointer-events:auto;box-sizing:border-box;max-width:300px;padding:6px 10px;
  font:13px/1.4 system-ui,sans-serif;color:#eaf5e6;background:rgb(13 22 15 / .88);
  border:1px solid rgb(150 220 150 / .3);border-radius:10px}
.aw-seed-carrying.aw-seed-carrying-floating{position:fixed;top:12px;right:12px;z-index:var(--aw-z-hud-pill, 15)}
.aw-seed-carrying summary{cursor:pointer;min-height:28px;display:flex;align-items:center;font-weight:600}
.aw-seed-carrying h3{margin:8px 0 2px;font:600 12px/1.4 system-ui,sans-serif;letter-spacing:.02em;color:#bfe3b8}
.aw-seed-carrying button,.aw-seed-carrying select{min-height:30px;padding:4px 10px;font:inherit;color:inherit;cursor:pointer;
  background:rgb(40 92 46 / .6);border:1px solid rgb(150 220 150 / .45);border-radius:7px}
.aw-seed-carrying button:hover{background:rgb(52 116 58 / .75)}
.aw-seed-carrying button:focus-visible,.aw-seed-carrying summary:focus-visible,.aw-seed-carrying select:focus-visible{outline:2px solid #cdf5c4;outline-offset:2px}
.aw-seed-carrying [role=status]{margin:6px 0 0;min-height:1.4em;color:#cdf5c4}
.aw-seed-carrying ul{list-style:none;margin:4px 0 2px;padding:0;display:grid;gap:6px}
.aw-seed-carrying li{display:grid;gap:2px}
.aw-seed-carrying .aw-seed-row{display:flex;gap:8px;align-items:center;justify-content:space-between}
.aw-seed-carrying .aw-seed-note{margin:4px 0 2px;opacity:.85}
.aw-seed-carrying .aw-seed-sub{opacity:.85}
.aw-seed-carrying .aw-seed-actions{display:flex;gap:6px;flex-wrap:wrap}
.aw-seed-carrying label{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:6px}
.aw-seed-carrying label[hidden],.aw-seed-carrying button[hidden],.aw-seed-carrying p[hidden],.aw-seed-carrying ul[hidden]{display:none}
section.aw-seed-carrying[hidden]{display:none}
.aw-clean .aw-seed-carrying,html.aw-clean .aw-seed-carrying,body.aw-clean .aw-seed-carrying,body:has(.aw-ui.aw-clean) .aw-seed-carrying{display:none}
@media (forced-colors: active){
  .aw-seed-carrying button:focus-visible,.aw-seed-carrying summary:focus-visible{outline:2px solid Highlight;outline-offset:2px}
}
`;

/** How far ahead the grove list looks, in days. 0 is now. */
export const LOOK_AHEAD_DAYS = [0, 7, 30, 90] as const;
const LOOK_AHEAD_LABELS = ['Now', 'In a week', 'In a month', 'In a season'] as const;

export interface PanelHandlers {
  onGather(): void;
  onPlant(speciesIndex: number): void;
  onWay(id: string): void;
  onRemove(id: string): void;
  onLookAhead(days: number): void;
}

export interface PanelState {
  readonly prompts: SeedPrompts;
  readonly pouch: readonly PouchRow[];
  readonly groves: readonly GroveRow[];
  /** Days the grove list looks ahead (0 is now). */
  readonly lookAheadDays: number;
}

export interface SeedCarryingPanel {
  readonly root: HTMLElement;
  update(state: PanelState): void;
  setOpen(open: boolean): void;
  say(text: string): void;
  remove(): void;
}

export function mountSeedCarryingPanel(doc: Document, handlers: PanelHandlers): SeedCarryingPanel {
  if (!doc.getElementById(SEED_CARRYING_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = SEED_CARRYING_STYLE_ID;
    style.textContent = CSS;
    doc.head.append(style);
  }
  const el = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    cls?: string,
    text?: string,
  ): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const root = el('section', 'aw-seed-carrying');
  root.setAttribute('aria-label', 'Seeds and groves');
  const details = el('details');
  const summary = el('summary');
  const gather = el('button');
  gather.type = 'button';
  gather.dataset.action = 'gather';
  const gatherNote = el('p', 'aw-seed-note');
  gatherNote.dataset.note = 'gather';
  const status = el('p');
  status.setAttribute('role', 'status');
  const pouchHead = el('h3', undefined, 'Seed pouch');
  const pouchEmpty = el(
    'p',
    'aw-seed-note',
    'Empty. Stand by a full-grown tree and a prompt to gather its seeds appears here.',
  );
  const pouchList = el('ul');
  pouchList.dataset.list = 'pouch';
  const plantNote = el('p', 'aw-seed-note');
  plantNote.dataset.note = 'plant';
  const groveHead = el('h3', undefined, 'Your groves');
  const groveEmpty = el(
    'p',
    'aw-seed-note',
    'None yet. Plant a seed where the plant will be at home: saplings in a week, a grove in a month.',
  );
  const groveList = el('ul');
  groveList.dataset.list = 'groves';
  const aheadLabel = el('label');
  const aheadText = el('span', undefined, 'Show groves as they will be');
  const ahead = el('select');
  ahead.dataset.action = 'look-ahead';
  LOOK_AHEAD_DAYS.forEach((days, i) => {
    const opt = el('option', undefined, LOOK_AHEAD_LABELS[i]);
    opt.value = String(days);
    ahead.append(opt);
  });
  aheadLabel.append(aheadText, ahead);
  details.append(
    summary,
    gather,
    gatherNote,
    status,
    pouchHead,
    pouchEmpty,
    pouchList,
    plantNote,
    groveHead,
    groveEmpty,
    groveList,
    aheadLabel,
  );
  root.append(details);

  gather.addEventListener('click', () => handlers.onGather());
  ahead.addEventListener('change', () => handlers.onLookAhead(Number(ahead.value) || 0));
  root.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest?.('button[data-action]');
    if (!(btn instanceof HTMLElement)) return;
    const { action, id, species } = btn.dataset;
    if (action === 'plant' && species !== undefined) handlers.onPlant(Number(species));
    else if (action === 'way' && id) handlers.onWay(id);
    else if (action === 'remove' && id) handlers.onRemove(id);
  });

  // With the play controls on the right when the game's layout is there; floating otherwise.
  const area = doc.querySelector<HTMLElement>('.aw-area.aw-top-right');
  if (area) {
    area.append(root);
  } else {
    root.classList.add('aw-seed-carrying-floating');
    doc.body.append(root);
  }

  let lastKey = '';
  return {
    root,
    update(state) {
      const { prompts, pouch, groves } = state;
      const key = JSON.stringify([
        prompts.gather?.name ?? '',
        prompts.gatherNote,
        prompts.plant.map((p) => p.speciesIndex),
        prompts.plantNote,
        pouch.map((p) => [p.speciesIndex, p.count]),
        groves.map((g) => [g.id, g.state, g.doing, formatDistance(g.distanceM)]),
        state.lookAheadDays,
      ]);
      if (key === lastKey) return;
      lastKey = key;

      let seeds = 0;
      for (const p of pouch) seeds += p.count;
      const parts: string[] = [];
      if (seeds > 0) parts.push(`${seeds} carried`);
      if (groves.length > 0)
        parts.push(groves.length === 1 ? '1 grove' : `${groves.length} groves`);
      summary.textContent = parts.length > 0 ? `Seeds (${parts.join(', ')})` : 'Seeds';

      gather.hidden = prompts.gather === null;
      gather.textContent = prompts.gather ? `Gather seeds from this ${prompts.gather.name}` : '';
      gatherNote.hidden = prompts.gatherNote === '';
      gatherNote.textContent = prompts.gatherNote;

      const canPlant = new Set(prompts.plant.map((p) => p.speciesIndex));
      pouchEmpty.hidden = pouch.length > 0;
      pouchList.replaceChildren(
        ...pouch.map((row) => {
          const li = el('li');
          const line = el('div', 'aw-seed-row');
          line.append(el('span', undefined, `${row.name} × ${row.count}`));
          if (canPlant.has(row.speciesIndex)) {
            const btn = el('button', undefined, 'Plant here');
            btn.type = 'button';
            btn.dataset.action = 'plant';
            btn.dataset.species = String(row.speciesIndex);
            btn.setAttribute('aria-label', `Plant a ${row.name} seed here`);
            line.append(btn);
          }
          li.append(line);
          return li;
        }),
      );
      plantNote.hidden = prompts.plantNote === '';
      plantNote.textContent = prompts.plantNote;

      groveEmpty.hidden = groves.length > 0;
      aheadLabel.hidden = groves.length === 0;
      ahead.value = String(state.lookAheadDays);
      groveList.replaceChildren(
        ...groves.map((row) => {
          const li = el('li');
          li.dataset.grove = row.id;
          li.append(
            el('span', undefined, `${row.name} · ${formatDistance(row.distanceM)}`),
            el('span', 'aw-seed-sub', `${row.state}. ${row.doing}.`),
          );
          const actions = el('div', 'aw-seed-actions');
          const way = el('button', undefined, 'Show the way');
          way.type = 'button';
          way.dataset.action = 'way';
          way.dataset.id = row.id;
          way.setAttribute('aria-label', `Show the way to the ${row.name} grove`);
          const remove = el('button', undefined, 'Remove');
          remove.type = 'button';
          remove.dataset.action = 'remove';
          remove.dataset.id = row.id;
          remove.setAttribute('aria-label', `Remove the ${row.name} grove`);
          actions.append(way, remove);
          li.append(actions);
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

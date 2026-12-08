// Ring picker: switch class preset, start a new world with a random name, and the ring's facts.
import { formatAddress, randomRingName } from '@arcward/address';
import type { WorldAddress } from '@arcward/core';
import { collapsibleHeader, h, setText, uid } from '../../dom.ts';
import { formatDuration, formatGravity, formatLength } from '../../format.ts';
import type { Panel, UiApi } from '../../types.ts';
import {
  activeTourTimeId,
  adjacentTourPreset,
  detectTourView,
  formatTourPath,
  isTourInSearch,
  isTourStored,
  setTourStored,
  TOUR_TIMES,
  TOUR_VIEWS,
  tourStepLabel,
} from './tour.ts';

function go(api: UiApi, a: WorldAddress): void {
  const path = formatAddress(a);
  if (api.navigate) api.navigate(path);
  else location.assign(path);
}

function goTour(api: UiApi, a: WorldAddress): void {
  setTourStored(true);
  const path = formatTourPath(a);
  if (api.navigate) api.navigate(path);
  else location.assign(path);
}

const panel: Panel = {
  id: 'ring-picker',
  area: 'top-left',
  order: 0,
  mount({ api, state, el, set }) {
    const title = h('div', { class: 'aw-title' });
    const selectId = uid('class');
    const select = h('select', { id: selectId, class: 'aw-grow' });
    const newWorld = h('button', { type: 'button' }, 'New world');

    const locSearch = el.ownerDocument.defaultView?.location?.search ?? '';
    if (isTourInSearch(locSearch)) setTourStored(true);
    let tourOpen = isTourInSearch(locSearch) || isTourStored();
    const tourBtn = h(
      'button',
      {
        type: 'button',
        'aria-pressed': tourOpen ? 'true' : 'false',
        title: 'Guided 5-preset tour (?tour=1)',
      },
      'Tour',
    );

    const tourStepEl = h('span', {
      class: 'aw-grow',
      'data-tour-step': '1',
      style: 'font-weight:600;text-align:center',
    });
    const prevBtn = h('button', { type: 'button', 'aria-label': 'Previous preset' }, '< Prev');
    const nextBtn = h('button', { type: 'button', 'aria-label': 'Next preset' }, 'Next >');
    const exitBtn = h('button', { type: 'button', 'aria-label': 'Exit guided tour' }, 'Exit');

    const viewButtons = new Map<string, HTMLButtonElement>();
    const viewRow = h('div', { class: 'aw-row', style: 'flex-wrap:wrap;gap:0.4em' });
    for (const v of TOUR_VIEWS) {
      const btn = h(
        'button',
        { type: 'button', 'data-tour-view': v.id, 'aria-pressed': 'false' },
        v.label,
      );
      btn.addEventListener('click', () => {
        goTour(api, {
          ring: state.ring.name,
          overrides: { ringClass: state.ring.ringClass },
          look: [...v.look],
          t: state.dayFraction,
          flags: state.address.flags,
        });
      });
      viewButtons.set(v.id, btn);
      viewRow.append(btn);
    }

    const timeButtons = new Map<string, HTMLButtonElement>();
    const timeRow = h('div', { class: 'aw-row', style: 'flex-wrap:wrap;gap:0.4em' });
    for (const tb of TOUR_TIMES) {
      const btn = h(
        'button',
        { type: 'button', 'data-tour-time': tb.id, 'aria-pressed': 'false' },
        tb.label,
      );
      btn.addEventListener('click', () => {
        api.setTimeOfDay(tb.fraction);
        set({ dayFraction: tb.fraction });
      });
      timeButtons.set(tb.id, btn);
      timeRow.append(btn);
    }

    const tourBox = h(
      'div',
      {
        'data-tour': 'bar',
        style: 'margin-top:0.65em;padding-top:0.55em;border-top:1px solid var(--aw-line)',
      },
      h(
        'div',
        { class: 'aw-row', style: 'flex-wrap:wrap;gap:0.4em' },
        prevBtn,
        tourStepEl,
        nextBtn,
        exitBtn,
      ),
      viewRow,
      timeRow,
    );
    tourBox.hidden = !tourOpen;

    const facts = {
      radius: h('dd'),
      width: h('dd'),
      day: h('dd'),
      gravity: h('dd'),
    };
    const dl = h(
      'dl',
      { class: 'aw-facts' },
      h('dt', {}, 'Radius'),
      facts.radius,
      h('dt', {}, 'Width'),
      facts.width,
      h('dt', {}, 'Day'),
      facts.day,
      h('dt', {}, 'Gravity'),
      facts.gravity,
    );
    const body = h(
      'div',
      { class: 'aw-body' },
      title,
      h(
        'div',
        { class: 'aw-row', style: 'flex-wrap:wrap' },
        h('label', { for: selectId }, 'Class'),
        select,
        newWorld,
        tourBtn,
      ),
      dl,
      tourBox,
    );
    const header = collapsibleHeader('Ring', body);
    el.append(header.heading, body);

    const syncTourUi = () => {
      tourBtn.setAttribute('aria-pressed', tourOpen ? 'true' : 'false');
      tourBox.hidden = !tourOpen;
      if (!tourOpen) return;
      setText(tourStepEl, tourStepLabel(api.presets, state.ring.ringClass, state.address.look));
      const activeView = detectTourView(state.address.look);
      for (const [id, btn] of viewButtons) {
        btn.setAttribute('aria-pressed', id === activeView ? 'true' : 'false');
      }
      const activeTime = activeTourTimeId(state.dayFraction);
      for (const [id, btn] of timeButtons) {
        btn.setAttribute('aria-pressed', id === activeTime ? 'true' : 'false');
      }
    };

    const stepPreset = (delta: -1 | 1) => {
      const next = adjacentTourPreset(api.presets, state.ring.ringClass, delta);
      if (!next) return;
      goTour(api, {
        ring: state.ring.name,
        overrides: { ringClass: next.id },
        look: state.address.look ?? [0, 40],
        t: state.dayFraction,
        flags: state.address.flags,
      });
    };
    prevBtn.addEventListener('click', () => stepPreset(-1));
    nextBtn.addEventListener('click', () => stepPreset(1));

    const setTourOpen = (next: boolean) => {
      tourOpen = next;
      setTourStored(next);
      syncTourUi();
    };
    tourBtn.addEventListener('click', () => setTourOpen(!tourOpen));
    exitBtn.addEventListener('click', () => setTourOpen(false));

    const fillOptions = () => {
      const opts = api.presets.map((p) => h('option', { value: p.id }, p.name));
      // A ring whose class is not a preset (a typed override) still shows what it is.
      if (!api.presets.some((p) => p.id === state.ring.ringClass)) {
        opts.unshift(h('option', { value: state.ring.ringClass }, state.ring.ringClass));
      }
      select.replaceChildren(...opts);
    };

    fillOptions();
    select.addEventListener('change', () => {
      if (select.value === state.ring.ringClass) return;
      go(api, {
        ring: state.ring.name,
        overrides: { ringClass: select.value },
        flags: state.address.flags,
      });
    });
    newWorld.addEventListener('click', () => {
      go(api, {
        ring: randomRingName(api.random ?? Math.random),
        overrides: {},
        flags: state.address.flags,
      });
    });

    return {
      render(changed) {
        if (changed.size === 0 || changed.has('ring')) {
          const r = state.ring;
          setText(title, r.name);
          setText(header.summary, r.name);
          if (![...select.options].some((o) => o.value === r.ringClass)) fillOptions();
          if (select.value !== r.ringClass) select.value = r.ringClass;
          setText(facts.radius, formatLength(r.radiusM));
          setText(facts.width, formatLength(r.widthM));
          setText(facts.day, formatDuration(r.dayLengthS));
          setText(facts.gravity, formatGravity(r.gravityG));
        }
        if (
          changed.size === 0 ||
          changed.has('ring') ||
          changed.has('address') ||
          changed.has('dayFraction')
        ) {
          syncTourUi();
        }
      },
    };
  },
};

export default panel;

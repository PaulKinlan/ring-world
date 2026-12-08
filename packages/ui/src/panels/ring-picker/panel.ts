// Ring picker: switch class preset, start a new world with a random name, and the ring's facts.
import { formatAddress, randomRingName } from '@arcward/address';
import type { WorldAddress } from '@arcward/core';
import { h, setText, uid } from '../../dom.ts';
import { formatDuration, formatGravity, formatLength } from '../../format.ts';
import type { Panel, UiApi } from '../../types.ts';

function go(api: UiApi, a: WorldAddress): void {
  const path = formatAddress(a);
  if (api.navigate) api.navigate(path);
  else location.assign(path);
}

const panel: Panel = {
  id: 'ring-picker',
  area: 'top-left',
  order: 0,
  mount({ api, state, el }) {
    const title = h('div', { class: 'aw-title' });
    const selectId = uid('class');
    const select = h('select', { id: selectId, class: 'aw-grow' });
    const newWorld = h('button', { type: 'button' }, 'New world');
    const facts = {
      ringClass: h('dd'),
      radius: h('dd'),
      width: h('dd'),
      day: h('dd'),
      gravity: h('dd'),
    };
    const dl = h(
      'dl',
      { class: 'aw-facts' },
      h('dt', {}, 'Class'),
      facts.ringClass,
      h('dt', {}, 'Radius'),
      facts.radius,
      h('dt', {}, 'Width'),
      facts.width,
      h('dt', {}, 'Day'),
      facts.day,
      h('dt', {}, 'Gravity'),
      facts.gravity,
    );
    el.append(
      h('h2', {}, 'Ring'),
      title,
      h('div', { class: 'aw-row' }, h('label', { for: selectId }, 'Class'), select, newWorld),
      dl,
    );

    const nameOf = (id: string) => api.presets.find((p) => p.id === id)?.name ?? id;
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
        if (changed.size > 0 && !changed.has('ring')) return;
        const r = state.ring;
        setText(title, r.name);
        if (![...select.options].some((o) => o.value === r.ringClass)) fillOptions();
        if (select.value !== r.ringClass) select.value = r.ringClass;
        setText(facts.ringClass, nameOf(r.ringClass));
        setText(facts.radius, formatLength(r.radiusM));
        setText(facts.width, formatLength(r.widthM));
        setText(facts.day, formatDuration(r.dayLengthS));
        setText(facts.gravity, formatGravity(r.gravityG));
      },
    };
  },
};

export default panel;

// Ring picker: switch class preset, start a new world with a random name, and the ring's facts.
// Lazy-hydrates Guided Tour (`tour-ui.ts`), Pocket Orrery SVG (`orrery-ui.ts`), and extended CSS
// (`css.ts`) on first activation to keep cold-boot `@arcward/ui` lean (#5374).
import { formatAddress, randomRingName } from '@arcward/address';
import type { WorldAddress } from '@arcward/core';
import { collapsibleHeader, h, setText, uid } from '../../dom.ts';
import { formatDuration, formatGravity, formatLength } from '../../format.ts';
import type { Panel, UiApi } from '../../types.ts';
import type { HydratedOrrery } from './orrery-ui.ts';
import type { HydratedTourUi } from './tour-ui.ts';
import {
  acquireRingPickerStyle,
  RING_PICKER_STYLE_ID,
  releaseRingPickerStyle,
  upgradeRingPickerStyle,
} from './trigger-style.ts';

export { RING_PICKER_STYLE_ID };

/** Maximum number of preset options rendered in the ring class selector. */
export const MAX_RING_PICKER_PRESETS = 64;
const TOUR_STORAGE_KEY_LOCAL = 'arcward.ui.tour';
const MAX_TOUR_SEARCH_LEN = 4096;

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function isComposingKey(e: KeyboardEvent): boolean {
  return Boolean(e.isComposing || e.keyCode === 229);
}

function safeFlags(flags: unknown): string[] {
  return Array.isArray(flags) ? flags.filter((f): f is string => typeof f === 'string') : [];
}

function hasTourInSearch(search: string): boolean {
  if (typeof search !== 'string' || search.length === 0 || search.length > MAX_TOUR_SEARCH_LEN) {
    return false;
  }
  if (!search.includes('tour=')) return false;
  try {
    return new URLSearchParams(search).get('tour') === '1';
  } catch {
    return false;
  }
}

function readTourStored(): boolean {
  try {
    return globalThis.sessionStorage?.getItem(TOUR_STORAGE_KEY_LOCAL) === '1';
  } catch {
    return false;
  }
}

function writeTourStored(active: boolean): void {
  try {
    if (active) globalThis.sessionStorage?.setItem(TOUR_STORAGE_KEY_LOCAL, '1');
    else globalThis.sessionStorage?.removeItem(TOUR_STORAGE_KEY_LOCAL);
  } catch {
    // Ignore blocked storage.
  }
}

function go(api: UiApi, a: WorldAddress, win: Window | null = null): void {
  const path = formatAddress(a);
  try {
    if (api.navigate) api.navigate(path);
    else (win ?? globalThis).location?.assign(path);
  } catch {
    // ignore host navigation failures
  }
}

function releaseControlsForOverlay(api: UiApi, doc: Document): void {
  try {
    if (api.exitPointerLock) {
      api.exitPointerLock();
    } else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
      doc.exitPointerLock();
    }
  } catch {
    // ignore pointer lock exit failures
  }
  try {
    api.releaseGameInput?.();
  } catch {
    // ignore game input release failures
  }
}

const panel: Panel = {
  id: 'ring-picker',
  area: 'top-left',
  order: 0,
  mount({ api, state, el, set }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    let styleAcquired = true;
    let styleUpgraded = false;
    acquireRingPickerStyle(doc);

    const ensureFullStyle = () => {
      if (styleUpgraded || destroyed) return;
      styleUpgraded = true;
      void import('./css.ts').then(
        ({ RING_PICKER_CSS }) => {
          if (!destroyed) upgradeRingPickerStyle(doc, RING_PICKER_CSS);
        },
        () => {
          styleUpgraded = false;
        },
      );
    };

    const title = h('div', { class: 'aw-title' });
    const selectId = uid('class');
    const select = h('select', { id: selectId, class: 'aw-grow' });
    const newWorld = h('button', { type: 'button' }, 'New world');
    const keepViewId = uid('keep-view');
    const keepViewInput = h('input', {
      id: keepViewId,
      type: 'checkbox',
      class: 'aw-keep-view',
      'data-role': 'keep-view',
      title: 'Hot-swap ring class in place keeping elevation, look, and time of day',
    });
    keepViewInput.checked = true;
    const keepViewLabel = h(
      'label',
      {
        for: keepViewId,
        title: 'Hot-swap ring class in place keeping elevation, look, and time of day',
      },
      'Keep view',
    );
    const keepViewRow = h(
      'div',
      { class: 'aw-row aw-keep-view-row', 'data-role': 'keep-view-row' },
      keepViewInput,
      keepViewLabel,
    );
    const syncKeepView = () => {
      keepViewRow.hidden = typeof api.switchPreset !== 'function';
    };
    syncKeepView();

    type HabitatChoiceId = 'open' | 'closed-habitat' | 'banded-habitat';
    interface HabitatChoiceMeta {
      readonly id: HabitatChoiceId;
      readonly label: string;
      readonly ends: 'rim' | 'caps';
      readonly bands: number;
    }
    const HABITAT_CHOICES: readonly HabitatChoiceMeta[] = [
      { id: 'open', label: 'Open Ring', ends: 'rim', bands: 1 },
      { id: 'closed-habitat', label: 'Closed Habitat', ends: 'caps', bands: 1 },
      { id: 'banded-habitat', label: '3-Land / 3-Window', ends: 'caps', bands: 6 },
    ];
    let selectedHabitat: HabitatChoiceId =
      state.address?.overrides?.ends === 'caps'
        ? (state.address?.overrides?.bands ?? 1) >= 2
          ? 'banded-habitat'
          : 'closed-habitat'
        : 'open';
    const habitatButtons = new Map<HabitatChoiceId, HTMLButtonElement>();
    const syncHabitatButtons = () => {
      for (const [id, btn] of habitatButtons) {
        btn.setAttribute('aria-pressed', id === selectedHabitat ? 'true' : 'false');
      }
    };
    let habitatOpen = false;
    const habitatRowId = uid('habitat');
    const habitatBtn = h(
      'button',
      {
        type: 'button',
        'data-role': 'habitat-toggle',
        'aria-expanded': 'false',
        'aria-controls': habitatRowId,
        style:
          'padding:0.12em 0.5em;min-height:24px;flex:0 0 auto;text-transform:none;letter-spacing:normal;font-weight:500',
        title: 'Switch open ring or closed cylinder habitat geometry',
      },
      'Habitat',
    );
    const habitatRow = h(
      'div',
      {
        id: habitatRowId,
        class: 'aw-habitat-row',
        role: 'group',
        'aria-label': 'Habitat geometry',
        'data-role': 'habitat-row',
      },
      h('span', { class: 'aw-habitat-label' }, 'Habitat'),
    );
    habitatRow.hidden = true;
    for (const choice of HABITAT_CHOICES) {
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-habitat-btn',
          'data-habitat': choice.id,
          'aria-pressed': choice.id === selectedHabitat ? 'true' : 'false',
        },
        choice.label,
      );
      btn.addEventListener('click', () => {
        if (destroyed) return;
        selectedHabitat = choice.id;
        syncHabitatButtons();
        let intercepted = false;
        if (typeof doc.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          const ev = new CustomEvent('arcward:select-habitat', {
            cancelable: true,
            detail: { presetId: choice.id, ends: choice.ends, bands: choice.bands },
          });
          doc.dispatchEvent(ev);
          intercepted = ev.defaultPrevented;
        }
        if (!intercepted) {
          const addr = state.address;
          const nextOverrides: WorldAddress['overrides'] =
            choice.ends === 'caps'
              ? { ringClass: state.ring.ringClass, ends: 'caps', bands: choice.bands }
              : { ringClass: state.ring.ringClass };
          const formatted = formatAddress({
            ring: state.ring.name,
            ...(addr?.shared ? { shared: true } : {}),
            ...(addr?.gen !== undefined ? { gen: addr.gen } : {}),
            overrides: nextOverrides,
            flags: safeFlags(addr?.flags),
          });
          const dest = new URL(formatted, 'https://arcward.app');
          if (choice.ends === 'caps') {
            dest.searchParams.set('ends', 'caps');
            dest.searchParams.set('bands', String(choice.bands));
          } else {
            dest.searchParams.delete('ends');
            dest.searchParams.delete('bands');
          }
          const finalPath = `${dest.pathname}${dest.search}${dest.hash}`;
          if (api.navigate) api.navigate(finalPath);
          else (win ?? globalThis).location.assign(finalPath);
        }
      });
      habitatButtons.set(choice.id, btn);
      habitatRow.append(btn);
    }
    const onHabitatChanged = (ev: Event) => {
      if (destroyed) return;
      const detail = (
        ev as CustomEvent<{ presetId?: HabitatChoiceId; ends?: 'rim' | 'caps'; bands?: number }>
      )?.detail;
      if (!detail || typeof detail !== 'object') return;
      if (
        detail.presetId === 'open' ||
        detail.presetId === 'closed-habitat' ||
        detail.presetId === 'banded-habitat'
      ) {
        selectedHabitat = detail.presetId;
      } else if (detail.ends === 'caps') {
        selectedHabitat = (detail.bands ?? 1) >= 2 ? 'banded-habitat' : 'closed-habitat';
      } else if (detail.ends === 'rim') {
        selectedHabitat = 'open';
      }
      syncHabitatButtons();
    };
    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('arcward:habitat-changed', onHabitatChanged as EventListener);
    }

    const locSearch = win?.location?.search ?? '';
    if (hasTourInSearch(locSearch)) writeTourStored(true);
    let tourOpen = hasTourInSearch(locSearch) || readTourStored();
    const tourBarId = uid('tour');
    const tourBtn = h(
      'button',
      {
        type: 'button',
        'aria-expanded': tourOpen ? 'true' : 'false',
        'aria-controls': tourBarId,
        title: 'Guided 5-preset tour (?tour=1)',
      },
      'Tour',
    );
    const tourBox = h('div', {
      id: tourBarId,
      role: 'region',
      'aria-label': 'Guided ring tour',
      'data-tour': 'bar',
      style: 'margin-top:0.65em;padding-top:0.55em;border-top:1px solid var(--aw-line)',
    });
    tourBox.hidden = !tourOpen;

    let destroyed = false;
    let orreryOpen = false;
    const orreryPanelId = uid('orrery');
    const orreryBtn = h(
      'button',
      {
        type: 'button',
        'aria-expanded': 'false',
        'aria-controls': orreryPanelId,
        style:
          'padding:0.12em 0.5em;min-height:24px;flex:0 0 auto;text-transform:none;letter-spacing:normal;font-weight:500',
        title: 'Pocket Orrery ring cross-section & sightline diagram',
      },
      'Orrery',
    );
    const orreryBox = h('div', {
      id: orreryPanelId,
      role: 'region',
      'aria-label': 'Pocket Orrery',
      'data-orrery': 'panel',
      style: 'margin-top:0.55em;padding-top:0.5em;border-top:1px solid var(--aw-line)',
    });
    orreryBox.hidden = true;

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
    // The closed-cylinder generators, when the host offers them: a second selector beside the class.
    const cylinderChoices = (): Array<{ id: string; name: string }> => {
      const out: Array<{ id: string; name: string }> = [];
      const list = own(api.habitats, 'choices');
      if (!Array.isArray(list)) return out;
      for (let i = 0; i < list.length && out.length < MAX_RING_PICKER_PRESETS; i++) {
        if (!Object.hasOwn(list, i)) continue;
        const id = own(list[i], 'id');
        const name = own(list[i], 'name');
        if (typeof id === 'string' && id.length > 0 && typeof name === 'string') {
          out.push({ id, name });
        }
      }
      return out;
    };
    const cylinders = cylinderChoices();
    const cylinderSelectId = uid('cylinder');
    const cylinderSelect = h('select', { id: cylinderSelectId, class: 'aw-grow' });
    cylinderSelect.replaceChildren(...cylinders.map((c) => h('option', { value: c.id }, c.name)));
    // The row exists only when the host offers cylinders, so a ring picker without them is unchanged.
    const cylinderRow =
      cylinders.length > 0
        ? h(
            'div',
            { class: 'aw-row', style: 'flex-wrap:wrap', 'data-role': 'cylinder-row' },
            h('label', { for: cylinderSelectId }, 'Cylinder'),
            cylinderSelect,
          )
        : null;
    const syncCylinder = () => {
      if (cylinders.length === 0) return;
      try {
        const now = api.habitats?.current();
        if (typeof now === 'string' && cylinders.some((c) => c.id === now)) {
          cylinderSelect.value = now;
        }
      } catch {
        // ignore host cylinder read failures
      }
    };
    cylinderSelect.addEventListener('focus', () => {
      if (destroyed) return;
      try {
        api.releaseGameInput?.();
      } catch {
        // ignore game input release failures
      }
    });
    cylinderSelect.addEventListener('change', () => {
      if (destroyed) return;
      try {
        api.habitats?.select(cylinderSelect.value);
      } catch {
        // ignore host cylinder switch failures
      }
    });
    syncCylinder();
    const viewsRow = h(
      'div',
      { class: 'aw-row', 'data-role': 'ring-views-row' },
      habitatBtn,
      orreryBtn,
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
      ...(cylinderRow ? [cylinderRow] : []),
      keepViewRow,
      viewsRow,
      habitatRow,
      dl,
      orreryBox,
      tourBox,
    );
    const header = collapsibleHeader('Ring', body, false);
    // Avoid re-calling `exitPointerLock()` on collapse click (`mountUi`'s `focusPanel` already calls
    // it once before expanding & focusing controls); still release held game keys cleanly.
    header.button.addEventListener('click', () => {
      if (destroyed || !header.isExpanded()) return;
      ensureFullStyle();
      try {
        api.releaseGameInput?.();
      } catch {
        // ignore game input release failures
      }
    });
    el.append(header.heading, body);

    const syncHabitatOpen = () => {
      habitatBtn.setAttribute('aria-expanded', habitatOpen ? 'true' : 'false');
      habitatRow.hidden = !habitatOpen;
    };
    habitatBtn.addEventListener('click', () => {
      if (destroyed) return;
      habitatOpen = !habitatOpen;
      if (habitatOpen) {
        ensureFullStyle();
        releaseControlsForOverlay(api, doc);
        if (!header.isExpanded()) header.setExpanded(true);
      }
      syncHabitatOpen();
    });
    habitatRow.addEventListener('keydown', (e) => {
      if (destroyed || !habitatOpen || isComposingKey(e) || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      habitatOpen = false;
      syncHabitatOpen();
      if (canFocus(habitatBtn)) habitatBtn.focus();
    });

    let returnTourFocusEl: HTMLElement | null = null;
    const canFocus = (node: HTMLElement | null): node is HTMLElement =>
      Boolean(node?.isConnected && typeof node.focus === 'function' && !el.hidden);

    let tourUi: HydratedTourUi | null = null;
    let tourPromise: Promise<HydratedTourUi | null> | null = null;
    const ensureTourUi = (): Promise<HydratedTourUi | null> => {
      if (tourUi) return Promise.resolve(tourUi);
      if (!tourPromise) {
        tourPromise = import('./tour-ui.ts').then(
          ({ hydrateTourUi }) => {
            if (destroyed) return null;
            styleUpgraded = true;
            tourUi = hydrateTourUi({
              api,
              doc,
              win,
              tourBox,
              getState: () => state,
              set,
              safeFlags,
              isDestroyed: () => destroyed,
              onExit: () => setTourOpen(false),
            });
            return tourUi;
          },
          () => {
            tourPromise = null;
            return null;
          },
        );
      }
      return tourPromise;
    };

    const syncTourUi = () => {
      tourBtn.setAttribute('aria-expanded', tourOpen ? 'true' : 'false');
      tourBox.hidden = !tourOpen;
      if (!tourOpen) return;
      if (tourUi) {
        tourUi.sync(state);
        return;
      }
      void ensureTourUi().then((ui) => {
        if (ui && !destroyed && tourOpen) ui.sync(state);
      });
    };

    const setTourOpen = (next: boolean) => {
      if (destroyed) return;
      const active = doc.activeElement as HTMLElement | null;
      const hadFocusInside = Boolean(active && tourBox.contains(active));
      if (next && !tourOpen) {
        returnTourFocusEl =
          active && typeof active.focus === 'function' && active !== doc.body ? active : tourBtn;
        releaseControlsForOverlay(api, doc);
      }
      tourOpen = next;
      writeTourStored(next);
      syncTourUi();
      if (!next && hadFocusInside) {
        const target = canFocus(returnTourFocusEl) ? returnTourFocusEl : tourBtn;
        returnTourFocusEl = null;
        if (canFocus(target)) target.focus();
      } else if (!next) {
        returnTourFocusEl = null;
      }
    };
    tourBtn.addEventListener('pointerenter', () => {
      if (!destroyed) void ensureTourUi();
    });
    tourBtn.addEventListener('focus', () => {
      if (!destroyed) void ensureTourUi();
    });
    tourBtn.addEventListener('click', () => setTourOpen(!tourOpen));
    tourBox.addEventListener('keydown', (e) => {
      if (destroyed || !tourOpen || isComposingKey(e) || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setTourOpen(false);
    });
    if (tourOpen) syncTourUi();

    let orreryUi: HydratedOrrery | null = null;
    let orreryPromise: Promise<HydratedOrrery | null> | null = null;
    const ensureOrrery = (): Promise<HydratedOrrery | null> => {
      if (orreryUi) return Promise.resolve(orreryUi);
      if (!orreryPromise) {
        orreryPromise = import('./orrery-ui.ts').then(
          ({ hydrateOrrery }) => {
            if (destroyed) return null;
            styleUpgraded = true;
            orreryUi = hydrateOrrery(doc, orreryBox);
            return orreryUi;
          },
          () => {
            orreryPromise = null;
            return null;
          },
        );
      }
      return orreryPromise;
    };

    const syncOrrery = () => {
      orreryBtn.setAttribute('aria-expanded', orreryOpen ? 'true' : 'false');
      orreryBox.hidden = !orreryOpen;
      if (!orreryOpen) return;
      if (orreryUi) {
        orreryUi.sync(state);
        return;
      }
      void ensureOrrery().then((ui) => {
        if (ui && !destroyed && orreryOpen) ui.sync(state);
      });
    };
    orreryBtn.addEventListener('pointerenter', () => {
      if (!destroyed) void ensureOrrery();
    });
    orreryBtn.addEventListener('focus', () => {
      if (!destroyed) void ensureOrrery();
    });
    orreryBtn.addEventListener('click', () => {
      if (destroyed) return;
      orreryOpen = !orreryOpen;
      if (orreryOpen) {
        releaseControlsForOverlay(api, doc);
        if (!header.isExpanded()) header.setExpanded(true);
      }
      syncOrrery();
    });

    const fillOptions = () => {
      const presets: Array<{ id: string; name: string }> = [];
      if (Array.isArray(api.presets)) {
        for (let i = 0; i < api.presets.length && presets.length < MAX_RING_PICKER_PRESETS; i++) {
          if (!Object.hasOwn(api.presets, i)) continue;
          const p = api.presets[i];
          const id = own(p, 'id');
          const name = own(p, 'name');
          if (typeof id === 'string' && id.length > 0 && typeof name === 'string') {
            presets.push({ id, name });
          }
        }
      }
      const opts = presets.map((p) => h('option', { value: p.id }, p.name));
      // A ring whose class is not a preset (a typed override) still shows what it is.
      if (!presets.some((p) => p.id === state.ring.ringClass)) {
        opts.unshift(h('option', { value: state.ring.ringClass }, state.ring.ringClass));
      }
      select.replaceChildren(...opts);
    };

    fillOptions();

    // Avoid redundant `exitPointerLock()` when `mountUi` focuses the select after `KeyM`/`KeyR`.
    select.addEventListener('focus', () => {
      if (destroyed) return;
      try {
        api.releaseGameInput?.();
      } catch {
        // ignore game input release failures
      }
    });
    select.addEventListener('change', () => {
      if (destroyed || select.value === state.ring.ringClass) return;
      if (api.switchPreset && keepViewInput.checked) {
        try {
          api.switchPreset(select.value, { preserveView: true });
        } catch {
          // ignore host preset switch failures
        }
        return;
      }
      const addr = state.address;
      go(
        api,
        {
          ring: state.ring.name,
          ...(addr?.shared ? { shared: true } : {}),
          ...(addr?.gen !== undefined ? { gen: addr.gen } : {}),
          overrides: { ringClass: select.value },
          flags: safeFlags(addr?.flags),
        },
        win,
      );
    });
    newWorld.addEventListener('click', () => {
      if (destroyed) return;
      let nextName = '';
      try {
        nextName = randomRingName(api.random ?? Math.random);
      } catch {
        nextName = randomRingName(Math.random);
      }
      go(
        api,
        {
          ring: nextName,
          overrides: {},
          flags: safeFlags(state.address?.flags),
        },
        win,
      );
    });

    return {
      render(changed) {
        if (destroyed) return;
        const all = !changed || changed.size === 0;
        syncKeepView();
        if (all || changed.has('ring')) {
          const r = state.ring;
          setText(title, r.name);
          setText(header.summary, r.name);
          if (![...select.options].some((o) => o.value === r.ringClass)) fillOptions();
          if (select.value !== r.ringClass) select.value = r.ringClass;
          syncCylinder();
          setText(facts.radius, formatLength(r.radiusM));
          setText(facts.width, formatLength(r.widthM));
          setText(facts.day, formatDuration(r.dayLengthS));
          setText(facts.gravity, formatGravity(r.gravityG));
        }
        if (all || changed.has('address')) {
          const ov = state.address?.overrides;
          if (ov?.ends === 'caps') {
            selectedHabitat = (ov.bands ?? 1) >= 2 ? 'banded-habitat' : 'closed-habitat';
            syncHabitatButtons();
          } else if (ov?.ends === 'rim') {
            selectedHabitat = 'open';
            syncHabitatButtons();
          }
        }
        if (all || changed.has('ring') || changed.has('address') || changed.has('dayFraction')) {
          syncTourUi();
          syncOrrery();
        }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        returnTourFocusEl = null;
        if (typeof doc.removeEventListener === 'function') {
          doc.removeEventListener('arcward:habitat-changed', onHabitatChanged as EventListener);
        }
        if (styleAcquired) {
          styleAcquired = false;
          releaseRingPickerStyle(doc);
        }
      },
    };
  },
};

export default panel;

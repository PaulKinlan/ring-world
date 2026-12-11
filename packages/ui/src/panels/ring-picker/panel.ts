// Ring picker: switch class preset, start a new world with a random name, and the ring's facts.
import { formatAddress, randomRingName } from '@arcward/address';
import type { WorldAddress } from '@arcward/core';
import { collapsibleHeader, h, setText, uid } from '../../dom.ts';
import { formatDuration, formatGravity, formatLength } from '../../format.ts';
import type { Panel, UiApi } from '../../types.ts';
import {
  computeOrreryGeometry,
  ORRERY_CENTER,
  ORRERY_PHASE_R,
  ORRERY_RING_R,
  ORRERY_SIZE,
} from './orrery.ts';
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

/** Maximum number of preset options rendered in the ring class selector. */
export const MAX_RING_PICKER_PRESETS = 64;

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

function go(api: UiApi, a: WorldAddress, win: Window | null = null): void {
  const path = formatAddress(a);
  try {
    if (api.navigate) api.navigate(path);
    else (win ?? globalThis).location?.assign(path);
  } catch {
    // ignore host navigation failures
  }
}

function goTour(api: UiApi, a: WorldAddress, win: Window | null = null): void {
  setTourStored(true);
  const path = formatTourPath(a);
  try {
    if (api.navigate) api.navigate(path);
    else (win ?? globalThis).location?.assign(path);
  } catch {
    // ignore host tour navigation failures
  }
}

export const RING_PICKER_STYLE_ID = 'aw-ring-picker-style';

export const RING_PICKER_CSS = `
.aw-panel.aw-p-ring-picker[hidden],
html.aw-clean .aw-panel.aw-p-ring-picker,
body.aw-clean .aw-panel.aw-p-ring-picker,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-ring-picker,
.aw-ui.aw-clean .aw-panel.aw-p-ring-picker,
.aw-clean .aw-panel.aw-p-ring-picker {
  display: none;
}
.aw-p-ring-picker .aw-keep-view-row {
  gap: 0.35em;
  align-items: center;
}
.aw-p-ring-picker .aw-keep-view-row[hidden] {
  display: none;
}
.aw-p-ring-picker .aw-habitat-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35em;
  margin-top: 0.35em;
}
.aw-p-ring-picker .aw-habitat-row[hidden] {
  display: none;
}
.aw-p-ring-picker .aw-habitat-label {
  font-size: 0.85em;
  opacity: 0.85;
  margin-right: 0.15em;
}
.aw-p-ring-picker button.aw-habitat-btn {
  padding: 0.16em 0.55em;
  min-height: 24px;
  font-size: 0.82em;
}
.aw-p-ring-picker button.aw-habitat-btn[aria-pressed="true"] {
  background: var(--aw-accent);
  color: #0d111a;
  border-color: var(--aw-accent);
  font-weight: 700;
}
.aw-p-ring-picker input.aw-keep-view {
  -webkit-appearance: none;
  appearance: none;
  position: relative;
  flex: 0 0 auto;
  display: inline-grid;
  place-content: center;
  width: max(24px, 1.85em);
  height: max(24px, 1.85em);
  margin: 0;
  padding: 0;
  background: transparent;
  border: 0;
  cursor: pointer;
}
.aw-p-ring-picker input.aw-keep-view::before {
  content: "";
  width: 14px;
  height: 14px;
  border-radius: 4px;
  background: var(--aw-control-bg);
  border: 1px solid var(--aw-control-line);
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.aw-p-ring-picker input.aw-keep-view:hover:not(:disabled)::before {
  background: var(--aw-control-hover);
  border-color: rgb(255 255 255 / 0.42);
}
.aw-p-ring-picker input.aw-keep-view:checked::before {
  background: var(--aw-accent);
  border-color: var(--aw-accent);
}
.aw-p-ring-picker input.aw-keep-view:checked::after {
  content: "";
  position: absolute;
  width: 4.5px;
  height: 8.5px;
  border-right: 2px solid #0d111a;
  border-bottom: 2px solid #0d111a;
  transform: translateY(-1px) rotate(45deg);
}
.aw-p-ring-picker button:focus-visible,
.aw-p-ring-picker select:focus-visible,
.aw-p-ring-picker input.aw-keep-view:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@supports (reading-flow: flex-visual) {
  .aw-p-ring-picker .aw-habitat-row {
    reading-flow: flex-visual;
  }
}
@supports (text-box: trim-both cap alphabetic) {
  .aw-p-ring-picker button.aw-habitat-btn {
    text-box: trim-both cap alphabetic;
  }
}
@supports (color: contrast-color(red)) {
  .aw-p-ring-picker button.aw-habitat-btn[aria-pressed="true"] {
    color: contrast-color(#ffc872);
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-ring-picker,
  .aw-p-ring-picker *,
  .aw-p-ring-picker input.aw-keep-view::before {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-ring-picker {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-p-ring-picker button,
  .aw-p-ring-picker button:hover:not(:disabled),
  .aw-p-ring-picker button.aw-habitat-btn,
  .aw-p-ring-picker button.aw-habitat-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-p-ring-picker select {
    forced-color-adjust: auto;
    border: 1px solid FieldText;
    background: Field;
    color: FieldText;
  }
  .aw-p-ring-picker button[aria-pressed="true"],
  .aw-p-ring-picker button[aria-pressed="true"]:hover:not(:disabled),
  .aw-p-ring-picker button.aw-habitat-btn[aria-pressed="true"],
  .aw-p-ring-picker button.aw-habitat-btn[aria-pressed="true"]:hover:not(:disabled) {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-p-ring-picker button:disabled,
  .aw-p-ring-picker select:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-ring-picker input.aw-keep-view::before,
  .aw-p-ring-picker input.aw-keep-view:hover:not(:disabled)::before {
    background: Canvas;
    border-color: ButtonText;
  }
  .aw-p-ring-picker input.aw-keep-view:checked::before {
    background: Highlight;
    border-color: Highlight;
  }
  .aw-p-ring-picker input.aw-keep-view:checked::after {
    border-color: HighlightText;
  }
  .aw-p-ring-picker button:focus-visible,
  .aw-p-ring-picker select:focus-visible,
  .aw-p-ring-picker input.aw-keep-view:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(RING_PICKER_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = RING_PICKER_STYLE_ID;
  style.textContent = RING_PICKER_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(RING_PICKER_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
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
    acquireStyle(doc);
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
    if (isTourInSearch(locSearch)) setTourStored(true);
    let tourOpen = isTourInSearch(locSearch) || isTourStored();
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

    const tourStepEl = h('span', {
      class: 'aw-grow',
      'data-tour-step': '1',
      style: 'font-weight:600;text-align:center',
    });
    const prevBtn = h('button', { type: 'button', 'aria-label': 'Previous preset' }, '< Prev');
    const nextBtn = h('button', { type: 'button', 'aria-label': 'Next preset' }, 'Next >');
    const exitBtn = h('button', { type: 'button', 'aria-label': 'Exit guided tour' }, 'Exit');

    let destroyed = false;
    const viewButtons = new Map<string, HTMLButtonElement>();
    const viewRow = h('div', { class: 'aw-row', style: 'flex-wrap:wrap;gap:0.4em' });
    for (const v of TOUR_VIEWS) {
      const btn = h(
        'button',
        { type: 'button', 'data-tour-view': v.id, 'aria-pressed': 'false' },
        v.label,
      );
      btn.addEventListener('click', () => {
        if (destroyed) return;
        const addr = state.address;
        goTour(
          api,
          {
            ring: state.ring.name,
            ...(addr?.shared ? { shared: true } : {}),
            ...(addr?.gen !== undefined ? { gen: addr.gen } : {}),
            overrides: { ...(addr?.overrides ?? {}), ringClass: state.ring.ringClass },
            look: [...v.look],
            t: state.dayFraction,
            flags: safeFlags(addr?.flags),
          },
          win,
        );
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
        if (destroyed) return;
        try {
          api.setTimeOfDay(tb.fraction);
        } catch {
          // ignore host time-of-day callback failures
        }
        try {
          set({ dayFraction: tb.fraction });
        } catch {
          // ignore state update callback failures
        }
      });
      timeButtons.set(tb.id, btn);
      timeRow.append(btn);
    }

    const tourBox = h(
      'div',
      {
        id: tourBarId,
        role: 'region',
        'aria-label': 'Guided ring tour',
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
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const svgEl = <K extends keyof SVGElementTagNameMap>(
      tag: K,
      attrs: Record<string, string>,
    ): SVGElementTagNameMap[K] => {
      const node = doc.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      return node;
    };
    const orrerySvg = svgEl('svg', {
      viewBox: `0 0 ${ORRERY_SIZE} ${ORRERY_SIZE}`,
      width: `${ORRERY_SIZE}`,
      height: `${ORRERY_SIZE}`,
      role: 'img',
      'aria-label': 'Ring cross-section orrery',
      style: 'flex:none;display:block',
    });
    const ringCircle = svgEl('circle', {
      cx: `${ORRERY_CENTER}`,
      cy: `${ORRERY_CENTER}`,
      r: `${ORRERY_RING_R}`,
      fill: 'none',
      stroke: 'var(--aw-line)',
      'stroke-width': '2',
    });
    const phaseOrbit = svgEl('circle', {
      cx: `${ORRERY_CENTER}`,
      cy: `${ORRERY_CENTER}`,
      r: `${ORRERY_PHASE_R}`,
      fill: 'none',
      stroke: 'var(--aw-line)',
      'stroke-dasharray': '2 3',
      'stroke-width': '1',
    });
    const starDot = svgEl('circle', {
      cx: `${ORRERY_CENTER}`,
      cy: `${ORRERY_CENTER}`,
      r: '3',
      fill: 'currentColor',
      opacity: '0.7',
    });
    const sightRay = svgEl('line', {
      'data-orrery': 'ray',
      x1: `${ORRERY_CENTER}`,
      y1: `${ORRERY_CENTER + ORRERY_RING_R}`,
      x2: `${ORRERY_CENTER}`,
      y2: `${ORRERY_CENTER + ORRERY_RING_R}`,
      stroke: 'var(--aw-accent)',
      'stroke-width': '1.6',
      'stroke-linecap': 'round',
    });
    const targetDot = svgEl('circle', {
      'data-orrery': 'target',
      cx: `${ORRERY_CENTER}`,
      cy: `${ORRERY_CENTER}`,
      r: '2.8',
      fill: 'var(--aw-accent)',
    });
    const phaseDot = svgEl('circle', {
      'data-orrery': 'phase',
      cx: `${ORRERY_CENTER}`,
      cy: `${ORRERY_CENTER + ORRERY_PHASE_R}`,
      r: '2.8',
      fill: 'currentColor',
    });
    const observerDot = svgEl('circle', {
      'data-orrery': 'observer',
      cx: `${ORRERY_CENTER}`,
      cy: `${ORRERY_CENTER + ORRERY_RING_R}`,
      r: '3.2',
      fill: 'var(--aw-accent)',
      stroke: 'var(--aw-text)',
      'stroke-width': '1',
    });
    orrerySvg.append(ringCircle, phaseOrbit, starDot, sightRay, targetDot, phaseDot, observerDot);
    const orrerySummary = h('div', {
      class: 'aw-grow',
      'data-orrery': 'summary',
      style: 'font-size:0.85em;font-variant-numeric:tabular-nums;line-height:1.35',
    });
    const orreryBox = h(
      'div',
      {
        id: orreryPanelId,
        role: 'region',
        'aria-label': 'Pocket Orrery',
        'data-orrery': 'panel',
        style: 'margin-top:0.55em;padding-top:0.5em;border-top:1px solid var(--aw-line)',
      },
      h(
        'div',
        { class: 'aw-row', style: 'align-items:center;gap:0.6em' },
        orrerySvg,
        orrerySummary,
      ),
    );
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
      habitatRow,
      dl,
      orreryBox,
      tourBox,
    );
    const header = collapsibleHeader('Ring', body);
    header.heading.style.alignItems = 'center';
    header.heading.style.gap = '0.35em';
    header.button.style.width = 'auto';
    header.button.style.flex = '1 1 auto';
    header.button.style.minWidth = '0';
    // Avoid re-calling `exitPointerLock()` on collapse click (`mountUi`'s `focusPanel` already calls
    // it once before expanding & focusing controls); still release held game keys cleanly.
    header.button.addEventListener('click', () => {
      if (destroyed || !header.isExpanded()) return;
      try {
        api.releaseGameInput?.();
      } catch {
        // ignore game input release failures
      }
    });
    header.heading.append(habitatBtn, orreryBtn);
    el.append(header.heading, body);

    const syncHabitatOpen = () => {
      habitatBtn.setAttribute('aria-expanded', habitatOpen ? 'true' : 'false');
      habitatRow.hidden = !habitatOpen;
    };
    habitatBtn.addEventListener('click', () => {
      if (destroyed) return;
      habitatOpen = !habitatOpen;
      if (habitatOpen) {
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

    const syncTourUi = () => {
      tourBtn.setAttribute('aria-expanded', tourOpen ? 'true' : 'false');
      tourBox.hidden = !tourOpen;
      if (!tourOpen) return;
      const look = state.address?.look;
      setText(tourStepEl, tourStepLabel(api.presets, state.ring.ringClass, look));
      const activeView = detectTourView(look);
      for (const [id, btn] of viewButtons) {
        btn.setAttribute('aria-pressed', id === activeView ? 'true' : 'false');
      }
      const activeTime = activeTourTimeId(state.dayFraction);
      for (const [id, btn] of timeButtons) {
        btn.setAttribute('aria-pressed', id === activeTime ? 'true' : 'false');
      }
    };

    const stepPreset = (delta: -1 | 1) => {
      if (destroyed) return;
      const next = adjacentTourPreset(api.presets, state.ring.ringClass, delta);
      if (!next) return;
      const addr = state.address;
      goTour(
        api,
        {
          ring: state.ring.name,
          ...(addr?.shared ? { shared: true } : {}),
          ...(addr?.gen !== undefined ? { gen: addr.gen } : {}),
          overrides: { ringClass: next.id },
          look: addr?.look ?? [0, 40],
          t: state.dayFraction,
          flags: safeFlags(addr?.flags),
        },
        win,
      );
    };
    prevBtn.addEventListener('click', () => stepPreset(-1));
    nextBtn.addEventListener('click', () => stepPreset(1));

    let returnTourFocusEl: HTMLElement | null = null;
    const canFocus = (node: HTMLElement | null): node is HTMLElement =>
      Boolean(node?.isConnected && typeof node.focus === 'function' && !el.hidden);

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
      setTourStored(next);
      syncTourUi();
      if (!next && hadFocusInside) {
        const target = canFocus(returnTourFocusEl) ? returnTourFocusEl : tourBtn;
        returnTourFocusEl = null;
        if (canFocus(target)) target.focus();
      } else if (!next) {
        returnTourFocusEl = null;
      }
    };
    tourBtn.addEventListener('click', () => setTourOpen(!tourOpen));
    exitBtn.addEventListener('click', () => setTourOpen(false));
    tourBox.addEventListener('keydown', (e) => {
      if (destroyed || !tourOpen || isComposingKey(e) || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setTourOpen(false);
    });

    const syncOrrery = () => {
      orreryBtn.setAttribute('aria-expanded', orreryOpen ? 'true' : 'false');
      orreryBox.hidden = !orreryOpen;
      if (!orreryOpen) return;
      const g = computeOrreryGeometry(
        state.ring,
        state.dayFraction,
        state.address?.look,
        formatLength,
      );
      sightRay.setAttribute('x1', g.observerX.toFixed(1));
      sightRay.setAttribute('y1', g.observerY.toFixed(1));
      sightRay.setAttribute('x2', g.rayEndX.toFixed(1));
      sightRay.setAttribute('y2', g.rayEndY.toFixed(1));
      sightRay.setAttribute('stroke-dasharray', g.hitsArch ? 'none' : '3 2');
      targetDot.setAttribute('cx', g.rayEndX.toFixed(1));
      targetDot.setAttribute('cy', g.rayEndY.toFixed(1));
      targetDot.style.display = g.hitsArch ? '' : 'none';
      phaseDot.setAttribute('cx', g.phaseX.toFixed(1));
      phaseDot.setAttribute('cy', g.phaseY.toFixed(1));
      phaseDot.setAttribute('opacity', (0.35 + 0.65 * g.daylight).toFixed(2));
      orrerySvg.setAttribute('aria-label', `Pocket Orrery: ${g.summary}`);
      setText(orrerySummary, g.summary);
    };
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
          releaseStyle(doc);
        }
      },
    };
  },
};

export default panel;

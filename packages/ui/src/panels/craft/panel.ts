// Craft tier selector and rotating-frame telemetry instruments (`?flags=craft`, #331).
// Completely hidden when `api.setCraftTier` is omitted so default pages stay unchanged.
import type { CraftTier } from '@arcward/core';
import { collapsibleHeader, h, setAttr, setText } from '../../dom.ts';
import { wireRadioGroup } from '../../radiogroup.ts';
import type { Panel, UiState } from '../../types.ts';
import type { CHORD_DRIVE_EVENT, ChordDriveHudDetail } from '../chord-arc/types.ts';
import {
  CRAFT_TIER_OPTIONS,
  craftTierHint,
  craftTierLabel,
  defaultCraftTelemetry,
  formatCraftAltitude,
  formatCraftAtmosphere,
  formatCraftEnergy,
  formatCraftGravity,
  formatCraftRoll,
  formatCraftSpeed,
} from './format.ts';

export const CRAFT_CSS = `
.aw-panel.aw-p-craft[hidden],
html.aw-clean .aw-panel.aw-p-craft,
body.aw-clean .aw-panel.aw-p-craft,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-craft,
.aw-ui.aw-clean .aw-panel.aw-p-craft,
.aw-clean .aw-panel.aw-p-craft {
  display: none;
}
.aw-p-craft .aw-craft-tiers {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35em;
}
.aw-p-craft .aw-craft-grid {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.25em 0.75em;
  margin-top: 0.52em;
  font-size: 0.94em;
}
.aw-p-craft .aw-craft-k { color: var(--aw-dim); white-space: nowrap; }
.aw-p-craft .aw-craft-v {
  color: var(--aw-text);
  font-weight: 550;
  text-align: end;
  font-variant-numeric: tabular-nums;
}
.aw-p-craft .aw-craft-meter-wrap {
  display: flex;
  align-items: center;
  gap: 0.55em;
  margin-top: 0.52em;
}
.aw-p-craft .aw-craft-track {
  flex: 1 1 auto;
  height: 0.52em;
  border-radius: 999px;
  overflow: hidden;
  background: rgb(255 255 255 / 0.16);
  border: 1px solid var(--aw-control-line);
}
.aw-p-craft .aw-craft-fill {
  height: 100%;
  width: 100%;
  background: var(--aw-accent);
  transform-origin: left center;
  transition: transform 0.12s linear;
}
.aw-p-craft .aw-craft-fill[data-boost="true"] { background: var(--aw-good); }
.aw-p-craft .aw-craft-fill[data-low="true"] { background: var(--aw-bad); }
.aw-p-craft .aw-craft-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6em;
  margin-top: 0.48em;
  flex-wrap: wrap;
}
.aw-p-craft .aw-craft-hint {
  margin-top: 0.44em;
  font-size: 0.88em;
  color: var(--aw-dim);
}
.aw-p-craft .aw-craft-warn {
  margin-top: 0.35em;
  font-size: 0.88em;
  color: var(--aw-warn);
}
.aw-p-craft .aw-craft-warn[hidden],
.aw-p-craft .aw-craft-instruments[hidden],
.aw-p-craft .aw-craft-body[hidden] { display: none; }
.aw-p-craft button:focus-visible {
  outline: 2px solid var(--aw-accent, #93e5ff);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-craft .aw-craft-fill { transition: none; }
}
@media (forced-colors: active) {
  .aw-p-craft .aw-craft-track {
    border-color: CanvasText;
    background: Canvas;
    forced-color-adjust: none;
  }
  .aw-p-craft .aw-craft-fill,
  .aw-p-craft .aw-craft-fill[data-boost="true"],
  .aw-p-craft .aw-craft-fill[data-low="true"] {
    background: Highlight;
    forced-color-adjust: none;
  }
  .aw-p-craft button,
  .aw-p-craft button:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-p-craft button[aria-pressed="true"],
  .aw-p-craft button[aria-pressed="true"]:hover:not(:disabled),
  .aw-p-craft button[aria-checked="true"],
  .aw-p-craft button[aria-checked="true"]:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-p-craft button:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-craft button:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
const CSS = CRAFT_CSS;

const WATCHED_KEYS: readonly (keyof UiState)[] = ['craft', 'mode'];

function isRelevant(changed: ReadonlySet<keyof UiState>): boolean {
  if (changed.size === 0) return true;
  for (const key of WATCHED_KEYS) {
    if (changed.has(key)) return true;
  }
  return false;
}

const panel: Panel = {
  id: 'craft',
  area: 'bottom-right',
  order: 0,
  mount({ api, state, el, set, toast }) {
    const enabled = Boolean(api.setCraftTier);
    if (!enabled) {
      el.hidden = true;
      return {};
    }

    let destroyed = false;
    const styleEl = h('style', {}, CSS);
    const tierButtons = new Map<CraftTier, HTMLButtonElement>();
    const tierBtnList: HTMLButtonElement[] = [];
    const tierRow = h(
      'div',
      { class: 'aw-craft-tiers', 'aria-label': 'Craft tier' },
      ...CRAFT_TIER_OPTIONS.map((opt) => {
        const btn = h(
          'button',
          {
            type: 'button',
            'data-craft-tier': opt.id,
            'data-aw-kind': 'choice',
            title: `${opt.label} (G cycles tiers)`,
          },
          opt.label,
        );
        btn.addEventListener('click', () => {
          if (destroyed) return;
          btn.blur();
          const cur =
            state.craft && typeof state.craft === 'object' && !Array.isArray(state.craft)
              ? state.craft
              : defaultCraftTelemetry('none', false);
          if (cur.tier === opt.id && state.mode !== 'fly') return;
          try {
            api.setCraftTier?.(opt.id);
          } catch {
            return;
          }
          const next = defaultCraftTelemetry(opt.id, Boolean(cur.reducedMotion));
          set({ craft: next });
          toast(`Craft: ${opt.label}`);
        });
        tierButtons.set(opt.id, btn);
        tierBtnList.push(btn);
        return btn;
      }),
    );
    const tierGroup = wireRadioGroup(tierRow, { buttons: tierBtnList, label: 'Craft tier' });

    const flyWarn = h(
      'div',
      { class: 'aw-craft-warn', hidden: true },
      'F · Free flight active. Choose a tier to return to Walk.',
    );
    const speedVal = h('span', { class: 'aw-craft-v' }, '0 m/s');
    const altVal = h('span', { class: 'aw-craft-v' }, '0 m AGL');
    const gravVal = h('span', { class: 'aw-craft-v' }, '1.00 g');
    const airVal = h('span', { class: 'aw-craft-v' }, '1.00 atm');
    const rollVal = h('span', { class: 'aw-craft-v' }, '0° level');
    const grid = h(
      'div',
      { class: 'aw-craft-grid' },
      h('span', { class: 'aw-craft-k' }, 'Speed'),
      speedVal,
      h('span', { class: 'aw-craft-k' }, 'Clearance'),
      altVal,
      h('span', { class: 'aw-craft-k' }, 'Apparent g'),
      gravVal,
      h('span', { class: 'aw-craft-k' }, 'Air'),
      airVal,
      h('span', { class: 'aw-craft-k' }, 'Bank'),
      rollVal,
    );

    const fillEl = h('div', { class: 'aw-craft-fill', 'data-boost': 'false', 'data-low': 'false' });
    const trackEl = h(
      'div',
      {
        class: 'aw-craft-track',
        role: 'progressbar',
        'aria-label': 'Boost capacitor',
        'aria-valuemin': '0',
        'aria-valuemax': '100',
        'aria-valuenow': '100',
      },
      fillEl,
    );
    const energyText = h('span', { class: 'aw-craft-v' }, '100% · Ready');
    const meterWrap = h(
      'div',
      { class: 'aw-craft-meter-wrap' },
      h('span', { class: 'aw-craft-k' }, 'Boost'),
      trackEl,
      energyText,
    );

    const calmBtn = h(
      'button',
      {
        type: 'button',
        'data-action': 'calm-roll',
        'aria-pressed': 'false',
        title: 'Reduce first-person banking roll amplitude',
      },
      'Calm roll',
    );
    calmBtn.addEventListener('click', () => {
      if (destroyed) return;
      calmBtn.blur();
      const cur =
        state.craft && typeof state.craft === 'object' && !Array.isArray(state.craft)
          ? state.craft
          : defaultCraftTelemetry('none', false);
      const nextReduced = !cur.reducedMotion;
      try {
        api.setCraftReducedMotion?.(nextReduced);
      } catch {
        return;
      }
      set({ craft: { ...cur, reducedMotion: nextReduced } });
    });

    const hintEl = h('div', { class: 'aw-craft-hint' }, craftTierHint('none'));
    const footRow = h('div', { class: 'aw-craft-foot' }, calmBtn);
    const instruments = h(
      'div',
      { class: 'aw-craft-instruments', hidden: true },
      grid,
      meterWrap,
      footRow,
    );
    const body = h(
      'div',
      { class: 'aw-body aw-craft-body' },
      tierRow,
      flyWarn,
      instruments,
      hintEl,
    );
    // Tools and Explore share one disclosure and the same G-cycle state.
    let piloting = false;
    const header = collapsibleHeader('Choose vehicle', body, false);
    el.append(styleEl, header.heading, body);
    header.button.addEventListener('click', () => {
      if (!destroyed && header.isExpanded()) header.button.focus();
    });

    // Chord Drive consumes G in flight. Don't let a tap bypass that guard.
    // Keep chord-arc in its lazy chunk (as in lazy.ts).
    const chordEvent: typeof CHORD_DRIVE_EVENT = 'arcward:chord-drive';
    let locked = false;
    const onChord = (event: Event) => {
      const detail = (event as CustomEvent<ChordDriveHudDetail>).detail;
      const phase = detail?.phase;
      const active =
        detail?.active === true && (phase === 'climb' || phase === 'coast' || phase === 'reentry');
      if (active === locked) return;
      locked = active;
      for (const button of tierBtnList) button.disabled = active;
    };
    el.ownerDocument.addEventListener(chordEvent, onChord);

    let lastScaleX = '';
    return {
      render(changed) {
        if (destroyed || !isRelevant(changed)) return;
        const rawCraft =
          state.craft && typeof state.craft === 'object' && !Array.isArray(state.craft)
            ? state.craft
            : null;
        const rawRec = rawCraft as Record<string, unknown> | null;
        const ownTier =
          rawRec && Object.hasOwn(rawRec, 'tier') && typeof rawRec.tier === 'string'
            ? (rawRec.tier as CraftTier)
            : 'none';
        const ownReduced = Boolean(
          rawRec && Object.hasOwn(rawRec, 'reducedMotion') && rawRec.reducedMotion === true,
        );
        const base = defaultCraftTelemetry(ownTier, ownReduced);
        const craft = rawCraft
          ? { ...base, ...rawCraft, tier: base.tier, reducedMotion: ownReduced }
          : base;
        tierGroup.sync(tierButtons.get(craft.tier) ?? null);

        const speedStr = formatCraftSpeed(craft);
        const altStr = formatCraftAltitude(craft);
        const gravStr = formatCraftGravity(craft);
        const airStr = formatCraftAtmosphere(craft.airDensity);
        const rollStr = formatCraftRoll(craft.rollRad, craft.reducedMotion);
        const energy = formatCraftEnergy(craft.energy, craft.boostActive);

        setText(speedVal, speedStr);
        setText(altVal, altStr);
        setText(gravVal, gravStr);
        setText(airVal, airStr);
        setText(rollVal, rollStr);
        setText(energyText, energy.text);
        setAttr(trackEl, 'aria-valuenow', String(energy.pct));
        setAttr(trackEl, 'aria-valuetext', energy.text);
        setAttr(fillEl, 'data-boost', String(craft.boostActive));
        setAttr(fillEl, 'data-low', String(!craft.boostActive && energy.status === 'Low'));
        const scaleX = (energy.pct / 100).toFixed(2);
        if (scaleX !== lastScaleX) {
          lastScaleX = scaleX;
          fillEl.style.transform = `scaleX(${scaleX})`;
        }

        setAttr(calmBtn, 'aria-pressed', String(craft.reducedMotion));
        if (!piloting && craft.tier !== 'none') header.setExpanded(true);
        piloting = craft.tier !== 'none';
        instruments.hidden = !piloting;
        setText(
          hintEl,
          locked ? 'Chord flight · vehicle controls paused' : craftTierHint(craft.tier),
        );
        flyWarn.hidden = locked || state.mode !== 'fly';
        const summary = locked
          ? 'Ship · Chord'
          : state.mode === 'fly'
            ? 'Free flight · F'
            : `${craftTierLabel(craft.tier)} · G`;
        setText(header.summary, summary);
        setAttr(header.button, 'title', `Choose vehicle: ${summary}`);
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        el.ownerDocument.removeEventListener(chordEvent, onChord);
        tierGroup.destroy();
        tierButtons.clear();
        el.replaceChildren?.();
      },
    };
  },
};

export default panel;

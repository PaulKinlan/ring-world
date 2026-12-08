// Walk or fly (sim `setMode`), plus compact fly speed presets and debug transport hops (#327).
import { h, setAttr } from '../../dom.ts';
import type { DebugHopKind, Panel } from '../../types.ts';

const MODES = ['walk', 'fly'] as const;
const LABELS = { walk: 'Walk', fly: 'Fly' } as const;

export const FLY_MODE_TOAST =
  'Fly mode · WASD move · Space/C up-down · Scroll or [ / ] speed · Shift 10x';

interface SpeedPreset {
  readonly log10: number;
  readonly label: string;
}

const FLY_SPEED_PRESETS: readonly SpeedPreset[] = [
  { log10: 1, label: '10 m/s' },
  { log10: 2, label: '100 m/s' },
  { log10: 3, label: '1 km/s' },
  { log10: 4, label: '10 km/s' },
  { log10: 5, label: '100 km/s' },
  { log10: 6, label: '1,000 km/s' },
];

interface HopPreset {
  readonly id: DebugHopKind;
  readonly label: string;
  readonly ariaLabel?: string;
  readonly toast: string;
}

const DEBUG_HOPS: readonly HopPreset[] = [
  { id: 'ground', label: 'Ground', toast: 'Returning to ground' },
  { id: 'up-200m', label: '+200 m', ariaLabel: 'Hop 200 metres up', toast: 'Hopped +200 m up' },
  { id: 'up-5km', label: '+5 km', ariaLabel: 'Hop 5 kilometres up', toast: 'Hopped +5 km up' },
  { id: 'orbit-50km', label: 'Orbit 50 km', toast: 'Hopped to 50 km altitude' },
  {
    id: 'fwd-10km',
    label: '+10 km',
    ariaLabel: 'Hop 10 kilometres spinward',
    toast: 'Hopped +10 km spinward',
  },
  {
    id: 'fwd-500km',
    label: '+500 km',
    ariaLabel: 'Hop 500 kilometres spinward',
    toast: 'Hopped +500 km spinward',
  },
];

const SPEED_KEY_CODES = new Set(['BracketLeft', 'BracketRight', 'Minus', 'Equal']);

const panel: Panel = {
  id: 'mode',
  area: 'bottom-left',
  order: 10,
  mount({ api, state, el, set, toast }) {
    let prevMode = state.mode;
    const buttons = MODES.map((m) => {
      const b = h('button', { type: 'button', 'aria-pressed': 'false' }, LABELS[m]);
      b.addEventListener('click', () => {
        // Release focus so Space ascends instead of re-activating the clicked button (#327).
        b.blur();
        if (state.mode === m) return;
        api.setMode(m);
        prevMode = m;
        set({ mode: m });
        if (m === 'fly') toast(FLY_MODE_TOAST);
      });
      return b;
    });
    el.append(h('div', { class: 'aw-row', role: 'group', 'aria-label': 'Movement' }, ...buttons));

    let flyTools: HTMLElement | null = null;
    let selectedSpeedLog10: number | null = null;
    const speedButtons: { preset: SpeedPreset; btn: HTMLButtonElement }[] = [];

    const syncSpeedButtons = (): void => {
      for (const entry of speedButtons) {
        setAttr(entry.btn, 'aria-pressed', String(selectedSpeedLog10 === entry.preset.log10));
      }
    };

    const setFlySpeed = api.setFlySpeedLog10;
    const debugHop = api.debugHop;
    if (setFlySpeed || debugHop) {
      const rows: HTMLElement[] = [];
      if (setFlySpeed) {
        const chips = FLY_SPEED_PRESETS.map((preset) => {
          const btn = h(
            'button',
            {
              type: 'button',
              'aria-pressed': 'false',
              'data-speed-log10': String(preset.log10),
              title: 'Set fly speed (or scroll / press [ and ]; hold Shift for 10x)',
            },
            preset.label,
          );
          btn.addEventListener('click', () => {
            btn.blur();
            selectedSpeedLog10 = preset.log10;
            syncSpeedButtons();
            setFlySpeed(preset.log10);
            toast(`Fly speed · ${preset.label}`);
          });
          speedButtons.push({ preset, btn });
          return btn;
        });
        rows.push(
          h(
            'div',
            { class: 'aw-fly-group' },
            h('span', { class: 'aw-fly-label' }, 'Speed'),
            h('div', { class: 'aw-fly-chips', role: 'group', 'aria-label': 'Fly speed' }, ...chips),
          ),
        );
      }
      if (debugHop) {
        const chips = DEBUG_HOPS.map((hop) => {
          const attrs: Record<string, string> = {
            type: 'button',
            'data-hop': hop.id,
          };
          if (hop.ariaLabel) {
            attrs['aria-label'] = hop.ariaLabel;
            attrs.title = hop.ariaLabel;
          }
          const btn = h('button', attrs, hop.label);
          btn.addEventListener('click', () => {
            btn.blur();
            debugHop(hop.id);
            toast(hop.toast);
          });
          return btn;
        });
        rows.push(
          h(
            'div',
            { class: 'aw-fly-group' },
            h('span', { class: 'aw-fly-label' }, 'Hop'),
            h(
              'div',
              { class: 'aw-fly-chips', role: 'group', 'aria-label': 'Transport hops' },
              ...chips,
            ),
          ),
        );
      }
      flyTools = h('div', { class: 'aw-fly-tools', 'data-role': 'fly-tools' }, ...rows);
      flyTools.hidden = state.mode !== 'fly';
      el.append(flyTools);
    }

    // Clear the highlighted preset when the player nudges speed manually via wheel or keys.
    const win = el.ownerDocument.defaultView;
    const clearSelectedSpeed = (): void => {
      if (selectedSpeedLog10 === null) return;
      selectedSpeedLog10 = null;
      syncSpeedButtons();
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (SPEED_KEY_CODES.has(e.code)) clearSelectedSpeed();
    };
    if (speedButtons.length > 0 && win) {
      win.addEventListener('wheel', clearSelectedSpeed, { passive: true });
      win.addEventListener('keydown', onKeyDown, { passive: true });
    }

    return {
      render(changed) {
        if (changed.size > 0 && !changed.has('mode')) return;
        const mode = state.mode;
        if (mode === 'fly' && prevMode === 'walk') toast(FLY_MODE_TOAST);
        prevMode = mode;
        MODES.forEach((m, i) => {
          const btn = buttons[i];
          if (btn) setAttr(btn, 'aria-pressed', String(mode === m));
        });
        if (flyTools) flyTools.hidden = mode !== 'fly';
      },
      destroy() {
        if (speedButtons.length > 0 && win) {
          win.removeEventListener('wheel', clearSelectedSpeed);
          win.removeEventListener('keydown', onKeyDown);
        }
      },
    };
  },
};

export default panel;

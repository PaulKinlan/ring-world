// Walk or fly (sim `setMode`), inline altitude/speed/sector chip (#250), fly speed presets
// with /10 and 10x steppers, and debug transport hops (#327).

import { h, setAttr, setText } from '../../dom.ts';
import { formatModifierKey } from '../../key-labels.ts';
import { type RadioGroupHandle, wireRadioGroup } from '../../radiogroup.ts';
import type { DebugHopKind, Panel, UiState } from '../../types.ts';
import {
  clampFlySpeedLog10,
  formatModeReadout,
  formatModeSpeed,
  stepFlySpeedLog10,
} from './format.ts';
import { attachShortcutHints } from './shortcut-hints.ts';

const MODES = ['walk', 'fly'] as const;
const LABELS = { walk: 'Walk', fly: 'Fly' } as const;

export const MODE_STYLE_ID = 'aw-mode-style';

export const MODE_CSS = `
.aw-panel.aw-p-mode {
  max-height: calc(100dvh - 140px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.aw-panel.aw-p-mode[hidden],
html.aw-clean .aw-panel.aw-p-mode,
body.aw-clean .aw-panel.aw-p-mode,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-mode,
.aw-ui.aw-clean .aw-panel.aw-p-mode,
.aw-clean .aw-panel.aw-p-mode {
  display: none;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-mode,
:where(body:has(.aw-toast.aw-show)) .aw-panel.aw-p-mode {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-mode,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-mode {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-mode {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-panel.aw-p-mode {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-mode,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-mode {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-mode {
  max-height: calc(100dvh - 328px);
}
.aw-p-mode .aw-key-peek {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  max-width: min(26em, calc(100dvw - 48px));
  padding-block: .4em;
  font-size: .88em;
  pointer-events: none;
}
.aw-key-peek span { white-space: nowrap }
.aw-key-peek kbd {
  display:inline-block;
  padding: 1px 5px;
  border: 1px solid var(--aw-control-line);
  border-radius: 4px;
  background: var(--aw-control-bg);
  font: inherit;
  font-weight: 650;
}
.aw-p-mode .aw-fly-hint {
  margin: 0.22em 0 0;
  font-size: 0.76em;
  line-height: 1.32;
  color: var(--aw-dim);
}
.aw-p-mode button:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-mode,
  .aw-p-mode * {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-mode {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-p-mode .aw-mode-readout,
  .aw-p-mode .aw-fly-label,
  .aw-p-mode .aw-fly-hint {
    color: CanvasText;
  }
  .aw-p-mode button,
  .aw-p-mode button:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-p-mode button[aria-pressed="true"],
  .aw-p-mode button[aria-pressed="true"]:hover:not(:disabled),
  .aw-p-mode button[aria-checked="true"],
  .aw-p-mode button[aria-checked="true"]:hover:not(:disabled) {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-p-mode button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-mode button:focus-visible {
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
  if (!host || doc.getElementById(MODE_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = MODE_STYLE_ID;
  style.textContent = MODE_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(MODE_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

export const FLY_MODE_TOAST = `Fly · Hold ] faster, [ slower · Shift 10× · Hold ${formatModifierKey('Alt')} for keys`;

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
  {
    id: 'ridge-2km',
    label: 'Ridge 2 km',
    ariaLabel: 'Jump to 2 kilometres altitude',
    toast: 'Hopped to 2 km altitude',
  },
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
const WATCHED_KEYS: readonly (keyof UiState)[] = [
  'mode',
  'address',
  'altitudeM',
  'speedMps',
  'flySpeedLog10',
];

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function isRelevant(changed: ReadonlySet<keyof UiState> | undefined): boolean {
  if (!changed || changed.size === 0) return true;
  for (const key of WATCHED_KEYS) {
    if (changed.has(key)) return true;
  }
  return false;
}

const panel: Panel = {
  id: 'mode',
  area: 'top-right',
  order: 5,
  mount({ api, state, el, set, toast }) {
    const doc = el.ownerDocument;
    let destroyed = false;
    let styleAcquired = true;
    acquireStyle(doc);
    const safeToast = (msg: string): void => {
      try {
        toast(msg);
      } catch {
        // ignore toast callback failures
      }
    };
    const safeSet = (patch: Partial<UiState>): void => {
      try {
        set(patch);
      } catch {
        // ignore state update callback failures
      }
    };
    let prevMode = state.mode;
    const buttons = MODES.map((m) => {
      const b = h(
        'button',
        {
          type: 'button',
          'data-aw-kind': 'choice',
          title:
            m === 'walk'
              ? 'Walk on foot — Shift+Space then Space aloft deploys Ring Glider'
              : 'Free flight (F) · Space up, C down · Hold ] faster or [ slower · Shift boosts 10×',
        },
        LABELS[m],
      );
      b.addEventListener('click', (e) => {
        if (destroyed) return;
        // Release focus on pointer click so Space ascends instead of re-activating the button
        // (#327), while preserving focus for keyboard activation (e.detail === 0, #979).
        if (e.detail > 0) b.blur();
        if (state.mode === m) return;
        try {
          api.setMode(m);
        } catch {
          // ignore host mode callback failures
        }
        prevMode = m;
        safeSet({ mode: m });
        if (m === 'fly') safeToast(FLY_MODE_TOAST);
      });
      return b;
    });
    const modeRadioRow = h('div', { class: 'aw-radio-row' }, ...buttons);
    const modeGroup = wireRadioGroup(modeRadioRow, { buttons, label: 'Movement mode' });
    const readout = h('span', {
      class: 'aw-mode-readout',
      'data-role': 'mode-readout',
      'data-mode': state.mode,
      'aria-live': 'off',
      title: 'Live flight speed, elevation, and sector',
    });
    const hasFlyTools = Boolean(api.setFlySpeedLog10 || api.adjustFlySpeedDecade || api.debugHop);
    let flyToolsOpen = false;
    const flyToolsToggle = hasFlyTools
      ? h(
          'button',
          {
            type: 'button',
            class: 'aw-fly-tools-toggle',
            'data-role': 'fly-tools-toggle',
            'aria-expanded': 'false',
            hidden: state.mode !== 'fly',
            title: 'Expand or collapse flight speed presets & altitude hops',
          },
          'Speed & Hop',
        )
      : null;
    el.append(
      h(
        'div',
        { class: 'aw-row', role: 'group', 'aria-label': 'Movement' },
        modeRadioRow,
        ...(flyToolsToggle ? [flyToolsToggle] : []),
        readout,
      ),
    );

    const flightKeys = new Map<string, HTMLButtonElement>();
    let flyTools: HTMLElement | null = null;
    let selectedSpeedLog10: number | null =
      state.flySpeedLog10 !== undefined && Number.isFinite(state.flySpeedLog10)
        ? clampFlySpeedLog10(state.flySpeedLog10)
        : null;
    const speedButtons: { preset: SpeedPreset; btn: HTMLButtonElement }[] = [];
    let speedGroup: RadioGroupHandle<HTMLButtonElement> | null = null;

    const syncReadout = (): void => {
      const rawSector = own(state?.address, 'sector');
      const sector = typeof rawSector === 'string' && rawSector.length > 0 ? rawSector : undefined;
      const text = formatModeReadout({
        mode: state.mode,
        ...(sector ? { sector } : {}),
        ...(state.altitudeM !== undefined ? { altitudeM: state.altitudeM } : {}),
        ...(state.speedMps !== undefined ? { speedMps: state.speedMps } : {}),
        ...(selectedSpeedLog10 !== null ? { flySpeedLog10: selectedSpeedLog10 } : {}),
      });
      setAttr(readout, 'data-mode', state.mode);
      setText(readout, text);
      readout.hidden = text.length === 0;
    };

    const syncSpeedButtons = (): void => {
      const active =
        speedButtons.find((entry) => selectedSpeedLog10 === entry.preset.log10)?.btn ?? null;
      speedGroup?.sync(active);
    };

    const setFlySpeed = api.setFlySpeedLog10;
    const adjustDecade = api.adjustFlySpeedDecade;
    const debugHop = api.debugHop;
    if (setFlySpeed || adjustDecade || debugHop) {
      const rows: HTMLElement[] = [];
      if (setFlySpeed || adjustDecade) {
        const makeStepButton = (delta: -1 | 1): HTMLButtonElement => {
          const btn = h(
            'button',
            {
              type: 'button',
              'data-speed-step': String(delta),
              'aria-label': delta > 0 ? 'Increase fly speed tenfold' : 'Decrease fly speed tenfold',
              title: delta > 0 ? 'Multiply fly speed by 10' : 'Divide fly speed by 10',
            },
            delta > 0 ? '10×' : '/10',
          );
          const code = delta > 0 ? 'PageUp' : 'PageDown';
          btn.setAttribute('aria-keyshortcuts', code);
          flightKeys.set(code, btn);
          btn.addEventListener('click', (e) => {
            if (destroyed) return;
            if (e.detail > 0) btn.blur();
            const known =
              selectedSpeedLog10 ??
              (state.flySpeedLog10 !== undefined && Number.isFinite(state.flySpeedLog10)
                ? clampFlySpeedLog10(state.flySpeedLog10)
                : null);
            if (setFlySpeed && (known !== null || !adjustDecade)) {
              const next = stepFlySpeedLog10(known, delta);
              selectedSpeedLog10 = next;
              syncSpeedButtons();
              syncReadout();
              try {
                setFlySpeed(next);
              } catch {
                // ignore host speed callback failures
              }
              safeSet({ flySpeedLog10: next });
              safeToast(`Fly speed · ${formatModeSpeed(10 ** next)}`);
            } else if (adjustDecade) {
              try {
                adjustDecade(delta);
              } catch {
                // ignore host decade-step callback failures
              }
              safeToast(delta > 0 ? 'Fly speed ×10' : 'Fly speed ÷10');
            }
          });
          return btn;
        };
        const presetChips = setFlySpeed
          ? FLY_SPEED_PRESETS.map((preset) => {
              const btn = h(
                'button',
                {
                  type: 'button',
                  'data-aw-kind': 'choice',
                  'data-speed-log10': String(preset.log10),
                  title: 'Set fly speed (or scroll / press [ and ]; hold Shift for 10x)',
                },
                preset.label,
              );
              btn.addEventListener('click', (e) => {
                if (destroyed) return;
                if (e.detail > 0) btn.blur();
                selectedSpeedLog10 = preset.log10;
                syncSpeedButtons();
                syncReadout();
                try {
                  setFlySpeed(preset.log10);
                } catch {
                  // ignore host speed preset callback failures
                }
                safeSet({ flySpeedLog10: preset.log10 });
                safeToast(`Fly speed · ${preset.label}`);
              });
              if (preset.log10 === 1) {
                btn.setAttribute('aria-keyshortcuts', 'Home');
                flightKeys.set('Home', btn);
              }
              speedButtons.push({ preset, btn });
              return btn;
            })
          : [];
        const speedChipsGroup =
          presetChips.length > 0 ? h('div', { class: 'aw-fly-chips' }, ...presetChips) : null;
        if (speedChipsGroup) {
          speedGroup = wireRadioGroup(speedChipsGroup, {
            buttons: presetChips,
            label: 'Fly speed presets',
          });
        }
        rows.push(
          h(
            'div',
            { class: 'aw-fly-group' },
            h('span', { class: 'aw-fly-label' }, 'Speed'),
            h(
              'div',
              { class: 'aw-fly-chips', role: 'group', 'aria-label': 'Fly speed' },
              makeStepButton(-1),
              ...(speedChipsGroup ? [speedChipsGroup] : []),
              makeStepButton(1),
            ),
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
          btn.addEventListener('click', (e) => {
            if (destroyed) return;
            if (e.detail > 0) btn.blur();
            try {
              debugHop(hop.id);
            } catch {
              // ignore host debug-hop callback failures
            }
            safeToast(hop.toast);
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
      rows.push(
        h(
          'p',
          { class: 'aw-fly-hint', 'data-role': 'fly-speed-hint' },
          'Hold ] faster or [ slower · Shift boosts 10× · Page Up / Down steps 10× · Home resets to 10 m/s.',
        ),
      );
      flyTools = h('div', { class: 'aw-fly-tools', 'data-role': 'fly-tools' }, ...rows);
      el.append(flyTools);
    }
    const syncFlyToolsVisibility = (): void => {
      const inFly = state.mode === 'fly';
      const open = inFly && flyToolsOpen;
      if (flyToolsToggle) {
        flyToolsToggle.hidden = !inFly;
        setAttr(flyToolsToggle, 'aria-expanded', open ? 'true' : 'false');
      }
      if (flyTools) {
        flyTools.hidden = !open;
      }
    };
    flyToolsToggle?.addEventListener('click', (e) => {
      if (destroyed) return;
      if (e.detail > 0) flyToolsToggle.blur();
      flyToolsOpen = !flyToolsOpen;
      syncFlyToolsVisibility();
    });
    syncFlyToolsVisibility();

    // Clear the highlighted preset when the player nudges speed manually via wheel or keys.
    const win = el.ownerDocument.defaultView;
    const hasSpeedControls = Boolean(setFlySpeed || adjustDecade);
    const isTyping = (target: EventTarget | null): boolean => {
      const t = target as {
        tagName?: string;
        type?: string;
        isContentEditable?: boolean;
        getAttribute?: (name: string) => string | null;
      } | null;
      if (!t || typeof t !== 'object') return false;
      if (t.isContentEditable) return true;
      const tag = typeof t.tagName === 'string' ? t.tagName.toUpperCase() : '';
      if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (tag === 'INPUT') {
        const type = typeof t.type === 'string' ? t.type.toLowerCase() : 'text';
        return type !== 'range' && type !== 'button' && type !== 'checkbox' && type !== 'radio';
      }
      if (typeof t.getAttribute === 'function') {
        const role = t.getAttribute('role');
        if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
      }
      return false;
    };
    const isCleanViewActive = (): boolean => {
      try {
        if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
        if (doc.body?.classList?.contains?.('aw-clean')) return true;
        if (typeof el.closest === 'function' && el.closest('.aw-clean') !== null) return true;
        if (typeof doc.querySelector === 'function') {
          if (doc.querySelector('.aw-ui.aw-clean, .aw-clean') !== null) return true;
        }
      } catch {
        // Ignore stub document selector failures.
      }
      return false;
    };
    const hasOpenModal = (): boolean => {
      if (typeof doc.querySelector !== 'function') return false;
      try {
        return doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') !== null;
      } catch {
        return false;
      }
    };
    const clearSelectedSpeed = (): void => {
      if (destroyed || state.mode !== 'fly') return;
      if (selectedSpeedLog10 === null && state.flySpeedLog10 === undefined) return;
      selectedSpeedLog10 = null;
      if (state.flySpeedLog10 !== undefined) safeSet({ flySpeedLog10: undefined });
      syncSpeedButtons();
      syncReadout();
    };
    const onWheel = (): void => {
      if (destroyed || isCleanViewActive() || hasOpenModal()) return;
      clearSelectedSpeed();
    };
    const detachHints = attachShortcutHints(
      el,
      state,
      api,
      () => destroyed || isTyping(doc.activeElement) || isCleanViewActive() || hasOpenModal(),
    );
    const onKeyDown = (e: KeyboardEvent): void => {
      if (
        destroyed ||
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        isTyping(e.target) ||
        isCleanViewActive() ||
        hasOpenModal()
      ) {
        return;
      }
      if (SPEED_KEY_CODES.has(e.code)) clearSelectedSpeed();
      const button = flightKeys.get(e.code);
      if (!button || state.mode !== 'fly' || e.shiftKey || isTyping(doc.activeElement)) return;
      // Leave native scrolling and list navigation alone outside the game surface.
      const target = e.composedPath()[0];
      if (
        target !== win &&
        target !== doc &&
        target !== doc.body &&
        target !== doc.documentElement &&
        !(target instanceof HTMLCanvasElement)
      )
        return;
      e.preventDefault();
      if (!e.repeat) button.click();
    };
    if (hasSpeedControls && win) {
      try {
        win.addEventListener('wheel', onWheel, { passive: true });
        win.addEventListener('keydown', onKeyDown);
      } catch {
        // Ignore detached or restricted window listener failures.
      }
    }

    return {
      render(changed) {
        if (destroyed || !isRelevant(changed)) return;
        const all = !changed || changed.size === 0;
        const mode = state.mode;
        if (all || changed.has('mode')) {
          if (mode === 'fly' && prevMode === 'walk') safeToast(FLY_MODE_TOAST);
          prevMode = mode;
          const activeIdx = MODES.indexOf(mode);
          modeGroup.sync(activeIdx >= 0 ? (buttons[activeIdx] ?? null) : null);
          syncFlyToolsVisibility();
        }
        if (all || changed.has('flySpeedLog10')) {
          selectedSpeedLog10 =
            state.flySpeedLog10 !== undefined && Number.isFinite(state.flySpeedLog10)
              ? clampFlySpeedLog10(state.flySpeedLog10)
              : selectedSpeedLog10;
          if (!all && changed.has('flySpeedLog10') && state.flySpeedLog10 === undefined) {
            selectedSpeedLog10 = null;
          }
          syncSpeedButtons();
        }
        syncReadout();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        detachHints();
        modeGroup.destroy();
        speedGroup?.destroy();
        if (hasSpeedControls && win) {
          try {
            win.removeEventListener('wheel', onWheel);
            win.removeEventListener('keydown', onKeyDown);
          } catch {
            // Ignore teardown errors on detached windows.
          }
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

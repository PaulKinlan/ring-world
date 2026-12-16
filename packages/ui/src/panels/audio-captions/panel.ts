// WCAG 2.2 AA directional sound caption overlay (`?flags=audio-soundscape`,
// `docs/tasks/audio-soundscape.md`, `docs/design/30-accessibility.md`).
// Stays completely empty (`:empty { display: none }`) unless activated by the flag or cue events.
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import {
  AUDIO_CAPTIONS_CHANGE_EVENT,
  AUDIO_CAPTIONS_STORAGE_KEY,
  AUDIO_MUTE_CHANGE_EVENT,
  AUDIO_SOUNDSCAPE_ACTIVE_ATTR,
  AUDIO_SOUNDSCAPE_CONTROLS_ATTR,
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  AUDIO_SOUNDSCAPE_STATE_EVENT,
  type AudioCaptionCue,
  CAPTION_BUILDING_ENCLOSURE_EVENT,
  CAPTION_CRAFT_ENVELOPE_EVENT,
  CAPTION_GEAR_BEACON_EVENT,
  CAPTION_TRANSIT_RELAY_EVENT,
  CAPTION_TTL_MS,
  type CaptionSlot,
  createCrossFeatureCaptionTracker,
  evaluateCrossFeatureCaption,
  MAX_CAPTIONS,
  pruneCaptions,
  readStoredAudioMuted,
  resetCrossFeatureCaptionTracker,
  upsertCaption,
  writeStoredAudioMuted,
} from './captions.ts';

const CSS = `
.aw-panel.aw-p-audio-captions {
  position: fixed;
  bottom: 18px;
  left: 50%;
  transform: translateX(-50%);
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  backdrop-filter: none;
  box-shadow: none;
  pointer-events: none;
  z-index: 15;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.35em;
  width: min(28em, calc(100dvw - 32px));
  box-sizing: border-box;
}
@media (min-width: 1140px) {
  .aw-ui:not(.aw-phone) .aw-panel.aw-p-audio-captions {
    width: min(28em, calc(100dvw - 818px));
  }
}
@media (min-width: 641px) and (max-width: 1139px) {
  .aw-ui:not(.aw-phone) .aw-panel.aw-p-audio-captions {
    position: static;
    left: auto;
    bottom: auto;
    transform: none;
    align-items: flex-start;
    width: fit-content;
    max-width: 100%;
  }
  .aw-ui:not(.aw-phone) .aw-panel.aw-p-audio-captions .aw-cap-list {
    align-items: flex-start;
  }
  .aw-ui:not(.aw-phone) .aw-panel.aw-p-audio-captions .aw-cap-pill,
  .aw-ui:not(.aw-phone) .aw-panel.aw-p-audio-captions .aw-cap-controls {
    justify-content: flex-start;
    text-align: start;
  }
}
@media (max-width: 640px) {
  .aw-ui:not(.aw-phone) .aw-panel.aw-p-audio-captions {
    position: static;
    left: auto;
    bottom: auto;
    transform: none;
    width: 100%;
    max-width: 100%;
  }
}
.aw-panel.aw-p-audio-captions:empty,
.aw-panel.aw-p-audio-captions[hidden],
html.aw-clean .aw-panel.aw-p-audio-captions,
.aw-ui.aw-clean .aw-panel.aw-p-audio-captions,
body.aw-clean .aw-panel.aw-p-audio-captions,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-audio-captions,
.aw-clean .aw-panel.aw-p-audio-captions { display: none; }
.aw-cap-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-width: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.3em;
}
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  text-align: center;
  max-width: 100%;
  box-sizing: border-box;
  gap: 0.48em;
  padding: 0.34em 0.78em;
  border-radius: var(--aw-radius, 0.8em);
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
  background-color: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.28));
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.36);
  color: var(--aw-text, #f3f6fb);
  font-size: 0.92em;
  font-weight: 600;
  line-height: 1.3;
  transition: opacity 0.16s ease;
}
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-pill[hidden] { display: none; }
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-dir {
  display: inline-flex;
  align-items: center;
  gap: 0.25em;
  color: var(--aw-accent, #ffc872);
  font-weight: 700;
  letter-spacing: 0.04em;
  font-size: 0.86em;
}
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-label {
  color: var(--aw-text, #f3f6fb);
  overflow-wrap: anywhere;
}
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-controls {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 0.4em;
  pointer-events: auto;
}
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-controls[hidden] { display: none; }
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle,
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle[aria-pressed="true"],
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute,
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute[aria-pressed="true"] {
  pointer-events: auto;
  min-width: 24px;
  min-height: 24px;
  padding: 0.22em 0.72em;
  border-radius: 999px;
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.28));
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
  background-color: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
  color: var(--aw-text, #f3f6fb);
  font: inherit;
  font-size: 0.78em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle[aria-pressed="true"],
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute[aria-pressed="true"] {
  border-color: var(--aw-accent, #ffc872);
}
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle:hover,
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute:hover {
  border-color: var(--aw-accent, #ffc872);
  background-color: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
}
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle:focus-visible,
.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute:focus-visible {
  outline: 2px solid var(--aw-accent, #ffc872);
  outline-offset: 2px;
}
.aw-ui.aw-phone .aw-panel.aw-p-audio-captions {
  bottom: max(8px, env(safe-area-inset-bottom, 0px));
  width: fit-content;
  max-width: calc(100dvw / 3 - 16px);
  box-sizing: border-box;
}
.aw-ui.aw-phone .aw-phone-top > .aw-panel.aw-p-audio-captions,
.aw-ui.aw-phone .aw-phone-bottom > .aw-panel.aw-p-audio-captions {
  position: static;
  left: auto;
  bottom: auto;
  transform: none;
  width: 100%;
  max-width: 100%;
}
.aw-ui.aw-phone .aw-panel.aw-p-audio-captions .aw-cap-list {
  max-width: 100%;
}
.aw-ui.aw-phone .aw-panel.aw-p-audio-captions .aw-cap-pill,
.aw-ui.aw-phone .aw-panel.aw-p-audio-captions .aw-cap-toggle,
.aw-ui.aw-phone .aw-panel.aw-p-audio-captions .aw-cap-mute {
  max-width: 100%;
  box-sizing: border-box;
  flex-wrap: wrap;
  justify-content: center;
  text-align: center;
}
.aw-ui.aw-phone .aw-panel.aw-p-audio-captions .aw-cap-label {
  overflow-wrap: anywhere;
}
@media (pointer: coarse) {
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle,
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle[aria-pressed="true"],
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute,
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute[aria-pressed="true"] {
    min-width: 44px;
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-pill,
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle,
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute {
    transition: none;
    transform: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-pill {
    forced-color-adjust: auto;
    background: ButtonFace;
    background-color: ButtonFace;
    color: ButtonText;
    border-color: Highlight;
  }
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle,
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle:hover,
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle[aria-pressed="true"],
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle[aria-pressed="true"]:hover,
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute,
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute:hover,
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute[aria-pressed="true"],
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute[aria-pressed="true"]:hover {
    forced-color-adjust: auto;
    background: ButtonFace;
    background-color: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle:disabled,
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle[aria-pressed="true"],
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle[aria-pressed="true"]:hover,
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute[aria-pressed="true"],
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute[aria-pressed="true"]:hover {
    border-color: Highlight;
  }
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle:focus-visible,
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-mute:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
    border-color: Highlight;
  }
  .aw-ui .aw-panel.aw-p-audio-captions .aw-cap-dir { color: Highlight; }
}
`;

export const AUDIO_CAPTIONS_CSS = CSS;

const CROSS_FEATURE_EVENTS = [
  CAPTION_BUILDING_ENCLOSURE_EVENT,
  CAPTION_GEAR_BEACON_EVENT,
  CAPTION_TRANSIT_RELAY_EVENT,
  CAPTION_CRAFT_ENVELOPE_EVENT,
] as const;

function safeStorage(
  custom?: Pick<Storage, 'getItem' | 'setItem'>,
): Pick<Storage, 'getItem' | 'setItem'> {
  return {
    getItem(k: string): string | null {
      try {
        return (custom ?? globalThis.localStorage)?.getItem(k) ?? null;
      } catch {
        return null;
      }
    },
    setItem(k: string, v: string): void {
      try {
        (custom ?? globalThis.localStorage)?.setItem(k, v);
      } catch {
        // Ignore restricted storage contexts cleanly.
      }
    },
  };
}

interface PillRefs {
  readonly li: HTMLLIElement;
  readonly dir: HTMLSpanElement;
  readonly label: HTMLSpanElement;
}

const panel: Panel = {
  id: 'audio-captions',
  area: 'bottom-left',
  order: 56,
  mount({ api, state, el }) {
    const doc = el.ownerDocument;
    const store = safeStorage(api.storage);
    const styleEl = h('style', {}, CSS);

    const list = h('ul', {
      class: 'aw-cap-list',
      role: 'status',
      'aria-live': 'polite',
      'aria-atomic': 'false',
    });

    const pillRefs: PillRefs[] = [];
    for (let i = 0; i < MAX_CAPTIONS; i++) {
      const dir = h('span', { class: 'aw-cap-dir', 'aria-hidden': 'true' });
      const label = h('span', { class: 'aw-cap-label' });
      const li = h('li', { class: 'aw-cap-pill', hidden: true }, dir, label);
      pillRefs.push({ li, dir, label });
      list.append(li);
    }

    const muteBtn = h('button', {
      type: 'button',
      class: 'aw-cap-mute',
      'aria-pressed': 'false',
      'aria-label': 'Sound: mute or unmute audio',
    });

    const toggle = h('button', {
      type: 'button',
      class: 'aw-cap-toggle',
      'aria-pressed': 'true',
      'aria-label': 'Toggle directional audio captions',
    });

    const controls = h('div', { class: 'aw-cap-controls' }, muteBtn, toggle);

    let mountedDom = false;
    let activatedByEvent = false;
    let activatedByStateEvent = false;
    let showControls = doc.documentElement?.getAttribute(AUDIO_SOUNDSCAPE_CONTROLS_ATTR) !== 'off';
    let destroyed = false;
    let muted = readStoredAudioMuted(store);
    let enabled = store.getItem(AUDIO_CAPTIONS_STORAGE_KEY) !== 'off';
    let slots: CaptionSlot[] = [];
    let expireTimer: ReturnType<typeof setTimeout> | undefined;
    let lastRing = state.address?.ring ?? '';
    const crossTracker = createCrossFeatureCaptionTracker();
    const handledCrossEvents = new WeakSet<Event>();
    const win = doc.defaultView;

    const clearExpire = () => {
      if (expireTimer !== undefined) {
        clearTimeout(expireTimer);
        expireTimer = undefined;
      }
    };

    const syncContainerVisibility = () => {
      const explicitFlag =
        Array.isArray(state.address?.flags) && state.address.flags.includes('audio-soundscape');
      const controlsVisible =
        showControls ||
        explicitFlag ||
        doc.documentElement?.getAttribute(AUDIO_SOUNDSCAPE_CONTROLS_ATTR) === 'on';
      controls.hidden = !controlsVisible;
      if (!mountedDom) return;
      const hasVisibleCue = enabled && slots.length > 0;
      el.hidden = !controlsVisible && !hasVisibleCue;
    };

    const syncMute = () => {
      setAttr(muteBtn, 'aria-pressed', String(muted));
      setText(muteBtn, muted ? 'Sound: Muted' : 'Sound: On');
    };

    const syncToggle = () => {
      setAttr(toggle, 'aria-pressed', String(enabled));
      setText(toggle, enabled ? 'Captions: On' : 'Captions: Off');
    };

    const syncSlots = () => {
      for (let i = 0; i < MAX_CAPTIONS; i++) {
        const ref = pillRefs[i];
        if (!ref) continue;
        const slot = enabled ? slots[i] : undefined;
        if (!slot) {
          ref.li.hidden = true;
          setText(ref.dir, '');
          setText(ref.label, '');
          continue;
        }
        ref.li.hidden = false;
        setText(ref.dir, `${slot.chevron} ${slot.tag} `);
        setText(ref.label, slot.ariaText);
      }
      syncContainerVisibility();
    };

    const schedulePrune = (nowMs: number) => {
      clearExpire();
      if (!enabled || slots.length === 0) return;
      let nextDelay = CAPTION_TTL_MS;
      for (const s of slots) {
        const rem = Math.max(0, s.expiresAtMs - nowMs);
        if (rem < nextDelay) nextDelay = rem;
      }
      expireTimer = setTimeout(() => {
        expireTimer = undefined;
        if (destroyed) return;
        slots = pruneCaptions(slots, performance.now());
        syncSlots();
        schedulePrune(performance.now());
      }, nextDelay + 5);
    };

    const ensureDom = () => {
      if (mountedDom) return;
      mountedDom = true;
      syncMute();
      syncToggle();
      syncSlots();
      el.append(styleEl, list, controls);
      syncContainerVisibility();
    };

    const shouldActivate = () =>
      activatedByEvent ||
      activatedByStateEvent ||
      (Array.isArray(state.address?.flags) && state.address.flags.includes('audio-soundscape')) ||
      doc.documentElement?.getAttribute(AUDIO_SOUNDSCAPE_ACTIVE_ATTR) === 'on';

    muteBtn.addEventListener('click', () => {
      if (destroyed) return;
      muted = !muted;
      writeStoredAudioMuted(muted, store);
      syncMute();
      doc.dispatchEvent(new CustomEvent(AUDIO_MUTE_CHANGE_EVENT, { detail: { muted } }));
      // Return keyboard focus off the button immediately so Space/flight controls keep working.
      muteBtn.blur();
    });

    toggle.addEventListener('click', () => {
      if (destroyed) return;
      enabled = !enabled;
      store.setItem(AUDIO_CAPTIONS_STORAGE_KEY, enabled ? 'on' : 'off');
      if (!enabled) {
        slots = [];
        clearExpire();
      }
      syncToggle();
      syncSlots();
      doc.dispatchEvent(new CustomEvent(AUDIO_CAPTIONS_CHANGE_EVENT, { detail: { enabled } }));
      // Return keyboard focus off the button immediately so Space/flight controls keep working.
      toggle.blur();
    });

    const pushCue = (cue: AudioCaptionCue) => {
      activatedByEvent = true;
      ensureDom();
      const nowMs = performance.now();
      if (!enabled) return;
      slots = upsertCaption(slots, cue, nowMs);
      syncSlots();
      schedulePrune(nowMs);
    };

    const onCue = (e: Event) => {
      if (destroyed) return;
      const detail = (e as CustomEvent<unknown>).detail;
      if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
      pushCue(detail as AudioCaptionCue);
    };

    const onCrossFeature = (e: Event) => {
      if (destroyed || handledCrossEvents.has(e)) return;
      handledCrossEvents.add(e);
      const cue = evaluateCrossFeatureCaption(
        crossTracker,
        e.type,
        (e as CustomEvent<unknown>).detail,
        performance.now(),
      );
      if (cue) pushCue(cue);
    };

    const onSoundscapeState = (e: Event) => {
      if (destroyed) return;
      const detail = (e as CustomEvent<unknown> | undefined)?.detail;
      if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
      const rec = detail as Record<string, unknown>;
      if (!Object.hasOwn(rec, 'active')) return;
      if (typeof rec.showControls === 'boolean') {
        showControls = rec.showControls;
      }
      if (rec.active === true) {
        activatedByStateEvent = true;
        ensureDom();
        syncContainerVisibility();
      } else if (rec.active === false) {
        activatedByStateEvent = false;
        syncContainerVisibility();
      }
    };

    const onCaptionsChange = (e: Event) => {
      if (destroyed) return;
      const detail = (e as CustomEvent<unknown> | undefined)?.detail;
      if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
      const rec = detail as Record<string, unknown>;
      if (!Object.hasOwn(rec, 'enabled') || typeof rec.enabled !== 'boolean') return;
      if (rec.enabled === enabled) return;
      enabled = rec.enabled;
      if (!enabled) {
        slots = [];
        clearExpire();
      }
      syncToggle();
      syncSlots();
    };

    const onMuteChange = (e: Event) => {
      if (destroyed) return;
      const detail = (e as CustomEvent<unknown> | undefined)?.detail;
      if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
      const rec = detail as Record<string, unknown>;
      if (!Object.hasOwn(rec, 'muted') || typeof rec.muted !== 'boolean') return;
      if (rec.muted === muted) return;
      muted = rec.muted;
      syncMute();
    };

    doc.addEventListener(AUDIO_SOUNDSCAPE_CUE_EVENT, onCue);
    doc.addEventListener(AUDIO_SOUNDSCAPE_STATE_EVENT, onSoundscapeState);
    doc.addEventListener(AUDIO_CAPTIONS_CHANGE_EVENT, onCaptionsChange);
    doc.addEventListener(AUDIO_MUTE_CHANGE_EVENT, onMuteChange);
    for (const evName of CROSS_FEATURE_EVENTS) {
      doc.addEventListener(evName, onCrossFeature);
      if (win && (win as unknown) !== (doc as unknown)) {
        win.addEventListener(evName, onCrossFeature);
      }
    }

    return {
      render() {
        if (destroyed) return;
        const curRing = state.address?.ring ?? '';
        if (curRing !== lastRing) {
          lastRing = curRing;
          resetCrossFeatureCaptionTracker(crossTracker);
        }
        if (shouldActivate()) {
          ensureDom();
          syncContainerVisibility();
        }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        clearExpire();
        resetCrossFeatureCaptionTracker(crossTracker);
        doc.removeEventListener(AUDIO_SOUNDSCAPE_CUE_EVENT, onCue);
        doc.removeEventListener(AUDIO_SOUNDSCAPE_STATE_EVENT, onSoundscapeState);
        doc.removeEventListener(AUDIO_CAPTIONS_CHANGE_EVENT, onCaptionsChange);
        doc.removeEventListener(AUDIO_MUTE_CHANGE_EVENT, onMuteChange);
        for (const evName of CROSS_FEATURE_EVENTS) {
          doc.removeEventListener(evName, onCrossFeature);
          if (win && (win as unknown) !== (doc as unknown)) {
            win.removeEventListener(evName, onCrossFeature);
          }
        }
      },
    };
  },
};

export default panel;

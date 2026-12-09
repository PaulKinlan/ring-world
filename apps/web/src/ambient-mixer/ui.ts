// Accessible `#5106`-compliant Ringworld Soundscape & Ambient Mixer UI (`?flags=ambient-mixer`, Refs #1844).
// Uses safe DOM APIs (`0` `innerHTML`), native `<input type="range">`, scoped `[hidden]` selectors,
// `body:has(.aw-ui.aw-clean)`, `:focus-visible`, `prefers-reduced-motion`, and `forced-colors`.
import {
  AMBIENT_CHANNEL_META,
  AMBIENT_MAX_DB,
  AMBIENT_MIN_DB,
  AMBIENT_MIXER_PRESETS,
  type AmbientChannelId,
  type AmbientMixerSnapshot,
  type AmbientPresetId,
  formatDbLabel,
} from './state.ts';

const STYLE_ID = 'aw-ambient-mixer-css';

const AMBIENT_MIXER_CSS = `
.aw-ambient-mixer-hud {
  position: fixed;
  bottom: 16px;
  left: 16px;
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: 7px;
  width: 304px;
  max-width: calc(100dvw - 24px);
  padding: 9px 11px;
  border-radius: 14px;
  border: 1px solid rgb(186 214 238 / 0.24);
  background: rgb(10 14 22 / 0.88);
  backdrop-filter: blur(12px);
  color: #edf3fa;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 11.5px;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 8px 26px rgb(0 0 0 / 0.48);
}
.aw-ambient-mixer-hud[hidden],
.aw-ambient-mixer-body[hidden],
html.aw-clean .aw-ambient-mixer-hud,
body:has(.aw-ui.aw-clean) .aw-ambient-mixer-hud {
  display: none;
}
.aw-ambient-mixer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-ambient-mixer-title {
  font-weight: 600;
  color: #a9e2ff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-ambient-mixer-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-ambient-mixer-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.aw-ambient-mixer-btn {
  pointer-events: auto;
  cursor: pointer;
  min-width: 24px;
  min-height: 24px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgb(255 255 255 / 0.26);
  background: rgb(255 255 255 / 0.08);
  color: #edf3fa;
  font: 500 10.5px/1.2 inherit;
  white-space: nowrap;
}
.aw-ambient-mixer-btn[aria-pressed="true"] {
  border-color: rgb(134 214 255 / 0.78);
  background: rgb(134 214 255 / 0.22);
  color: #f0f9ff;
}
.aw-ambient-mixer-btn:focus-visible,
.aw-ambient-mixer-slider:focus-visible {
  outline: 2px solid #86d6ff;
  outline-offset: 2px;
}
.aw-ambient-mixer-channels {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.aw-ambient-mixer-row {
  display: grid;
  grid-template-columns: 74px 1fr 42px auto auto;
  align-items: center;
  gap: 5px;
}
.aw-ambient-mixer-label {
  color: #d6e4f2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-ambient-mixer-slider {
  width: 100%;
  accent-color: #86d6ff;
  cursor: pointer;
}
.aw-ambient-mixer-db {
  text-align: right;
  color: #cfe0f0;
  white-space: nowrap;
}
.aw-ambient-mixer-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-ambient-mixer-summary {
  color: #bed2e6;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-ambient-mixer-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .aw-ambient-mixer-hud,
  .aw-ambient-mixer-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-ambient-mixer-hud {
    background: Canvas;
    color: CanvasText;
    border-color: ButtonBorder;
    box-shadow: none;
  }
  .aw-ambient-mixer-title,
  .aw-ambient-mixer-label,
  .aw-ambient-mixer-db,
  .aw-ambient-mixer-summary {
    color: CanvasText;
  }
  .aw-ambient-mixer-btn {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonBorder;
  }
  .aw-ambient-mixer-btn[aria-pressed="true"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ambient-mixer-btn:focus-visible,
  .aw-ambient-mixer-slider:focus-visible {
    outline-color: Highlight;
  }
}
@media (max-width: 680px) {
  .aw-ambient-mixer-hud {
    bottom: 10px;
    left: 10px;
    width: calc(100dvw - 20px);
    padding: 7px 9px;
  }
}
`;

export interface AmbientMixerUiHandle {
  readonly hud: HTMLElement;
  readonly toggleButton: HTMLButtonElement;
  readonly resetButton: HTMLButtonElement;
  readonly liveRegion: HTMLElement;
  isOpen(): boolean;
  setOpen(open: boolean): void;
  toggleOpen(): boolean;
  update(snapshot: AmbientMixerSnapshot): void;
  announce(text: string): void;
  destroy(): void;
}

interface ChannelRowNodes {
  readonly id: AmbientChannelId;
  readonly slider: HTMLInputElement;
  readonly dbLabel: HTMLElement;
  readonly muteBtn: HTMLButtonElement;
  readonly soloBtn: HTMLButtonElement | null;
  readonly onInput: () => void;
  readonly onMuteClick: () => void;
  readonly onSoloClick: (() => void) | null;
}

/**
 * Mounts the collapsible `#5106`-compliant 7-channel Ambient Mixer drawer onto `doc.body`.
 */
export function createAmbientMixerUi(
  doc: Document,
  callbacks: {
    readonly onToggleOpen?: (open: boolean) => void;
    readonly onPreset?: (presetId: AmbientPresetId) => void;
    readonly onGainDb?: (id: AmbientChannelId, gainDb: number) => void;
    readonly onMute?: (id: AmbientChannelId) => void;
    readonly onSolo?: (id: AmbientChannelId) => void;
    readonly onReset?: () => void;
  } = {},
): AmbientMixerUiHandle {
  let styleEl = doc.getElementById(STYLE_ID);
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = AMBIENT_MIXER_CSS;
    styleEl.dataset.refCount = '0';
    doc.head.append(styleEl);
  }
  const prevRefs = Number.parseInt(styleEl.dataset.refCount ?? '0', 10);
  styleEl.dataset.refCount = String((Number.isFinite(prevRefs) && prevRefs > 0 ? prevRefs : 0) + 1);

  let destroyed = false;
  let open = true;

  const hud = doc.createElement('section');
  hud.className = 'aw-ambient-mixer-hud';
  hud.setAttribute('role', 'region');
  hud.setAttribute('aria-label', 'Ringworld soundscape and ambient mixer');
  hud.dataset.ambientMixer = 'hud';

  const header = doc.createElement('div');
  header.className = 'aw-ambient-mixer-header';

  const titleEl = doc.createElement('span');
  titleEl.className = 'aw-ambient-mixer-title';
  titleEl.textContent = 'Soundscape Mixer';

  const toggleButton = doc.createElement('button');
  toggleButton.type = 'button';
  toggleButton.className = 'aw-ambient-mixer-btn';
  toggleButton.dataset.action = 'toggle-ambient-mixer';
  toggleButton.setAttribute('aria-pressed', 'true');
  toggleButton.setAttribute('aria-label', 'Toggle soundscape ambient mixer (Shift+A)');
  toggleButton.textContent = 'Mixer (⇧A)';

  header.append(titleEl, toggleButton);

  const body = doc.createElement('div');
  body.className = 'aw-ambient-mixer-body';

  const presetsRow = doc.createElement('div');
  presetsRow.className = 'aw-ambient-mixer-presets';
  const presetButtons = new Map<AmbientPresetId, { btn: HTMLButtonElement; onClick: () => void }>();

  for (const preset of AMBIENT_MIXER_PRESETS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-ambient-mixer-btn';
    btn.dataset.preset = preset.id;
    btn.setAttribute('aria-pressed', 'false');
    btn.textContent = preset.label;
    const onClick = () => {
      callbacks.onPreset?.(preset.id);
      liveRegion.textContent = `Acoustic preset: ${preset.label}.`;
    };
    btn.addEventListener('click', onClick);
    presetsRow.append(btn);
    presetButtons.set(preset.id, { btn, onClick });
  }

  const channelsWrap = doc.createElement('div');
  channelsWrap.className = 'aw-ambient-mixer-channels';
  const channelNodes: ChannelRowNodes[] = [];

  for (const meta of AMBIENT_CHANNEL_META) {
    const row = doc.createElement('div');
    row.className = 'aw-ambient-mixer-row';
    row.dataset.channel = meta.id;

    const sliderId = `aw-ambient-slider-${meta.id}`;
    const labelEl = doc.createElement('label');
    labelEl.className = 'aw-ambient-mixer-label';
    labelEl.setAttribute('for', sliderId);
    labelEl.textContent = meta.label;

    const slider = doc.createElement('input');
    slider.id = sliderId;
    slider.type = 'range';
    slider.className = 'aw-ambient-mixer-slider';
    slider.min = String(AMBIENT_MIN_DB);
    slider.max = String(AMBIENT_MAX_DB);
    slider.step = '1';
    slider.value = '0';
    slider.setAttribute('aria-label', `${meta.label} level in decibels`);

    const dbLabel = doc.createElement('span');
    dbLabel.className = 'aw-ambient-mixer-db';
    dbLabel.textContent = '0 dB';

    const muteBtn = doc.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'aw-ambient-mixer-btn';
    muteBtn.dataset.action = `mute-${meta.id}`;
    muteBtn.setAttribute('aria-pressed', 'false');
    muteBtn.setAttribute('aria-label', `Mute ${meta.label}`);
    muteBtn.textContent = 'M';

    let soloBtn: HTMLButtonElement | null = null;
    let onSoloClick: (() => void) | null = null;
    if (meta.canSolo) {
      soloBtn = doc.createElement('button');
      soloBtn.type = 'button';
      soloBtn.className = 'aw-ambient-mixer-btn';
      soloBtn.dataset.action = `solo-${meta.id}`;
      soloBtn.setAttribute('aria-pressed', 'false');
      soloBtn.setAttribute('aria-label', `Solo ${meta.label}`);
      soloBtn.textContent = 'S';
      onSoloClick = () => {
        callbacks.onSolo?.(meta.id);
      };
      soloBtn.addEventListener('click', onSoloClick);
    }

    const onInput = () => {
      const parsed = Number.parseFloat(slider.value);
      callbacks.onGainDb?.(meta.id, parsed);
    };
    const onMuteClick = () => {
      callbacks.onMute?.(meta.id);
    };
    slider.addEventListener('input', onInput);
    muteBtn.addEventListener('click', onMuteClick);

    if (soloBtn) {
      row.append(labelEl, slider, dbLabel, muteBtn, soloBtn);
    } else {
      row.append(labelEl, slider, dbLabel, muteBtn);
    }
    channelsWrap.append(row);

    channelNodes.push({
      id: meta.id,
      slider,
      dbLabel,
      muteBtn,
      soloBtn,
      onInput,
      onMuteClick,
      onSoloClick,
    });
  }

  const footer = doc.createElement('div');
  footer.className = 'aw-ambient-mixer-footer';

  const summaryEl = doc.createElement('span');
  summaryEl.className = 'aw-ambient-mixer-summary';
  summaryEl.textContent = 'Preset: Ringworld Natural';

  const resetButton = doc.createElement('button');
  resetButton.type = 'button';
  resetButton.className = 'aw-ambient-mixer-btn';
  resetButton.dataset.action = 'reset-ambient-mixer';
  resetButton.textContent = 'Reset';

  footer.append(summaryEl, resetButton);

  const liveRegion = doc.createElement('div');
  liveRegion.className = 'aw-ambient-mixer-sr';
  liveRegion.setAttribute('aria-live', 'polite');

  body.append(presetsRow, channelsWrap, footer);
  hud.append(header, body, liveRegion);

  const syncVisibility = () => {
    const cleanMode =
      doc.documentElement?.classList?.contains('aw-clean') === true ||
      doc.querySelector?.('.aw-ui.aw-clean') !== null;
    hud.hidden = cleanMode;
    body.hidden = !open;
    toggleButton.setAttribute('aria-pressed', String(open));
  };

  const setOpen = (next: boolean) => {
    const target = Boolean(next);
    if (open === target) {
      syncVisibility();
      return;
    }
    open = target;
    syncVisibility();
    liveRegion.textContent = open ? 'Soundscape mixer shown.' : 'Soundscape mixer collapsed.';
    try {
      callbacks.onToggleOpen?.(open);
    } catch {
      // Isolate observer callbacks.
    }
  };

  const onToggleClick = () => {
    setOpen(!open);
  };
  const onResetClick = () => {
    callbacks.onReset?.();
    liveRegion.textContent = 'Reset to Ringworld Natural.';
  };
  const onHudKeyDown = (e: KeyboardEvent) => {
    if (!e) return;
    const isEscape = e.code === 'Escape' || e.key === 'Escape';
    const isToggle = e.code === 'KeyA' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (isEscape || isToggle) return;
    e.stopPropagation();
  };

  toggleButton.addEventListener('click', onToggleClick);
  resetButton.addEventListener('click', onResetClick);
  hud.addEventListener('keydown', onHudKeyDown);

  doc.body.append(hud);
  syncVisibility();

  return {
    hud,
    toggleButton,
    resetButton,
    liveRegion,
    isOpen: () => open,
    setOpen,
    toggleOpen: () => {
      setOpen(!open);
      return open;
    },
    update(snapshot) {
      if (destroyed) return;
      syncVisibility();

      const activeId = snapshot.state.activePresetId;
      for (const [id, entry] of presetButtons) {
        entry.btn.setAttribute('aria-pressed', String(id === activeId));
      }

      const activePreset = activeId
        ? (AMBIENT_MIXER_PRESETS.find((p) => p.id === activeId)?.label ?? 'Custom')
        : 'Custom';
      summaryEl.textContent = snapshot.masterMuted
        ? 'Master Muted'
        : snapshot.anySolo
          ? `Solo Active · ${activePreset}`
          : `Preset: ${activePreset}`;

      for (const node of channelNodes) {
        const ch = snapshot.state.channels[node.id];
        if (!ch) continue;
        node.slider.value = String(ch.gainDb);
        node.dbLabel.textContent = formatDbLabel(ch.gainDb, ch.muted);
        node.muteBtn.setAttribute('aria-pressed', String(ch.muted));
        if (node.soloBtn) {
          node.soloBtn.setAttribute('aria-pressed', String(ch.solo));
        }
      }
    },
    announce(text: string) {
      if (!destroyed) {
        liveRegion.textContent = text;
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      hud.removeEventListener('keydown', onHudKeyDown);
      toggleButton.removeEventListener('click', onToggleClick);
      resetButton.removeEventListener('click', onResetClick);
      for (const entry of presetButtons.values()) {
        entry.btn.removeEventListener('click', entry.onClick);
      }
      for (const node of channelNodes) {
        node.slider.removeEventListener('input', node.onInput);
        node.muteBtn.removeEventListener('click', node.onMuteClick);
        if (node.soloBtn && node.onSoloClick) {
          node.soloBtn.removeEventListener('click', node.onSoloClick);
        }
      }
      hud.remove();
      if (styleEl) {
        const cur = Number.parseInt(styleEl.dataset.refCount ?? '1', 10);
        const next = Math.max(0, (Number.isFinite(cur) ? cur : 1) - 1);
        if (next === 0) {
          styleEl.remove();
        } else {
          styleEl.dataset.refCount = String(next);
        }
      }
    },
  };
}

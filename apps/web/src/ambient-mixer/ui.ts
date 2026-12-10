// Accessible #5106 Ambient Environmental Stem Mixer HUD + `createElementNS` SVG meter (#2330).
// Zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, full forced-colors & Clean View support.
import { clamp } from '@arcward/detmath';
import { AMBIENT_LAYERS, type AmbientLayerId, type AmbientMixerSnapshot } from './model.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-ambient-mixer-style';
const styleRefCounts = new WeakMap<Document, number>();

export const AMBIENT_MIXER_CSS = `
.aw-ambient-mixer {
  position: fixed;
  top: 64px;
  right: 16px;
  left: auto;
  bottom: auto;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(336px, calc(100dvw - 32px));
  box-sizing: border-box;
  border-radius: 12px;
  padding: 10px 12px;
  background: rgba(9, 14, 24, 0.88);
  color: #edf2ff;
  border: 1px solid rgba(52, 211, 153, 0.36);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  font: 12px/1.38 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
  user-select: none;
}
.aw-ambient-mixer[data-open="true"],
.aw-ambient-mixer:has([data-open="true"]),
.aw-ambient-mixer:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-ambient-mixer[data-open='false'] .aw-am-body {
  display: none;
}
.aw-am-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-am-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #6ee7b7;
}
.aw-am-btn {
  appearance: none;
  border: 1px solid rgba(52, 211, 153, 0.42);
  background: rgba(52, 211, 153, 0.14);
  color: #d1fae5;
  border-radius: 999px;
  padding: 2px 8px;
  min-height: 24px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.aw-am-btn:hover {
  background: rgba(52, 211, 153, 0.28);
}
.aw-am-btn:focus-visible,
.aw-am-slider:focus-visible {
  outline: 2px solid #6ee7b7;
  outline-offset: 2px;
}
.aw-am-btn[aria-expanded='false'],
.aw-am-btn[aria-pressed='false'] {
  background: rgba(148, 163, 184, 0.14);
  border-color: rgba(148, 163, 184, 0.34);
  color: #cbd5e1;
}
.aw-am-btn[data-kind='solo'][aria-pressed='true'] {
  background: rgba(251, 191, 36, 0.25);
  border-color: rgba(251, 191, 36, 0.65);
  color: #fef3c7;
}
.aw-am-btn[data-kind='mute'][aria-pressed='true'] {
  background: rgba(248, 113, 113, 0.25);
  border-color: rgba(248, 113, 113, 0.65);
  color: #fee2e2;
}
.aw-am-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
}
.aw-am-svg {
  width: 100%;
  height: 56px;
  display: block;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.78);
  border: 1px solid rgba(148, 163, 184, 0.24);
}
.aw-am-master,
.aw-am-layer {
  display: flex;
  align-items: center;
  gap: 6px;
}
.aw-am-layer-name {
  min-width: 62px;
  font-size: 11px;
  color: #e2e8f0;
}
.aw-am-slider {
  flex: 1 1 auto;
  min-width: 72px;
  accent-color: #34d399;
  cursor: pointer;
}
.aw-am-pct {
  min-width: 34px;
  text-align: right;
  font-size: 11px;
  color: #f8fafc;
}
.aw-am-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-am-status {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.18);
  font-size: 11px;
  color: #cbd5e1;
}
html.aw-clean .aw-ambient-mixer,
body.aw-clean .aw-ambient-mixer,
.aw-clean .aw-ambient-mixer,
.aw-ui.aw-clean .aw-ambient-mixer,
body:has(.aw-ui.aw-clean) .aw-ambient-mixer {
  display: none;
}
@media (max-width: 600px) {
  .aw-ambient-mixer {
    top: auto;
    bottom: 16px;
    left: 10px;
    right: 10px;
    width: auto;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-ambient-mixer,
  .aw-am-btn,
  .aw-am-slider {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-ambient-mixer {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-am-svg {
    background: Canvas;
    border-color: CanvasText;
  }
  .aw-am-title,
  .aw-am-layer-name,
  .aw-am-pct,
  .aw-am-status {
    color: CanvasText;
  }
  .aw-am-btn,
  .aw-am-btn:hover,
  .aw-am-btn[aria-expanded='false'],
  .aw-am-btn[aria-pressed='false'] {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonBorder;
  }
  .aw-am-btn[aria-pressed='true'],
  .aw-am-btn[data-kind='solo'][aria-pressed='true'],
  .aw-am-btn[data-kind='mute'][aria-pressed='true'] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-am-btn:focus-visible,
  .aw-am-slider:focus-visible {
    outline-color: Highlight;
  }
}
`;

export interface AmbientMixerUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onToggle?: (open: boolean) => void;
  readonly onMasterChange?: (gain: number) => void;
  readonly onLayerGainChange?: (layerId: AmbientLayerId, gain: number) => void;
  readonly onLayerSoloToggle?: (layerId: AmbientLayerId) => void;
  readonly onLayerMuteToggle?: (layerId: AmbientLayerId) => void;
  readonly onMonitorToggle?: (enabled: boolean) => void;
  readonly onReset?: () => void;
}

export interface AmbientMixerUiHandle {
  readonly root: HTMLElement;
  readonly svg: SVGElement;
  readonly statusEl: HTMLElement;
  readonly toggleBtn: HTMLButtonElement;
  readonly masterSlider: HTMLInputElement;
  isOpen(): boolean;
  setOpen(open: boolean): void;
  setMonitorState(enabled: boolean, muted: boolean): void;
  update(snapshot: AmbientMixerSnapshot): void;
  destroy(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl(doc: Document, tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

export function createAmbientMixerUi(opts: AmbientMixerUiOptions = {}): AmbientMixerUiHandle {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;

  const prevCount = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prevCount + 1);
  if (prevCount === 0 && !doc.getElementById?.(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = AMBIENT_MIXER_CSS;
    (doc.head ?? doc.documentElement)?.appendChild(style);
  }

  let destroyed = false;
  let open = true;
  let monitorEnabled = false;
  let globalMuted = false;
  let lastStatusText = '';
  const listeners: Array<() => void> = [];

  const listen = (node: EventTarget, type: string, fn: (ev: Event) => void) => {
    node.addEventListener(type, fn);
    listeners.push(() => node.removeEventListener(type, fn));
  };

  const root = el(doc, 'aside', 'aw-ambient-mixer');
  root.setAttribute('aria-label', 'Ambient environmental stem mixer');
  root.dataset.panel = 'ambient-mixer';
  root.dataset.testid = 'ambient-mixer-hud';
  root.dataset.open = 'true';

  const head = el(doc, 'div', 'aw-am-head');
  const title = el(doc, 'h2', 'aw-am-title', 'Ambient Mixer');
  const toggleBtn = el(doc, 'button', 'aw-am-btn', 'Hide (Alt+Shift+])');
  toggleBtn.type = 'button';
  toggleBtn.setAttribute('aria-expanded', 'true');
  toggleBtn.setAttribute('aria-keyshortcuts', 'Alt+Shift+]');
  toggleBtn.setAttribute('title', 'Toggle Ambient Mixer (Alt+Shift+])');
  head.appendChild(title);
  head.appendChild(toggleBtn);
  root.appendChild(head);

  const body = el(doc, 'div', 'aw-am-body');

  const svg = svgEl(doc, 'svg', {
    class: 'aw-am-svg',
    viewBox: '0 0 280 56',
    role: 'img',
    'aria-label': 'Live environmental audio stem levels',
  });
  const meterBars = new Map<AmbientLayerId, SVGElement>();
  for (let i = 0; i < AMBIENT_LAYERS.length; i++) {
    const meta = AMBIENT_LAYERS[i];
    if (!meta) continue;
    const x = 14 + i * 54;
    const track = svgEl(doc, 'rect', {
      x: String(x),
      y: '6',
      width: '32',
      height: '32',
      rx: '4',
      fill: 'rgba(148, 163, 184, 0.14)',
    });
    const bar = svgEl(doc, 'rect', {
      x: String(x),
      y: '22',
      width: '32',
      height: '16',
      rx: '4',
      fill: meta.color,
      'data-stem': meta.id,
    });
    const label = svgEl(doc, 'text', {
      x: String(x + 16),
      y: '50',
      fill: '#94a3b8',
      'font-size': '8.5',
      'text-anchor': 'middle',
    });
    label.textContent = meta.shortLabel;
    svg.appendChild(track);
    svg.appendChild(bar);
    svg.appendChild(label);
    meterBars.set(meta.id, bar);
  }
  body.appendChild(svg);

  // Master gain row
  const masterRow = el(doc, 'div', 'aw-am-master');
  masterRow.appendChild(el(doc, 'span', 'aw-am-layer-name', 'Master'));
  const masterSlider = el(doc, 'input', 'aw-am-slider');
  masterSlider.type = 'range';
  masterSlider.min = '0';
  masterSlider.max = '100';
  masterSlider.step = '1';
  masterSlider.value = '85';
  masterSlider.setAttribute('aria-label', 'Ambient Master volume percent');
  const masterPct = el(doc, 'span', 'aw-am-pct', '85%');
  masterRow.appendChild(masterSlider);
  masterRow.appendChild(masterPct);
  body.appendChild(masterRow);

  interface LayerDomRefs {
    readonly slider: HTMLInputElement;
    readonly pct: HTMLSpanElement;
    readonly soloBtn: HTMLButtonElement;
    readonly muteBtn: HTMLButtonElement;
  }
  const layerRefs = new Map<AmbientLayerId, LayerDomRefs>();

  for (const meta of AMBIENT_LAYERS) {
    const row = el(doc, 'div', 'aw-am-layer');
    row.dataset.layer = meta.id;
    const nameEl = el(doc, 'span', 'aw-am-layer-name', meta.shortLabel);
    nameEl.setAttribute('title', meta.description);

    const slider = el(doc, 'input', 'aw-am-slider');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '100';
    slider.step = '1';
    slider.value = String(Math.round(meta.defaultGain * 100));
    slider.setAttribute('aria-label', `${meta.label} gain percent`);

    const pct = el(doc, 'span', 'aw-am-pct', `${Math.round(meta.defaultGain * 100)}%`);

    const soloBtn = el(doc, 'button', 'aw-am-btn', 'S');
    soloBtn.type = 'button';
    soloBtn.dataset.kind = 'solo';
    soloBtn.dataset.layer = meta.id;
    soloBtn.setAttribute('aria-pressed', 'false');
    soloBtn.setAttribute('aria-label', `Solo ${meta.label}`);

    const muteBtn = el(doc, 'button', 'aw-am-btn', 'M');
    muteBtn.type = 'button';
    muteBtn.dataset.kind = 'mute';
    muteBtn.dataset.layer = meta.id;
    muteBtn.setAttribute('aria-pressed', 'false');
    muteBtn.setAttribute('aria-label', `Mute ${meta.label}`);

    listen(slider, 'input', () => {
      if (destroyed) return;
      const val = Number.parseFloat(slider.value);
      if (!Number.isFinite(val)) return;
      const gain = clamp(val / 100, 0, 1);
      pct.textContent = `${Math.round(gain * 100)}%`;
      safeOpts.onLayerGainChange?.(meta.id, gain);
    });
    listen(soloBtn, 'click', () => {
      if (!destroyed) safeOpts.onLayerSoloToggle?.(meta.id);
    });
    listen(muteBtn, 'click', () => {
      if (!destroyed) safeOpts.onLayerMuteToggle?.(meta.id);
    });

    row.appendChild(nameEl);
    row.appendChild(slider);
    row.appendChild(pct);
    row.appendChild(soloBtn);
    row.appendChild(muteBtn);
    body.appendChild(row);
    layerRefs.set(meta.id, { slider, pct, soloBtn, muteBtn });
  }

  const footer = el(doc, 'div', 'aw-am-footer');
  const monitorBtn = el(doc, 'button', 'aw-am-btn', 'Monitor: Off');
  monitorBtn.type = 'button';
  monitorBtn.dataset.mixerAction = 'monitor';
  monitorBtn.setAttribute('aria-pressed', 'false');

  const resetBtn = el(doc, 'button', 'aw-am-btn', 'Reset Mix');
  resetBtn.type = 'button';
  resetBtn.dataset.mixerAction = 'reset';

  footer.appendChild(monitorBtn);
  footer.appendChild(resetBtn);
  body.appendChild(footer);
  root.appendChild(body);

  const statusEl = el(doc, 'div', 'aw-am-status', 'Ambient Mixer · 5/5 stems active');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  root.appendChild(statusEl);

  const stopKeyLeak = (ev: Event): void => {
    const ke = ev as KeyboardEvent;
    if (
      ke.code === 'Space' ||
      ke.code === 'Enter' ||
      ke.code === 'ArrowLeft' ||
      ke.code === 'ArrowRight' ||
      ke.code === 'ArrowUp' ||
      ke.code === 'ArrowDown'
    ) {
      ke.stopPropagation();
    }
  };
  listen(root, 'keydown', stopKeyLeak);

  const setOpen = (next: boolean): void => {
    if (destroyed) return;
    open = Boolean(next);
    root.dataset.open = open ? 'true' : 'false';
    toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggleBtn.textContent = open ? 'Hide (Alt+Shift+])' : 'Mixer (Alt+Shift+])';
  };

  const syncMonitorBtn = (): void => {
    monitorBtn.setAttribute('aria-pressed', monitorEnabled ? 'true' : 'false');
    if (globalMuted) {
      monitorBtn.textContent = 'Monitor: Muted';
    } else {
      monitorBtn.textContent = monitorEnabled ? 'Monitor: On' : 'Monitor: Off';
    }
  };

  const setMonitorState = (enabled: boolean, muted: boolean): void => {
    if (destroyed) return;
    monitorEnabled = Boolean(enabled);
    globalMuted = Boolean(muted);
    syncMonitorBtn();
  };

  listen(toggleBtn, 'click', () => {
    if (destroyed) return;
    setOpen(!open);
    safeOpts.onToggle?.(open);
  });
  listen(masterSlider, 'input', () => {
    if (destroyed) return;
    const val = Number.parseFloat(masterSlider.value);
    if (!Number.isFinite(val)) return;
    const gain = clamp(val / 100, 0, 1);
    masterPct.textContent = `${Math.round(gain * 100)}%`;
    safeOpts.onMasterChange?.(gain);
  });
  listen(monitorBtn, 'click', () => {
    if (destroyed) return;
    monitorEnabled = !monitorEnabled;
    syncMonitorBtn();
    safeOpts.onMonitorToggle?.(monitorEnabled);
  });
  listen(resetBtn, 'click', () => {
    if (!destroyed) safeOpts.onReset?.();
  });

  const update = (snapshot: AmbientMixerSnapshot): void => {
    if (destroyed) return;
    const masterVal = String(Math.round(snapshot.state.masterGain * 100));
    if (masterSlider.value !== masterVal) masterSlider.value = masterVal;
    const masterText = `${masterVal}%`;
    if (masterPct.textContent !== masterText) masterPct.textContent = masterText;

    for (const meta of AMBIENT_LAYERS) {
      const layer = snapshot.state.layers[meta.id];
      const refs = layerRefs.get(meta.id);
      if (refs) {
        const gPct = String(Math.round(layer.gain * 100));
        if (refs.slider.value !== gPct) refs.slider.value = gPct;
        const gLabel = `${gPct}%`;
        if (refs.pct.textContent !== gLabel) refs.pct.textContent = gLabel;
        refs.soloBtn.setAttribute('aria-pressed', layer.solo ? 'true' : 'false');
        refs.muteBtn.setAttribute('aria-pressed', layer.muted ? 'true' : 'false');
      }
      const bar = meterBars.get(meta.id);
      if (bar) {
        const level = clamp(snapshot.stemLevels[meta.id], 0, 1);
        const h = Math.max(2, Math.round(level * 30));
        const y = 38 - h;
        bar.setAttribute('y', String(y));
        bar.setAttribute('height', String(h));
        bar.setAttribute('fill', snapshot.effectiveGains[meta.id] > 0 ? meta.color : '#475569');
      }
    }

    if (snapshot.statusSummary !== lastStatusText) {
      lastStatusText = snapshot.statusSummary;
      statusEl.textContent = snapshot.statusSummary;
    }
  };

  const host = safeOpts.container ?? doc.body ?? doc.documentElement;
  host?.appendChild(root);

  return {
    root,
    svg,
    statusEl,
    toggleBtn,
    masterSlider,
    isOpen: () => open,
    setOpen,
    setMonitorState,
    update,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const off of listeners) off();
      listeners.length = 0;
      try {
        root.remove?.();
      } catch {
        // Ignore stub DOM removal errors.
      }
      const prev = styleRefCounts.get(doc) ?? 1;
      const next = prev > 0 ? prev - 1 : 0;
      if (next === 0) {
        styleRefCounts.delete(doc);
        try {
          doc.getElementById?.(STYLE_ID)?.remove?.();
        } catch {
          // Ignore stub DOM removal errors.
        }
      } else {
        styleRefCounts.set(doc, next);
      }
    },
  };
}

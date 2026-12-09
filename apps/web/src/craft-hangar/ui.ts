import {
  CRAFT_LOADOUTS,
  type CraftEnvelopeMetrics,
  type CraftLoadoutId,
  type RingPresetKey,
} from './catalog.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-craft-hangar-style';

const CRAFT_HANGAR_CSS = `
.aw-craft-hangar {
  position: fixed;
  top: 16px;
  left: 16px;
  right: auto;
  bottom: auto;
  z-index: 18;
  width: min(390px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  box-sizing: border-box;
  border-radius: 12px;
  padding: 12px 14px;
  background: rgba(11, 16, 26, 0.9);
  color: #e2ecf8;
  border: 1px solid rgba(148, 197, 255, 0.28);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.48);
  backdrop-filter: blur(10px);
  font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}
.aw-craft-hangar[hidden],
.aw-craft-hangar[data-open='false'] {
  display: none;
}
html.aw-clean .aw-craft-hangar,
.aw-clean .aw-craft-hangar,
body:has(.aw-ui.aw-clean) .aw-craft-hangar {
  display: none;
}
.aw-ch-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-ch-title {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #bae6fd;
}
.aw-ch-close {
  appearance: none;
  border: 1px solid rgba(148, 197, 255, 0.3);
  background: rgba(24, 34, 52, 0.85);
  color: #e8f1fb;
  border-radius: 6px;
  min-width: 28px;
  min-height: 28px;
  padding: 2px 8px;
  cursor: pointer;
  font: inherit;
  font-weight: 700;
}
.aw-ch-presets {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 5px;
  margin-bottom: 8px;
}
.aw-ch-btn {
  appearance: none;
  border: 1px solid rgba(148, 197, 255, 0.24);
  background: rgba(18, 28, 44, 0.85);
  color: #cbd5e1;
  border-radius: 6px;
  min-height: 28px;
  padding: 4px 6px;
  cursor: pointer;
  font: inherit;
  font-size: 11px;
  text-align: left;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-ch-presets .aw-ch-btn {
  text-align: center;
}
.aw-ch-btn[aria-pressed='true'] {
  background: rgba(14, 116, 144, 0.5);
  border-color: #7dd3fc;
  color: #f8fafc;
  font-weight: 700;
}
.aw-ch-roster {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-bottom: 10px;
}
.aw-ch-card-btn {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
}
.aw-ch-role {
  font-size: 10px;
  color: #93c5fd;
}
.aw-ch-svg {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 8px;
  border: 1px solid rgba(148, 197, 255, 0.22);
  background: #08101c;
  margin-bottom: 8px;
}
.aw-ch-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  margin-bottom: 8px;
}
.aw-ch-stat {
  border: 1px solid rgba(148, 197, 255, 0.16);
  background: rgba(15, 23, 38, 0.72);
  border-radius: 7px;
  padding: 5px 7px;
}
.aw-ch-stat-k {
  display: block;
  font-size: 10px;
  color: #93c5fd;
  text-transform: uppercase;
}
.aw-ch-stat-v {
  display: block;
  font-size: 12px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-ch-desc {
  margin: 0 0 6px 0;
  font-size: 11px;
  color: #cbd5e1;
}
.aw-ch-status {
  margin: 0;
  min-height: 16px;
  font-size: 11px;
  color: #bae6fd;
}
.aw-craft-hangar button:focus-visible {
  outline: 2px solid #7dd3fc;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-ch-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-craft-hangar,
  .aw-ch-stat,
  .aw-ch-svg,
  .aw-ch-close,
  .aw-ch-btn {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    forced-color-adjust: auto;
  }
  .aw-ch-btn[aria-pressed='true'] {
    outline: 2px solid Highlight;
  }
  .aw-craft-hangar button:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

export interface CraftHangarUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onSelectLoadout?: (id: CraftLoadoutId) => void;
  readonly onSelectPreset?: (preset: RingPresetKey) => void;
  readonly onRequestClose?: () => void;
}

export interface CraftHangarUiHandle {
  readonly root: HTMLElement;
  update(metrics: CraftEnvelopeMetrics, preset: RingPresetKey): void;
  setVisible(visible: boolean): void;
  isVisible(): boolean;
  setStatus(message: string): void;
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

export function createCraftHangarUi(opts: CraftHangarUiOptions = {}): CraftHangarUiHandle {
  const doc = opts.doc ?? globalThis.document;
  let styleEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  let createdStyle = false;
  if (!styleEl && doc.head) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = CRAFT_HANGAR_CSS;
    doc.head.appendChild(styleEl);
    createdStyle = true;
  }

  const root = el(doc, 'aside', 'aw-craft-hangar');
  root.dataset.panel = 'craft-hangar';
  root.setAttribute('aria-label', 'Ringworld Craft Hangar & Loadout Configurator');
  root.dataset.open = 'false';
  root.hidden = true;

  // Header
  const head = el(doc, 'div', 'aw-ch-head');
  const title = el(doc, 'h2', 'aw-ch-title', 'Craft Hangar');
  const closeBtn = el(doc, 'button', 'aw-ch-close', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close Craft Hangar (Alt+Shift+G)');
  closeBtn.addEventListener('click', () => opts.onRequestClose?.());
  head.append(title, closeBtn);
  root.appendChild(head);

  // Ring envelope preset switcher
  const presetRow = el(doc, 'div', 'aw-ch-presets');
  presetRow.setAttribute('role', 'group');
  presetRow.setAttribute('aria-label', 'Ring Envelope Scale');
  const presetBtns = new Map<RingPresetKey, HTMLButtonElement>();
  const presetItems: ReadonlyArray<readonly [RingPresetKey, string]> = [
    ['live', 'Live'],
    ['great', 'Great'],
    ['small', 'Small'],
    ['bishop', 'Bishop'],
  ];
  for (const [key, label] of presetItems) {
    const btn = el(doc, 'button', 'aw-ch-btn', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', key === 'live' ? 'true' : 'false');
    btn.addEventListener('click', () => opts.onSelectPreset?.(key));
    presetRow.appendChild(btn);
    presetBtns.set(key, btn);
  }
  root.appendChild(presetRow);

  // Loadout roster buttons
  const roster = el(doc, 'div', 'aw-ch-roster');
  roster.setAttribute('role', 'group');
  roster.setAttribute('aria-label', 'Craft Loadouts');
  const loadoutBtns = new Map<CraftLoadoutId, HTMLButtonElement>();
  for (const item of CRAFT_LOADOUTS) {
    const btn = el(doc, 'button', 'aw-ch-btn aw-ch-card-btn');
    btn.type = 'button';
    btn.setAttribute('aria-pressed', item.id === 'kzinti-scout' ? 'true' : 'false');
    const nameSpan = el(doc, 'span', undefined, item.name);
    const roleSpan = el(doc, 'span', 'aw-ch-role', item.role);
    btn.append(nameSpan, roleSpan);
    btn.addEventListener('click', () => opts.onSelectLoadout?.(item.id));
    roster.appendChild(btn);
    loadoutBtns.set(item.id, btn);
  }
  root.appendChild(roster);

  // Safe SVG envelope bars (Speed, Glide L/D, Ceiling vs H)
  const svg = svgEl(doc, 'svg', {
    viewBox: '0 0 220 76',
    width: '220',
    height: '76',
    class: 'aw-ch-svg',
    'aria-hidden': 'true',
  });
  function makeBarRow(y: number, labelText: string, color: string) {
    const lbl = svgEl(doc, 'text', {
      x: 8,
      y: y + 9,
      fill: '#bae6fd',
      'font-size': '8',
      'font-family': 'ui-monospace, monospace',
    });
    lbl.textContent = labelText;
    const track = svgEl(doc, 'rect', {
      x: 68,
      y: y + 1,
      width: 112,
      height: 10,
      rx: 3,
      fill: '#162338',
    });
    const fill = svgEl(doc, 'rect', {
      x: 68,
      y: y + 1,
      width: 40,
      height: 10,
      rx: 3,
      fill: color,
    });
    const val = svgEl(doc, 'text', {
      x: 214,
      y: y + 9,
      'text-anchor': 'end',
      fill: '#f8fafc',
      'font-size': '8',
      'font-family': 'ui-monospace, monospace',
    });
    svg.append(lbl, track, fill, val);
    return { fill, val };
  }
  const speedRow = makeBarRow(8, 'BOOST SPD', '#38bdf8');
  const glideRow = makeBarRow(30, 'GLIDE L/D', '#34d399');
  const ceilingRow = makeBarRow(52, 'CEILING', '#fbbf24');
  root.appendChild(svg);

  // Numeric metrics grid
  const grid = el(doc, 'div', 'aw-ch-metrics');
  function makeStat(k: string) {
    const card = el(doc, 'div', 'aw-ch-stat');
    const lbl = el(doc, 'span', 'aw-ch-stat-k', k);
    const val = el(doc, 'span', 'aw-ch-stat-v', '--');
    card.append(lbl, val);
    grid.appendChild(card);
    return val;
  }
  const speedStat = makeStat('Cruise / Boost');
  const ceilingStat = makeStat('Ceiling / H');
  const spinStat = makeStat('Spinward / Anti Δg');
  const coriolisStat = makeStat('Coriolis / Mach');
  root.appendChild(grid);

  const desc = el(doc, 'p', 'aw-ch-desc', '');
  root.appendChild(desc);

  const statusLine = el(doc, 'p', 'aw-ch-status');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');
  statusLine.setAttribute('aria-atomic', 'true');
  root.appendChild(statusLine);

  const onRootKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Escape') return;
    if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyG') return;
    if (!e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyH') return;
    e.stopPropagation();
  };
  root.addEventListener('keydown', onRootKeyDown);

  const parent = opts.container ?? doc.body ?? doc.documentElement;
  parent?.appendChild(root);

  let destroyed = false;
  let lastStatus = '';

  function setStatus(message: string): void {
    if (destroyed || message === lastStatus) return;
    lastStatus = message;
    statusLine.textContent = message;
  }

  function update(m: CraftEnvelopeMetrics, preset: RingPresetKey): void {
    if (destroyed) return;
    for (const [k, btn] of presetBtns) {
      btn.setAttribute('aria-pressed', k === preset ? 'true' : 'false');
    }
    for (const [id, btn] of loadoutBtns) {
      btn.setAttribute('aria-pressed', id === m.loadout.id ? 'true' : 'false');
    }

    speedRow.fill.setAttribute('width', (112 * m.speedNorm01).toFixed(1));
    speedRow.val.textContent = `${m.loadout.boostSpeedMps}m/s`;
    glideRow.fill.setAttribute('width', (112 * m.glideNorm01).toFixed(1));
    glideRow.val.textContent = `${m.loadout.glideRatio}:1`;
    ceilingRow.fill.setAttribute('width', (112 * m.ceilingNorm01).toFixed(1));
    ceilingRow.val.textContent = `${(m.ceilingM / 1000).toFixed(1)}km`;

    speedStat.textContent = `${m.loadout.cruiseSpeedMps} / ${m.loadout.boostSpeedMps} m/s`;
    ceilingStat.textContent = `${(m.ceilingM / 1000).toFixed(1)} km (${(m.scaleHeightM / 1000).toFixed(1)} km H)`;
    spinStat.textContent = `+${m.deltaGSpinward.toFixed(3)} / ${m.deltaGAntiSpinward.toFixed(3)} g`;
    coriolisStat.textContent = `${m.coriolisAccelMps2.toFixed(3)} m/s² · M ${m.boostMach.toFixed(2)}`;
    desc.textContent = `${m.ringLabel}: ${m.loadout.summary}`;
  }

  function setVisible(visible: boolean): void {
    if (destroyed) return;
    root.hidden = !visible;
    root.dataset.open = visible ? 'true' : 'false';
    setStatus(visible ? 'Craft hangar open (Alt+Shift+G to close).' : 'Craft hangar hidden.');
  }

  function isVisible(): boolean {
    return !destroyed && root.dataset.open === 'true';
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    root.removeEventListener('keydown', onRootKeyDown);
    root.remove();
    if (createdStyle) {
      styleEl?.remove();
    }
  }

  return {
    root,
    update,
    setVisible,
    isVisible,
    setStatus,
    destroy,
  };
}

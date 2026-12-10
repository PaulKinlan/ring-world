// Pure DOM + SVG Survey Reticle UI for ?flags=arch-lens (#2330, #5106).
// Zero innerHTML, zero !important, zero .aw-ui[hidden], full Clean View + forced-colors + refcount teardown.

import {
  ARCH_LENS_TARGETS,
  type ArchLensSnapshot,
  type ArchLensTargetId,
  formatDistanceCompact,
  formatLightTime,
  formatSignedArcCompact,
} from './model.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-arch-lens-style';
const styleRefCounts = new WeakMap<Document, number>();

export const ARCH_LENS_CSS = `
.aw-arch-lens-trigger {
  position: fixed;
  right: 16px;
  bottom: 52px;
  z-index: var(--aw-z-hud-pill, 15);
  appearance: none;
  border: 1px solid rgba(56, 189, 248, 0.42);
  background: rgba(9, 15, 25, 0.86);
  color: #bae6fd;
  border-radius: 999px;
  padding: 5px 11px;
  font: 11px/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  pointer-events: auto;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(8px);
}
.aw-arch-lens-trigger[aria-expanded='true'] {
  background: rgba(14, 116, 144, 0.85);
  color: #f0f9ff;
}
.aw-arch-lens {
  position: fixed;
  right: 16px;
  bottom: 86px;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(368px, calc(100dvw - 32px));
  max-height: calc(100dvh - 104px);
  overflow-y: auto;
  overscroll-behavior: contain;
  box-sizing: border-box;
  border-radius: 12px;
  padding: 12px 14px;
  background: rgba(9, 15, 25, 0.92);
  color: #e2ecf8;
  border: 1px solid rgba(56, 189, 248, 0.36);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.52);
  backdrop-filter: blur(10px);
  font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}
.aw-arch-lens[data-open="true"],
.aw-arch-lens:has([data-open="true"]),
.aw-arch-lens:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-arch-lens[hidden],
.aw-arch-lens[data-open='false'] {
  display: none;
}
html.aw-clean .aw-arch-lens,
body.aw-clean .aw-arch-lens,
.aw-clean .aw-arch-lens,
.aw-ui.aw-clean .aw-arch-lens,
body:has(.aw-ui.aw-clean) .aw-arch-lens,
html.aw-clean .aw-arch-lens-trigger,
body.aw-clean .aw-arch-lens-trigger,
.aw-clean .aw-arch-lens-trigger,
.aw-ui.aw-clean .aw-arch-lens-trigger,
body:has(.aw-ui.aw-clean) .aw-arch-lens-trigger {
  display: none;
}
.aw-al-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-al-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #7dd3fc;
}
.aw-al-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(14, 116, 144, 0.3);
  color: #bae6fd;
}
.aw-al-close {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(15, 23, 42, 0.86);
  color: #e2e8f0;
  border-radius: 6px;
  padding: 2px 7px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.aw-al-targets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  margin-bottom: 8px;
}
.aw-al-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(15, 23, 42, 0.86);
  color: #e2e8f0;
  border-radius: 6px;
  padding: 4px 5px;
  font: inherit;
  font-size: 10px;
  cursor: pointer;
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
}
.aw-al-btn[aria-pressed='true'] {
  background: rgba(14, 116, 144, 0.72);
  border-color: rgba(56, 189, 248, 0.85);
  color: #f8fafc;
}
.aw-al-body {
  display: grid;
  grid-template-columns: 148px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
}
.aw-al-svg {
  width: 148px;
  height: 148px;
  display: block;
  border-radius: 10px;
  background: rgba(2, 6, 23, 0.78);
  border: 1px solid rgba(56, 189, 248, 0.22);
}
.aw-al-stats {
  display: grid;
  grid-template-columns: 1fr;
  gap: 4px;
  font-size: 11px;
}
.aw-al-row {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.14);
  padding-bottom: 2px;
}
.aw-al-k {
  color: #94a3b8;
}
.aw-al-v {
  color: #f8fafc;
  font-weight: 600;
  text-align: right;
}
.aw-al-foot {
  margin-top: 7px;
  font-size: 10px;
  color: #94a3b8;
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-arch-lens,
  .aw-arch-lens-trigger,
  .aw-al-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-arch-lens,
  .aw-al-badge,
  .aw-al-svg {
    background: Canvas;
    color: CanvasText;
    border-color: ButtonBorder;
    forced-color-adjust: auto;
  }
  .aw-arch-lens-trigger,
  .aw-al-btn,
  .aw-al-close {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonBorder;
    forced-color-adjust: auto;
  }
  .aw-arch-lens-trigger:focus-visible,
  .aw-al-btn:focus-visible,
  .aw-al-close:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-al-btn[aria-pressed='true'],
  .aw-arch-lens-trigger[aria-expanded='true'] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
`;

export interface CreateArchLensUiOptions {
  readonly doc?: Document;
  readonly initialOpen?: boolean;
  readonly onSelectTarget?: (targetId: ArchLensTargetId) => void;
  readonly onToggleOpen?: () => void;
  readonly onRequestClose?: () => void;
}

export interface ArchLensUiHandle {
  readonly root: HTMLElement;
  readonly trigger: HTMLButtonElement;
  readonly svg: SVGSVGElement;
  readonly statusEl: HTMLElement;
  setOpen(open: boolean): void;
  render(snapshot: ArchLensSnapshot): void;
  containsNode(node: EventTarget | null): boolean;
  destroy(): void;
}

function retainStyle(doc: Document): () => void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (prev === 0) {
    let el = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
    if (!el) {
      el = doc.createElement('style');
      el.id = STYLE_ID;
      el.textContent = ARCH_LENS_CSS;
      (doc.head ?? doc.documentElement)?.appendChild(el);
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (styleRefCounts.get(doc) ?? 1) - 1;
    if (count <= 0) {
      styleRefCounts.delete(doc);
      const existing =
        typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
      existing?.remove?.();
    } else {
      styleRefCounts.set(doc, count);
    }
  };
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

export function createArchLensUi(opts: CreateArchLensUiOptions = {}): ArchLensUiHandle {
  const doc = opts.doc ?? globalThis.document;
  const releaseStyle = retainStyle(doc);

  const trigger = doc.createElement('button');
  trigger.type = 'button';
  trigger.className = 'aw-arch-lens-trigger';
  trigger.textContent = 'Arch Lens (Alt+Shift+X)';
  trigger.setAttribute('aria-expanded', opts.initialOpen ? 'true' : 'false');
  trigger.setAttribute('aria-controls', 'aw-arch-lens-panel');

  const root = doc.createElement('section');
  root.id = 'aw-arch-lens-panel';
  root.className = 'aw-arch-lens';
  root.setAttribute('aria-label', 'Arch Lens Survey Reticle Inspector');
  const setOpenState = (open: boolean) => {
    root.hidden = !open;
    root.dataset.open = open ? 'true' : 'false';
    trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  setOpenState(Boolean(opts.initialOpen));

  const head = doc.createElement('div');
  head.className = 'aw-al-head';

  const title = doc.createElement('h2');
  title.className = 'aw-al-title';
  title.textContent = 'Arch Lens · Survey Reticle';

  const badge = doc.createElement('span');
  badge.className = 'aw-al-badge';
  badge.textContent = 'Reticle';

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aw-al-close';
  closeBtn.setAttribute('aria-label', 'Close Arch Lens');
  closeBtn.textContent = '×';

  head.append(title, badge, closeBtn);

  const targetsRow = doc.createElement('div');
  targetsRow.className = 'aw-al-targets';
  const targetButtons = new Map<ArchLensTargetId, HTMLButtonElement>();
  const targetListeners: Array<{ btn: HTMLButtonElement; fn: () => void }> = [];

  for (const t of ARCH_LENS_TARGETS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-al-btn';
    btn.dataset.targetId = t.id;
    btn.setAttribute('aria-pressed', t.id === 'auto' ? 'true' : 'false');
    btn.textContent = t.label;
    const onClick = () => {
      opts.onSelectTarget?.(t.id);
    };
    btn.addEventListener('click', onClick);
    targetButtons.set(t.id, btn);
    targetListeners.push({ btn, fn: onClick });
    targetsRow.appendChild(btn);
  }

  const body = doc.createElement('div');
  body.className = 'aw-al-body';

  const svg = svgEl(doc, 'svg', {
    viewBox: '0 0 160 160',
    class: 'aw-al-svg',
    role: 'img',
    'aria-label': 'Geometric Arch triangulation reticle',
  });
  svg.appendChild(
    svgEl(doc, 'circle', {
      cx: '80',
      cy: '80',
      r: '68',
      fill: 'none',
      stroke: 'rgba(56,189,248,0.28)',
      'stroke-width': '1',
    }),
  );
  svg.appendChild(
    svgEl(doc, 'circle', {
      cx: '80',
      cy: '80',
      r: '34',
      fill: 'none',
      stroke: 'rgba(56,189,248,0.18)',
      'stroke-width': '1',
      'stroke-dasharray': '3 3',
    }),
  );
  svg.appendChild(
    svgEl(doc, 'line', {
      x1: '10',
      y1: '80',
      x2: '150',
      y2: '80',
      stroke: 'rgba(148,163,184,0.32)',
      'stroke-width': '1',
    }),
  );
  svg.appendChild(
    svgEl(doc, 'line', {
      x1: '80',
      y1: '10',
      x2: '80',
      y2: '150',
      stroke: 'rgba(148,163,184,0.32)',
      'stroke-width': '1',
    }),
  );

  const selectionRing = svgEl(doc, 'circle', {
    cx: '80',
    cy: '80',
    r: '8',
    fill: 'none',
    stroke: '#facc15',
    'stroke-width': '1.6',
  });
  svg.appendChild(selectionRing);

  const pinNodes = new Map<ArchLensTargetId, { dot: SVGCircleElement; label: SVGTextElement }>();
  for (const t of ARCH_LENS_TARGETS) {
    if (t.id === 'auto') continue;
    const dot = svgEl(doc, 'circle', {
      cx: '80',
      cy: '80',
      r: '3.2',
      fill: '#38bdf8',
      stroke: '#082f49',
      'stroke-width': '1',
    });
    const label = svgEl(doc, 'text', {
      x: '84',
      y: '78',
      fill: '#cbd5e1',
      'font-size': '8',
      'font-family': 'ui-monospace, monospace',
    });
    label.textContent = t.label;
    svg.append(dot, label);
    pinNodes.set(t.id, { dot, label });
  }

  const statusEl = doc.createElement('div');
  statusEl.className = 'aw-al-stats';
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  const makeRow = (k: string) => {
    const row = doc.createElement('div');
    row.className = 'aw-al-row';
    const kEl = doc.createElement('span');
    kEl.className = 'aw-al-k';
    kEl.textContent = k;
    const vEl = doc.createElement('span');
    vEl.className = 'aw-al-v';
    vEl.textContent = '—';
    row.append(kEl, vEl);
    statusEl.appendChild(row);
    return vEl;
  };

  const valChord = makeRow('Chord');
  const valArc = makeRow('Ring Arc');
  const valElev = makeRow('Elevation');
  const valSpan = makeRow('Ang Span');
  const valLight = makeRow('Light Lag');
  const valSolar = makeRow('Target Light');

  body.append(svg, statusEl);

  const foot = doc.createElement('div');
  foot.className = 'aw-al-foot';
  const footPose = doc.createElement('span');
  footPose.textContent = 'Hdg 0° · Pitch 0°';
  const footRing = doc.createElement('span');
  footRing.textContent = 'Alt+Shift+X · Esc';
  foot.append(footPose, footRing);

  root.append(head, targetsRow, body, foot);

  const host = doc.body ?? doc.documentElement;
  host?.appendChild(trigger);
  host?.appendChild(root);

  const onTriggerClick = () => {
    opts.onToggleOpen?.();
  };
  const onCloseClick = () => {
    opts.onRequestClose?.();
  };
  const stopKeyLeak = (e: Event) => {
    e.stopPropagation();
  };
  trigger.addEventListener('click', onTriggerClick);
  closeBtn.addEventListener('click', onCloseClick);
  root.addEventListener('keydown', stopKeyLeak);
  trigger.addEventListener('keydown', stopKeyLeak);

  let destroyed = false;

  return {
    root,
    trigger,
    svg,
    statusEl,
    setOpen(open: boolean) {
      if (destroyed) return;
      setOpenState(open);
    },
    render(snapshot: ArchLensSnapshot) {
      if (destroyed) return;
      for (const [id, btn] of targetButtons) {
        btn.setAttribute('aria-pressed', id === snapshot.selectedTargetId ? 'true' : 'false');
      }
      const active = snapshot.activeTarget;
      badge.textContent = snapshot.valid ? active.kindLabel : snapshot.scaleErrorNote;

      if (!snapshot.valid) {
        valChord.textContent = '—';
        valArc.textContent = '—';
        valElev.textContent = '—';
        valSpan.textContent = '—';
        valLight.textContent = '—';
        valSolar.textContent = snapshot.scaleErrorNote;
        footPose.textContent = 'Waiting for ring';
        return;
      }

      valChord.textContent = formatDistanceCompact(active.chordDistM);
      valArc.textContent = formatSignedArcCompact(active.arcDistM);
      valElev.textContent = `${active.elevationDeg >= 0 ? '+' : ''}${active.elevationDeg.toFixed(1)}°`;
      valSpan.textContent = `${active.apparentWidthDeg.toFixed(2)}°`;
      valLight.textContent = formatLightTime(active.lightTravelMs);
      valSolar.textContent = `${active.solarPhaseLabel} (${Math.round(active.sunVisible * 100)}%)`;

      footPose.textContent = `Hdg ${snapshot.observerHeadingDeg.toFixed(0)}° · Pitch ${snapshot.observerPitchDeg >= 0 ? '+' : ''}${snapshot.observerPitchDeg.toFixed(1)}° · R=${formatDistanceCompact(snapshot.ringRadiusM)}`;

      for (const pin of snapshot.landmarks) {
        const node = pinNodes.get(pin.id);
        if (!node) continue;
        const px = 80 + pin.reticleX * 64;
        const py = 80 + pin.reticleY * 64;
        node.dot.setAttribute('cx', px.toFixed(1));
        node.dot.setAttribute('cy', py.toFixed(1));
        node.dot.setAttribute('fill', pin.inFov ? '#38bdf8' : '#64748b');
        node.label.setAttribute('x', (px + 5).toFixed(1));
        node.label.setAttribute('y', (py - 3).toFixed(1));
      }

      const selX = 80 + active.reticleX * 64;
      const selY = 80 + active.reticleY * 64;
      selectionRing.setAttribute('cx', selX.toFixed(1));
      selectionRing.setAttribute('cy', selY.toFixed(1));
    },
    containsNode(node: EventTarget | null): boolean {
      if (!node || typeof (node as Node).nodeType !== 'number') return false;
      const n = node as Node;
      return root === n || trigger === n || root.contains(n) || trigger.contains(n);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      trigger.removeEventListener('click', onTriggerClick);
      closeBtn.removeEventListener('click', onCloseClick);
      root.removeEventListener('keydown', stopKeyLeak);
      trigger.removeEventListener('keydown', stopKeyLeak);
      for (const { btn, fn } of targetListeners) {
        btn.removeEventListener('click', fn);
      }
      targetListeners.length = 0;
      targetButtons.clear();
      pinNodes.clear();
      trigger.remove();
      root.remove();
      releaseStyle();
    },
  };
}

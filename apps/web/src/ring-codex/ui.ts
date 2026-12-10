// Accessible #5106 Offline Ring Codex HUD + safe `createElementNS` SVG scale diagram (#2330).
// Zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, full forced-colors & Clean View support.
import {
  type CodexLandmarkView,
  formatDistanceCompact,
  formatPeriodCompact,
  type RingCodexClassEntry,
  type RingCodexSnapshot,
} from './model.ts';

export type CodexTabId = 'classes' | 'physics' | 'landmarks';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-ring-codex-style';
const styleRefCounts = new WeakMap<Document, number>();

export const RING_CODEX_CSS = `
.aw-ring-codex {
  position: fixed;
  bottom: 16px;
  right: 16px;
  left: auto;
  top: auto;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(356px, calc(100dvw - 32px));
  box-sizing: border-box;
  border-radius: 12px;
  padding: 10px 12px;
  background: rgba(11, 14, 24, 0.9);
  color: #f1f5f9;
  border: 1px solid rgba(129, 140, 248, 0.4);
  box-shadow: 0 12px 34px rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  font: 12px/1.38 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
  user-select: none;
}
.aw-ring-codex[data-open="true"],
.aw-ring-codex:has([data-open="true"]),
.aw-ring-codex:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-ring-codex[data-open='false'] .aw-rc-body {
  display: none;
}
.aw-rc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-rc-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #a5b4fc;
}
.aw-rc-toggle {
  appearance: none;
  border: 1px solid rgba(129, 140, 248, 0.42);
  background: rgba(99, 102, 241, 0.16);
  color: #e0e7ff;
  border-radius: 999px;
  padding: 3px 9px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.aw-rc-toggle:hover {
  background: rgba(99, 102, 241, 0.3);
}
.aw-rc-toggle:focus-visible,
.aw-rc-tab:focus-visible,
.aw-rc-action:focus-visible {
  outline: 2px solid #818cf8;
  outline-offset: 2px;
}
.aw-rc-toggle[aria-expanded='false'] {
  background: rgba(148, 163, 184, 0.14);
  border-color: rgba(148, 163, 184, 0.32);
  color: #cbd5e1;
}
.aw-rc-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
}
.aw-rc-tabs {
  display: flex;
  gap: 4px;
}
.aw-rc-tab {
  flex: 1;
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.25);
  background: rgba(15, 23, 42, 0.6);
  color: #cbd5e1;
  border-radius: 6px;
  padding: 4px 6px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.aw-rc-tab[aria-pressed='true'] {
  background: rgba(99, 102, 241, 0.26);
  border-color: rgba(129, 140, 248, 0.65);
  color: #e0e7ff;
  font-weight: 700;
}
.aw-rc-svg {
  width: 100%;
  height: 58px;
  display: block;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.72);
  border: 1px solid rgba(148, 163, 184, 0.22);
}
.aw-rc-scroll {
  max-height: min(38dvh, 230px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-right: 2px;
}
.aw-rc-card {
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.2);
  background: rgba(15, 23, 42, 0.56);
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.aw-rc-card[data-active='true'] {
  border-color: rgba(129, 140, 248, 0.65);
  background: rgba(49, 46, 129, 0.28);
}
.aw-rc-card-head {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  font-weight: 700;
  color: #e0e7ff;
}
.aw-rc-card-meta {
  font-size: 10px;
  color: #94a3b8;
}
.aw-rc-card-copy {
  margin: 0;
  font-size: 11px;
  color: #cbd5e1;
}
.aw-rc-row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
}
.aw-rc-label {
  color: #94a3b8;
}
.aw-rc-value {
  color: #f8fafc;
  font-weight: 600;
  text-align: right;
}
.aw-rc-action {
  appearance: none;
  border: 1px solid rgba(129, 140, 248, 0.48);
  background: rgba(99, 102, 241, 0.2);
  color: #e0e7ff;
  border-radius: 6px;
  padding: 5px 8px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.aw-rc-action:hover {
  background: rgba(99, 102, 241, 0.34);
}
.aw-rc-status {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.18);
  font-size: 11px;
  color: #cbd5e1;
}
html.aw-clean .aw-ring-codex,
body.aw-clean .aw-ring-codex,
.aw-clean .aw-ring-codex,
.aw-ui.aw-clean .aw-ring-codex,
body:has(.aw-ui.aw-clean) .aw-ring-codex {
  display: none;
}
@media (max-width: 600px) {
  .aw-ring-codex {
    top: auto;
    bottom: 16px;
    left: 10px;
    right: 10px;
    width: auto;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-ring-codex,
  .aw-rc-toggle,
  .aw-rc-tab,
  .aw-rc-action {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-ring-codex {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-rc-svg,
  .aw-rc-card,
  .aw-rc-card[data-active='true'] {
    background: Canvas;
    border-color: CanvasText;
  }
  .aw-rc-card[data-active='true'] {
    border-color: Highlight;
  }
  .aw-rc-title,
  .aw-rc-card-head,
  .aw-rc-card-meta,
  .aw-rc-card-copy,
  .aw-rc-label,
  .aw-rc-value,
  .aw-rc-status {
    color: CanvasText;
  }
  .aw-rc-toggle,
  .aw-rc-toggle:hover,
  .aw-rc-toggle[aria-expanded='false'],
  .aw-rc-tab,
  .aw-rc-action,
  .aw-rc-action:hover {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonBorder;
  }
  .aw-rc-tab[aria-pressed='true'] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-rc-toggle:focus-visible,
  .aw-rc-tab:focus-visible,
  .aw-rc-action:focus-visible {
    outline-color: Highlight;
    border-color: Highlight;
  }
}
`;

export interface RingCodexUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onToggle?: (open: boolean) => void;
  readonly onLogSighting?: () => void;
}

export interface RingCodexUiHandle {
  readonly root: HTMLElement;
  readonly svg: SVGElement;
  readonly statusEl: HTMLElement;
  isOpen(): boolean;
  setOpen(open: boolean): void;
  getTab(): CodexTabId;
  setTab(tab: CodexTabId): void;
  update(snapshot: RingCodexSnapshot): void;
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

function svgEl(
  doc: Document,
  tag: string,
  attrs: Record<string, string | number>,
  text?: string,
): SVGElement {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function ensureStyle(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (doc.getElementById?.(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = RING_CODEX_CSS;
  const target = doc.head ?? doc.documentElement ?? doc.body;
  target?.appendChild(style);
}

function clearChildren(node: Element): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function appendMetricRow(doc: Document, parent: Element, label: string, value: string): void {
  const row = el(doc, 'div', 'aw-rc-row');
  row.appendChild(el(doc, 'span', 'aw-rc-label', label));
  row.appendChild(el(doc, 'span', 'aw-rc-value', value));
  parent.appendChild(row);
}

export function createRingCodexUi(options: RingCodexUiOptions = {}): RingCodexUiHandle | null {
  const safeOpts = options && typeof options === 'object' ? options : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!doc || typeof doc.createElement !== 'function') return null;

  ensureStyle(doc);

  let open = true;
  let activeTab: CodexTabId = 'classes';
  let destroyed = false;
  let lastSnapshot: RingCodexSnapshot | null = null;
  let lastStatusText = '';

  const root = el(doc, 'aside', 'aw-ring-codex');
  root.setAttribute('aria-label', 'Ring Codex Field Guide');
  root.dataset.open = 'true';

  const stopKeyLeak = (ev: Event): void => {
    const kEv = ev as KeyboardEvent;
    if (kEv.code === 'Escape' || (kEv.code === 'BracketLeft' && kEv.altKey && kEv.shiftKey)) {
      return;
    }
    ev.stopPropagation?.();
  };
  root.addEventListener('keydown', stopKeyLeak);

  const bodyId = 'aw-ring-codex-body';
  const head = el(doc, 'div', 'aw-rc-head');
  const title = el(doc, 'h2', 'aw-rc-title', 'Ring Codex');
  const toggleBtn = el(doc, 'button', 'aw-rc-toggle', 'Hide (Alt+Shift+[)');
  toggleBtn.type = 'button';
  toggleBtn.setAttribute('aria-expanded', 'true');
  toggleBtn.setAttribute('aria-controls', bodyId);
  head.appendChild(title);
  head.appendChild(toggleBtn);
  root.appendChild(head);

  const body = el(doc, 'div', 'aw-rc-body');
  body.id = bodyId;
  root.appendChild(body);

  const tabBar = el(doc, 'div', 'aw-rc-tabs');
  const makeTabBtn = (id: CodexTabId, label: string): HTMLButtonElement => {
    const btn = el(doc, 'button', 'aw-rc-tab', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', id === activeTab ? 'true' : 'false');
    tabBar.appendChild(btn);
    return btn;
  };
  const btnClasses = makeTabBtn('classes', 'Classes');
  const btnPhysics = makeTabBtn('physics', 'Physics');
  const btnLandmarks = makeTabBtn('landmarks', 'Landmarks');
  body.appendChild(tabBar);

  const svg = svgEl(doc, 'svg', {
    class: 'aw-rc-svg',
    viewBox: '0 0 320 58',
    role: 'img',
    'aria-label': 'Active ring scale and overhead arch angle diagram',
  });
  body.appendChild(svg);

  const scrollBody = el(doc, 'div', 'aw-rc-scroll');
  body.appendChild(scrollBody);

  const logBtn = el(doc, 'button', 'aw-rc-action', 'Log Nearest Landmark');
  logBtn.type = 'button';
  body.appendChild(logBtn);

  const statusEl = el(doc, 'div', 'aw-rc-status', 'Ring Codex ready (Alt+Shift+[).');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  root.appendChild(statusEl);

  const renderSvgScale = (snap: RingCodexSnapshot): void => {
    clearChildren(svg);
    const archDeg = snap.activePhysics.archApparentDeg;
    svg.setAttribute(
      'aria-label',
      `${snap.activeClassLabel}: radius ${formatDistanceCompact(snap.activePhysics.radiusM)}, arch width ${archDeg.toFixed(2)} degrees`,
    );
    // Draw horizon baseline + overhead arch ribbon proportional to apparent angular width.
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: 12,
        y1: 48,
        x2: 308,
        y2: 48,
        stroke: 'rgba(148, 163, 184, 0.45)',
        'stroke-width': 1.2,
      }),
    );
    const ribbonW = Math.max(4, Math.min(180, Math.round(archDeg * 8)));
    const rx = Math.round(160 - ribbonW * 0.5);
    svg.appendChild(
      svgEl(doc, 'rect', {
        x: rx,
        y: 12,
        width: ribbonW,
        height: 10,
        rx: 3,
        fill: '#818cf8',
      }),
    );
    svg.appendChild(
      svgEl(
        doc,
        'text',
        { x: 10, y: 18, fill: '#94a3b8', 'font-size': 9, 'font-family': 'monospace' },
        `R=${formatDistanceCompact(snap.activePhysics.radiusM)}`,
      ),
    );
    svg.appendChild(
      svgEl(
        doc,
        'text',
        {
          x: 310,
          y: 18,
          fill: '#e0e7ff',
          'font-size': 9,
          'font-family': 'monospace',
          'text-anchor': 'end',
        },
        `ARCH ${archDeg.toFixed(2)}°`,
      ),
    );
    svg.appendChild(
      svgEl(
        doc,
        'text',
        { x: 10, y: 40, fill: '#cbd5e1', 'font-size': 9, 'font-family': 'monospace' },
        `SPIN ${snap.activePhysics.spinSpeedKms.toFixed(1)} km/s · T=${formatPeriodCompact(snap.activePhysics.rotationPeriodS)}`,
      ),
    );
  };

  const renderClassesTab = (snap: RingCodexSnapshot): void => {
    for (const entry of snap.classes as readonly RingCodexClassEntry[]) {
      const card = el(doc, 'div', 'aw-rc-card');
      const isMatch = entry.name === snap.activeClassLabel;
      card.dataset.active = isMatch ? 'true' : 'false';
      const headRow = el(doc, 'div', 'aw-rc-card-head');
      headRow.appendChild(el(doc, 'span', undefined, entry.name));
      headRow.appendChild(el(doc, 'span', undefined, formatDistanceCompact(entry.physics.radiusM)));
      card.appendChild(headRow);
      card.appendChild(
        el(doc, 'div', 'aw-rc-card-meta', `${entry.architectureLabel} · ${entry.lightSummary}`),
      );
      card.appendChild(el(doc, 'p', 'aw-rc-card-copy', entry.summary));
      scrollBody.appendChild(card);
    }
  };

  const renderPhysicsTab = (snap: RingCodexSnapshot): void => {
    const p = snap.activePhysics;
    const card = el(doc, 'div', 'aw-rc-card');
    card.dataset.active = 'true';
    const hdr = el(doc, 'div', 'aw-rc-card-head');
    hdr.appendChild(el(doc, 'span', undefined, snap.activeValid ? snap.ringName : 'Reference'));
    hdr.appendChild(el(doc, 'span', undefined, `${p.gravityG.toFixed(2)} g`));
    card.appendChild(hdr);
    appendMetricRow(
      doc,
      card,
      'Radius / Circumference',
      `${formatDistanceCompact(p.radiusM)} / ${formatDistanceCompact(p.circumferenceM)}`,
    );
    appendMetricRow(
      doc,
      card,
      'Spin Speed / Period',
      `${p.spinSpeedKms.toFixed(2)} km/s · ${formatPeriodCompact(p.rotationPeriodS)}`,
    );
    appendMetricRow(
      doc,
      card,
      'Surface Area',
      `${Math.round(p.surfaceAreaKm2).toLocaleString()} km²`,
    );
    appendMetricRow(doc, card, '100 km Horizon Rise', `${p.groundRise100KmM.toFixed(2)} m`);
    appendMetricRow(
      doc,
      card,
      'Scale H / Min Rim Wall',
      `${p.scaleHeightKm.toFixed(1)} km / ${p.minRimWallKm.toFixed(0)} km`,
    );
    appendMetricRow(
      doc,
      card,
      'Arch Width / Tree Scale',
      `${p.archApparentDeg.toFixed(2)}° · ${p.treeHeightFactor.toFixed(2)}x`,
    );
    scrollBody.appendChild(card);
  };

  const renderLandmarksTab = (snap: RingCodexSnapshot): void => {
    if (!snap.activeValid || snap.landmarks.length === 0) {
      const card = el(doc, 'div', 'aw-rc-card');
      card.appendChild(el(doc, 'p', 'aw-rc-card-copy', 'No active ring coordinates loaded.'));
      scrollBody.appendChild(card);
      return;
    }
    for (const lm of snap.landmarks as readonly CodexLandmarkView[]) {
      const card = el(doc, 'div', 'aw-rc-card');
      card.dataset.active = lm.discovered ? 'true' : 'false';
      const hdr = el(doc, 'div', 'aw-rc-card-head');
      hdr.appendChild(el(doc, 'span', undefined, lm.name));
      hdr.appendChild(
        el(doc, 'span', undefined, lm.discovered ? 'FOUND' : formatDistanceCompact(lm.distanceM)),
      );
      card.appendChild(hdr);
      card.appendChild(
        el(
          doc,
          'div',
          'aw-rc-card-meta',
          `${lm.kind} · ${Math.round(lm.bearingDeg)}° · ${formatDistanceCompact(lm.distanceM)}`,
        ),
      );
      card.appendChild(el(doc, 'p', 'aw-rc-card-copy', lm.summary));
      scrollBody.appendChild(card);
    }
  };

  const renderBody = (snap: RingCodexSnapshot): void => {
    clearChildren(scrollBody);
    renderSvgScale(snap);
    if (activeTab === 'classes') renderClassesTab(snap);
    else if (activeTab === 'physics') renderPhysicsTab(snap);
    else renderLandmarksTab(snap);

    logBtn.textContent =
      snap.nearestUndiscoveredDistanceM !== null
        ? `Log Nearest Sighting (${formatDistanceCompact(snap.nearestUndiscoveredDistanceM)})`
        : `All ${snap.totalLandmarks} Codex Landmarks Discovered`;
  };

  const setTab = (next: CodexTabId): void => {
    if (destroyed) return;
    activeTab = next;
    btnClasses.setAttribute('aria-pressed', next === 'classes' ? 'true' : 'false');
    btnPhysics.setAttribute('aria-pressed', next === 'physics' ? 'true' : 'false');
    btnLandmarks.setAttribute('aria-pressed', next === 'landmarks' ? 'true' : 'false');
    if (lastSnapshot) renderBody(lastSnapshot);
  };

  const setOpen = (next: boolean): void => {
    if (destroyed) return;
    open = Boolean(next);
    root.dataset.open = open ? 'true' : 'false';
    toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggleBtn.textContent = open ? 'Hide (Alt+Shift+[)' : 'Codex (Alt+Shift+[)';
  };

  const onToggleClick = (): void => {
    setOpen(!open);
    safeOpts.onToggle?.(open);
  };
  const onClassesClick = (): void => setTab('classes');
  const onPhysicsClick = (): void => setTab('physics');
  const onLandmarksClick = (): void => setTab('landmarks');
  const onLogClick = (): void => {
    safeOpts.onLogSighting?.();
  };

  toggleBtn.addEventListener('click', onToggleClick);
  btnClasses.addEventListener('click', onClassesClick);
  btnPhysics.addEventListener('click', onPhysicsClick);
  btnLandmarks.addEventListener('click', onLandmarksClick);
  logBtn.addEventListener('click', onLogClick);

  const update = (snapshot: RingCodexSnapshot): void => {
    if (destroyed) return;
    lastSnapshot = snapshot;
    renderBody(snapshot);
    const nextStatus = `${snapshot.activeClassLabel} · ${snapshot.discoveredCount}/${snapshot.totalLandmarks} discovered`;
    if (nextStatus !== lastStatusText) {
      lastStatusText = nextStatus;
      statusEl.textContent = nextStatus;
    }
  };

  const host = safeOpts.container ?? doc.body ?? doc.documentElement;
  host?.appendChild(root);

  return {
    root,
    svg,
    statusEl,
    isOpen: () => open,
    setOpen,
    getTab: () => activeTab,
    setTab,
    update,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      toggleBtn.removeEventListener('click', onToggleClick);
      btnClasses.removeEventListener('click', onClassesClick);
      btnPhysics.removeEventListener('click', onPhysicsClick);
      btnLandmarks.removeEventListener('click', onLandmarksClick);
      logBtn.removeEventListener('click', onLogClick);
      root.removeEventListener('keydown', stopKeyLeak);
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

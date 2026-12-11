// Top-edge azimuth compass strip & collapsible Waypoints drawer (#2282).
// #5106 compliant: 0 innerHTML, 0 !important, 0 .aw-ui[hidden], Clean View safe, refcounted CSS.
import { clamp, floorMod } from '@arcward/detmath';
import { formatDistanceM, type WaypointBearing } from './model.ts';
import { MAX_CUSTOM_WAYPOINTS } from './storage.ts';

const STYLE_ID = 'aw-waypoints-style';
const COMPASS_FOV_DEG = 140;

let styleRefCount = 0;

export const WAYPOINTS_CSS = `
.aw-waypoints-root {
  position: fixed;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  width: min(560px, calc(100dvw - 24px));
  display: grid;
  gap: 8px;
  pointer-events: none;
  font: 12px/1.35 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  color: #e2eefc;
}
.aw-waypoints-root[data-open="true"],
.aw-waypoints-root:has([data-open="true"]),
.aw-waypoints-root:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
html.aw-clean .aw-waypoints-root,
body.aw-clean .aw-waypoints-root,
.aw-ui.aw-clean .aw-waypoints-root,
.aw-clean .aw-waypoints-root,
body:has(.aw-ui.aw-clean) .aw-waypoints-root {
  display: none;
}
.aw-wp-bar {
  pointer-events: auto;
  display: grid;
  gap: 5px;
  padding: 7px 10px;
  border-radius: 10px;
  background: rgba(9, 14, 24, 0.86);
  border: 1px solid rgba(125, 211, 252, 0.28);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.4);
  backdrop-filter: blur(8px);
}
.aw-wp-tape {
  position: relative;
  height: 24px;
  overflow: hidden;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.8);
  border: 1px solid rgba(148, 163, 184, 0.22);
}
.aw-wp-center {
  position: absolute;
  left: 50%;
  top: 0;
  bottom: 0;
  width: 2px;
  transform: translateX(-50%);
  background: #38bdf8;
}
.aw-wp-marker {
  position: absolute;
  top: 3px;
  transform: translateX(-50%);
  font-size: 11px;
  line-height: 18px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid rgba(125, 211, 252, 0.52);
  white-space: nowrap;
  color: #bae6fd;
  background: rgba(15, 23, 42, 0.85);
}
.aw-wp-marker[data-kind='pin'] {
  color: #f0e442;
  border: 1px dashed rgba(240, 228, 66, 0.78);
}
.aw-wp-marker[data-locked='true'] {
  color: #08101c;
  background: #56b4e9;
  border: 2px solid #f8fafc;
  font-weight: 700;
}
.aw-wp-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.aw-wp-readout {
  font-size: 11.5px;
  color: #cbd5e1;
}
.aw-wp-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.aw-wp-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.34);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: #f1f5f9;
  font: inherit;
  font-size: 11px;
  padding: 3px 8px;
  cursor: pointer;
}
.aw-wp-btn[aria-pressed='true'],
.aw-wp-btn[aria-expanded='true'] {
  background: #38bdf8;
  color: #08101c;
  border-color: #38bdf8;
  font-weight: 700;
}
.aw-wp-btn:focus-visible,
.aw-wp-input:focus-visible {
  outline: 2px solid #7dd3fc;
  outline-offset: 2px;
}
.aw-wp-drawer {
  pointer-events: auto;
  display: grid;
  gap: 8px;
  max-height: min(62dvh, 420px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(9, 14, 24, 0.94);
  border: 1px solid rgba(125, 211, 252, 0.32);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.52);
  backdrop-filter: blur(10px);
}
.aw-wp-drawer[data-open='false'],
.aw-wp-drawer[hidden] {
  display: none;
}
.aw-wp-form {
  display: flex;
  gap: 6px;
  align-items: center;
}
.aw-wp-input {
  flex: 1 1 auto;
  min-width: 0;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(15, 23, 42, 0.9);
  color: #f8fafc;
  font: inherit;
  font-size: 11.5px;
  padding: 4px 8px;
}
.aw-wp-section-title {
  margin: 4px 0 0;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #93c5fd;
}
.aw-wp-list {
  display: grid;
  gap: 5px;
}
.aw-wp-row {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 6px;
  align-items: center;
  padding: 5px 7px;
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(148, 163, 184, 0.16);
}
.aw-wp-row[data-locked='true'] {
  border: 2px solid #56b4e9;
  background: rgba(14, 116, 144, 0.22);
}
.aw-wp-row[data-locked='true'] .aw-wp-row-title::before {
  content: '▶ ';
}
.aw-wp-row-title {
  font-weight: 700;
  color: #f8fafc;
  font-size: 11.5px;
}
.aw-wp-row-sub {
  font-size: 11px;
  color: #94a3b8;
}
.aw-wp-status {
  margin: 0;
  font-size: 11px;
  color: #a5f3fc;
}
@media (prefers-reduced-motion: reduce) {
  .aw-wp-btn,
  .aw-wp-bar,
  .aw-wp-drawer {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-wp-bar,
  .aw-wp-drawer,
  .aw-wp-row,
  .aw-wp-input {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-wp-btn {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-wp-btn:focus-visible,
  .aw-wp-input:focus-visible {
    outline: 2px solid Highlight;
  }
  .aw-wp-btn[aria-pressed='true'],
  .aw-wp-btn[aria-expanded='true'],
  .aw-wp-marker[data-locked='true'] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
`;

export interface WaypointsUiCallbacks {
  onToggleDrawer(): void;
  onDropPin(label: string): void;
  onSelectTarget(id: string): void;
  onRemovePin(id: string): void;
  onCopyUrl(shareUrl: string, label: string): void;
}

export interface WaypointsUiState {
  readonly open: boolean;
  readonly headingDeg: number;
  readonly lockedId: string | null;
  readonly bearings: readonly WaypointBearing[];
  readonly pinCount: number;
  readonly statusMessage: string;
}

export interface WaypointsUiHandle {
  readonly root: HTMLElement;
  update(state: WaypointsUiState): void;
  announce(text: string): void;
  readDraftLabel(): string;
  clearDraftLabel(): void;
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

function attachStyle(doc: Document): () => void {
  styleRefCount += 1;
  const existing = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
  if (!existing && doc.head) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = WAYPOINTS_CSS;
    doc.head.appendChild(style);
  }
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    styleRefCount = Math.max(0, styleRefCount - 1);
    if (styleRefCount === 0) {
      const node = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
      node?.remove?.();
    }
  };
}

/** Creates the top-edge azimuth compass strip + collapsible Waypoints drawer. */
export function createWaypointsUi(
  doc: Document,
  callbacks: WaypointsUiCallbacks,
): WaypointsUiHandle {
  const releaseStyle = attachStyle(doc);
  const cleanups: Array<() => void> = [];
  let destroyed = false;

  const listen = (target: EventTarget, type: string, fn: EventListener): void => {
    target.addEventListener(type, fn);
    cleanups.push(() => {
      if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(type, fn);
      }
    });
  };

  const root = el(doc, 'section', 'aw-waypoints-root');
  root.setAttribute('aria-label', 'Waypoints and azimuth compass');

  const bar = el(doc, 'div', 'aw-wp-bar');
  const tape = el(doc, 'div', 'aw-wp-tape');
  const centerTick = el(doc, 'div', 'aw-wp-center');
  tape.appendChild(centerTick);

  const meta = el(doc, 'div', 'aw-wp-meta');
  const readout = el(doc, 'span', 'aw-wp-readout', 'HDG 000° · 6 landmarks');
  const actions = el(doc, 'div', 'aw-wp-actions');

  const pinQuickBtn = el(doc, 'button', 'aw-wp-btn', 'Pin (Shift+M)');
  pinQuickBtn.type = 'button';
  pinQuickBtn.setAttribute('aria-label', 'Drop personal waypoint pin (Shift+M)');
  listen(pinQuickBtn, 'click', () => {
    callbacks.onDropPin(labelInput.value);
  });

  const toggleBtn = el(doc, 'button', 'aw-wp-btn', 'Waypoints (Alt+Shift+,)');
  toggleBtn.type = 'button';
  toggleBtn.setAttribute('aria-expanded', 'false');
  toggleBtn.setAttribute('aria-label', 'Toggle Waypoints & Landmarks drawer (Alt+Shift+,)');
  listen(toggleBtn, 'click', () => {
    callbacks.onToggleDrawer();
  });

  actions.append(pinQuickBtn, toggleBtn);
  meta.append(readout, actions);
  bar.append(tape, meta);

  const drawer = el(doc, 'div', 'aw-wp-drawer');
  drawer.setAttribute('data-open', 'false');
  drawer.hidden = true;

  const form = el(doc, 'div', 'aw-wp-form');
  const labelInput = el(doc, 'input', 'aw-wp-input');
  labelInput.type = 'text';
  labelInput.placeholder = 'Optional pin label (Shift+M)';
  labelInput.maxLength = 48;
  labelInput.setAttribute('aria-label', 'Personal waypoint label');
  const addBtn = el(doc, 'button', 'aw-wp-btn', 'Drop Pin');
  addBtn.type = 'button';
  listen(addBtn, 'click', () => {
    callbacks.onDropPin(labelInput.value);
  });
  form.append(labelInput, addBtn);

  const landmarksTitle = el(doc, 'h2', 'aw-wp-section-title', 'Curated Ring Landmarks (6)');
  const landmarksList = el(doc, 'div', 'aw-wp-list');
  const pinsTitle = el(
    doc,
    'h2',
    'aw-wp-section-title',
    `Personal Pins (0 / ${MAX_CUSTOM_WAYPOINTS})`,
  );
  const pinsList = el(doc, 'div', 'aw-wp-list');

  const statusEl = el(doc, 'p', 'aw-wp-status', '');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  drawer.append(form, landmarksTitle, landmarksList, pinsTitle, pinsList, statusEl);
  root.append(bar, drawer);
  if (doc.body && typeof doc.body.appendChild === 'function') {
    doc.body.appendChild(root);
  }

  function renderRow(b: WaypointBearing, lockedId: string | null): HTMLElement {
    const wp = b.waypoint;
    const locked = wp.id === lockedId;
    const row = el(doc, 'div', 'aw-wp-row');
    row.setAttribute('data-locked', locked ? 'true' : 'false');

    const info = el(doc, 'div');
    const title = el(doc, 'div', 'aw-wp-row-title', wp.name);
    const altSign = b.altitudeDeltaM >= 0 ? '+' : '';
    const sub = el(
      doc,
      'div',
      'aw-wp-row-sub',
      `${b.bearingDeg.toFixed(0)}° ${b.cardinal} · ${formatDistanceM(b.horizontalM)} · Δh ${altSign}${Math.round(b.altitudeDeltaM)} m · ETA ${b.etaText}`,
    );
    info.append(title, sub);

    const btns = el(doc, 'div', 'aw-wp-actions');
    const lockBtn = el(doc, 'button', 'aw-wp-btn', locked ? 'Locked' : 'Lock');
    lockBtn.type = 'button';
    lockBtn.setAttribute('aria-pressed', locked ? 'true' : 'false');
    lockBtn.addEventListener('click', () => callbacks.onSelectTarget(wp.id));

    const copyBtn = el(doc, 'button', 'aw-wp-btn', 'Copy Link');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => callbacks.onCopyUrl(b.shareUrl, wp.name));

    btns.append(lockBtn, copyBtn);
    if (wp.kind === 'pin') {
      const rmBtn = el(doc, 'button', 'aw-wp-btn', 'Remove');
      rmBtn.type = 'button';
      rmBtn.addEventListener('click', () => callbacks.onRemovePin(wp.id));
      btns.appendChild(rmBtn);
    }
    row.append(info, btns);
    return row;
  }

  return {
    root,
    update(state) {
      if (destroyed) return;
      const hdg = Math.round(floorMod(state.headingDeg, 360));
      const hdgStr = String(hdg).padStart(3, '0');
      const locked =
        state.bearings.find((b) => b.waypoint.id === state.lockedId) ?? state.bearings[0];

      readout.textContent = locked
        ? `HDG ${hdgStr}° · ${locked.waypoint.name}: ${Math.round(locked.bearingDeg)}° (${formatDistanceM(locked.horizontalM)}, ETA ${locked.etaText})`
        : `HDG ${hdgStr}° · ${state.pinCount}/${MAX_CUSTOM_WAYPOINTS} pins`;

      toggleBtn.setAttribute('aria-expanded', state.open ? 'true' : 'false');
      drawer.setAttribute('data-open', state.open ? 'true' : 'false');
      drawer.hidden = !state.open;

      // Update compass tape markers within +-COMPASS_FOV_DEG/2 window.
      const tapeChildren: HTMLElement[] = [centerTick];
      const halfFov = COMPASS_FOV_DEG * 0.5;
      for (const b of state.bearings) {
        if (Math.abs(b.relativeAngleDeg) > halfFov) continue;
        const pct = clamp(50 + (b.relativeAngleDeg / halfFov) * 46, 4, 96);
        const glyph = b.waypoint.kind === 'pin' ? '★' : '◆';
        const marker = el(doc, 'span', 'aw-wp-marker', `${glyph} ${b.waypoint.name.slice(0, 14)}`);
        marker.style.left = `${pct.toFixed(1)}%`;
        marker.setAttribute('data-kind', b.waypoint.kind);
        marker.setAttribute('data-locked', b.waypoint.id === state.lockedId ? 'true' : 'false');
        tapeChildren.push(marker);
      }
      tape.replaceChildren(...tapeChildren);

      if (state.open) {
        pinsTitle.textContent = `Personal Pins (${state.pinCount} / ${MAX_CUSTOM_WAYPOINTS})`;
        const lmRows: HTMLElement[] = [];
        const pinRows: HTMLElement[] = [];
        for (const b of state.bearings) {
          const row = renderRow(b, state.lockedId);
          if (b.waypoint.kind === 'pin') pinRows.push(row);
          else lmRows.push(row);
        }
        landmarksList.replaceChildren(...lmRows);
        if (pinRows.length === 0) {
          pinsList.replaceChildren(
            el(doc, 'div', 'aw-wp-row-sub', 'No personal pins yet — press Shift+M to mark here.'),
          );
        } else {
          pinsList.replaceChildren(...pinRows);
        }
      }
      if (state.statusMessage !== statusEl.textContent) {
        statusEl.textContent = state.statusMessage;
      }
    },
    announce(text) {
      if (!destroyed) statusEl.textContent = text;
    },
    readDraftLabel() {
      return labelInput.value;
    },
    clearDraftLabel() {
      labelInput.value = '';
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const off of cleanups.splice(0)) off();
      root.remove?.();
      releaseStyle();
    },
  };
}

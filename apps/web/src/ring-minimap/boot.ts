// Lazy-loaded Live Ringworld Orbital & O'Neill Cross-Section Mini-Map widget (`?flags=ring-minimap`, #3377, v2 #3872).
// `#5106`-clean: zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  computeMinimapSnapshot,
  createMinimapDiagram,
  formatAltitudeGravityCaption,
  isRingMinimapCleanViewActive,
  type MinimapDiagramDom,
  type MinimapSnapshot,
  RING_MINIMAP_EVENT,
  RING_MINIMAP_HOTKEY,
  shouldHandleRingMinimapEscape,
  shouldIgnoreRingMinimapHotkey,
} from './diagram.ts';

const STYLE_ID = 'aw-ring-minimap-style';
const CARD_ID = 'aw-ring-minimap-card';
const REFRESH_MS = 250;

const styleRefCounts = new WeakMap<Document, number>();

const RING_MINIMAP_CSS = `
.aw-rm-root {
  position: fixed;
  top: 112px;
  right: 372px;
  z-index: 40;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  color: #edf6ff;
  pointer-events: auto;
}
.aw-rm-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.4);
  background: rgba(10, 16, 24, 0.9);
  color: #edf6ff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  backdrop-filter: blur(8px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.32);
}
.aw-rm-trigger:hover,
.aw-rm-trigger:focus-visible {
  background: rgba(24, 38, 56, 0.96);
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
.aw-rm-card {
  width: 204px;
  max-height: calc(100vh - 220px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 10px;
  border-radius: 12px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: rgba(10, 16, 24, 0.94);
  backdrop-filter: blur(12px);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.46);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
.aw-rm-card[hidden] {
  display: none;
}
.aw-rm-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 6px;
}
.aw-rm-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #9fd0ff;
}
.aw-rm-mode-badge {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  background: #1c2a3a;
  color: #d8e6f5;
}
.aw-rm-svg {
  display: block;
  width: 148px;
  height: 148px;
}
.aw-rm-svg [hidden] {
  display: none;
}
.aw-rm-readout {
  width: 100%;
  font-size: 11px;
  font-weight: 600;
  text-align: center;
  color: #edf6ff;
}
.aw-rm-bar-wrap {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.aw-rm-bar-labels {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: #c4dcf2;
}
.aw-rm-bar-track {
  position: relative;
  width: 100%;
  height: 8px;
  border-radius: 999px;
  background: #1c2a3a;
  border: 1px solid rgba(180, 224, 255, 0.26);
}
.aw-rm-bar-marker {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: #7be0c3;
  border: 1px solid #071620;
  transform: translate(-50%, -50%);
}
.aw-rm-sub {
  width: 100%;
  font-size: 10px;
  text-align: center;
  color: #c4dcf2;
}
.aw-rm-strip-legend {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  font-size: 10px;
  color: #d8e6f5;
}
.aw-rm-strip-legend[hidden] {
  display: none;
}
.aw-rm-strip-swatches {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
}
.aw-rm-swatch-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.aw-rm-swatch-land {
  display: inline-block;
  width: 10px;
  height: 4px;
  border-radius: 2px;
  background: #3fd490;
}
.aw-rm-swatch-window {
  display: inline-block;
  width: 10px;
  height: 4px;
  border-radius: 2px;
  background: #5ce1ff;
  border-bottom: 1px dashed #dffaff;
}
.aw-rm-next-window {
  font-size: 10px;
  color: #9fd0ff;
}
.aw-rm-caption {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 5px;
  border-top: 1px solid rgba(180, 224, 255, 0.2);
  font-size: 10px;
  color: #d8e6f5;
}
.aw-rm-gen {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  font-weight: 600;
  color: #9fd0ff;
  background: #162435;
  padding: 1px 5px;
  border-radius: 4px;
  max-width: 112px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aw-rm-alt {
  font-weight: 600;
  color: #edf6ff;
  white-space: nowrap;
}
html.aw-clean .aw-rm-root,
body:has(.aw-ui.aw-clean) .aw-rm-root,
.aw-clean .aw-rm-root {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-rm-trigger,
  .aw-rm-bar-marker,
  .aw-rm-svg [data-marker="heading-cone"] {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-rm-root,
  .aw-rm-trigger,
  .aw-rm-card,
  .aw-rm-mode-badge,
  .aw-rm-bar-track,
  .aw-rm-bar-marker,
  .aw-rm-gen {
    forced-color-adjust: auto;
    box-shadow: none;
  }
  .aw-rm-card,
  .aw-rm-mode-badge,
  .aw-rm-bar-track,
  .aw-rm-gen {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-rm-title,
  .aw-rm-readout,
  .aw-rm-bar-labels,
  .aw-rm-sub,
  .aw-rm-strip-legend,
  .aw-rm-next-window,
  .aw-rm-caption,
  .aw-rm-alt {
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-rm-bar-marker {
    background: Highlight;
    border-color: CanvasText;
  }
  .aw-rm-swatch-land {
    background: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-rm-swatch-window {
    background: Highlight;
    border: 1px solid CanvasText;
  }
  .aw-rm-trigger,
  .aw-rm-trigger:hover,
  .aw-rm-trigger:focus-visible {
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-rm-trigger:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

export interface RingMinimapController {
  readonly open: boolean;
  readonly snapshot: MinimapSnapshot | null;
  setOpen(open: boolean): void;
  refresh(): MinimapSnapshot | null;
  stop(): void;
}

export interface AttachRingMinimapOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly startOpen?: boolean;
  readonly refreshMs?: number;
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate DOM, channel, or timer errors cleanly.
  }
}

function acquireStyle(doc: Document): () => void {
  if (!doc?.head || typeof doc.createElement !== 'function') return () => {};
  let owned = false;
  try {
    const prev = styleRefCounts.get(doc) ?? 0;
    styleRefCounts.set(doc, prev + 1);
    owned = true;
    const existing = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
    if (!existing) {
      const style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = RING_MINIMAP_CSS;
      doc.head.appendChild(style);
    }
  } catch {
    // Ignore style injection errors on minimal stubs.
  }
  return () => {
    if (!owned) return;
    owned = false;
    try {
      const next = Math.max(0, (styleRefCounts.get(doc) ?? 1) - 1);
      if (next === 0) {
        styleRefCounts.delete(doc);
        const el = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
        el?.remove?.();
      } else {
        styleRefCounts.set(doc, next);
      }
    } catch {
      // Ignore cleanup failures.
    }
  };
}

function readPoseAndTime(app: App): { pos: RingPos; timeS: number; yawRad?: number } {
  try {
    const cur = app?.readCurrentView?.();
    const live = app?.readLiveView?.();
    const pos = live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 2 };
    const timeS =
      cur && typeof cur.timeS === 'number' && Number.isFinite(cur.timeS) ? cur.timeS : 0;
    const rawYaw = live?.look?.[0] ?? cur?.look?.[0];
    const yawRad = typeof rawYaw === 'number' && Number.isFinite(rawYaw) ? rawYaw : undefined;
    return { pos, timeS, yawRad };
  } catch {
    return { pos: { ts0: 0, s: 0, u: 0, h: 2 }, timeS: 0 };
  }
}

interface MinimapDom {
  readonly root: HTMLElement;
  readonly trigger: HTMLButtonElement;
  readonly card: HTMLElement;
  readonly titleEl: HTMLElement;
  readonly badgeEl: HTMLElement;
  readonly diagram: MinimapDiagramDom;
  readonly readoutEl: HTMLElement;
  readonly stripLegendEl: HTMLElement;
  readonly nextWindowEl: HTMLElement;
  readonly barLeftLabel: HTMLElement;
  readonly barRightLabel: HTMLElement;
  readonly barMarker: HTMLElement;
  readonly subEl: HTMLElement;
  readonly genEl: HTMLElement;
  readonly altEl: HTMLElement;
  readonly remove: () => void;
}

function mountMinimapDom(doc: Document, onToggle: () => void): MinimapDom | null {
  if (!doc?.body || typeof doc.createElement !== 'function') return null;
  try {
    const releaseStyle = acquireStyle(doc);
    const root = doc.createElement('div');
    root.className = 'aw-rm-root';
    root.dataset.panel = 'ring-minimap';

    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'aw-rm-trigger';
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', CARD_ID);
    trigger.setAttribute('aria-keyshortcuts', RING_MINIMAP_HOTKEY);
    trigger.textContent = `Ring Map · ${RING_MINIMAP_HOTKEY}`;
    trigger.addEventListener('click', onToggle);

    const card = doc.createElement('div');
    card.id = CARD_ID;
    card.className = 'aw-rm-card';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', "Ringworld Orbital & O'Neill Cross-Section Mini-Map");

    const header = doc.createElement('div');
    header.className = 'aw-rm-header';
    const titleEl = doc.createElement('h3');
    titleEl.className = 'aw-rm-title';
    titleEl.textContent = 'Orbital Map';
    const badgeEl = doc.createElement('span');
    badgeEl.className = 'aw-rm-mode-badge';
    badgeEl.textContent = 'RING';
    header.appendChild(titleEl);
    header.appendChild(badgeEl);
    card.appendChild(header);

    const diagram = createMinimapDiagram(doc);
    card.appendChild(diagram.svg);

    const readoutEl = doc.createElement('div');
    readoutEl.className = 'aw-rm-readout';
    readoutEl.textContent = 'Az 0.0° · Day';
    card.appendChild(readoutEl);

    const stripLegendEl = doc.createElement('div');
    stripLegendEl.className = 'aw-rm-strip-legend';
    stripLegendEl.dataset.minimapLegend = 'option-b';
    stripLegendEl.hidden = true;
    const stripSwatches = doc.createElement('div');
    stripSwatches.className = 'aw-rm-strip-swatches';
    const landItem = doc.createElement('span');
    landItem.className = 'aw-rm-swatch-item';
    const landChip = doc.createElement('span');
    landChip.className = 'aw-rm-swatch-land';
    landChip.setAttribute('aria-hidden', 'true');
    const landTxt = doc.createElement('span');
    landTxt.textContent = 'Land';
    landItem.appendChild(landChip);
    landItem.appendChild(landTxt);
    const windowItem = doc.createElement('span');
    windowItem.className = 'aw-rm-swatch-item';
    const windowChip = doc.createElement('span');
    windowChip.className = 'aw-rm-swatch-window';
    windowChip.setAttribute('aria-hidden', 'true');
    const windowTxt = doc.createElement('span');
    windowTxt.textContent = '60° Glass';
    windowItem.appendChild(windowChip);
    windowItem.appendChild(windowTxt);
    stripSwatches.appendChild(landItem);
    stripSwatches.appendChild(windowItem);
    const nextWindowEl = doc.createElement('div');
    nextWindowEl.className = 'aw-rm-next-window';
    nextWindowEl.dataset.minimapCaption = 'next-window';
    stripLegendEl.appendChild(stripSwatches);
    stripLegendEl.appendChild(nextWindowEl);
    card.appendChild(stripLegendEl);

    const barWrap = doc.createElement('div');
    barWrap.className = 'aw-rm-bar-wrap';
    const barLabels = doc.createElement('div');
    barLabels.className = 'aw-rm-bar-labels';
    const barLeftLabel = doc.createElement('span');
    barLeftLabel.textContent = '-W/2 Rim';
    const barRightLabel = doc.createElement('span');
    barRightLabel.textContent = '+W/2 Rim';
    barLabels.appendChild(barLeftLabel);
    barLabels.appendChild(barRightLabel);

    const barTrack = doc.createElement('div');
    barTrack.className = 'aw-rm-bar-track';
    const barMarker = doc.createElement('div');
    barMarker.className = 'aw-rm-bar-marker';
    barMarker.dataset.marker = 'across-dot';
    barTrack.appendChild(barMarker);

    barWrap.appendChild(barLabels);
    barWrap.appendChild(barTrack);
    card.appendChild(barWrap);

    const subEl = doc.createElement('div');
    subEl.className = 'aw-rm-sub';
    subEl.textContent = 'Rim 0 m · 0 m AGL';
    card.appendChild(subEl);

    const captionEl = doc.createElement('div');
    captionEl.className = 'aw-rm-caption';
    captionEl.dataset.minimapFooter = 'caption';
    const genEl = doc.createElement('span');
    genEl.className = 'aw-rm-gen';
    genEl.dataset.minimapCaption = 'generator';
    genEl.textContent = 'ring-v1';
    const altEl = doc.createElement('span');
    altEl.className = 'aw-rm-alt';
    altEl.dataset.minimapCaption = 'altitude';
    altEl.textContent = '0 m AGL';
    captionEl.appendChild(genEl);
    captionEl.appendChild(altEl);
    card.appendChild(captionEl);

    const onKeyStop = (ev: Event) => {
      const ke = ev as KeyboardEvent;
      const isPlainCleanViewToggle =
        ke.code === 'KeyH' && !ke.altKey && !ke.shiftKey && !ke.ctrlKey && !ke.metaKey;
      if (
        ke.code === 'Escape' ||
        isPlainCleanViewToggle ||
        (ke.altKey && ke.shiftKey && !ke.ctrlKey && !ke.metaKey && ke.code === 'Digit5')
      ) {
        return;
      }
      ev.stopPropagation();
    };
    root.addEventListener('keydown', onKeyStop);

    root.appendChild(trigger);
    root.appendChild(card);
    doc.body.appendChild(root);

    return {
      root,
      trigger,
      card,
      titleEl,
      badgeEl,
      diagram,
      readoutEl,
      stripLegendEl,
      nextWindowEl,
      barLeftLabel,
      barRightLabel,
      barMarker,
      subEl,
      genEl,
      altEl,
      remove() {
        safeCall(() => trigger.removeEventListener('click', onToggle));
        safeCall(() => root.removeEventListener('keydown', onKeyStop));
        safeCall(() => root.remove());
        safeCall(releaseStyle);
      },
    };
  } catch {
    return null;
  }
}

/** Attaches the live SVG Ringworld Orbital & O'Neill Cross-Section Mini-Map cleanly to `app`. */
export function attachRingMinimap(
  app: App,
  opts: AttachRingMinimapOptions = {},
): RingMinimapController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const refreshMs =
    typeof safeOpts.refreshMs === 'number' && safeOpts.refreshMs >= 50
      ? safeOpts.refreshMs
      : REFRESH_MS;

  let stopped = false;
  let open = safeOpts.startOpen ?? true;
  let activeSpec: RingSpec | undefined = app?.spec;
  let lastSnapshot: MinimapSnapshot | null = null;
  let dom: MinimapDom | null = null;

  const emitState = (): void => {
    if (!doc || typeof doc.dispatchEvent !== 'function') return;
    try {
      const detail = { active: !stopped, open, snapshot: lastSnapshot };
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(RING_MINIMAP_EVENT, { detail }));
      } else {
        doc.dispatchEvent({ type: RING_MINIMAP_EVENT, detail } as unknown as Event);
      }
    } catch {
      // Isolate event listener errors.
    }
  };

  const applySnapshotToDom = (snap: MinimapSnapshot): void => {
    if (!dom) return;
    dom.titleEl.textContent = snap.isCylinder ? 'Cylinder Section' : 'Orbital Map';
    dom.badgeEl.textContent = snap.isCylinder
      ? snap.bandPairs > 0
        ? `${snap.bandPairs}+${snap.bandPairs} BAND`
        : 'CYLINDER'
      : 'RING';
    dom.diagram.update(snap);
    dom.readoutEl.textContent = snap.isCylinder
      ? `${snap.stripLabel} · ${snap.effectiveGravityG.toFixed(2)}g`
      : `${snap.stripLabel} · ${snap.lightingZone === 'day' ? 'Sunlit' : snap.lightingZone === 'terminator' ? 'Terminator' : 'Shadow'}`;
    const showOptionBLegend = snap.isCylinder && snap.bandPairs > 0;
    dom.stripLegendEl.hidden = !showOptionBLegend;
    dom.nextWindowEl.textContent = snap.nextWindowLabel ?? '';
    dom.barLeftLabel.textContent = snap.isCylinder ? '-W/2 Cap' : '-W/2 Rim';
    dom.barRightLabel.textContent = snap.isCylinder ? '+W/2 Cap' : '+W/2 Rim';
    if (dom.barMarker.style) {
      dom.barMarker.style.left = `${(snap.acrossNorm * 100).toFixed(1)}%`;
    }
    dom.subEl.textContent = `${snap.acrossLabel} · ${snap.altitudeLabel} AGL`;
    dom.genEl.textContent = snap.generatorId;
    dom.genEl.setAttribute('title', snap.generatorId);
    dom.altEl.textContent = formatAltitudeGravityCaption(
      snap.altitudeM,
      snap.isCylinder,
      snap.effectiveGravityG,
    );
  };

  const refresh = (): MinimapSnapshot | null => {
    if (stopped) return null;
    const spec = activeSpec ?? app?.spec;
    if (!spec) return null;
    const { pos, timeS, yawRad } = readPoseAndTime(app);
    const snap = computeMinimapSnapshot(spec, pos, timeS, yawRad);
    lastSnapshot = snap;
    if (open) {
      applySnapshotToDom(snap);
    }
    return snap;
  };

  const syncOpen = (): void => {
    if (dom) {
      dom.card.hidden = !open;
      dom.trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    if (open && lastSnapshot) {
      applySnapshotToDom(lastSnapshot);
    }
    emitState();
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    open = Boolean(next);
    if (open) refresh();
    syncOpen();
  };

  if (doc) {
    dom = mountMinimapDom(doc, () => setOpen(!open));
  }

  const offRingChange =
    typeof app?.onRingChange === 'function'
      ? app.onRingChange((update) => {
          if (stopped || !update?.spec) return;
          activeSpec = update.spec;
          refresh();
          emitState();
        })
      : undefined;

  const timer =
    typeof setInterval === 'function'
      ? setInterval(() => {
          if (!stopped && open) {
            refresh();
          }
        }, refreshMs)
      : null;

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc) return;
    if (open && shouldHandleRingMinimapEscape(ev, doc)) {
      ev.preventDefault();
      setOpen(false);
      if (!isRingMinimapCleanViewActive(doc)) {
        safeCall(() => dom?.trigger.focus?.());
      }
      return;
    }
    if (shouldIgnoreRingMinimapHotkey(ev, doc)) return;
    ev.preventDefault();
    setOpen(!open);
  };
  // Register in capture phase so Escape collapses the minimap before capture.ts consumes it,
  // while yielding to open modals, IME/editable targets, modifiers/repeats, and Clean View.
  win?.addEventListener('keydown', onKeyDown as EventListener, true);

  refresh();
  syncOpen();
  safeCall(() => obs.event('ring-minimap.attach', { mode: lastSnapshot?.mode ?? 'orbital' }));

  return {
    get open() {
      return open;
    },
    get snapshot() {
      return lastSnapshot;
    },
    setOpen,
    refresh,
    stop() {
      if (stopped) return;
      stopped = true;
      open = false;
      if (timer !== null) safeCall(() => clearInterval(timer));
      safeCall(offRingChange);
      safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener, true));
      safeCall(() => dom?.remove());
      dom = null;
      emitState();
    },
  };
}

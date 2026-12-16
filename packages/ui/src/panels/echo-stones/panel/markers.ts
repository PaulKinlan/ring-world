// Projected `.aw-echo-markers-layer` DOM & 3-pass layout-batched marker projection (#1182).
import { h, setAttr, setText } from '../../../dom.ts';
import { formatLength } from '../../../format.ts';
import { type ProjectedMarker, projectRingPosInto } from '../../waypoints/project.ts';
import {
  type EchoStonesPlaybackState,
  formatEchoMotif,
  MAX_VISIBLE_ECHO_MARKERS,
  type UiEchoStoneItem,
} from '../types.ts';

export interface EchoMarkerSlot {
  button: HTMLButtonElement;
  label: HTMLSpanElement;
  dist: HTMLSpanElement;
  stoneId: string;
  lastX: number;
  lastY: number;
  lastLabel: string;
  lastDist: string;
  lastPlaying: string;
  halfW: number;
  halfH: number;
  projX: number;
  projY: number;
  sizeDirty: boolean;
  visibleThisFrame: boolean;
}

export interface EchoMarkerPose {
  pos: { ts0: number; s: number; u: number; h: number };
  yaw: number;
  pitch: number;
  fovRad: number;
}

/** Creates the fixed marker overlay mounted on `.aw-ui` outside `.aw-panel` and pre-allocates marker slots. */
export function createEchoMarkersLayer(opts: {
  panelEl: HTMLElement;
  doc: Document;
  isDestroyed: () => boolean;
  onMarkerClick: (stoneId: string) => void;
}): { layer: HTMLDivElement; slots: EchoMarkerSlot[] } {
  const { panelEl, doc, isDestroyed, onMarkerClick } = opts;
  const slots: EchoMarkerSlot[] = [];

  // 1. Projected nearby Echo-Stone markers mounted on `.aw-ui` outside `.aw-panel`
  // (`backdrop-filter: blur(14px)` creates a containing block for `position: fixed`).
  const layer = h('div', {
    class: 'aw-echo-markers-layer',
    role: 'region',
    'aria-label': 'Nearby resonance Echo-Stones',
    hidden: true,
  });

  for (let i = 0; i < MAX_VISIBLE_ECHO_MARKERS; i++) {
    const dot = h('span', { class: 'aw-echo-marker-dot', 'aria-hidden': 'true' });
    const label = h('span', { class: 'aw-echo-marker-label' });
    const dist = h('span', { class: 'aw-echo-marker-dist' });
    const button = h(
      'button',
      {
        type: 'button',
        class: 'aw-echo-marker',
        hidden: true,
        'data-playing': 'false',
      },
      dot,
      label,
      dist,
    );
    const slot: EchoMarkerSlot = {
      button,
      label,
      dist,
      stoneId: '',
      lastX: Number.NaN,
      lastY: Number.NaN,
      lastLabel: '',
      lastDist: '',
      lastPlaying: 'false',
      halfW: 0,
      halfH: 0,
      projX: 0,
      projY: 0,
      sizeDirty: false,
      visibleThisFrame: false,
    };
    button.addEventListener('click', () => {
      if (isDestroyed() || !slot.stoneId) return;
      onMarkerClick(slot.stoneId);
    });
    slots.push(slot);
    layer.append(button);
  }

  const uiRoot = panelEl.closest('.aw-ui') ?? doc.body;
  uiRoot.append(layer);

  return { layer, slots };
}

/** Hides every marker slot and the markers overlay layer. */
export function hideEchoMarkers(
  markersLayer: HTMLDivElement | null,
  slots: readonly EchoMarkerSlot[],
): void {
  for (const slot of slots) {
    slot.button.hidden = true;
    slot.stoneId = '';
  }
  if (markersLayer) markersLayer.hidden = true;
}

/** Projects visible Echo-Stones into screen coordinates using batched write / read / write passes (#1182). */
export function projectEchoMarkers(opts: {
  active: boolean;
  stones: readonly UiEchoStoneItem[];
  playback: EchoStonesPlaybackState | null;
  markersLayer: HTMLDivElement | null;
  slots: readonly EchoMarkerSlot[];
  win: Window | null;
  readActiveView: () => boolean;
  viewScratch: {
    ts0: number;
    s: number;
    u: number;
    h: number;
    yaw: number;
    pitch: number;
    fovRad: number;
  };
  poseScratch: EchoMarkerPose;
  projScratch: ProjectedMarker;
  radiusM: number;
  circumferenceM: number | undefined;
}): void {
  const {
    active,
    stones,
    playback,
    markersLayer,
    slots,
    win,
    readActiveView,
    viewScratch,
    poseScratch,
    projScratch,
    radiusM,
    circumferenceM,
  } = opts;

  const count = Math.min(stones.length, MAX_VISIBLE_ECHO_MARKERS);
  if (!active || count === 0 || !readActiveView()) {
    hideEchoMarkers(markersLayer, slots);
    return;
  }
  if (markersLayer) markersLayer.hidden = false;

  const width = markersLayer?.clientWidth || win?.innerWidth || 1280;
  const height = markersLayer?.clientHeight || win?.innerHeight || 720;
  poseScratch.pos.ts0 = viewScratch.ts0;
  poseScratch.pos.s = viewScratch.s;
  poseScratch.pos.u = viewScratch.u;
  poseScratch.pos.h = viewScratch.h;
  poseScratch.yaw = viewScratch.yaw;
  poseScratch.pitch = viewScratch.pitch;
  poseScratch.fovRad = viewScratch.fovRad;

  // Pass 1 (write-only): project every echo-stone and update visibility/text/attrs without
  // reading layout geometry so dirty markers incur at most one batched reflow (#1182).
  let anySizeDirty = false;
  for (let i = 0; i < count; i++) {
    const item = stones[i];
    const slot = slots[i];
    if (!item || !slot) continue;
    projectRingPosInto(poseScratch, item.pos, radiusM, circumferenceM, width, height, projScratch);
    if (
      projScratch.offScreen ||
      !Number.isFinite(projScratch.distanceM) ||
      !Number.isFinite(projScratch.x) ||
      !Number.isFinite(projScratch.y)
    ) {
      slot.button.hidden = true;
      slot.stoneId = '';
      slot.visibleThisFrame = false;
      slot.sizeDirty = false;
      continue;
    }
    const wasHidden = slot.button.hidden;
    slot.button.hidden = false;
    slot.visibleThisFrame = true;
    slot.projX = projScratch.x;
    slot.projY = projScratch.y;
    slot.stoneId = item.id;
    setAttr(slot.button, 'data-echo-id', item.id);
    const playingStr = String(Boolean(playback?.active && playback.stoneId === item.id));
    if (playingStr !== slot.lastPlaying) {
      slot.lastPlaying = playingStr;
      setAttr(slot.button, 'data-playing', playingStr);
    }
    const motif = formatEchoMotif(item.timbre, item.cadence);
    const distText = formatLength(projScratch.distanceM);
    let sizeDirty = Boolean(wasHidden) || slot.halfW === 0;
    if (motif !== slot.lastLabel) {
      slot.lastLabel = motif;
      setText(slot.label, motif);
      setAttr(slot.button, 'aria-label', `Play Echo-Stone (${motif}), ${distText}`);
      sizeDirty = true;
    }
    if (distText !== slot.lastDist) {
      slot.lastDist = distText;
      setText(slot.dist, distText);
      sizeDirty = true;
    }
    slot.sizeDirty = sizeDirty;
    if (sizeDirty) anySizeDirty = true;
  }

  for (let i = count; i < slots.length; i++) {
    const slot = slots[i];
    if (slot) {
      slot.button.hidden = true;
      slot.stoneId = '';
      slot.visibleThisFrame = false;
      slot.sizeDirty = false;
    }
  }

  // Pass 2 (read-only): measure dirty marker dimensions in a single batched pass.
  if (anySizeDirty) {
    for (let i = 0; i < count; i++) {
      const slot = slots[i];
      if (!slot?.visibleThisFrame || !slot.sizeDirty) continue;
      slot.halfW = slot.button.offsetWidth * 0.5;
      slot.halfH = slot.button.offsetHeight * 0.5;
      slot.sizeDirty = false;
    }
  }

  // Pass 3 (write-only): apply clamped screen transforms without reading layout.
  for (let i = 0; i < count; i++) {
    const slot = slots[i];
    if (!slot?.visibleThisFrame) continue;
    const padX = Math.max(12, slot.halfW + 12);
    const padY = Math.max(12, slot.halfH + 12);
    const drawX =
      width > padX * 2 ? Math.max(padX, Math.min(width - padX, slot.projX)) : width * 0.5;
    const drawY =
      height > padY * 2 ? Math.max(padY, Math.min(height - padY, slot.projY)) : height * 0.5;
    if (!(Math.abs(drawX - slot.lastX) < 0.25) || !(Math.abs(drawY - slot.lastY) < 0.25)) {
      slot.lastX = drawX;
      slot.lastY = drawY;
      slot.button.dataset.x = drawX.toFixed(1);
      slot.button.dataset.y = drawY.toFixed(1);
      slot.button.style.transform = `translate3d(${drawX.toFixed(1)}px, ${drawY.toFixed(1)}px, 0) translate(-50%, -50%)`;
    }
  }
}

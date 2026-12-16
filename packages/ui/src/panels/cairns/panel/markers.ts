// Projected `.aw-cairn-markers-layer` DOM (triangle icon / off-screen arrow SVGs) and the
// 3-pass layout-batched marker projection (#1182) for Signal Cairns & Beacons.
import { h, setAttr, setText } from '../../../dom.ts';
import { formatLength } from '../../../format.ts';
import {
  type ProjectedMarker,
  projectRingPosInto,
  type ViewPose,
} from '../../waypoints/project.ts';
import { MAX_VISIBLE_CAIRN_MARKERS, markerOpacityForPatina, type UiCairnItem } from '../types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

function makeMarkerIconSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-cairn-icon');
  svg.setAttribute('aria-hidden', 'true');
  const poly = doc.createElementNS(SVG_NS, 'polygon');
  poly.setAttribute('points', '6,1 10.5,9.5 1.5,9.5');
  poly.setAttribute('fill', 'currentColor');
  svg.append(poly);
  return svg;
}

function makeArrowSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-cairn-arrow');
  svg.setAttribute('aria-hidden', 'true');
  const poly = doc.createElementNS(SVG_NS, 'polygon');
  poly.setAttribute('points', '10.5,6 2.5,1.8 4.4,6 2.5,10.2');
  poly.setAttribute('fill', 'currentColor');
  svg.append(poly);
  return svg;
}

export interface CairnMarkerSlot {
  button: HTMLButtonElement;
  icon: SVGSVGElement;
  arrow: SVGSVGElement;
  label: HTMLSpanElement;
  dist: HTMLSpanElement;
  cairnId: string;
  lastX: number;
  lastY: number;
  lastDeg: number;
  lastOff: boolean;
  lastLabel: string;
  lastDist: string;
  lastKind: string;
  lastOpacity: string;
  halfW: number;
  halfH: number;
  projX: number;
  projY: number;
  projDeg: number;
  projOff: boolean;
  sizeDirty: boolean;
  visibleThisFrame: boolean;
}

/**
 * Builds the fixed marker overlay with `MAX_VISIBLE_CAIRN_MARKERS` pre-allocated slots. The
 * caller mounts `layer` on `.aw-ui` (outside `.aw-panel`'s `backdrop-filter` containing block).
 */
export function createCairnMarkersLayer(opts: {
  doc: Document;
  isDestroyed: () => boolean;
  onMarkerClick: (cairnId: string) => void;
}): { layer: HTMLDivElement; slots: CairnMarkerSlot[] } {
  const { doc, isDestroyed, onMarkerClick } = opts;
  const slots: CairnMarkerSlot[] = [];
  const layer = h('div', {
    class: 'aw-cairn-markers-layer',
    role: 'region',
    'aria-label': 'Nearby signal cairns and beacons',
  });
  for (let i = 0; i < MAX_VISIBLE_CAIRN_MARKERS; i++) {
    const icon = makeMarkerIconSvg(doc);
    const arrow = makeArrowSvg(doc);
    arrow.setAttribute('hidden', '');
    const label = h('span', { class: 'aw-cairn-marker-label' });
    const dist = h('span', { class: 'aw-cairn-marker-dist' });
    const button = h(
      'button',
      {
        type: 'button',
        class: 'aw-cairn-marker',
        hidden: true,
        'data-offscreen': 'false',
        'data-kind': 'trail',
      },
      icon,
      arrow,
      label,
      dist,
    );
    const slot: CairnMarkerSlot = {
      button,
      icon,
      arrow,
      label,
      dist,
      cairnId: '',
      lastX: Number.NaN,
      lastY: Number.NaN,
      lastDeg: Number.NaN,
      lastOff: false,
      lastLabel: '',
      lastDist: '',
      lastKind: 'trail',
      lastOpacity: '',
      halfW: 0,
      halfH: 0,
      projX: 0,
      projY: 0,
      projDeg: 0,
      projOff: false,
      sizeDirty: false,
      visibleThisFrame: false,
    };
    button.addEventListener('click', () => {
      if (isDestroyed() || !slot.cairnId) return;
      onMarkerClick(slot.cairnId);
    });
    slots.push(slot);
    layer.append(button);
  }
  return { layer, slots };
}

/** Hides every marker slot and clears its bound cairn id. */
export function hideAllCairnMarkers(slots: readonly CairnMarkerSlot[]): void {
  for (const slot of slots) {
    slot.button.hidden = true;
    slot.cairnId = '';
  }
}

/** Projects the first `count` cairns with batched write / read / write passes (#1182). */
export function projectCairnMarkers(opts: {
  slots: readonly CairnMarkerSlot[];
  cairns: readonly UiCairnItem[];
  count: number;
  pose: ViewPose;
  radiusM: number;
  circumferenceM: number | undefined;
  width: number;
  height: number;
  projScratch: ProjectedMarker;
}): void {
  const { slots, cairns, count, pose, radiusM, circumferenceM, width, height, projScratch } = opts;

  // Pass 1 (write-only): project every cairn and update visibility/text/attrs without
  // reading layout geometry so dirty markers incur at most one batched reflow (#1182).
  let anySizeDirty = false;
  for (let i = 0; i < count; i++) {
    const item = cairns[i];
    const slot = slots[i];
    if (!item || !slot) continue;
    projectRingPosInto(pose, item.pos, radiusM, circumferenceM, width, height, projScratch);
    if (
      !Number.isFinite(projScratch.distanceM) ||
      !Number.isFinite(projScratch.x) ||
      !Number.isFinite(projScratch.y)
    ) {
      slot.button.hidden = true;
      slot.cairnId = '';
      slot.visibleThisFrame = false;
      slot.sizeDirty = false;
      continue;
    }
    const wasHidden = slot.button.hidden;
    slot.button.hidden = false;
    slot.visibleThisFrame = true;
    slot.projX = projScratch.x;
    slot.projY = projScratch.y;
    slot.projDeg = Number.isFinite(projScratch.arrowDeg) ? projScratch.arrowDeg : 0;
    slot.projOff = projScratch.offScreen;
    slot.cairnId = item.id;
    setAttr(slot.button, 'data-cairn-id', item.id);
    if (item.kind !== slot.lastKind) {
      slot.lastKind = item.kind;
      setAttr(slot.button, 'data-kind', item.kind);
    }
    const opacity = String(markerOpacityForPatina(item.patina, item.kind));
    if (opacity !== slot.lastOpacity) {
      slot.lastOpacity = opacity;
      slot.button.style.opacity = opacity;
    }
    const distText = formatLength(projScratch.distanceM);
    let sizeDirty = Boolean(wasHidden) || slot.halfW === 0;
    if (item.label !== slot.lastLabel) {
      slot.lastLabel = item.label;
      setText(slot.label, item.label);
      setAttr(
        slot.button,
        'aria-label',
        `${item.kind === 'beacon' ? 'Signal Beacon' : 'Trail Cairn'}: ${item.label}, ${distText}`,
      );
      sizeDirty = true;
    }
    if (distText !== slot.lastDist) {
      slot.lastDist = distText;
      setText(slot.dist, distText);
      sizeDirty = true;
    }
    if (projScratch.offScreen !== slot.lastOff) {
      slot.lastOff = projScratch.offScreen;
      setAttr(slot.button, 'data-offscreen', String(projScratch.offScreen));
      slot.icon.toggleAttribute('hidden', projScratch.offScreen);
      slot.arrow.toggleAttribute('hidden', !projScratch.offScreen);
      sizeDirty = true;
    }
    slot.sizeDirty = sizeDirty;
    if (sizeDirty) anySizeDirty = true;
  }

  for (let i = count; i < slots.length; i++) {
    const slot = slots[i];
    if (slot) {
      slot.button.hidden = true;
      slot.cairnId = '';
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
    if (slot.projOff && !(Math.abs(slot.projDeg - slot.lastDeg) < 0.5)) {
      slot.lastDeg = slot.projDeg;
      slot.arrow.style.transform = `rotate(${slot.projDeg.toFixed(1)}deg)`;
    }
    if (!(Math.abs(drawX - slot.lastX) < 0.25) || !(Math.abs(drawY - slot.lastY) < 0.25)) {
      slot.lastX = drawX;
      slot.lastY = drawY;
      slot.button.dataset.x = drawX.toFixed(1);
      slot.button.dataset.y = drawY.toFixed(1);
      slot.button.style.transform = `translate3d(${drawX.toFixed(1)}px, ${drawY.toFixed(1)}px, 0) translate(-50%, -50%)`;
    }
  }
}

// Projected `.aw-artifact-markers-layer` DOM (diamond icon / off-screen arrow SVGs) and the
// 3-pass layout-batched marker projection (#1182) for Physical World Artifacts.
import { h, setText } from '../../../dom.ts';
import { formatLength } from '../../../format.ts';
import {
  DEFAULT_MARKER_MARGIN_PX,
  type ProjectedMarker,
  projectRingPosInto,
  type ViewPose,
} from '../../waypoints/project.ts';
import {
  artifactMarkerOpacityForPatina,
  MAX_VISIBLE_ARTIFACT_MARKERS,
  type UiArtifactItem,
} from '../types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface ArtifactMarkerSlot {
  button: HTMLButtonElement;
  icon: SVGSVGElement;
  arrow: SVGSVGElement;
  label: HTMLSpanElement;
  dist: HTMLSpanElement;
  artifactId: string;
  lastX: number;
  lastY: number;
  lastDeg: number;
  lastOff: boolean;
  lastLabel: string;
  lastDist: string;
  lastKind: string;
  lastAudible: string;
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

export function makeArtifactIconSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-artifact-icon');
  svg.setAttribute('aria-hidden', 'true');
  const diamond = doc.createElementNS(SVG_NS, 'polygon');
  diamond.setAttribute('points', '6,1 10.5,6 6,11 1.5,6');
  diamond.setAttribute('fill', 'currentColor');
  svg.append(diamond);
  return svg;
}

export function makeArrowSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-artifact-arrow');
  svg.setAttribute('aria-hidden', 'true');
  const poly = doc.createElementNS(SVG_NS, 'polygon');
  poly.setAttribute('points', '10.5,6 2.5,1.8 4.4,6 2.5,10.2');
  poly.setAttribute('fill', 'currentColor');
  svg.append(poly);
  return svg;
}

/**
 * Builds the fixed marker overlay with `MAX_VISIBLE_ARTIFACT_MARKERS` pre-allocated slots. The
 * caller mounts `layer` on `.aw-ui` (outside `.aw-panel`'s `backdrop-filter` containing block).
 */
export function createArtifactMarkersLayer(opts: {
  doc: Document;
  isDestroyed: () => boolean;
  onMarkerClick: (artifactId: string) => void;
}): { layer: HTMLDivElement; slots: ArtifactMarkerSlot[] } {
  const { doc, isDestroyed, onMarkerClick } = opts;
  const slots: ArtifactMarkerSlot[] = [];
  const layer = h('div', {
    class: 'aw-artifact-markers-layer',
    role: 'region',
    'aria-label': 'Nearby river bottles and wind chimes',
  });
  for (let i = 0; i < MAX_VISIBLE_ARTIFACT_MARKERS; i++) {
    const icon = makeArtifactIconSvg(doc);
    const arrow = makeArrowSvg(doc);
    arrow.setAttribute('hidden', '');
    const label = h('span', { class: 'aw-artifact-marker-label' });
    const dist = h('span', { class: 'aw-artifact-marker-dist' });
    const button = h(
      'button',
      {
        type: 'button',
        class: 'aw-artifact-marker',
        hidden: true,
        'data-offscreen': 'false',
      },
      icon,
      arrow,
      label,
      dist,
    );
    const slot: ArtifactMarkerSlot = {
      button,
      icon,
      arrow,
      label,
      dist,
      artifactId: '',
      lastX: Number.NaN,
      lastY: Number.NaN,
      lastDeg: Number.NaN,
      lastOff: false,
      lastLabel: '',
      lastDist: '',
      lastKind: '',
      lastAudible: '',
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
      if (isDestroyed() || !slot.artifactId) return;
      onMarkerClick(slot.artifactId);
    });
    layer.append(button);
    slots.push(slot);
  }
  return { layer, slots };
}

/** Projects artifacts into screen space with batched write / read / write passes (#1182). */
export function projectArtifactMarkers(opts: {
  slots: readonly ArtifactMarkerSlot[];
  artifacts: readonly UiArtifactItem[];
  audibleChimeId: string | null;
  pose: ViewPose | null;
  radiusM: number;
  circumferenceM: number;
  widthPx: number;
  heightPx: number;
  projScratch: ProjectedMarker;
}): void {
  const {
    slots,
    artifacts,
    audibleChimeId,
    pose,
    radiusM,
    circumferenceM,
    widthPx,
    heightPx,
    projScratch,
  } = opts;
  const count = Math.min(slots.length, artifacts.length);
  // Pass 1 (write-only): project artifacts and update DOM text/visibility/attrs before
  // measuring geometry so dirty markers incur at most one batched reflow and measure after
  // label/distance updates (#1182).
  let anySizeDirty = false;
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (!slot) continue;
    if (i >= count || !pose) {
      if (!slot.button.hidden) slot.button.hidden = true;
      slot.visibleThisFrame = false;
      slot.sizeDirty = false;
      continue;
    }
    const item = artifacts[i];
    if (!item) {
      slot.visibleThisFrame = false;
      slot.sizeDirty = false;
      continue;
    }
    slot.artifactId = item.id;
    projectRingPosInto(
      pose,
      item.pos,
      radiusM,
      circumferenceM,
      widthPx,
      heightPx,
      projScratch,
      DEFAULT_MARKER_MARGIN_PX,
    );
    const wasHidden = slot.button.hidden;
    if (wasHidden) {
      slot.button.hidden = false;
      slot.halfW = 0;
      slot.halfH = 0;
    }
    slot.visibleThisFrame = true;
    slot.projX = projScratch.x;
    slot.projY = projScratch.y;
    slot.projDeg = projScratch.arrowDeg;
    slot.projOff = projScratch.offScreen;

    let sizeDirty = Boolean(wasHidden) || slot.halfW === 0;
    if (slot.lastKind !== item.kind) {
      slot.lastKind = item.kind;
      slot.button.dataset.kind = item.kind;
    }
    const audibleStr = String(Boolean(item.audible) || item.id === audibleChimeId);
    if (slot.lastAudible !== audibleStr) {
      slot.lastAudible = audibleStr;
      slot.button.dataset.audible = audibleStr;
    }
    if (slot.lastLabel !== item.label) {
      slot.lastLabel = item.label;
      setText(slot.label, item.label);
      sizeDirty = true;
    }
    const dText = Number.isFinite(projScratch.distanceM) ? formatLength(projScratch.distanceM) : '';
    if (slot.lastDist !== dText) {
      slot.lastDist = dText;
      setText(slot.dist, dText);
      sizeDirty = true;
    }
    const opacity = String(artifactMarkerOpacityForPatina(item.patina, item.kind));
    if (slot.lastOpacity !== opacity) {
      slot.lastOpacity = opacity;
      slot.button.style.opacity = opacity;
    }
    if (slot.lastOff !== projScratch.offScreen) {
      slot.lastOff = projScratch.offScreen;
      slot.button.dataset.offscreen = String(projScratch.offScreen);
      if (projScratch.offScreen) {
        slot.arrow.removeAttribute('hidden');
        slot.icon.setAttribute('hidden', '');
      } else {
        slot.arrow.setAttribute('hidden', '');
        slot.icon.removeAttribute('hidden');
      }
      sizeDirty = true;
    }
    slot.sizeDirty = sizeDirty;
    if (sizeDirty) anySizeDirty = true;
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

  // Pass 3 (write-only): apply screen transforms without reading layout.
  for (let i = 0; i < count; i++) {
    const slot = slots[i];
    if (!slot?.visibleThisFrame) continue;
    if (!Number.isFinite(slot.projX) || !Number.isFinite(slot.projY)) {
      slot.button.hidden = true;
      continue;
    }
    const tx = Math.round(slot.projX - slot.halfW);
    const ty = Math.round(slot.projY - slot.halfH);
    if (tx !== slot.lastX || ty !== slot.lastY) {
      slot.lastX = tx;
      slot.lastY = ty;
      slot.button.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
    }
    if (slot.projOff) {
      const deg = Number.isFinite(slot.projDeg) ? Math.round(slot.projDeg) : 0;
      if (deg !== slot.lastDeg) {
        slot.lastDeg = deg;
        slot.arrow.style.transform = `rotate(${deg}deg)`;
      }
    }
  }
}

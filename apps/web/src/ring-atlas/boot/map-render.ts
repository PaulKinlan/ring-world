// Interactive Ring & O'Neill strip SVG map renderer for `?flags=ring-atlas` (`#6926`).
import { floorMod, type RingSpec } from '@arcward/core';
import {
  ATLAS_MARKER_PALETTE,
  buildSvgMarkerSpec,
} from '../../a11y-settings/colorblind-palette.ts';
import type { AtlasJourneyController } from '../journey-ui.ts';
import {
  type AtlasLandmarkFilter,
  buildAtlasLandmarks,
  describeAtlasStrips,
  filterAtlasLandmarks,
  isAtlasCoordinateOnWindowStrip,
} from '../types.ts';
import type { AtlasDomRefs, AtlasExplorerPose, AtlasTargetCoord } from './types.ts';
import { activeCircM, coordToSvgXY, createSvgEl, MAP_H, MAP_W } from './utils.ts';

interface RenderAtlasMapParams {
  readonly doc: Document | null;
  readonly spec: RingSpec | undefined;
  readonly pose: AtlasExplorerPose;
  readonly landmarkFilter: AtlasLandmarkFilter;
  readonly landmarkQuery: string;
  readonly selectedTarget: AtlasTargetCoord | null;
  readonly journeyCtrl: AtlasJourneyController | null;
  readonly refs: Pick<
    AtlasDomRefs,
    'mapSvgEl' | 'mapLegendEl' | 'mapSectorSummaryEl' | 'mapReadoutEl'
  >;
}

/** Rebuilds the strip map SVG, landmark pins, explorer/target markers, legend, and readout. */
export function renderAtlasMap(params: RenderAtlasMapParams): void {
  const { doc, spec, pose, landmarkFilter, landmarkQuery, selectedTarget, journeyCtrl, refs } =
    params;
  const { mapSvgEl, mapLegendEl, mapSectorSummaryEl, mapReadoutEl } = refs;
  if (!doc || !mapSvgEl) return;

  mapSvgEl.replaceChildren();
  const svgEl = (tag: string, attrs: Record<string, string | number>): Element =>
    createSvgEl(doc, tag, attrs);

  const strips = describeAtlasStrips(spec);
  const circ = activeCircM(spec);
  const explorerStripIdx =
    strips.length >= 2
      ? Math.floor((floorMod(pose.s, circ) / circ) * strips.length) % strips.length
      : -1;

  if (strips.length >= 2) {
    for (const seg of strips) {
      const x = seg.startFrac * MAP_W;
      const w = (seg.endFrac - seg.startFrac) * MAP_W;
      const isCurrentSector = seg.index === explorerStripIdx;
      mapSvgEl.appendChild(
        svgEl('rect', {
          x: x.toFixed(2),
          y: 0,
          width: w.toFixed(2),
          height: MAP_H,
          fill: seg.kind === 'window' ? '#102a48' : '#14332a',
          stroke: isCurrentSector ? '#fde68a' : seg.kind === 'window' ? '#38bdf8' : '#34d399',
          'stroke-opacity': isCurrentSector ? '0.9' : seg.kind === 'window' ? '0.45' : '0.32',
          'stroke-width': isCurrentSector ? 2 : 1,
          'data-strip-kind': seg.kind,
          'data-strip-label': seg.label,
          'data-strip-sector': `${seg.kind}-${seg.pairNumber}`,
        }),
      );
      if (seg.kind === 'window') {
        mapSvgEl.appendChild(
          svgEl('line', {
            x1: x.toFixed(2),
            y1: 0,
            x2: (x + w).toFixed(2),
            y2: MAP_H,
            stroke: '#7dd3fc',
            'stroke-opacity': '0.28',
            'stroke-width': 1.2,
            'stroke-dasharray': '4 3',
          }),
        );
      }
      const txt = svgEl('text', {
        x: (x + w / 2).toFixed(1),
        y: 16,
        'text-anchor': 'middle',
        fill: seg.kind === 'window' ? '#bae6fd' : '#a7f3d0',
        'font-size': 11,
        'font-weight': 700,
      });
      txt.textContent = seg.label;
      mapSvgEl.appendChild(txt);

      const sub = svgEl('text', {
        x: (x + w / 2).toFixed(1),
        y: MAP_H - 8,
        'text-anchor': 'middle',
        fill: seg.kind === 'window' ? '#7dd3fc' : '#6ee7b7',
        'font-size': 9.5,
        'font-weight': 600,
      });
      sub.textContent = seg.sectorLabel;
      mapSvgEl.appendChild(sub);
    }
  } else {
    mapSvgEl.appendChild(
      svgEl('rect', {
        x: 0,
        y: 0,
        width: MAP_W,
        height: MAP_H,
        fill: '#112236',
      }),
    );
  }

  // Centerline reference tick
  mapSvgEl.appendChild(
    svgEl('line', {
      x1: 0,
      y1: MAP_H / 2,
      x2: MAP_W,
      y2: MAP_H / 2,
      stroke: '#94a3b8',
      'stroke-opacity': '0.3',
      'stroke-dasharray': '4 4',
    }),
  );

  // Filtered landmark pins on the strip map
  const visibleLandmarks = filterAtlasLandmarks(
    buildAtlasLandmarks(spec),
    landmarkFilter,
    landmarkQuery,
  );
  for (const lm of visibleLandmarks) {
    const pt = coordToSvgXY(spec, lm.s, lm.u);
    const tok =
      lm.category === 'strips'
        ? ATLAS_MARKER_PALETTE.stripLandmark
        : ATLAS_MARKER_PALETTE.featureLandmark;
    const geom = buildSvgMarkerSpec(tok.shape, pt.x, pt.y, tok.size);
    const pin = svgEl(geom.tag, {
      ...geom.attrs,
      fill: tok.hex,
      stroke: tok.stroke,
      'stroke-width': tok.strokeWidth,
      'data-atlas-marker': 'landmark',
      'data-marker-shape': tok.shape,
      'data-landmark-id': lm.id,
    });
    const pinTitle = svgEl('title', {});
    pinTitle.textContent = `${tok.glyph} ${lm.title}`;
    pin.appendChild(pinTitle);
    mapSvgEl.appendChild(pin);
  }

  const exp = coordToSvgXY(spec, pose.s, pose.u);
  const expTok = ATLAS_MARKER_PALETTE.explorer;
  const expGeom = buildSvgMarkerSpec(expTok.shape, exp.x, exp.y, expTok.size);
  const expEl = svgEl(expGeom.tag, {
    ...expGeom.attrs,
    fill: expTok.hex,
    stroke: expTok.stroke,
    'stroke-width': expTok.strokeWidth,
    'data-atlas-marker': 'explorer',
    'data-marker-shape': expTok.shape,
  });
  const expTitle = svgEl('title', {});
  expTitle.textContent = `${expTok.glyph} Explorer position`;
  expEl.appendChild(expTitle);
  mapSvgEl.appendChild(expEl);

  journeyCtrl?.drawOnSvgMap(
    mapSvgEl,
    (tag, attrs) => createSvgEl(doc, tag, attrs),
    (sVal, uVal) => coordToSvgXY(spec, sVal, uVal),
    circ,
    MAP_W,
  );

  const targetTok = ATLAS_MARKER_PALETTE.target;
  const targetPt = selectedTarget
    ? coordToSvgXY(spec, selectedTarget.s, selectedTarget.u)
    : { x: 0, y: 0 };
  const targetGeom = buildSvgMarkerSpec(targetTok.shape, targetPt.x, targetPt.y, targetTok.size);
  const targetAttrs: Record<string, string | number> = selectedTarget
    ? {
        ...targetGeom.attrs,
        fill: targetTok.hex,
        stroke: targetTok.stroke,
        'stroke-width': targetTok.strokeWidth,
        'data-atlas-marker': 'target',
        'data-marker-shape': targetTok.shape,
      }
    : {
        ...targetGeom.attrs,
        fill: targetTok.hex,
        stroke: targetTok.stroke,
        'stroke-width': targetTok.strokeWidth,
        'data-atlas-marker': 'target',
        'data-marker-shape': targetTok.shape,
        hidden: '',
        display: 'none',
      };
  const targetEl = svgEl(targetGeom.tag, targetAttrs);
  const targetTitle = svgEl('title', {});
  targetTitle.textContent = `${targetTok.glyph} Selected warp target`;
  targetEl.appendChild(targetTitle);
  mapSvgEl.appendChild(targetEl);

  if (mapLegendEl) {
    mapLegendEl.hidden = strips.length < 2;
  }
  if (mapSectorSummaryEl) {
    if (strips.length >= 2) {
      const pairs = Math.floor(strips.length / 2);
      mapSectorSummaryEl.hidden = false;
      mapSectorSummaryEl.textContent = `O'Neill ${pairs}+${pairs} Sectors: ${pairs} Land Strips (L1–L${pairs}) · ${pairs} Glass Window Strips (W1–W${pairs}) — glass clicks safely nudge onto solid land in walk mode.`;
    } else {
      mapSectorSummaryEl.hidden = true;
    }
  }
  if (mapReadoutEl) {
    const stripNote =
      strips.length >= 2
        ? isAtlasCoordinateOnWindowStrip(spec, pose.s)
          ? ' · Window Strip'
          : ' · Land Strip'
        : '';
    mapReadoutEl.textContent = `Explorer: s ${Math.round(pose.s)} m · u ${Math.round(pose.u)} m · h ${Math.round(pose.h)} m${stripNote}`;
  }
}

import {
  GOLDEN_SPIRAL_DIVIDERS,
  GOLDEN_SPIRAL_PATH_D,
  GOLDEN_SPIRAL_VIEWBOX,
  HORIZON_CROSSHAIR_LINES,
  HORIZON_CROSSHAIR_RING_R,
  RULE_OF_THIRDS_LINES,
} from '../model.ts';
import { SVG_NS, safeCall } from './types.ts';

function createSvgEl(doc: Document, tag: string, attrs: Record<string, string | number>): Element {
  const el =
    typeof doc.createElementNS === 'function'
      ? doc.createElementNS(SVG_NS, tag)
      : doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

export function setSvgVisibility(svg: Element, visible: boolean): void {
  if (visible) {
    svg.removeAttribute('hidden');
    svg.removeAttribute('display');
  } else {
    svg.setAttribute('hidden', '');
    svg.setAttribute('display', 'none');
  }
}

export function buildRuleOfThirdsSvg(doc: Document): Element {
  const svg = createSvgEl(doc, 'svg', {
    class: 'aw-ps-guide-svg',
    viewBox: '0 0 1000 1000',
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
    'data-guide-svg': 'thirds',
  });
  for (const line of RULE_OF_THIRDS_LINES) {
    svg.appendChild(
      createSvgEl(doc, 'line', {
        x1: line.x1,
        y1: line.y1,
        x2: line.x2,
        y2: line.y2,
        stroke: 'rgba(237, 246, 255, 0.58)',
        'stroke-width': 2,
        'vector-effect': 'non-scaling-stroke',
      }),
    );
  }
  setSvgVisibility(svg, false);
  return svg;
}

export function buildGoldenSpiralSvg(doc: Document): Element {
  const svg = createSvgEl(doc, 'svg', {
    class: 'aw-ps-guide-svg',
    viewBox: GOLDEN_SPIRAL_VIEWBOX,
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
    'data-guide-svg': 'golden-spiral',
  });
  for (const d of GOLDEN_SPIRAL_DIVIDERS) {
    svg.appendChild(
      createSvgEl(doc, 'line', {
        x1: d.x1,
        y1: d.y1,
        x2: d.x2,
        y2: d.y2,
        stroke: 'rgba(237, 246, 255, 0.34)',
        'stroke-width': 1.5,
        'vector-effect': 'non-scaling-stroke',
      }),
    );
  }
  svg.appendChild(
    createSvgEl(doc, 'path', {
      d: GOLDEN_SPIRAL_PATH_D,
      fill: 'none',
      stroke: 'rgba(123, 224, 195, 0.85)',
      'stroke-width': 2.5,
      'vector-effect': 'non-scaling-stroke',
    }),
  );
  setSvgVisibility(svg, false);
  return svg;
}

export function buildHorizonCrosshairSvg(doc: Document): Element {
  const svg = createSvgEl(doc, 'svg', {
    class: 'aw-ps-guide-svg',
    viewBox: '0 0 1000 1000',
    preserveAspectRatio: 'xMidYMid meet',
    'aria-hidden': 'true',
    'data-guide-svg': 'horizon-crosshair',
  });
  for (const line of HORIZON_CROSSHAIR_LINES) {
    svg.appendChild(
      createSvgEl(doc, 'line', {
        x1: line.x1,
        y1: line.y1,
        x2: line.x2,
        y2: line.y2,
        stroke: 'rgba(237, 246, 255, 0.62)',
        'stroke-width': 1.8,
        'vector-effect': 'non-scaling-stroke',
      }),
    );
  }
  svg.appendChild(
    createSvgEl(doc, 'circle', {
      cx: 500,
      cy: 500,
      r: HORIZON_CROSSHAIR_RING_R,
      fill: 'none',
      stroke: 'rgba(123, 224, 195, 0.82)',
      'stroke-width': 2,
      'vector-effect': 'non-scaling-stroke',
    }),
  );
  setSvgVisibility(svg, false);
  return svg;
}

export function triggerCanvasPngDownload(
  doc: Document,
  canvas: HTMLCanvasElement,
  filename: string,
): void {
  if (typeof canvas.toBlob !== 'function' || typeof URL?.createObjectURL !== 'function') return;
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    try {
      const a = doc.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
    } finally {
      setTimeout(() => safeCall(() => URL.revokeObjectURL(url)), 1500);
    }
  }, 'image/png');
}

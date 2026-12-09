// Safe zero-`innerHTML` procedural `<svg>` vector renderer for `[0, 1]^2` `UiGlyphStroke`
// primitives (`line`, `arc`, `dot`) in the Builders' Script Decoder (#1297).
import type { UiGlyphStroke } from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const VIEWBOX_SIZE = 64;
const PAD = 8;
const SPAN = VIEWBOX_SIZE - PAD * 2;

function toViewCoord(norm: number): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(norm) ? norm : 0.5));
  return PAD + clamped * SPAN;
}

/** Converts an arc stroke `(cx, cy, r, startRad, endRad)` inside `[0, 1]^2` to a finite SVG path `d`. */
export function buildGlyphArcPath(
  cxNorm: number,
  cyNorm: number,
  rNorm: number,
  startRad: number,
  endRad: number,
): string {
  if (!Number.isFinite(cxNorm + cyNorm + rNorm + startRad + endRad) || rNorm <= 0) {
    return '';
  }
  const cx = toViewCoord(cxNorm);
  const cy = toViewCoord(cyNorm);
  const r = Math.max(1, Math.min(SPAN, rNorm * SPAN));
  let delta = endRad - startRad;
  if (Math.abs(delta) < 1e-4) return '';

  // Full circle: split into two semicircles so SVG arc start != end.
  if (Math.abs(delta) >= Math.PI * 2 - 1e-3) {
    const x0 = cx + r;
    const x1 = cx - r;
    return `M${x0.toFixed(2)},${cy.toFixed(2)} A${r.toFixed(2)},${r.toFixed(2)} 0 1 1 ${x1.toFixed(2)},${cy.toFixed(2)} A${r.toFixed(2)},${r.toFixed(2)} 0 1 1 ${x0.toFixed(2)},${cy.toFixed(2)}`;
  }

  // Clamp sweep inside (-2pi, 2pi) preserving direction.
  if (delta > Math.PI * 2) delta %= Math.PI * 2;
  if (delta < -Math.PI * 2) delta %= Math.PI * 2;

  const endEff = startRad + delta;
  const x1 = cx + r * Math.cos(startRad);
  const y1 = cy + r * Math.sin(startRad);
  const x2 = cx + r * Math.cos(endEff);
  const y2 = cy + r * Math.sin(endEff);
  const largeArc = Math.abs(delta) > Math.PI ? 1 : 0;
  const sweep = delta >= 0 ? 1 : 0;
  return `M${x1.toFixed(2)},${y1.toFixed(2)} A${r.toFixed(2)},${r.toFixed(2)} 0 ${largeArc} ${sweep} ${x2.toFixed(2)},${y2.toFixed(2)}`;
}

/**
 * Renders normalized `[0, 1]^2` `UiGlyphStroke` primitives into a safe `<svg>` DOM tree
 * using pure `createElementNS` (strictly zero `innerHTML`).
 */
export function renderGlyphSvg(
  doc: Document,
  strokes: readonly UiGlyphStroke[],
  opts: { readonly sizePx?: number; readonly className?: string } = {},
): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`);
  svg.setAttribute('aria-hidden', 'true');
  if (typeof opts?.className === 'string' && opts.className) {
    svg.setAttribute('class', opts.className);
  }
  if (typeof opts?.sizePx === 'number' && Number.isFinite(opts.sizePx) && opts.sizePx > 0) {
    svg.setAttribute('width', String(opts.sizePx));
    svg.setAttribute('height', String(opts.sizePx));
  }

  let drawn = 0;
  const list = Array.isArray(strokes) ? strokes : [];
  for (const stroke of list) {
    if (!stroke || typeof stroke !== 'object') continue;
    if (stroke.kind === 'line') {
      if (!Number.isFinite(stroke.x1 + stroke.y1 + stroke.x2 + stroke.y2)) continue;
      const x1 = toViewCoord(stroke.x1);
      const y1 = toViewCoord(stroke.y1);
      const x2 = toViewCoord(stroke.x2);
      const y2 = toViewCoord(stroke.y2);
      if (Math.hypot(x2 - x1, y2 - y1) < 0.25) continue;
      const line = doc.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', x1.toFixed(2));
      line.setAttribute('y1', y1.toFixed(2));
      line.setAttribute('x2', x2.toFixed(2));
      line.setAttribute('y2', y2.toFixed(2));
      line.setAttribute('stroke', 'currentColor');
      line.setAttribute('stroke-width', '3.2');
      line.setAttribute('stroke-linecap', 'round');
      svg.append(line);
      drawn++;
    } else if (stroke.kind === 'arc') {
      const d = buildGlyphArcPath(stroke.cx, stroke.cy, stroke.r, stroke.startRad, stroke.endRad);
      if (!d) continue;
      const path = doc.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '3.2');
      path.setAttribute('stroke-linecap', 'round');
      svg.append(path);
      drawn++;
    } else if (stroke.kind === 'dot') {
      if (!Number.isFinite(stroke.cx + stroke.cy + stroke.r) || stroke.r <= 0) continue;
      const cx = toViewCoord(stroke.cx);
      const cy = toViewCoord(stroke.cy);
      const r = Math.max(1.8, Math.min(12, stroke.r * SPAN));
      const dot = doc.createElementNS(SVG_NS, 'circle');
      dot.setAttribute('cx', cx.toFixed(2));
      dot.setAttribute('cy', cy.toFixed(2));
      dot.setAttribute('r', r.toFixed(2));
      dot.setAttribute('fill', 'currentColor');
      svg.append(dot);
      drawn++;
    }
  }

  if (drawn === 0) {
    // Minimal crisp fallback diamond when a glyph arrives empty before lore hydration.
    const poly = doc.createElementNS(SVG_NS, 'polygon');
    const c = VIEWBOX_SIZE / 2;
    const arm = SPAN * 0.36;
    poly.setAttribute('points', `${c},${c - arm} ${c + arm},${c} ${c},${c + arm} ${c - arm},${c}`);
    poly.setAttribute('fill', 'none');
    poly.setAttribute('stroke', 'currentColor');
    poly.setAttribute('stroke-width', '2.8');
    poly.setAttribute('stroke-linejoin', 'round');
    svg.append(poly);
  }

  return svg;
}

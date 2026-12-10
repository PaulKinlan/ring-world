// Zero-`innerHTML` procedural SVG route schematic renderer for `ui-transit-overlay`
// (#1322). Encodes segment health (`intact`, `degraded`, `broken`) through dash pattern
// and geometry rather than colour alone (`docs/design/30-accessibility.md`).
import {
  MAX_TRANSIT_SEGMENT_STATES,
  type UiTransitDirection,
  type UiTransitSegmentState,
} from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

function strokeColorForState(state: UiTransitSegmentState): string {
  switch (state) {
    case 'intact':
      return '#7fe3a8';
    case 'degraded':
      return '#ffc872';
    case 'broken':
      return '#ff8f8f';
  }
}

/**
 * Render an accessible SVG route schematic inside `svg` with one hop segment per
 * entry in `segmentStates`, node pins, and a spinward/anti-spinward direction arrow.
 */
export function renderTransitRouteSvg(
  doc: Document,
  svg: SVGSVGElement,
  segmentStates: readonly UiTransitSegmentState[],
  direction: UiTransitDirection,
  rimTerminal: boolean,
): void {
  if (!doc || !svg || typeof doc.createElementNS !== 'function') return;
  svg.replaceChildren();
  const valid: UiTransitSegmentState[] = [];
  if (Array.isArray(segmentStates)) {
    for (let i = 0; i < segmentStates.length && valid.length < MAX_TRANSIT_SEGMENT_STATES; i++) {
      const st = segmentStates[i];
      if (st === 'intact' || st === 'degraded' || st === 'broken') {
        valid.push(st);
      }
    }
  }
  const states: readonly UiTransitSegmentState[] = valid.length > 0 ? valid : ['intact'];
  const n = states.length;
  const padX = 14;
  const spanW = 240 - padX * 2;
  const baseY = rimTerminal ? 22 : 24;
  const archDip = rimTerminal ? -10 : 8;

  for (let i = 0; i < n; i++) {
    const state = states[i] ?? 'intact';
    const t0 = i / n;
    const t1 = (i + 1) / n;
    const x0 = padX + spanW * t0;
    const x1 = padX + spanW * t1;
    const xm = (x0 + x1) * 0.5;
    const y0 = baseY + 4 * t0 * (1 - t0) * archDip;
    const y1 = baseY + 4 * t1 * (1 - t1) * archDip;
    const ym = baseY + 4 * ((t0 + t1) * 0.5) * (1 - (t0 + t1) * 0.5) * archDip;

    const seg = doc.createElementNS(SVG_NS, 'path');
    seg.setAttribute(
      'd',
      `M ${x0.toFixed(1)} ${y0.toFixed(1)} Q ${xm.toFixed(1)} ${ym.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`,
    );
    seg.setAttribute('fill', 'none');
    seg.setAttribute('stroke', strokeColorForState(state));
    seg.setAttribute('stroke-width', state === 'intact' ? '2.5' : '2.2');
    seg.setAttribute('stroke-linecap', 'round');
    if (state === 'degraded') {
      seg.setAttribute('stroke-dasharray', '5 4');
    } else if (state === 'broken') {
      seg.setAttribute('stroke-dasharray', '2 5');
    }
    svg.appendChild(seg);
  }

  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = padX + spanW * t;
    const y = baseY + 4 * t * (1 - t) * archDip;
    const node = doc.createElementNS(SVG_NS, 'circle');
    node.setAttribute('cx', x.toFixed(1));
    node.setAttribute('cy', y.toFixed(1));
    node.setAttribute('r', i === 0 || i === n ? '4.2' : '2.8');
    node.setAttribute('fill', i === 0 ? '#93e5ff' : i === n ? '#ffc872' : '#dbe7f5');
    node.setAttribute('stroke', '#0a0f1a');
    node.setAttribute('stroke-width', '1.2');
    svg.appendChild(node);
  }

  // Direction arrowhead at center-right (spinward) or center-left (antispin).
  const tipX = direction === 'spinward' ? 132 : 108;
  const tailX = direction === 'spinward' ? 112 : 128;
  const midY = rimTerminal ? 33 : 11;
  const arrow = doc.createElementNS(SVG_NS, 'path');
  const wingX = direction === 'spinward' ? tipX - 5 : tipX + 5;
  arrow.setAttribute(
    'd',
    `M ${tailX} ${midY} L ${tipX} ${midY} M ${wingX} ${midY - 3.5} L ${tipX} ${midY} L ${wingX} ${midY + 3.5}`,
  );
  arrow.setAttribute('fill', 'none');
  arrow.setAttribute('stroke', '#dbe7f5');
  arrow.setAttribute('stroke-width', '1.8');
  arrow.setAttribute('stroke-linecap', 'round');
  arrow.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(arrow);
}

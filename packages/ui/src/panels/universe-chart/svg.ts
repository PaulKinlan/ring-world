// Zero-`innerHTML` procedural SVG constellation star chart renderer (`#1393`).
// Uses distinct SVG shapes (ring-halo current pin, diamond gate-linked system, circle charted
// system) so status is never conveyed by colour alone (`docs/design/30-accessibility.md`).
import type { UniverseSystemEntry } from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

function unitOrHalf(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0.5;
  return Math.max(0, Math.min(1, v));
}

export function renderUniverseChartSvg(
  doc: Document,
  svg: SVGSVGElement,
  systems: readonly UniverseSystemEntry[],
  currentSystemId: string,
  selectedSystemId: string | null,
): void {
  if (!svg || typeof svg.replaceChildren !== 'function') return;
  svg.replaceChildren();
  if (!doc || !Array.isArray(systems)) return;
  const w = 260;
  const h = 150;
  const pad = 18;
  const spanW = w - pad * 2;
  const spanH = h - pad * 2;

  const coords: { s: UniverseSystemEntry; x: number; y: number }[] = [];
  for (const s of systems) {
    if (!s || typeof s !== 'object' || typeof s.id !== 'string') continue;
    // Direct callers may pass unnormalized entries: never write "NaN" into SVG attributes.
    coords.push({ s, x: pad + unitOrHalf(s.xNorm) * spanW, y: pad + unitOrHalf(s.yNorm) * spanH });
  }

  const current = coords.find((c) => c.s.id === currentSystemId) ?? coords[0];

  // Draw subtle Builders' Gate links from current system to reachable gate-linked systems.
  if (current) {
    for (const c of coords) {
      if (c.s.id === current.s.id) continue;
      if (!c.s.gateLinked && !c.s.discovered) continue;
      const line = doc.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', current.x.toFixed(1));
      line.setAttribute('y1', current.y.toFixed(1));
      line.setAttribute('x2', c.x.toFixed(1));
      line.setAttribute('y2', c.y.toFixed(1));
      line.setAttribute('stroke', c.s.gateLinked ? '#67e8f9' : '#475569');
      line.setAttribute('stroke-width', c.s.gateLinked ? '1.4' : '1');
      if (!c.s.gateLinked) {
        line.setAttribute('stroke-dasharray', '3 3');
      }
      svg.appendChild(line);
    }
  }

  for (const { s, x, y } of coords) {
    const isCurrent = s.id === currentSystemId;
    const isSelected = s.id === selectedSystemId;

    if (isCurrent || isSelected) {
      const halo = doc.createElementNS(SVG_NS, 'circle');
      halo.setAttribute('cx', x.toFixed(1));
      halo.setAttribute('cy', y.toFixed(1));
      halo.setAttribute('r', isCurrent ? '9' : '7');
      halo.setAttribute('fill', 'none');
      halo.setAttribute('stroke', isCurrent ? '#93e5ff' : '#ffc872');
      halo.setAttribute('stroke-width', '1.6');
      svg.appendChild(halo);
    }

    if (s.gateLinked) {
      const r = 4.6;
      const pts = `${x.toFixed(1)},${(y - r).toFixed(1)} ${(x + r).toFixed(1)},${y.toFixed(1)} ${x.toFixed(1)},${(y + r).toFixed(1)} ${(x - r).toFixed(1)},${y.toFixed(1)}`;
      const diamond = doc.createElementNS(SVG_NS, 'polygon');
      diamond.setAttribute('points', pts);
      diamond.setAttribute('fill', s.discovered ? '#ffc872' : '#475569');
      diamond.setAttribute('stroke', '#0a0f1a');
      diamond.setAttribute('stroke-width', '1.1');
      svg.appendChild(diamond);
    } else {
      const star = doc.createElementNS(SVG_NS, 'circle');
      star.setAttribute('cx', x.toFixed(1));
      star.setAttribute('cy', y.toFixed(1));
      star.setAttribute('r', s.discovered ? '3.8' : '2.8');
      star.setAttribute('fill', s.discovered ? '#e2e8f0' : '#64748b');
      star.setAttribute('stroke', '#0a0f1a');
      star.setAttribute('stroke-width', '1');
      svg.appendChild(star);
    }
  }
}

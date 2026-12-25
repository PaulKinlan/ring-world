// Lazy Pocket Orrery cross-section & sightline SVG diagram for `panels/ring-picker` (#177, #5374).
import { h, setText } from '../../dom.ts';
import { formatLength } from '../../format.ts';
import type { UiState } from '../../types.ts';
import { RING_PICKER_CSS } from './css.ts';
import {
  computeOrreryGeometry,
  ORRERY_CENTER,
  ORRERY_PHASE_R,
  ORRERY_RING_R,
  ORRERY_SIZE,
} from './orrery.ts';
import { upgradeRingPickerStyle } from './trigger-style.ts';

// Exported here so the spin controls load as part of this module: the build caps its file count.
export { hydrateSpinUi } from './spin-ui.ts';

export interface HydratedOrrery {
  sync(state: UiState): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Builds the Pocket Orrery SVG DOM lazily on first expand and returns a sync updater. */
export function hydrateOrrery(doc: Document, orreryBox: HTMLElement): HydratedOrrery {
  upgradeRingPickerStyle(doc, RING_PICKER_CSS);
  const svgEl = <K extends keyof SVGElementTagNameMap>(
    tag: K,
    attrs: Record<string, string>,
  ): SVGElementTagNameMap[K] => {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  };

  const orrerySvg = svgEl('svg', {
    viewBox: `0 0 ${ORRERY_SIZE} ${ORRERY_SIZE}`,
    width: `${ORRERY_SIZE}`,
    height: `${ORRERY_SIZE}`,
    role: 'img',
    'aria-label': 'Ring cross-section orrery',
    style: 'flex:none;display:block',
  });
  const ringCircle = svgEl('circle', {
    cx: `${ORRERY_CENTER}`,
    cy: `${ORRERY_CENTER}`,
    r: `${ORRERY_RING_R}`,
    fill: 'none',
    stroke: 'var(--aw-line)',
    'stroke-width': '2',
  });
  const phaseOrbit = svgEl('circle', {
    cx: `${ORRERY_CENTER}`,
    cy: `${ORRERY_CENTER}`,
    r: `${ORRERY_PHASE_R}`,
    fill: 'none',
    stroke: 'var(--aw-line)',
    'stroke-dasharray': '2 3',
    'stroke-width': '1',
  });
  const starDot = svgEl('circle', {
    cx: `${ORRERY_CENTER}`,
    cy: `${ORRERY_CENTER}`,
    r: '3',
    fill: 'currentColor',
    opacity: '0.7',
  });
  const sightRay = svgEl('line', {
    'data-orrery': 'ray',
    x1: `${ORRERY_CENTER}`,
    y1: `${ORRERY_CENTER + ORRERY_RING_R}`,
    x2: `${ORRERY_CENTER}`,
    y2: `${ORRERY_CENTER + ORRERY_RING_R}`,
    stroke: 'var(--aw-accent)',
    'stroke-width': '1.6',
    'stroke-linecap': 'round',
  });
  const targetDot = svgEl('circle', {
    'data-orrery': 'target',
    cx: `${ORRERY_CENTER}`,
    cy: `${ORRERY_CENTER}`,
    r: '2.8',
    fill: 'var(--aw-accent)',
  });
  const phaseDot = svgEl('circle', {
    'data-orrery': 'phase',
    cx: `${ORRERY_CENTER}`,
    cy: `${ORRERY_CENTER + ORRERY_PHASE_R}`,
    r: '2.8',
    fill: 'currentColor',
  });
  const observerDot = svgEl('circle', {
    'data-orrery': 'observer',
    cx: `${ORRERY_CENTER}`,
    cy: `${ORRERY_CENTER + ORRERY_RING_R}`,
    r: '3.2',
    fill: 'var(--aw-accent)',
    stroke: 'var(--aw-text)',
    'stroke-width': '1',
  });
  orrerySvg.append(ringCircle, phaseOrbit, starDot, sightRay, targetDot, phaseDot, observerDot);

  const orrerySummary = h('div', {
    class: 'aw-grow',
    'data-orrery': 'summary',
    style: 'font-size:0.85em;font-variant-numeric:tabular-nums;line-height:1.35',
  });
  orreryBox.replaceChildren(
    h('div', { class: 'aw-row', style: 'align-items:center;gap:0.6em' }, orrerySvg, orrerySummary),
  );

  return {
    sync(state) {
      const g = computeOrreryGeometry(
        state.ring,
        state.dayFraction,
        state.address?.look,
        formatLength,
      );
      sightRay.setAttribute('x1', g.observerX.toFixed(1));
      sightRay.setAttribute('y1', g.observerY.toFixed(1));
      sightRay.setAttribute('x2', g.rayEndX.toFixed(1));
      sightRay.setAttribute('y2', g.rayEndY.toFixed(1));
      sightRay.setAttribute('stroke-dasharray', g.hitsArch ? 'none' : '3 2');
      targetDot.setAttribute('cx', g.rayEndX.toFixed(1));
      targetDot.setAttribute('cy', g.rayEndY.toFixed(1));
      targetDot.style.display = g.hitsArch ? '' : 'none';
      phaseDot.setAttribute('cx', g.phaseX.toFixed(1));
      phaseDot.setAttribute('cy', g.phaseY.toFixed(1));
      phaseDot.setAttribute('opacity', (0.35 + 0.65 * g.daylight).toFixed(2));
      orrerySvg.setAttribute('aria-label', `Pocket Orrery: ${g.summary}`);
      setText(orrerySummary, g.summary);
    },
  };
}

// Standalone Kzinti Flycycle Garage & Boost-Envelope Wind-Tunnel Demo (Refs #1115, #2329).
// Uses safe DOM APIs (createElement/createElementNS/textContent) with 0 innerHTML.
import {
  type GarageCraftId,
  type GarageEvaluation,
  type GarageRingId,
  type TravelDirection,
  evaluateCraftEnvelope,
} from './physics.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl(doc: Document, tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function renderEnvelopeSvg(doc: Document, ev: GarageEvaluation): SVGElement {
  const W = 520;
  const H = 180;
  const craftLabel =
    ev && typeof ev === 'object' && typeof ev.craftLabel === 'string' ? ev.craftLabel : 'Craft';
  const ringLabel =
    ev && typeof ev === 'object' && typeof ev.ringLabel === 'string' ? ev.ringLabel : 'Ring';
  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${W} ${H}`,
    width: String(W),
    height: String(H),
    class: 'garage-svg',
    role: 'img',
    'aria-label': `Boost speed and thermal curve for ${craftLabel} on ${ringLabel}`,
  });

  svg.appendChild(
    svgEl(doc, 'line', {
      x1: 24,
      y1: H - 24,
      x2: W - 16,
      y2: H - 24,
      stroke: 'rgba(148,163,184,0.35)',
      'stroke-width': 1,
    }),
  );
  svg.appendChild(
    svgEl(doc, 'line', {
      x1: 24,
      y1: 24,
      x2: W - 16,
      y2: 24,
      stroke: 'rgba(248,113,113,0.4)',
      'stroke-dasharray': '4 3',
      'stroke-width': 1,
    }),
  );

  const pts = ev && typeof ev === 'object' && Array.isArray(ev.curve) ? ev.curve : [];
  if (pts.length > 0) {
    const peakSpeed = Math.max(0, finiteOr(ev.boostPeakSpeedMps, 0));
    const maxSpeed = Math.max(100, peakSpeed * 1.1);
    const speedSegs: string[] = [];
    const heatSegs: string[] = [];
    const denom = Math.max(1, pts.length - 1);
    for (let i = 0; i < pts.length; i += 1) {
      const pt = pts[i];
      if (!pt || typeof pt !== 'object') continue;
      const x = 24 + (i / denom) * (W - 40);
      const safeSpeed = Math.max(0, Math.min(maxSpeed, finiteOr(pt.speedMps, 0)));
      const safeHeat = Math.max(0, Math.min(100, finiteOr(pt.heatPct, 0)));
      const ySpeed = H - 24 - (safeSpeed / maxSpeed) * (H - 48);
      const yHeat = H - 24 - (safeHeat / 100) * (H - 48);
      const cmd = speedSegs.length === 0 ? 'M' : 'L';
      speedSegs.push(`${cmd} ${x.toFixed(1)} ${ySpeed.toFixed(1)}`);
      heatSegs.push(`${cmd} ${x.toFixed(1)} ${yHeat.toFixed(1)}`);
    }
    if (speedSegs.length > 0) {
      svg.appendChild(
        svgEl(doc, 'path', {
          d: speedSegs.join(' '),
          fill: 'none',
          stroke: '#38bdf8',
          'stroke-width': 2.5,
        }),
      );
      svg.appendChild(
        svgEl(doc, 'path', {
          d: heatSegs.join(' '),
          fill: 'none',
          stroke: '#fb923c',
          'stroke-width': 2,
        }),
      );
    }
  }
  return svg;
}

export function mountKzintiGarage(root: HTMLElement, doc: Document = globalThis.document): () => void {
  if (!root || !doc) return () => {};
  let ringId: GarageRingId = 'great';
  let craftId: GarageCraftId = 'flycycle';
  let direction: TravelDirection = 'spinward';
  let throttlePct = 100;
  let boostGainPct = 100;
  let disposed = false;
  const cleanups: Array<() => void> = [];

  const listen = (target: EventTarget, type: string, fn: EventListener): void => {
    target.addEventListener(type, fn);
    cleanups.push(() => {
      if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(type, fn);
      }
    });
  };

  const headerPanel = el(doc, 'section', 'garage-panel');
  const head = el(doc, 'div', 'garage-head');
  const title = el(doc, 'h1', 'garage-title', 'Kzinti Flycycle & Craft Boost-Envelope Garage');
  const subtitle = el(
    doc,
    'p',
    'garage-sub',
    'Standalone Rule-6 wind-tunnel comparing Flycycle, Personal Shuttle & Orbital Skiff across Great / Small / Bishop rings.',
  );
  head.append(title, subtitle);
  headerPanel.appendChild(head);

  const controlsPanel = el(doc, 'section', 'garage-panel');
  const craftRow = el(doc, 'div', 'garage-row');
  const craftBtns = new Map<GarageCraftId, HTMLButtonElement>();
  for (const [id, label] of [
    ['flycycle', 'Kzinti Flycycle'],
    ['shuttle', 'Personal Shuttle'],
    ['skiff', 'Orbital Skiff'],
  ] as const) {
    const b = el(doc, 'button', 'garage-btn', label);
    b.type = 'button';
    listen(b, 'click', () => {
      craftId = id;
      render();
    });
    craftRow.appendChild(b);
    craftBtns.set(id, b);
  }

  const ringRow = el(doc, 'div', 'garage-row');
  const ringBtns = new Map<GarageRingId, HTMLButtonElement>();
  for (const [id, label] of [
    ['great', 'Great Ring (153M km)'],
    ['small', 'Small Ring (5,000 km)'],
    ['bishop', 'Bishop Ring (1,000 km)'],
  ] as const) {
    const b = el(doc, 'button', 'garage-btn', label);
    b.type = 'button';
    listen(b, 'click', () => {
      ringId = id;
      render();
    });
    ringRow.appendChild(b);
    ringBtns.set(id, b);
  }

  const dirRow = el(doc, 'div', 'garage-row');
  const dirBtns = new Map<TravelDirection, HTMLButtonElement>();
  for (const [id, label] of [
    ['spinward', 'Spinward (+v)'],
    ['antispinward', 'Antispinward (-v)'],
  ] as const) {
    const b = el(doc, 'button', 'garage-btn', label);
    b.type = 'button';
    listen(b, 'click', () => {
      direction = id;
      render();
    });
    dirRow.appendChild(b);
    dirBtns.set(id, b);
  }

  const sliderRow = el(doc, 'div', 'garage-row');
  const throttleLabel = el(doc, 'span', 'garage-k', 'Throttle 100%');
  const throttleInput = el(doc, 'input', 'garage-slider');
  throttleInput.type = 'range';
  throttleInput.min = '20';
  throttleInput.max = '100';
  throttleInput.value = '100';
  throttleInput.setAttribute('aria-label', 'Throttle percentage');
  listen(throttleInput, 'input', () => {
    const parsed = Number.parseFloat(throttleInput.value);
    throttlePct = Number.isFinite(parsed) ? Math.max(20, Math.min(100, parsed)) : 100;
    render();
  });
  const boostLabel = el(doc, 'span', 'garage-k', 'Boost Gain 100%');
  const boostInput = el(doc, 'input', 'garage-slider');
  boostInput.type = 'range';
  boostInput.min = '50';
  boostInput.max = '150';
  boostInput.value = '100';
  boostInput.setAttribute('aria-label', 'Boost gain percentage');
  listen(boostInput, 'input', () => {
    const parsed = Number.parseFloat(boostInput.value);
    boostGainPct = Number.isFinite(parsed) ? Math.max(50, Math.min(150, parsed)) : 100;
    render();
  });
  sliderRow.append(throttleLabel, throttleInput, boostLabel, boostInput);

  controlsPanel.append(craftRow, ringRow, dirRow, sliderRow);

  const chartPanel = el(doc, 'section', 'garage-panel');
  const chartWrap = el(doc, 'div', 'garage-chart');
  const statsGrid = el(doc, 'div', 'garage-grid');
  const statusEl = el(doc, 'p', 'garage-status');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  chartPanel.append(chartWrap, statsGrid, statusEl);

  const comparePanel = el(doc, 'section', 'garage-panel');
  const compareTitle = el(doc, 'h2', 'garage-subtitle', 'Cross-Craft Envelope Comparison');
  const compareGrid = el(doc, 'div', 'garage-grid');
  comparePanel.append(compareTitle, compareGrid);

  root.replaceChildren(headerPanel, controlsPanel, chartPanel, comparePanel);

  function addMetricCard(parent: HTMLElement, label: string, value: string): void {
    const card = el(doc, 'div', 'garage-card');
    const k = el(doc, 'span', 'garage-k', label);
    const v = el(doc, 'strong', 'garage-v', value);
    card.append(k, v);
    parent.appendChild(card);
  }

  function render(): void {
    if (disposed) return;
    for (const [id, b] of craftBtns) {
      b.setAttribute('aria-pressed', id === craftId ? 'true' : 'false');
    }
    for (const [id, b] of ringBtns) {
      b.setAttribute('aria-pressed', id === ringId ? 'true' : 'false');
    }
    for (const [id, b] of dirBtns) {
      b.setAttribute('aria-pressed', id === direction ? 'true' : 'false');
    }
    throttleLabel.textContent = `Throttle ${throttlePct.toFixed(0)}%`;
    boostLabel.textContent = `Boost Gain ${boostGainPct.toFixed(0)}%`;

    const ev = evaluateCraftEnvelope({
      ringId,
      craftId,
      direction,
      throttlePct,
      boostGainPct,
    });

    chartWrap.replaceChildren(renderEnvelopeSvg(doc, ev));

    statsGrid.replaceChildren();
    addMetricCard(statsGrid, 'Peak Boost Mach', `M ${ev.boostPeakMach.toFixed(2)} (${ev.boostPeakSpeedMps.toFixed(0)} m/s)`);
    addMetricCard(statsGrid, 'Effective G (Peak)', `${ev.effectiveGAtPeak.toFixed(4)} g`);
    addMetricCard(statsGrid, 'Spin / Zero-G Speed', `${(ev.spinVelocityMps / 1000).toFixed(2)} km/s`);
    addMetricCard(statsGrid, 'Effective TWR', `${ev.twrEffective.toFixed(2)}`);
    addMetricCard(statsGrid, 'Max Burn / Cooldown', `${ev.maxBoostBurnS.toFixed(1)}s / ${ev.cooldownS.toFixed(1)}s`);
    addMetricCard(statsGrid, 'Recommended Cadence', `${ev.recommendedPulseS.toFixed(1)}s burst / ${ev.recommendedRestS.toFixed(1)}s cool`);

    compareGrid.replaceChildren();
    for (const cid of ['flycycle', 'shuttle', 'skiff'] as const) {
      const alt = evaluateCraftEnvelope({
        ringId,
        craftId: cid,
        direction,
        throttlePct,
        boostGainPct,
      });
      addMetricCard(
        compareGrid,
        alt.craftLabel,
        `M ${alt.boostPeakMach.toFixed(2)} | Burn ${alt.maxBoostBurnS.toFixed(1)}s | Eff-G ${alt.effectiveGAtPeak.toFixed(3)}g`,
      );
    }

    statusEl.textContent = ev.orbitalFloatWarning
      ? `CAUTION: Antispinward ${ev.craftLabel} loses ${ev.antispinwardLossPct.toFixed(1)}% weight on ${ev.ringLabel}!`
      : `${ev.craftLabel} on ${ev.ringLabel} (${ev.direction}): M ${ev.boostPeakMach.toFixed(2)}, ${ev.recommendedPulseS.toFixed(1)}s burst / ${ev.recommendedRestS.toFixed(1)}s cooldown.`;
  }

  render();
  return () => {
    if (disposed) return;
    disposed = true;
    for (const off of cleanups) off();
    cleanups.length = 0;
    root.replaceChildren();
  };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const host = document.getElementById('app');
  if (host) {
    let cleanup = mountKzintiGarage(host, document);
    window.addEventListener('pagehide', () => {
      cleanup();
    });
    window.addEventListener('pageshow', (e) => {
      if (e.persisted && host.children.length === 0) {
        cleanup = mountKzintiGarage(host, document);
      }
    });
  }
}

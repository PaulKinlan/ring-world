// Standalone Flight & Boost Telemetry Lab Demo (Closes #2329).
// Uses safe DOM APIs (createElement/createElementNS/textContent) with 0 innerHTML.
import {
  evaluateFlightLab,
  type FlightLabEvaluation,
  type LabDirection,
  type LabProfileId,
  type LabRingId,
} from './flight-lab.ts';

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

export function renderFlightLabSvg(doc: Document, ev: FlightLabEvaluation): SVGElement {
  const W = 540;
  const H = 190;
  const profileLabel =
    ev && typeof ev === 'object' && typeof ev.profileLabel === 'string'
      ? ev.profileLabel
      : 'Flight';
  const ringLabel =
    ev && typeof ev === 'object' && typeof ev.ringLabel === 'string' ? ev.ringLabel : 'Ring';
  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${W} ${H}`,
    width: String(W),
    height: String(H),
    class: 'lab-svg',
    role: 'img',
    'aria-label': `Atmosphere density and Mach envelope across altitude for ${profileLabel} on ${ringLabel}`,
  });

  svg.appendChild(
    svgEl(doc, 'line', {
      x1: 28,
      y1: H - 24,
      x2: W - 16,
      y2: H - 24,
      stroke: 'rgba(148,163,184,0.35)',
      'stroke-width': 1,
    }),
  );

  // Selected altitude cursor marker.
  const altM = Math.max(0, Math.min(18_000, finiteOr(ev?.altitudeM, 0)));
  const cursorX = 28 + (altM / 18_000) * (W - 44);
  svg.appendChild(
    svgEl(doc, 'line', {
      x1: cursorX.toFixed(1),
      y1: 20,
      x2: cursorX.toFixed(1),
      y2: H - 24,
      stroke: 'rgba(250,204,21,0.55)',
      'stroke-dasharray': '4 3',
      'stroke-width': 1.5,
    }),
  );

  const trace = ev && typeof ev === 'object' && Array.isArray(ev.trace) ? ev.trace : [];
  if (trace.length > 0) {
    const speedMps = Math.max(0, finiteOr(ev.speedMps, 0));
    const densitySegs: string[] = [];
    const machSegs: string[] = [];
    const denom = Math.max(1, trace.length - 1);
    for (let i = 0; i < trace.length; i += 1) {
      const pt = trace[i];
      if (!pt || typeof pt !== 'object') continue;
      const x = 28 + (i / denom) * (W - 44);
      const dens = Math.max(0, Math.min(1, finiteOr(pt.airDensity01, 0)));
      const sound = Math.max(100, finiteOr(pt.soundSpeedMps, 340));
      const localMach = Math.max(0, Math.min(4, speedMps / sound));
      const yDens = H - 24 - dens * (H - 48);
      const yMach = H - 24 - (localMach / 4) * (H - 48);
      const cmd = densitySegs.length === 0 ? 'M' : 'L';
      densitySegs.push(`${cmd} ${x.toFixed(1)} ${yDens.toFixed(1)}`);
      machSegs.push(`${cmd} ${x.toFixed(1)} ${yMach.toFixed(1)}`);
    }
    if (densitySegs.length > 0) {
      svg.appendChild(
        svgEl(doc, 'path', {
          d: densitySegs.join(' '),
          fill: 'none',
          stroke: '#38bdf8',
          'stroke-width': 2.5,
        }),
      );
      svg.appendChild(
        svgEl(doc, 'path', {
          d: machSegs.join(' '),
          fill: 'none',
          stroke: '#fb923c',
          'stroke-width': 2,
        }),
      );
    }
  }
  return svg;
}

export function mountFlightAndBoostLab(
  root: HTMLElement,
  doc: Document = globalThis.document,
): () => void {
  if (!root || !doc) return () => {};

  let profileId: LabProfileId = 'flycycle';
  let ringId: LabRingId = 'bishop';
  let direction: LabDirection = 'antispinward';
  let boosting = true;
  let throttlePct = 100;
  let altitudeM = 1200;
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

  const headerPanel = el(doc, 'section', 'lab-panel');
  const title = el(doc, 'h1', 'lab-title', 'Flight & Boost Telemetry Lab');
  const subtitle = el(
    doc,
    'p',
    'lab-sub',
    'Standalone Rule-6 cockpit, slipstream Mach shock, Coriolis delta-g & time-trial split simulator.',
  );
  headerPanel.append(title, subtitle);

  const controlsPanel = el(doc, 'section', 'lab-panel');

  const profileRow = el(doc, 'div', 'lab-row');
  const profileBtns = new Map<LabProfileId, HTMLButtonElement>();
  for (const [id, label] of [
    ['walk', 'Foot / Suit'],
    ['flycycle', 'Arcward Flycycle'],
    ['ship', 'Pulse-Boost Ship'],
  ] as const) {
    const b = el(doc, 'button', 'lab-btn', label);
    b.type = 'button';
    listen(b, 'click', () => {
      profileId = id;
      render();
    });
    profileRow.appendChild(b);
    profileBtns.set(id, b);
  }

  const ringRow = el(doc, 'div', 'lab-row');
  const ringBtns = new Map<LabRingId, HTMLButtonElement>();
  for (const [id, label] of [
    ['great', 'Great Ring (153M km)'],
    ['small', 'Small Ring (5,000 km)'],
    ['bishop', 'Bishop Ring (1,000 km)'],
  ] as const) {
    const b = el(doc, 'button', 'lab-btn', label);
    b.type = 'button';
    listen(b, 'click', () => {
      ringId = id;
      render();
    });
    ringRow.appendChild(b);
    ringBtns.set(id, b);
  }

  const modeRow = el(doc, 'div', 'lab-row');
  const dirBtns = new Map<LabDirection, HTMLButtonElement>();
  for (const [id, label] of [
    ['spinward', 'Spinward (+v)'],
    ['antispinward', 'Antispinward (-v)'],
  ] as const) {
    const b = el(doc, 'button', 'lab-btn', label);
    b.type = 'button';
    listen(b, 'click', () => {
      direction = id;
      render();
    });
    modeRow.appendChild(b);
    dirBtns.set(id, b);
  }
  const boostBtn = el(doc, 'button', 'lab-btn', 'Pulse Boost: ON');
  boostBtn.type = 'button';
  listen(boostBtn, 'click', () => {
    boosting = !boosting;
    render();
  });
  modeRow.appendChild(boostBtn);

  const sliderRow = el(doc, 'div', 'lab-row');
  const throttleLabel = el(doc, 'span', 'lab-k', 'Throttle 100%');
  const throttleInput = el(doc, 'input', 'lab-slider');
  throttleInput.type = 'range';
  throttleInput.min = '10';
  throttleInput.max = '125';
  throttleInput.value = '100';
  throttleInput.setAttribute('aria-label', 'Throttle percentage');
  listen(throttleInput, 'input', () => {
    const parsed = Number.parseFloat(throttleInput.value);
    throttlePct = Number.isFinite(parsed) ? Math.max(10, Math.min(125, parsed)) : 100;
    render();
  });

  const altLabel = el(doc, 'span', 'lab-k', 'Altitude 1,200 m');
  const altInput = el(doc, 'input', 'lab-slider');
  altInput.type = 'range';
  altInput.min = '0';
  altInput.max = '18000';
  altInput.step = '200';
  altInput.value = '1200';
  altInput.setAttribute('aria-label', 'Altitude metres');
  listen(altInput, 'input', () => {
    const parsed = Number.parseFloat(altInput.value);
    altitudeM = Number.isFinite(parsed) ? Math.max(0, Math.min(18_000, parsed)) : 1200;
    render();
  });
  sliderRow.append(throttleLabel, throttleInput, altLabel, altInput);

  controlsPanel.append(profileRow, ringRow, modeRow, sliderRow);

  const chartPanel = el(doc, 'section', 'lab-panel');
  const chartWrap = el(doc, 'div', 'lab-chart');
  const metricsGrid = el(doc, 'div', 'lab-grid');
  const statusEl = el(doc, 'p', 'lab-status');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  chartPanel.append(chartWrap, metricsGrid, statusEl);

  const comparePanel = el(doc, 'section', 'lab-panel');
  const compareTitle = el(doc, 'h2', 'lab-subtitle', 'Cross-Profile Telemetry & Trial Splits');
  const compareGrid = el(doc, 'div', 'lab-grid');
  comparePanel.append(compareTitle, compareGrid);

  root.replaceChildren(headerPanel, controlsPanel, chartPanel, comparePanel);

  function addMetricCard(parent: HTMLElement, label: string, value: string): void {
    const card = el(doc, 'div', 'lab-card');
    const k = el(doc, 'span', 'lab-k', label);
    const v = el(doc, 'strong', 'lab-v', value);
    card.append(k, v);
    parent.appendChild(card);
  }

  function render(): void {
    if (disposed) return;
    for (const [id, b] of profileBtns) {
      b.setAttribute('aria-pressed', id === profileId ? 'true' : 'false');
    }
    for (const [id, b] of ringBtns) {
      b.setAttribute('aria-pressed', id === ringId ? 'true' : 'false');
    }
    for (const [id, b] of dirBtns) {
      b.setAttribute('aria-pressed', id === direction ? 'true' : 'false');
    }
    boostBtn.setAttribute('aria-pressed', boosting ? 'true' : 'false');
    boostBtn.textContent = boosting ? 'Pulse Boost: ON' : 'Pulse Boost: OFF';
    throttleLabel.textContent = `Throttle ${throttlePct.toFixed(0)}%`;
    altLabel.textContent = `Altitude ${altitudeM.toFixed(0)} m`;

    const ev = evaluateFlightLab({
      profileId,
      ringId,
      direction,
      boosting,
      throttlePct,
      altitudeM,
    });

    chartWrap.replaceChildren(renderFlightLabSvg(doc, ev));

    metricsGrid.replaceChildren();
    addMetricCard(
      metricsGrid,
      'Speed / Mach',
      `${ev.speedMps.toFixed(0)} m/s · M ${ev.mach.toFixed(2)} (${ev.status})`,
    );
    addMetricCard(
      metricsGrid,
      'Atmosphere',
      `H = ${ev.scaleHeightM.toFixed(0)} m · rho ${(ev.airDensity01 * 100).toFixed(1)}%`,
    );
    addMetricCard(
      metricsGrid,
      'Apparent Gravity',
      `${ev.effectiveG.toFixed(4)} g (Δ ${ev.deltaCentrifugalG >= 0 ? '+' : ''}${ev.deltaCentrifugalG.toFixed(4)} g)`,
    );
    addMetricCard(
      metricsGrid,
      'Coriolis (2·ω·Δv)',
      `${ev.coriolisSpinwardMps2.toFixed(4)} m/s²`,
    );
    addMetricCard(
      metricsGrid,
      'Slipstream & Shock',
      `Wake ${(ev.wingtipIntensity01 * 100).toFixed(0)}% · Shock ${ev.machShockActive ? 'ACTIVE' : 'off'}`,
    );
    addMetricCard(
      metricsGrid,
      `${ev.courseTitle}`,
      `${ev.projectedSplitS.toFixed(1)} s (${ev.projectedMedal.toUpperCase()})`,
    );

    compareGrid.replaceChildren();
    for (const pid of ['walk', 'flycycle', 'ship'] as const) {
      const alt = evaluateFlightLab({
        profileId: pid,
        ringId,
        direction,
        boosting,
        throttlePct,
        altitudeM,
      });
      addMetricCard(
        compareGrid,
        alt.profileLabel,
        `M ${alt.mach.toFixed(2)} · Eff-G ${alt.effectiveG.toFixed(4)} g · Split ${alt.projectedSplitS.toFixed(1)} s (${alt.projectedMedal})`,
      );
    }

    statusEl.textContent = `${ev.profileLabel} on ${ev.ringLabel} (${ev.direction}, ${ev.status}): ${ev.speedMps.toFixed(0)} m/s (M ${ev.mach.toFixed(2)}), effective ${ev.effectiveG.toFixed(4)} g, trial split ${ev.projectedSplitS.toFixed(1)} s (${ev.projectedMedal}).`;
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
    let cleanup = mountFlightAndBoostLab(host, document);
    window.addEventListener('pagehide', () => {
      cleanup();
    });
    window.addEventListener('pageshow', (e) => {
      if (e.persisted && host.children.length === 0) {
        cleanup = mountFlightAndBoostLab(host, document);
      }
    });
  }
}

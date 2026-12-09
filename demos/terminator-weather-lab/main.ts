// Standalone Shadow-Square Penumbra & Terminator Wind-Shear WAT/WASM Lab (Refs #736, #2331).
// Uses safe DOM APIs (createElement/createElementNS/textContent) with 0 innerHTML.
import {
  type ComputeEngine,
  type LabRingId,
  type TerminatorLabResult,
  runTerminatorWeather,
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

export function renderTerminatorChartSvg(doc: Document, res: TerminatorLabResult): SVGElement {
  const W = 540;
  const H = 180;
  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${W} ${H}`,
    width: String(W),
    height: String(H),
    class: 'lab-svg',
    role: 'img',
    'aria-label': `Terminator temperature and wind-shear waves for ${res.ringLabel}`,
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

  const n = res.tempsC.length;
  if (n > 0) {
    const tempSegs: string[] = [];
    const shearSegs: string[] = [];
    const maxShear = Math.max(10, res.peakShearMps * 1.1);
    const denom = Math.max(1, n - 1);
    for (let i = 0; i < n; i += 1) {
      const x = 24 + (i / denom) * (W - 40);
      const tNorm = Math.max(0, Math.min(1, ((res.tempsC[i] ?? 14) - 0) / 30));
      const yT = H - 24 - tNorm * (H - 48);
      const sNorm = Math.max(0, Math.min(1, (res.shearsMps[i] ?? 0) / maxShear));
      const yS = H - 24 - sNorm * (H - 48);
      tempSegs.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${yT.toFixed(1)}`);
      shearSegs.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${yS.toFixed(1)}`);
    }
    svg.appendChild(
      svgEl(doc, 'path', {
        d: tempSegs.join(' '),
        fill: 'none',
        stroke: '#fbbf24',
        'stroke-width': 2.25,
      }),
    );
    svg.appendChild(
      svgEl(doc, 'path', {
        d: shearSegs.join(' '),
        fill: 'none',
        stroke: '#38bdf8',
        'stroke-width': 2,
      }),
    );
  }
  return svg;
}

export function mountTerminatorWeatherLab(
  root: HTMLElement,
  doc: Document = globalThis.document,
): () => void {
  let ringId: LabRingId = 'great';
  let squareCount = 20;
  let thermalInertia = 0.35;
  let engine: ComputeEngine = 'wasm';

  const headerPanel = el(doc, 'section', 'lab-panel');
  const title = el(doc, 'h1', 'lab-title', 'Ringworld Terminator Weather WAT/WASM Lab');
  const subtitle = el(
    doc,
    'p',
    'lab-sub',
    '535 B zero-import WAT/WASM shadow-square penumbra thermal-drop & storm-shear solver with exact TS parity.',
  );
  headerPanel.append(title, subtitle);

  const controlsPanel = el(doc, 'section', 'lab-panel');
  const ringRow = el(doc, 'div', 'lab-row');
  const ringBtns = new Map<LabRingId, HTMLButtonElement>();
  for (const [id, label, defSq] of [
    ['great', 'Great Ring', 20],
    ['small', 'Small Ring', 4],
    ['bishop', 'Bishop Ring', 2],
  ] as const) {
    const b = el(doc, 'button', 'lab-btn', label);
    b.type = 'button';
    b.addEventListener('click', () => {
      ringId = id;
      squareCount = defSq;
      sqInput.value = String(defSq);
      render();
    });
    ringRow.appendChild(b);
    ringBtns.set(id, b);
  }

  const engineRow = el(doc, 'div', 'lab-row');
  const engineBtns = new Map<ComputeEngine, HTMLButtonElement>();
  for (const [id, label] of [
    ['wasm', 'WASM Kernel (535 B)'],
    ['ts', 'Pure TypeScript'],
  ] as const) {
    const b = el(doc, 'button', 'lab-btn', label);
    b.type = 'button';
    b.addEventListener('click', () => {
      engine = id;
      render();
    });
    engineRow.appendChild(b);
    engineBtns.set(id, b);
  }

  const sliderRow = el(doc, 'div', 'lab-row');
  const sqLabel = el(doc, 'span', 'lab-k', 'Squares 20');
  const sqInput = el(doc, 'input', 'lab-slider');
  sqInput.type = 'range';
  sqInput.min = '1';
  sqInput.max = '40';
  sqInput.value = '20';
  sqInput.setAttribute('aria-label', 'Shadow square count');
  sqInput.addEventListener('input', () => {
    squareCount = Number.parseInt(sqInput.value, 10) || 20;
    render();
  });

  const inertiaLabel = el(doc, 'span', 'lab-k', 'Inertia 0.35');
  const inertiaInput = el(doc, 'input', 'lab-slider');
  inertiaInput.type = 'range';
  inertiaInput.min = '5';
  inertiaInput.max = '100';
  inertiaInput.value = '35';
  inertiaInput.setAttribute('aria-label', 'Thermal inertia percentage');
  inertiaInput.addEventListener('input', () => {
    thermalInertia = (Number.parseFloat(inertiaInput.value) || 35) / 100;
    render();
  });
  sliderRow.append(sqLabel, sqInput, inertiaLabel, inertiaInput);
  controlsPanel.append(ringRow, engineRow, sliderRow);

  const chartPanel = el(doc, 'section', 'lab-panel');
  const chartWrap = el(doc, 'div', 'lab-chart');
  const statsGrid = el(doc, 'div', 'lab-grid');
  const statusEl = el(doc, 'p', 'lab-status');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  chartPanel.append(chartWrap, statsGrid, statusEl);

  root.replaceChildren(headerPanel, controlsPanel, chartPanel);

  function addCard(label: string, val: string): void {
    const card = el(doc, 'div', 'lab-card');
    const k = el(doc, 'span', 'lab-k', label);
    const v = el(doc, 'strong', 'lab-v', val);
    card.append(k, v);
    statsGrid.appendChild(card);
  }

  function render(): void {
    for (const [id, b] of ringBtns) {
      b.setAttribute('aria-pressed', id === ringId ? 'true' : 'false');
    }
    for (const [id, b] of engineBtns) {
      b.setAttribute('aria-pressed', id === engine ? 'true' : 'false');
    }
    sqLabel.textContent = `Squares ${squareCount}`;
    inertiaLabel.textContent = `Inertia ${thermalInertia.toFixed(2)}`;

    const res = runTerminatorWeather({
      ringId,
      squareCount,
      thermalInertia,
      sampleCount: 160,
      engine,
    });
    chartWrap.replaceChildren(renderTerminatorChartSvg(doc, res));

    statsGrid.replaceChildren();
    addCard('Kernel Active', `${res.engineUsed.toUpperCase()} (${res.wasmBinaryBytes} B)`);
    addCard('Thermal Drop (ΔT)', `${res.thermalDropC.toFixed(2)} °C`);
    addCard('Temp Min / Max', `${res.minTempC.toFixed(1)}° / ${res.maxTempC.toFixed(1)} °C`);
    addCard('Peak Terminator Shear', `${res.peakShearMps.toFixed(1)} m/s`);
    addCard('Ring Spin Speed', `${(res.spinVelocityMps / 1000).toFixed(2)} km/s`);

    statusEl.textContent = `${res.ringLabel} (${res.engineUsed.toUpperCase()}): ΔT ${res.thermalDropC.toFixed(1)} °C, peak shear ${res.peakShearMps.toFixed(1)} m/s.`;
  }

  render();
  return () => {
    root.replaceChildren();
  };
}

if (typeof document !== 'undefined') {
  const host = document.getElementById('app');
  if (host) {
    let cleanup = mountTerminatorWeatherLab(host, document);
    window.addEventListener('pagehide', () => {
      cleanup();
    });
    window.addEventListener('pageshow', (e) => {
      if (e.persisted && host.children.length === 0) {
        cleanup = mountTerminatorWeatherLab(host, document);
      }
    });
  }
}

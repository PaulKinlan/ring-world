// Interactive WAT/WASM Kernel Bench & Parity Lab (Refs #736).
// Uses safe DOM APIs (createElement/createElementNS/textContent) with 0 innerHTML.
import {
  auditLiveWasmModules,
  BENCHMARK_SPECS,
  type BenchmarkMeasurement,
  type BenchmarkSpec,
  geometricMeanSpeedup,
  type IsolatedTsExecution,
  type IsolatedTsRunner,
  type KernelDomain,
  MAX_SYNC_WASM_BYTES,
  runAllBenchmarks,
  runKernelBenchmark,
  type WorkloadScale,
  type WasmModuleAuditEntry,
} from './benchmarks.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

const DOMAIN_FILTERS: ReadonlyArray<{ readonly id: KernelDomain | 'all'; readonly label: string }> = [
  { id: 'all', label: `All (${BENCHMARK_SPECS.length})` },
  { id: 'detmath', label: 'detmath' },
  { id: 'noise', label: 'noise' },
  { id: 'worldgen', label: 'worldgen' },
  { id: 'sim', label: 'sim' },
  { id: 'audio', label: 'audio' },
];

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string> = {},
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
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

function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return 'n/a';
  return ms < 0.01 ? `${ms.toFixed(4)} ms` : `${ms.toFixed(3)} ms`;
}

function formatParity(m: BenchmarkMeasurement): string {
  if (m.maxUlpDiff === 0 && m.maxAbsDiff === 0) return '0 ULP (bit-exact)';
  return `${m.maxAbsDiff.toExponential(1)} (${m.maxUlpDiff} ULP)`;
}

/** Browser Web Worker client running isolated Pure-TS fallback timings cleanly off-main-thread. */
export function createBrowserTsWorkerRunner(): IsolatedTsRunner | undefined {
  if (typeof Worker !== 'function') return undefined;
  let worker: Worker | null = null;
  let nextReqId = 1;
  const pending = new Map<
    number,
    {
      resolve: (v: IsolatedTsExecution) => void;
      reject: (err: Error) => void;
    }
  >();

  const getWorker = (): Worker => {
    if (worker) return worker;
    worker = new Worker(new URL('./ts-fallback.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.addEventListener('message', (ev: MessageEvent) => {
      const data = ev.data as {
        readonly reqId: number;
        readonly ok: boolean;
        readonly tsMs?: number;
        readonly values?: Float64Array;
        readonly error?: string;
      };
      const entry = pending.get(data.reqId);
      if (!entry) return;
      pending.delete(data.reqId);
      if (data.ok && typeof data.tsMs === 'number' && data.values instanceof Float64Array) {
        entry.resolve({ tsMs: data.tsMs, values: data.values });
      } else {
        entry.reject(new Error(data.error ?? 'Pure-TS worker error'));
      }
    });
    worker.addEventListener('error', (ev: ErrorEvent) => {
      const err = new Error(ev.message || 'Pure-TS worker failed');
      for (const entry of pending.values()) entry.reject(err);
      pending.clear();
    });
    return worker;
  };

  return {
    runBenchmark(id: string, _scale: WorkloadScale, iters: number): Promise<IsolatedTsExecution> {
      return new Promise((resolve, reject) => {
        const reqId = nextReqId++;
        pending.set(reqId, { resolve, reject });
        getWorker().postMessage({ reqId, benchId: id, iters });
      });
    },
    dispose(): void {
      if (worker) {
        worker.terminate();
        worker = null;
      }
      pending.clear();
    },
  };
}

/** Paired horizontal SVG chart comparing WASM vs Pure-TS elapsed milliseconds per kernel. */
export function renderSpeedupChartSvg(
  doc: Document,
  specs: readonly BenchmarkSpec[],
  resultsById: ReadonlyMap<string, BenchmarkMeasurement>,
): SVGElement {
  const rowH = 34;
  const topPad = 26;
  const bottomPad = 14;
  const labelW = 225;
  const chartW = 450;
  const rightPad = 95;
  const W = labelW + chartW + rightPad;
  const H = topPad + Math.max(1, specs.length) * rowH + bottomPad;

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${W} ${H}`,
    width: String(W),
    height: String(H),
    class: 'bench-svg',
    role: 'img',
    'aria-label': 'WASM vs Pure-TS kernel execution latency and speedup chart',
  });

  // Legend
  svg.append(
    svgEl(doc, 'rect', { x: labelW, y: 7, width: 12, height: 10, rx: 2, fill: '#38bdf8' }),
    Object.assign(
      svgEl(doc, 'text', { x: labelW + 17, y: 16, fill: '#cbd5e1', 'font-size': 11 }),
      { textContent: 'WASM (<= 4,096 B)' },
    ),
    svgEl(doc, 'rect', { x: labelW + 145, y: 7, width: 12, height: 10, rx: 2, fill: '#fbbf24' }),
    Object.assign(
      svgEl(doc, 'text', { x: labelW + 162, y: 16, fill: '#cbd5e1', 'font-size': 11 }),
      { textContent: 'Pure-TS fallback' },
    ),
  );

  let maxMs = 0.1;
  for (const s of specs) {
    const m = resultsById.get(s.id);
    if (!m) continue;
    if (m.wasmMs > maxMs) maxMs = m.wasmMs;
    if (m.tsMs > maxMs) maxMs = m.tsMs;
  }

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    if (!spec) continue;
    const y = topPad + i * rowH;
    const m = resultsById.get(spec.id);

    const rowBg = svgEl(doc, 'rect', {
      x: 6,
      y: y + 1,
      width: W - 12,
      height: rowH - 4,
      rx: 4,
      fill: i % 2 === 0 ? 'rgba(255,255,255,0.025)' : 'rgba(255,255,255,0.005)',
    });
    const label = svgEl(doc, 'text', {
      x: 12,
      y: y + 19,
      fill: '#f1f5f9',
      'font-size': 11.5,
      'font-weight': 600,
    });
    label.textContent = `${spec.domain} · ${spec.kernelFile.replace('-kernel.wasm', '')}`;
    svg.append(rowBg, label);

    if (!m) {
      const pendingLabel = svgEl(doc, 'text', {
        x: labelW,
        y: y + 19,
        fill: '#94a3b8',
        'font-size': 11,
      });
      pendingLabel.textContent = 'Not yet measured — click Run';
      svg.appendChild(pendingLabel);
      continue;
    }

    const wWidth = Math.max(3, (m.wasmMs / maxMs) * chartW);
    const tWidth = Math.max(3, (m.tsMs / maxMs) * chartW);
    const barWasm = svgEl(doc, 'rect', {
      x: labelW,
      y: y + 6,
      width: wWidth.toFixed(1),
      height: 9,
      rx: 2,
      fill: '#38bdf8',
    });
    const barTs = svgEl(doc, 'rect', {
      x: labelW,
      y: y + 17,
      width: tWidth.toFixed(1),
      height: 9,
      rx: 2,
      fill: '#fbbf24',
    });
    const badge = svgEl(doc, 'text', {
      x: labelW + chartW + 10,
      y: y + 20,
      fill: m.speedup >= 1 ? '#34d399' : '#cbd5e1',
      'font-size': 12,
      'font-weight': 700,
    });
    badge.textContent = `${m.speedup.toFixed(2)}x`;
    svg.append(barWasm, barTs, badge);
  }

  return svg;
}

export interface LabMountOptions {
  readonly isolatedTsRunner?: IsolatedTsRunner;
  readonly now?: () => number;
}

export function mountWasmKernelBenchLab(
  root: HTMLElement,
  doc: Document = globalThis.document,
  opts: LabMountOptions = {},
): () => void {
  const ownsWorker = opts.isolatedTsRunner === undefined;
  const tsRunner = opts.isolatedTsRunner ?? createBrowserTsWorkerRunner();
  const auditEntries: readonly WasmModuleAuditEntry[] = auditLiveWasmModules();
  const auditById = new Map<string, WasmModuleAuditEntry>(auditEntries.map((e) => [e.id, e]));

  let activeDomain: KernelDomain | 'all' = 'all';
  let activeScale: WorkloadScale = 'fast';
  let running = false;
  const resultsById = new Map<string, BenchmarkMeasurement>();

  // 1. Header + Controls
  const headerPanel = el(doc, 'section', { class: 'bench-panel' });
  const header = el(doc, 'div', { class: 'bench-header' });
  header.append(
    el(doc, 'h1', { class: 'bench-title' }, 'Arcward WAT/WASM Kernel Bench & Parity Lab'),
    el(
      doc,
      'span',
      { class: 'bench-badge bench-badge--zero' },
      `Sync cap <= ${MAX_SYNC_WASM_BYTES.toLocaleString('en-US')} B`,
    ),
  );
  const sub = el(
    doc,
    'p',
    { class: 'bench-sub' },
    'Real-world speedup and bit-for-bit parity of zero-import WAT/WASM kernels vs pure-TS fallbacks across detmath, noise, worldgen, sim, and audio.',
  );

  const controlsRow = el(doc, 'div', { class: 'bench-row' });
  const runAllBtn = el(
    doc,
    'button',
    { type: 'button', class: 'bench-btn bench-btn--primary' },
    'Run All Benchmarks',
  );
  const scaleFastBtn = el(
    doc,
    'button',
    { type: 'button', class: 'bench-btn', 'aria-pressed': 'true' },
    'Scale: Standard (1x)',
  );
  const scaleHeavyBtn = el(
    doc,
    'button',
    { type: 'button', class: 'bench-btn', 'aria-pressed': 'false' },
    'Scale: Heavy (4x)',
  );
  const copyJsonBtn = el(
    doc,
    'button',
    { type: 'button', class: 'bench-btn' },
    'Copy JSON Report',
  );
  controlsRow.append(runAllBtn, scaleFastBtn, scaleHeavyBtn, copyJsonBtn);

  const filterRow = el(doc, 'div', { class: 'bench-row', role: 'group', 'aria-label': 'Filter by package domain' });
  const filterBtns = new Map<KernelDomain | 'all', HTMLButtonElement>();
  for (const f of DOMAIN_FILTERS) {
    const btn = el(
      doc,
      'button',
      { type: 'button', class: 'bench-btn', 'aria-pressed': f.id === 'all' ? 'true' : 'false' },
      f.label,
    );
    btn.addEventListener('click', () => {
      activeDomain = f.id;
      syncView();
    });
    filterBtns.set(f.id, btn);
    filterRow.append(btn);
  }

  const statusText = el(
    doc,
    'p',
    { class: 'bench-status', role: 'status', 'aria-live': 'polite' },
    'Ready. Audited live WebAssembly modules; click "Run All Benchmarks" or any kernel "Run" button.',
  );

  headerPanel.append(header, sub, controlsRow, filterRow, statusText);

  // 2. KPI Summary
  const kpiPanel = el(doc, 'section', { class: 'bench-kpis', 'aria-label': 'Benchmark summary' });

  // 3. Speedup Chart Panel
  const chartPanel = el(doc, 'section', {
    class: 'bench-panel',
    'aria-label': 'WASM vs Pure-TS speedup chart',
  });
  const chartHead = el(doc, 'div', { class: 'bench-header' });
  chartHead.append(
    el(doc, 'h2', { class: 'bench-card-title' }, 'Live Speedup Comparison (lower ms is faster)'),
    el(doc, 'span', { class: 'bench-status' }, 'Pure-TS isolated in module Web Worker for worldgen/sim/audio'),
  );
  const chartWrap = el(doc, 'div', { class: 'bench-chart-wrap' });
  chartPanel.append(chartHead, chartWrap);

  // 4. Per-Kernel Benchmark & Audit Grid
  const gridPanel = el(doc, 'section', {
    class: 'bench-grid',
    'aria-label': 'Per-kernel benchmark and WASM ABI cards',
  });

  const visibleSpecs = (): readonly BenchmarkSpec[] =>
    activeDomain === 'all'
      ? BENCHMARK_SPECS
      : BENCHMARK_SPECS.filter((s) => s.domain === activeDomain);

  const syncButtons = (): void => {
    runAllBtn.disabled = running;
    scaleFastBtn.setAttribute('aria-pressed', activeScale === 'fast' ? 'true' : 'false');
    scaleHeavyBtn.setAttribute('aria-pressed', activeScale === 'heavy' ? 'true' : 'false');
    for (const [k, btn] of filterBtns) {
      btn.setAttribute('aria-pressed', k === activeDomain ? 'true' : 'false');
    }
  };

  const renderKpis = (): void => {
    const specs = visibleSpecs();
    const measured = specs
      .map((s) => resultsById.get(s.id))
      .filter((m): m is BenchmarkMeasurement => m !== undefined);
    const geoMean = geometricMeanSpeedup(measured);
    const maxBytes = specs.reduce((acc, s) => Math.max(acc, s.wasmBytes), 0);
    const zeroImportCount = specs.filter((s) => (auditById.get(s.id)?.importsCount ?? s.expectedImports) === 0).length;
    const parityOkCount = measured.filter((m) => m.parityPass).length;

    const kpiData: ReadonlyArray<readonly [string, string]> = [
      ['Geo-Mean WASM Speedup', measured.length > 0 ? `${geoMean.toFixed(2)}x` : 'Pending'],
      ['Max Binary Footprint', `${maxBytes.toLocaleString('en-US')} / ${MAX_SYNC_WASM_BYTES} B`],
      ['Zero-Import Kernels', `${zeroImportCount} / ${specs.length} modules`],
      ['Parity Verified', measured.length > 0 ? `${parityOkCount} / ${measured.length} PASS` : 'Pending'],
    ];

    const nodes: HTMLElement[] = [];
    for (const [label, value] of kpiData) {
      const box = el(doc, 'div', { class: 'bench-kpi' });
      box.append(
        el(doc, 'span', { class: 'bench-kpi-label' }, label),
        el(doc, 'span', { class: 'bench-kpi-value' }, value),
      );
      nodes.push(box);
    }
    kpiPanel.replaceChildren(...nodes);
  };

  const renderCards = (): void => {
    const specs = visibleSpecs();
    const cards: HTMLElement[] = [];

    for (const spec of specs) {
      const m = resultsById.get(spec.id);
      const audit = auditById.get(spec.id);
      const importsCount = audit ? audit.importsCount : spec.expectedImports;
      const bytes = audit ? audit.byteLength : spec.wasmBytes;

      const card = el(doc, 'article', { class: 'bench-card', 'data-bench-id': spec.id });
      const top = el(doc, 'div', { class: 'bench-card-top' });
      top.append(
        el(doc, 'h3', { class: 'bench-card-title' }, spec.title),
        el(
          doc,
          'span',
          { class: importsCount === 0 ? 'bench-badge bench-badge--zero' : 'bench-badge bench-badge--link' },
          importsCount === 0
            ? `${audit?.liveInspected ? 'Live ' : ''}0 imports`
            : `${importsCount} internal imports`,
        ),
      );

      const meta = el(
        doc,
        'p',
        { class: 'bench-sub' },
        `${spec.pkg} · ${spec.kernelFile} (${bytes.toLocaleString('en-US')} B / ${MAX_SYNC_WASM_BYTES} B) · ${spec.workloadLabel}`,
      );

      const bar = el(doc, 'div', { class: 'bench-byte-bar', role: 'presentation' });
      const fill = el(doc, 'div', { class: 'bench-byte-fill' });
      fill.style.width = `${Math.min(100, Math.round((bytes / MAX_SYNC_WASM_BYTES) * 100))}%`;
      bar.appendChild(fill);

      const metrics = el(doc, 'div', { class: 'bench-metrics' });
      const metricRows: ReadonlyArray<readonly [string, string]> = [
        ['WASM', m ? formatMs(m.wasmMs) : '--'],
        ['Pure-TS', m ? formatMs(m.tsMs) : '--'],
        ['Speedup', m ? `${m.speedup.toFixed(2)}x` : '--'],
        ['Parity', m ? formatParity(m) : spec.parityNote],
      ];
      for (const [k, v] of metricRows) {
        const item = el(doc, 'div', { class: 'bench-metric-item' });
        item.append(
          el(doc, 'span', { class: 'bench-metric-label' }, k),
          el(doc, 'span', {}, v),
        );
        metrics.appendChild(item);
      }

      const footer = el(doc, 'div', { class: 'bench-card-top' });
      const runOneBtn = el(
        doc,
        'button',
        { type: 'button', class: 'bench-btn', 'data-run-bench': spec.id },
        m ? 'Re-run' : 'Run',
      );
      runOneBtn.disabled = running;
      runOneBtn.addEventListener('click', () => {
        void executeSingle(spec.id);
      });

      const verdictBadge = el(
        doc,
        'span',
        {
          class: !m
            ? 'bench-badge'
            : m.parityPass
              ? 'bench-badge bench-badge--zero'
              : 'bench-badge bench-badge--fail',
        },
        !m ? 'Idle' : m.parityPass ? 'PASS' : 'PARITY WARN',
      );
      footer.append(verdictBadge, runOneBtn);

      card.append(top, meta, bar, metrics, footer);
      cards.push(card);
    }

    gridPanel.replaceChildren(...cards);
  };

  const syncView = (): void => {
    syncButtons();
    renderKpis();
    chartWrap.replaceChildren(renderSpeedupChartSvg(doc, visibleSpecs(), resultsById));
    renderCards();
  };

  const executeSingle = async (id: string): Promise<void> => {
    if (running) return;
    running = true;
    statusText.textContent = `Running ${id} (${activeScale})...`;
    syncView();
    try {
      const runOpts: {
        readonly scale: WorkloadScale;
        readonly isolatedTsRunner?: IsolatedTsRunner;
        readonly now?: () => number;
      } = {
        scale: activeScale,
        ...(tsRunner ? { isolatedTsRunner: tsRunner } : {}),
        ...(opts.now ? { now: opts.now } : {}),
      };
      const m = await runKernelBenchmark(id, runOpts);
      resultsById.set(m.id, m);
      statusText.textContent = `Completed ${m.spec.title}: WASM ${formatMs(m.wasmMs)} vs TS ${formatMs(m.tsMs)} (${m.speedup.toFixed(2)}x, ${formatParity(m)}).`;
    } catch (err: unknown) {
      statusText.textContent = `Error running ${id}: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      running = false;
      syncView();
    }
  };

  const executeAll = async (): Promise<void> => {
    if (running) return;
    running = true;
    const domain = activeDomain;
    statusText.textContent = `Running ${domain === 'all' ? 'all 10' : domain} benchmarks (${activeScale})...`;
    syncView();
    try {
      const runOpts: {
        readonly domain: KernelDomain | 'all';
        readonly scale: WorkloadScale;
        readonly isolatedTsRunner?: IsolatedTsRunner;
        readonly now?: () => number;
        readonly onProgress: (done: number, total: number, latest: BenchmarkMeasurement) => void;
      } = {
        domain,
        scale: activeScale,
        ...(tsRunner ? { isolatedTsRunner: tsRunner } : {}),
        ...(opts.now ? { now: opts.now } : {}),
        onProgress(done, total, latest) {
          resultsById.set(latest.id, latest);
          statusText.textContent = `[${done}/${total}] ${latest.spec.title}: ${latest.speedup.toFixed(2)}x (${formatParity(latest)})`;
          syncView();
        },
      };
      const results = await runAllBenchmarks(runOpts);
      const geo = geometricMeanSpeedup(results);
      statusText.textContent = `Completed ${results.length} kernels (${activeScale}) — geometric mean speedup ${geo.toFixed(2)}x, all parity ${results.every((r) => r.parityPass) ? 'PASS' : 'CHECK WARN'}.`;
    } catch (err: unknown) {
      statusText.textContent = `Benchmark error: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      running = false;
      syncView();
    }
  };

  runAllBtn.addEventListener('click', () => {
    void executeAll();
  });

  scaleFastBtn.addEventListener('click', () => {
    activeScale = 'fast';
    syncView();
  });

  scaleHeavyBtn.addEventListener('click', () => {
    activeScale = 'heavy';
    syncView();
  });

  copyJsonBtn.addEventListener('click', () => {
    const payload = {
      scale: activeScale,
      results: visibleSpecs()
        .map((s) => resultsById.get(s.id))
        .filter((m): m is BenchmarkMeasurement => m !== undefined)
        .map((m) => ({
          id: m.id,
          pkg: m.spec.pkg,
          kernel: m.spec.kernelFile,
          bytes: m.spec.wasmBytes,
          wasmMs: Number(m.wasmMs.toFixed(4)),
          tsMs: Number(m.tsMs.toFixed(4)),
          speedup: Number(m.speedup.toFixed(3)),
          maxAbsDiff: m.maxAbsDiff,
          maxUlpDiff: m.maxUlpDiff,
          parityPass: m.parityPass,
        })),
    };
    const json = JSON.stringify(payload, null, 2);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(json).then(
        () => {
          statusText.textContent = `Copied ${payload.results.length} benchmark records to clipboard.`;
        },
        () => {
          statusText.textContent = `Prepared JSON report (${json.length} bytes; clipboard unavailable).`;
        },
      );
    } else {
      statusText.textContent = `Prepared JSON report (${json.length} bytes).`;
    }
  });

  root.replaceChildren(headerPanel, kpiPanel, chartPanel, gridPanel);
  syncView();

  return () => {
    if (ownsWorker) tsRunner?.dispose?.();
    root.replaceChildren();
  };
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('app');
  if (root) {
    mountWasmKernelBenchLab(root, document);
  }
}

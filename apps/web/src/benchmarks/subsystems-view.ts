// Full-Game Logic Coverage & Apples-to-Apples Pure JS/TS vs. WASM Decision Scorecard view
// (Design 69 §3.1–3.2, Task web-public-benchmarks-page #5629).
// Safe DOM only (`createElement` / `textContent`), zero `innerHTML`.
import { createRadioGroup, el, statusBadge } from './dom.ts';
import {
  type CoverageSummary,
  computeColdTotalMs,
  formatAmortizeCalls,
  formatBytes,
  formatLinearKiB,
  formatMs,
  formatUs,
  type NetworkTier,
  type ResidencyClass,
  type RuntimeMode,
  type SubsystemEntry,
  type WasmFleetSummary,
} from './types.ts';

type RuntimeFilter = 'all' | RuntimeMode;
type SubsystemSortKey = 'default' | 'id' | 'wire-gz' | 'cold-ms' | 'memory-kib' | 'speedup';

const RUNTIME_LABELS: Readonly<Record<RuntimeMode, string>> = {
  'pure-ts': 'Pure JS/TS',
  'wasm+ts-fallback': 'WASM + TS',
  'wgsl-gpu': 'GPU WGSL',
};

const RESIDENCY_LABELS: Readonly<Record<ResidencyClass, string>> = {
  'eager-resident': 'eager-resident',
  'lazy-resident': 'lazy-resident',
  'ephemeral-disposable': 'ephemeral-disposable',
  'shared-memory-candidate': 'shared-memory-candidate',
};

/** Pure filter + sort helper for the subsystem decision scorecard (unit-tested directly). */
export function filterAndSortSubsystems(
  subsystems: readonly SubsystemEntry[],
  filter: RuntimeFilter,
  sort: SubsystemSortKey,
  networkTier: NetworkTier,
): SubsystemEntry[] {
  const filtered =
    filter === 'all' ? [...subsystems] : subsystems.filter((item) => item.runtimeMode === filter);

  if (sort === 'default') return filtered;

  return filtered.sort((a, b) => {
    if (sort === 'id') return a.id.localeCompare(b.id);
    if (sort === 'wire-gz') return b.wireBytesGz - a.wireBytesGz || a.id.localeCompare(b.id);
    if (sort === 'cold-ms') {
      return (
        computeColdTotalMs(b, networkTier) - computeColdTotalMs(a, networkTier) ||
        a.id.localeCompare(b.id)
      );
    }
    if (sort === 'memory-kib') {
      return (
        b.residency.totalResidentLinearKiB - a.residency.totalResidentLinearKiB ||
        a.id.localeCompare(b.id)
      );
    }
    if (sort === 'speedup') {
      const sa = a.steadyState.speedupX ?? -1;
      const sb = b.steadyState.speedupX ?? -1;
      return sb - sa || a.id.localeCompare(b.id);
    }
    return 0;
  });
}

function runtimeModeBadge(mode: RuntimeMode): HTMLSpanElement {
  return el('span', {
    className: 'bench-badge',
    text: RUNTIME_LABELS[mode],
    attrs: { 'data-mode': mode },
  });
}

function renderCoverageMeter(coverage: CoverageSummary): HTMLDivElement {
  const pctClamped = Math.max(0, Math.min(100, coverage.pct));
  const suiteNames = coverage.suites.map((s) => `${s.package} (${s.files.length})`).join(', ');
  const fill = el('div', { className: 'bench-meter-fill' });
  fill.style.width = `${pctClamped.toFixed(1)}%`;

  const meter = el(
    'div',
    {
      className: 'bench-meter',
      attrs: { 'data-coverage-meter': 'true' },
    },
    [
      el('div', { className: 'bench-stack' }, [
        el('strong', {
          text: `CI .bench.* coverage: ${coverage.benchmarkedPackages}/${coverage.totalPackages} packages (${coverage.pct.toFixed(1)}%)`,
        }),
        statusBadge(
          coverage.pct >= 80 ? 'pass' : 'warn',
          coverage.gaps.length > 0
            ? `${coverage.gaps.length} gaps tracked honestly`
            : 'Full coverage',
        ),
      ]),
      el(
        'div',
        {
          className: 'bench-meter-bar',
          attrs: {
            role: 'progressbar',
            'aria-label': 'Workspace CI micro-benchmark coverage percentage',
            'aria-valuemin': '0',
            'aria-valuemax': '100',
            'aria-valuenow': String(Math.round(pctClamped)),
          },
        },
        [fill],
      ),
      el('span', {
        className: 'bench-subtext',
        text: suiteNames
          ? `Benchmarked suites: ${suiteNames}. Tracked gaps: ${coverage.gaps.join(', ') || 'none'}.`
          : `Tracked gaps: ${coverage.gaps.join(', ') || 'none'}.`,
      }),
    ],
  );
  return meter;
}

function renderWasmFleetStrip(fleet: WasmFleetSummary): HTMLDivElement {
  return el('div', { className: 'bench-fleet-strip', attrs: { 'data-wasm-fleet': 'true' } }, [
    el('strong', { text: 'WASM Fleet:' }),
    el('span', {
      text: `${fleet.totalModules} modules (≤ ${formatBytes(fleet.maxModuleBytesCap)} sync cap)`,
    }),
    el('span', {
      text: `${formatBytes(fleet.rawBytes)} raw / ${formatBytes(fleet.gzipSumBytes)} gz`,
    }),
    el('span', {
      text: `${fleet.totalInitialPages} × 64 KiB pages (${fleet.singleInstanceLinearMiB.toFixed(2)} MiB single-instance)`,
    }),
    statusBadge(
      fleet.unboundedMemoryModules > 0 ? 'warn' : 'pass',
      `${fleet.unboundedMemoryModules} unbounded (memory) without max`,
    ),
    el('span', { text: `${fleet.simdModules} SIMD · ${fleet.zeroImportModules} zero-import` }),
  ]);
}

function renderFormulaDisclosure(): HTMLDetailsElement {
  return el('details', { className: 'bench-formula' }, [
    el('summary', {
      text: 'How Cold Overhead, Amortized Break-Even (N_amortize) & Linear Memory Residency are calculated',
    }),
    el('ul', undefined, [
      el('li', {
        text: 'Cold Overhead: T_cold_wasm = T_fetch(wasm_gz, network) + T_wasm_decode + T_wasm_compile + T_wasm_instantiate; T_cold_ts = T_fetch(ts_gz, network) + T_js_parse_eval.',
      }),
      el('li', {
        text: 'Amortized Break-Even: N_amortize = max(0, ceil((T_cold_wasm - T_cold_ts) / (T_ts_call - T_wasm_call))). When Pure JS/TS is faster or host-API bound (DOM, WebGPU, SharedArrayBuffer, workerd), N_amortize = ∞ (JS/TS wins).',
      }),
      el('li', {
        text: 'Linear Memory Residency: totalResidentLinearKiB = initialPages × 64 KiB × residentThreads across main, 4× worldgen pool, sim, render, and AudioWorklet threads. Modules lacking a max page cap in (memory <init> <max>) are flagged.',
      }),
      el('li', {
        text: 'Residency Classes: eager-resident (startup, kept for session), lazy-resident (loaded on demand), ephemeral-disposable (one-shot burst, release/pool eligible), shared-memory-candidate (duplicate private memories eligible to share).',
      }),
    ]),
  ]);
}

function renderSubsystemRow(sub: SubsystemEntry, networkTier: NetworkTier): HTMLTableRowElement {
  const fetchMs =
    networkTier === 'mobile4g'
      ? sub.coldOverheadMs.fetchMobile4gMs
      : sub.coldOverheadMs.fetchFastWifiMs;
  const totalColdMs = computeColdTotalMs(sub, networkTier);

  // Col 1: Subsystem + domain + mode + rationale
  const colId = el('td', undefined, [
    el('div', { className: 'bench-stack' }, [
      el('strong', { text: sub.id }),
      runtimeModeBadge(sub.runtimeMode),
      el('span', {
        className: 'bench-badge',
        text: sub.domain,
        attrs: { 'data-status': 'unknown' },
      }),
    ]),
    el('span', { className: 'bench-subtext', text: sub.rationale }),
  ]);

  // Col 2: Wire size
  const colWire = el('td', { className: 'bench-num' }, [
    el('div', { text: `${formatBytes(sub.wireBytesGz)} gz` }),
    el('span', {
      className: 'bench-subtext',
      text:
        sub.wasmModules > 0
          ? `${formatBytes(sub.wireBytesRaw)} raw · ${sub.wasmModules} .wasm`
          : `${formatBytes(sub.wireBytesRaw)} raw · 0 .wasm`,
    }),
  ]);

  // Col 3: Cold cost breakdown
  const colCold = el('td', { className: 'bench-num' }, [
    el('div', { text: formatMs(totalColdMs) }),
    el('span', {
      className: 'bench-subtext',
      text: `fetch ${formatMs(fetchMs)} + JS ${formatMs(sub.coldOverheadMs.jsParseEvalMs)} + WASM ${formatMs(sub.coldOverheadMs.wasmDecodeCompileInitMs)}`,
    }),
  ]);

  // Col 4: Steady-state TS vs WASM
  const steadyPrimary =
    sub.steadyState.pureTsUs !== null && sub.steadyState.wasmUs !== null
      ? `${formatUs(sub.steadyState.pureTsUs)} TS -> ${formatUs(sub.steadyState.wasmUs)} WASM`
      : sub.steadyState.pureTsUs !== null
        ? `${formatUs(sub.steadyState.pureTsUs)} TS`
        : sub.steadyState.budgetLabel || '—';
  const speedupTag =
    sub.steadyState.speedupX !== null ? ` (${sub.steadyState.speedupX.toFixed(1)}×)` : '';
  const colSteady = el('td', undefined, [
    el('div', { text: `${steadyPrimary}${speedupTag}` }),
    el('span', {
      className: 'bench-subtext',
      text: [sub.steadyState.benchmarkLabel, sub.steadyState.budgetLabel]
        .filter(Boolean)
        .join(' · '),
    }),
  ]);

  // Col 5: Amortized break-even
  const breakEvenChildren: Node[] = [
    el('div', { text: formatAmortizeCalls(sub.breakEven.amortizeCalls) }),
  ];
  if (sub.breakEven.amortizesInSession === true) {
    breakEvenChildren.push(statusBadge('pass', 'Amortizes'));
  } else if (sub.breakEven.amortizesInSession === false) {
    breakEvenChildren.push(statusBadge('warn', 'Marginal'));
  }
  if (sub.breakEven.typicalSessionCalls !== null) {
    breakEvenChildren.push(
      el('span', {
        className: 'bench-subtext',
        text: `~${sub.breakEven.typicalSessionCalls.toLocaleString('en-US')} calls/session`,
      }),
    );
  }
  const colBreakEven = el('td', undefined, breakEvenChildren);

  // Col 6: Memory residency & unbounded indicator
  const memSummary =
    sub.residency.wasmLinearPages > 0
      ? `${sub.residency.wasmLinearPages}p × ${sub.residency.residentThreads}t = ${formatLinearKiB(sub.residency.totalResidentLinearKiB)}`
      : '0 WASM pages';
  const residencyBadges: Node[] = [
    el('span', {
      className: 'bench-badge',
      text: RESIDENCY_LABELS[sub.residency.residencyClass],
      attrs: {
        'data-status':
          sub.residency.residencyClass === 'shared-memory-candidate' ? 'warn' : 'unknown',
      },
    }),
  ];
  if (sub.residency.unboundedMemoryCount > 0) {
    residencyBadges.push(statusBadge('warn', `${sub.residency.unboundedMemoryCount} unbounded`));
  }
  const colResidency = el('td', undefined, [
    el('div', { text: memSummary }),
    el('div', { className: 'bench-stack' }, residencyBadges),
    ...(sub.residency.threadNote
      ? [el('span', { className: 'bench-subtext', text: sub.residency.threadNote })]
      : []),
  ]);

  // Col 7: CI .bench.* coverage
  const colBench = el('td', undefined, [
    sub.hasBenchSuite ? statusBadge('pass', 'Tracked') : statusBadge('warn', 'Gap'),
  ]);

  return el(
    'tr',
    { attrs: { 'data-runtime-mode': sub.runtimeMode, 'data-subsystem-id': sub.id } },
    [colId, colWire, colCold, colSteady, colBreakEven, colResidency, colBench],
  );
}

/** Renders Section 3: Full-Game Logic Coverage & Apples-to-Apples Pure JS/TS vs. WASM Scorecard. */
export function renderSubsystemsSection(
  container: HTMLElement,
  subsystems: readonly SubsystemEntry[],
  coverage: CoverageSummary,
  wasmFleet: WasmFleetSummary,
): void {
  container.replaceChildren();
  container.append(
    renderCoverageMeter(coverage),
    renderWasmFleetStrip(wasmFleet),
    renderFormulaDisclosure(),
  );

  let currentFilter: RuntimeFilter = 'all';
  let currentNetwork: NetworkTier = 'wifi50';
  let currentSort: SubsystemSortKey = 'default';

  const countMode = (mode: RuntimeMode): number =>
    subsystems.filter((s) => s.runtimeMode === mode).length;

  const controls = el('div', { className: 'bench-controls' });

  const filterWrap = el('div', { className: 'bench-control-group' });
  filterWrap.append(el('span', { className: 'bench-control-label', text: 'Runtime:' }));
  filterWrap.append(
    createRadioGroup<RuntimeFilter>({
      ariaLabel: 'Filter subsystems by runtime mode',
      selected: currentFilter,
      choices: [
        { value: 'all', label: `All (${subsystems.length})` },
        { value: 'pure-ts', label: `Pure JS/TS (${countMode('pure-ts')})` },
        { value: 'wasm+ts-fallback', label: `WASM + TS (${countMode('wasm+ts-fallback')})` },
        { value: 'wgsl-gpu', label: `GPU WGSL (${countMode('wgsl-gpu')})` },
      ],
      onChange: (val) => {
        currentFilter = val;
        renderTable();
      },
    }),
  );

  const netWrap = el('div', { className: 'bench-control-group' });
  netWrap.append(el('span', { className: 'bench-control-label', text: 'Network ref:' }));
  netWrap.append(
    createRadioGroup<NetworkTier>({
      ariaLabel: 'Select cold-fetch reference network bandwidth',
      selected: currentNetwork,
      choices: [
        { value: 'wifi50', label: '50 Mbps Wi-Fi' },
        { value: 'mobile4g', label: '10 Mbps 4G' },
      ],
      onChange: (val) => {
        currentNetwork = val;
        renderTable();
      },
    }),
  );

  const sortSelect = el('select', {
    className: 'bench-select',
    attrs: { 'aria-label': 'Sort subsystems' },
  });
  const sortOptions: ReadonlyArray<readonly [SubsystemSortKey, string]> = [
    ['default', 'Repo order'],
    ['id', 'Name A–Z'],
    ['wire-gz', 'Wire Gzip ↓'],
    ['cold-ms', 'Cold Overhead ↓'],
    ['memory-kib', 'Resident Memory ↓'],
    ['speedup', 'WASM Speedup ↓'],
  ];
  for (const [val, label] of sortOptions) {
    const opt = el('option', { text: label, attrs: { value: val } });
    sortSelect.append(opt);
  }
  sortSelect.addEventListener('change', () => {
    currentSort = sortSelect.value as SubsystemSortKey;
    renderTable();
  });

  const sortWrap = el('label', { className: 'bench-control-group' }, [
    el('span', { className: 'bench-control-label', text: 'Sort:' }),
    sortSelect,
  ]);

  controls.append(filterWrap, netWrap, sortWrap);
  container.append(controls);

  const countStatus = el('div', {
    className: 'bench-subtext',
    attrs: { role: 'status', 'aria-live': 'polite', 'data-subsystems-count': 'true' },
  });
  const tableHost = el('div', {
    className: 'bench-table-wrap',
    attrs: {
      tabindex: '0',
      role: 'region',
      'aria-label': 'Pure JS/TS versus WASM subsystem scorecard table',
    },
  });
  container.append(countStatus, tableHost);

  const renderTable = (): void => {
    const rows = filterAndSortSubsystems(subsystems, currentFilter, currentSort, currentNetwork);
    const netLabel = currentNetwork === 'mobile4g' ? '10 Mbps 4G' : '50 Mbps Wi-Fi';
    countStatus.textContent = `Showing ${rows.length} of ${subsystems.length} subsystems (${netLabel} fetch reference).`;

    tableHost.replaceChildren();
    if (rows.length === 0) {
      tableHost.append(
        el('div', { className: 'bench-callout', text: 'No subsystems match this runtime filter.' }),
      );
      return;
    }

    const table = el('table', { className: 'bench-table' });
    table.append(
      el('thead', undefined, [
        el('tr', undefined, [
          el('th', { text: 'Subsystem & Rationale', attrs: { scope: 'col' } }),
          el('th', { text: 'Wire Size', className: 'bench-num', attrs: { scope: 'col' } }),
          el('th', { text: `Cold (${netLabel})`, className: 'bench-num', attrs: { scope: 'col' } }),
          el('th', { text: 'Steady-State (TS vs WASM)', attrs: { scope: 'col' } }),
          el('th', { text: 'Break-Even (N_amortize)', attrs: { scope: 'col' } }),
          el('th', { text: 'Memory Residency', attrs: { scope: 'col' } }),
          el('th', { text: 'CI .bench.*', attrs: { scope: 'col' } }),
        ]),
      ]),
    );
    const tbody = el('tbody');
    for (const sub of rows) {
      tbody.append(renderSubsystemRow(sub, currentNetwork));
    }
    table.append(tbody);
    tableHost.append(table);
  };

  renderTable();
}

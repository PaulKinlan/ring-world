// Interactive Full-Game Logic Coverage & Pure JS/TS vs WASM Decision Scorecard (#5629).
import { clearChildren, el, statusBadge } from './dom.ts';
import {
  filterSubsystems,
  formatAmortizeCalls,
  formatBytes,
  type NetworkReference,
  type PublicBenchmarksSnapshot,
  type SubsystemRuntimeMode,
  type SubsystemScorecardEntry,
  type SubsystemSortKey,
  sortSubsystems,
  totalColdCostMs,
} from './types.ts';

type ModeFilter = 'all' | SubsystemRuntimeMode;

function runtimeLabel(mode: SubsystemRuntimeMode): string {
  if (mode === 'pure-ts') return 'Pure JS/TS';
  if (mode === 'wgsl-gpu') return 'GPU WGSL + WASM/TS';
  return 'WASM + TS fallback';
}

function formatLatencyUs(us: number | null): string {
  if (us === null) return '—';
  if (us >= 1000) return `${(us / 1000).toFixed(2)} ms`;
  if (us >= 1) return `${us.toFixed(1)} µs`;
  return `${(us * 1000).toFixed(1)} ns`;
}

function createRadioGroup<T extends string>(
  doc: Document,
  label: string,
  options: readonly { value: T; text: string }[],
  initial: T,
  onSelect: (val: T) => void,
): { group: HTMLElement; setValue(val: T): void } {
  const group = el(doc, 'div', 'aw-bench-radiogroup');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', label);
  const buttons: HTMLButtonElement[] = [];

  const setValue = (val: T) => {
    for (const btn of buttons) {
      const active = btn.dataset.value === val;
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    }
  };

  for (const opt of options) {
    const btn = el(doc, 'button', 'aw-bench-choice', opt.text);
    btn.type = 'button';
    btn.setAttribute('role', 'radio');
    btn.dataset.awKind = 'choice';
    btn.dataset.value = opt.value;
    btn.setAttribute('aria-checked', opt.value === initial ? 'true' : 'false');
    btn.addEventListener('click', () => {
      setValue(opt.value);
      onSelect(opt.value);
    });
    buttons.push(btn);
    group.append(btn);
  }
  return { group, setValue };
}

function buildSubsystemRow(
  doc: Document,
  entry: SubsystemScorecardEntry,
  net: NetworkReference,
): HTMLTableRowElement {
  const tr = el(doc, 'tr');

  const idCell = el(doc, 'td');
  const title = el(doc, 'div', 'aw-bench-sub-id', entry.id);
  const modePill = el(doc, 'span', 'aw-bench-pill', runtimeLabel(entry.runtimeMode));
  modePill.dataset.mode = entry.runtimeMode;
  idCell.append(title, modePill);

  const whyCell = el(doc, 'td', 'aw-bench-why', entry.rationale);

  const wireCell = el(doc, 'td', 'aw-bench-num');
  wireCell.textContent =
    entry.wireBytesRaw === 0
      ? '0 B shipped'
      : `${formatBytes(entry.wireBytesRaw)} / ${formatBytes(entry.wireBytesGz)} gz`;
  if (entry.wasmModules > 0) {
    wireCell.append(el(doc, 'div', 'aw-bench-sub-meta', `${entry.wasmModules} WASM modules`));
  }

  const coldCell = el(doc, 'td', 'aw-bench-num');
  const coldMs = totalColdCostMs(entry, net);
  coldCell.textContent = `${coldMs.toFixed(1)} ms`;
  coldCell.append(
    el(
      doc,
      'div',
      'aw-bench-sub-meta',
      `parse ${entry.coldOverheadMs.jsParseEvalMs.toFixed(1)} · wasm ${entry.coldOverheadMs.wasmDecodeCompileInitMs.toFixed(1)} ms`,
    ),
  );

  const ssCell = el(doc, 'td', 'aw-bench-num');
  const ssTop =
    entry.steadyState.wasmUs !== null
      ? `${formatLatencyUs(entry.steadyState.pureTsUs)} → ${formatLatencyUs(entry.steadyState.wasmUs)}`
      : formatLatencyUs(entry.steadyState.pureTsUs);
  ssCell.textContent = ssTop;
  const ssDetail =
    entry.steadyState.speedupX !== null
      ? `${entry.steadyState.speedupX.toFixed(1)}× · ${entry.steadyState.benchmarkLabel}`
      : `${entry.steadyState.budgetLabel}`;
  ssCell.append(el(doc, 'div', 'aw-bench-sub-meta', ssDetail));

  const amortCell = el(doc, 'td', 'aw-bench-num');
  amortCell.textContent = formatAmortizeCalls(entry.breakEven.amortizeCalls);
  if (entry.breakEven.amortizesInSession === true) {
    amortCell.append(el(doc, 'div', 'aw-bench-sub-meta', 'Pays off in session'));
  }

  const memCell = el(doc, 'td', 'aw-bench-num');
  if (entry.residency.wasmLinearPages > 0) {
    const mib = (entry.residency.totalResidentLinearKiB / 1024).toFixed(2);
    memCell.textContent = `${entry.residency.wasmLinearPages} p × ${entry.residency.residentThreads} = ${mib} MiB`;
  } else {
    memCell.textContent = `0 WASM pages (${entry.residency.residentThreads}t)`;
  }
  const resMeta = el(doc, 'div', 'aw-bench-sub-meta', entry.residency.residencyClass);
  memCell.append(resMeta);
  if (entry.residency.unboundedMemoryCount > 0) {
    memCell.append(statusBadge(doc, 'warn', `${entry.residency.unboundedMemoryCount} unbounded`));
  }

  const benchCell = el(doc, 'td');
  benchCell.append(
    entry.hasBenchSuite
      ? statusBadge(doc, 'ok', 'CI .bench')
      : statusBadge(doc, 'info', 'Gap tracked'),
  );

  tr.append(idCell, whyCell, wireCell, coldCell, ssCell, amortCell, memCell, benchCell);
  return tr;
}

/** Renders the full-game Pure JS/TS vs WASM scorecard section with filters and coverage meter. */
export function mountSubsystemsSection(
  doc: Document,
  container: HTMLElement,
  snapshot: PublicBenchmarksSnapshot,
): { destroy(): void } {
  clearChildren(container);

  let mode: ModeFilter = 'all';
  let net: NetworkReference = 'wifi50';
  let sortKey: SubsystemSortKey = 'default';

  const header = el(doc, 'div', 'aw-bench-sec-head');
  const titleWrap = el(doc, 'div');
  titleWrap.append(
    el(doc, 'h2', undefined, 'Full-Game Logic Coverage: Pure JS/TS vs WASM'),
    el(
      doc,
      'p',
      'aw-bench-lead',
      `All ${snapshot.subsystems.length} subsystems (${snapshot.coverage.benchmarkedPackages}/${snapshot.coverage.totalPackages} packages = ${snapshot.coverage.pct.toFixed(1)}% CI .bench.* coverage; ${snapshot.wasmFleetSummary.totalModules} WASM modules, ${snapshot.wasmFleetSummary.unboundedMemoryModules} unbounded memories).`,
    ),
  );
  header.append(titleWrap);

  // Coverage honesty bar
  const covCard = el(doc, 'div', 'aw-bench-cov');
  const covLabel = el(
    doc,
    'div',
    'aw-bench-cov-label',
    `CI micro-benchmark coverage: ${snapshot.coverage.benchmarkedPackages}/${snapshot.coverage.totalPackages} packages (${snapshot.coverage.pct.toFixed(1)}%) — suites in ${snapshot.coverage.suites.map((s) => s.package.replace('packages/', '')).join(', ')}; ${snapshot.coverage.gaps.length} explicit gaps tracked.`,
  );
  const meter = el(doc, 'div', 'aw-bench-meter');
  meter.setAttribute('role', 'progressbar');
  meter.setAttribute('aria-valuemin', '0');
  meter.setAttribute('aria-valuemax', String(snapshot.coverage.totalPackages));
  meter.setAttribute('aria-valuenow', String(snapshot.coverage.benchmarkedPackages));
  const fill = el(doc, 'div', 'aw-bench-meter-fill');
  fill.style.width = `${Math.min(100, Math.max(2, snapshot.coverage.pct))}%`;
  meter.append(fill);
  covCard.append(covLabel, meter);

  // Controls toolbar
  const toolbar = el(doc, 'div', 'aw-bench-toolbar');
  const modeGroup = createRadioGroup<ModeFilter>(
    doc,
    'Subsystem runtime filter',
    [
      { value: 'all', text: `All (${snapshot.subsystems.length})` },
      { value: 'pure-ts', text: 'Pure JS/TS' },
      { value: 'wasm+ts-fallback', text: 'WASM + TS' },
      { value: 'wgsl-gpu', text: 'GPU WGSL' },
    ],
    mode,
    (nextMode) => {
      mode = nextMode;
      renderRows();
    },
  );
  const netGroup = createRadioGroup<NetworkReference>(
    doc,
    'Network reference speed',
    [
      { value: 'wifi50', text: '50 Mbps Wi-Fi' },
      { value: 'mobile4g', text: '10 Mbps 4G' },
    ],
    net,
    (nextNet) => {
      net = nextNet;
      renderRows();
    },
  );

  const sortWrap = el(doc, 'label', 'aw-bench-sort');
  sortWrap.append(el(doc, 'span', undefined, 'Sort '));
  const select = el(doc, 'select');
  select.setAttribute('aria-label', 'Sort subsystems');
  for (const [val, text] of [
    ['default', 'Architecture order'],
    ['wireGz', 'Wire gzip bytes'],
    ['residentMem', 'Resident WASM RAM'],
    ['speedup', 'WASM speedup'],
    ['breakEven', 'Break-even calls'],
  ] as const) {
    const opt = el(doc, 'option', undefined, text);
    opt.value = val;
    select.append(opt);
  }
  const onSortChange = () => {
    sortKey = select.value as SubsystemSortKey;
    renderRows();
  };
  select.addEventListener('change', onSortChange);
  sortWrap.append(select);
  toolbar.append(modeGroup.group, netGroup.group, sortWrap);

  // Responsive table
  const scroller = el(doc, 'div', 'aw-bench-table-wrap');
  const table = el(doc, 'table', 'aw-bench-table');
  const thead = el(doc, 'thead');
  const headRow = el(doc, 'tr');
  for (const col of [
    'Subsystem',
    'Why JS/TS or WASM',
    'Wire (Raw / Gz)',
    'Cold Cost',
    'Steady-State',
    'N_amortize',
    'Linear RAM & Class',
    'CI Coverage',
  ]) {
    const th = el(doc, 'th', undefined, col);
    th.scope = 'col';
    headRow.append(th);
  }
  thead.append(headRow);
  const tbody = el(doc, 'tbody');
  table.append(thead, tbody);
  scroller.append(table);

  const countStatus = el(doc, 'p', 'aw-bench-status');
  countStatus.setAttribute('role', 'status');

  const renderRows = () => {
    clearChildren(tbody);
    const filtered = sortSubsystems(filterSubsystems(snapshot.subsystems, mode), sortKey);
    countStatus.textContent = `Showing ${filtered.length} of ${snapshot.subsystems.length} subsystems (${net === 'wifi50' ? '50 Mbps Wi-Fi' : '10 Mbps 4G'} cold-fetch reference).`;
    for (const entry of filtered) {
      tbody.append(buildSubsystemRow(doc, entry, net));
    }
  };

  renderRows();
  container.append(header, covCard, toolbar, countStatus, scroller);

  return {
    destroy() {
      select.removeEventListener('change', onSortChange);
      clearChildren(container);
    },
  };
}

// Orchestrator rendering all sections of the standalone public `/benchmarks` page (#5629).
import { buildColdBootChart, buildGpuPassChart } from './charts.ts';
import { type CommunityFetchFn, mountCommunitySection } from './community-view.ts';
import { decodePublicBenchmarksSnapshot } from './decoders.ts';
import { clearChildren, createKpiCard, el, statusBadge } from './dom.ts';
import { mountSubsystemsSection } from './subsystems-view.ts';
import { formatBytes, type GpuLedgerRun, type PublicBenchmarksSnapshot } from './types.ts';

interface MountBenchmarksOptions {
  readonly snapshot?: PublicBenchmarksSnapshot;
  readonly fetchImpl?: CommunityFetchFn;
  readonly communityTimeoutMs?: number;
}

export interface BenchmarksPageHandle {
  readonly snapshot: PublicBenchmarksSnapshot | null;
  destroy(): void;
}

async function loadSnapshot(
  fetchFn: CommunityFetchFn,
  override?: PublicBenchmarksSnapshot,
): Promise<{ snapshot: PublicBenchmarksSnapshot | null; errorReason: string | null }> {
  if (override) return { snapshot: override, errorReason: null };
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), 5000);
  try {
    const resp = await fetchFn('/benchmarks/data.json', {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!resp.ok) {
      return {
        snapshot: null,
        errorReason: `Unable to load /benchmarks/data.json (HTTP ${resp.status}).`,
      };
    }
    const raw: unknown = await resp.json();
    const decoded = decodePublicBenchmarksSnapshot(raw);
    if (!decoded) {
      return {
        snapshot: null,
        errorReason: 'Verified snapshot /benchmarks/data.json failed schema validation.',
      };
    }
    return { snapshot: decoded, errorReason: null };
  } catch {
    return {
      snapshot: null,
      errorReason: 'Unable to fetch /benchmarks/data.json (offline or network timeout).',
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function buildHeader(doc: Document, snapshot: PublicBenchmarksSnapshot | null): HTMLElement {
  const header = el(doc, 'header', 'aw-bench-hero');
  const topNav = el(doc, 'nav', 'aw-bench-nav');
  topNav.setAttribute('aria-label', 'Public navigation');
  const playLink = el(doc, 'a', 'aw-bench-nav-link', 'Play Arcward');
  playLink.href = '/';
  const changelogLink = el(doc, 'a', 'aw-bench-nav-link', 'Changelog');
  changelogLink.href = '/changelog';
  const metaText = snapshot
    ? `Snapshot ${snapshot.commit.slice(0, 9)} · ${snapshot.generatedAt.slice(0, 10)}`
    : 'Snapshot unavailable';
  const metaPill = el(doc, 'span', 'aw-bench-pill', metaText);
  topNav.append(playLink, changelogLink, metaPill);

  const row = el(doc, 'div', 'aw-bench-hero-row');
  const copy = el(doc, 'div', 'aw-bench-hero-copy');
  copy.append(
    el(doc, 'h1', undefined, 'Arcward Performance Ledger'),
    el(
      doc,
      'p',
      'aw-bench-lead',
      'Verified Apple Metal 3 GPU frame budgets, apples-to-apples Pure JS/TS vs WASM lifecycle & memory residency across every package, cold-boot bundle diet, and anonymized k >= 5 community device runs.',
    ),
  );

  const ctaBox = el(doc, 'div', 'aw-bench-cta-box');
  const ctaLink = el(doc, 'a', 'aw-bench-cta', 'Run benchmark on your device');
  ctaLink.href = '/bench/phone/';
  const privacyNote = el(
    doc,
    'p',
    'aw-bench-cta-note',
    'Runs a 30 s scripted walk on /bench/phone/. Uploads obey your Global Privacy Control and telemetry toggle; public aggregates appear only at k >= 5 devices.',
  );
  ctaBox.append(ctaLink, privacyNote);

  row.append(copy, ctaBox);
  header.append(topNav, row);
  return header;
}

function buildExecutiveScorecards(doc: Document, snapshot: PublicBenchmarksSnapshot): HTMLElement {
  const sec = el(doc, 'section', 'aw-bench-sec');
  sec.setAttribute('aria-label', 'Executive performance summary');
  const grid = el(doc, 'div', 'aw-bench-kpis');

  const leadGpu = snapshot.gpuLedger[0];
  const gpuVal = leadGpu
    ? `${leadGpu.frameP50Ms.toFixed(1)} / ${leadGpu.frameP95Ms.toFixed(1)} ms`
    : 'No GPU run';
  const gpuOk = leadGpu ? leadGpu.frameP50Ms <= snapshot.hardwareBudgets.frameBudgetMs : false;
  grid.append(
    createKpiCard(
      doc,
      'Metal 3 Frame (p50 / p95)',
      gpuVal,
      leadGpu
        ? `${leadGpu.adapter} · ${leadGpu.resolution} (${snapshot.hardwareBudgets.frameBudgetMs.toFixed(2)} ms budget)`
        : 'Hardware GPU captures exclude software adapters',
      leadGpu ? (gpuOk ? 'ok' : 'warn') : 'info',
      leadGpu ? (gpuOk ? '60 fps' : 'Watch') : 'Pending',
    ),
  );

  const latestBoot = snapshot.coldBootTimeline.points[snapshot.coldBootTimeline.points.length - 1];
  const initCap = snapshot.coldBootTimeline.budgets.initialHtmlAndPreloadGz;
  const bootOk = latestBoot ? latestBoot.initialHtmlAndPreloadGz <= initCap : true;
  grid.append(
    createKpiCard(
      doc,
      'Bare / Cold-Boot Gzip',
      latestBoot ? formatBytes(latestBoot.initialHtmlAndPreloadGz) : '—',
      `Budget ${formatBytes(initCap)} initial · ${latestBoot ? formatBytes(latestBoot.onboardingBootGz) : '—'} onboarding`,
      bootOk ? 'ok' : 'over',
      bootOk ? 'Within cap' : 'Over cap',
    ),
  );

  grid.append(
    createKpiCard(
      doc,
      'WASM Fleet & Linear RAM',
      `${snapshot.wasmFleetSummary.totalModules} mods · ${snapshot.wasmFleetSummary.singleInstanceLinearMiB.toFixed(1)} MiB`,
      `${formatBytes(snapshot.wasmFleetSummary.rawBytes)} raw · ${snapshot.wasmFleetSummary.unboundedMemoryModules} unbounded (memory) tracked`,
      snapshot.wasmFleetSummary.unboundedMemoryModules > 0 ? 'warn' : 'ok',
      `${snapshot.wasmFleetSummary.unboundedMemoryModules} unbounded`,
    ),
  );

  grid.append(
    createKpiCard(
      doc,
      'CI .bench.* Coverage',
      `${snapshot.coverage.benchmarkedPackages} / ${snapshot.coverage.totalPackages} pkgs`,
      `${snapshot.coverage.pct.toFixed(1)}% automated micro-benchmark coverage (${snapshot.coverage.gaps.length} gaps visible below)`,
      'info',
      `${snapshot.coverage.pct.toFixed(0)}% covered`,
    ),
  );

  sec.append(grid);
  return sec;
}

function buildGpuSection(doc: Document, snapshot: PublicBenchmarksSnapshot): HTMLElement {
  const sec = el(doc, 'section', 'aw-bench-sec');
  const head = el(doc, 'div', 'aw-bench-sec-head');
  const titleWrap = el(doc, 'div');
  titleWrap.append(
    el(doc, 'h2', undefined, 'Verified Apple Metal 3 GPU Frame & Pass Breakdown'),
    el(
      doc,
      'p',
      'aw-bench-lead',
      'Hardware GPU captures only (software adapters are rejected). Bars compare p50/p95 pass durations against per-tier pass ceilings and the 16.67 ms 60 fps frame line.',
    ),
  );
  head.append(titleWrap);

  const tierRow = el(doc, 'div', 'aw-bench-tier-pills');
  for (const tier of snapshot.hardwareBudgets.tiers) {
    const label = `${tier.id}: ${tier.resolution} <= ${tier.gpuBudgetMs} ms GPU`;
    tierRow.append(el(doc, 'span', 'aw-bench-pill', label));
  }

  const runWrap = el(doc, 'div');
  const renderRun = (run: GpuLedgerRun) => {
    clearChildren(runWrap);
    const meta = el(
      doc,
      'p',
      'aw-bench-status',
      `Commit ${run.commit} · ${run.adapter} · ${run.hostClass} (${run.resolution}, ${run.quality}) · Frame p50 ${run.frameP50Ms.toFixed(1)} ms / p95 ${run.frameP95Ms.toFixed(1)} ms · GPU pass sum ${run.gpuSumP50Ms.toFixed(1)} ms`,
    );
    const chartBox = el(doc, 'div', 'aw-bench-chart-box');
    chartBox.append(buildGpuPassChart(doc, run, snapshot.hardwareBudgets.frameBudgetMs));

    const tableWrap = el(doc, 'div', 'aw-bench-table-wrap');
    const table = el(doc, 'table', 'aw-bench-table');
    const thead = el(doc, 'thead');
    const hr = el(doc, 'tr');
    for (const h of ['Pass', 'p50 (ms)', 'p95 (ms)', 'Budget (ms)', 'Status']) {
      const th = el(doc, 'th', undefined, h);
      th.scope = 'col';
      hr.append(th);
    }
    thead.append(hr);
    const tbody = el(doc, 'tbody');
    for (const p of run.passes) {
      const tr = el(doc, 'tr');
      const status = p.verdict === 'over' ? 'over' : p.verdict === 'pass' ? 'ok' : 'info';
      const statusText = p.verdict === 'over' ? 'Over' : p.verdict === 'pass' ? 'Pass' : 'Info';
      const stCell = el(doc, 'td');
      stCell.append(statusBadge(doc, status, statusText));
      tr.append(
        el(doc, 'td', undefined, p.pass),
        el(doc, 'td', 'aw-bench-num', p.p50Ms.toFixed(2)),
        el(doc, 'td', 'aw-bench-num', p.p95Ms.toFixed(2)),
        el(doc, 'td', 'aw-bench-num', p.budgetMs !== null ? p.budgetMs.toFixed(2) : '—'),
        stCell,
      );
      tbody.append(tr);
    }
    table.append(thead, tbody);
    tableWrap.append(table);
    runWrap.append(meta, chartBox, tableWrap);
  };

  if (snapshot.gpuLedger.length > 1 && snapshot.gpuLedger.length <= 4) {
    const group = el(doc, 'div', 'aw-bench-radiogroup');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'GPU ledger capture');
    const btns: HTMLButtonElement[] = [];
    snapshot.gpuLedger.forEach((run, i) => {
      const btn = el(doc, 'button', 'aw-bench-choice', `${run.hostClass} · ${run.resolution}`);
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.dataset.awKind = 'choice';
      btn.setAttribute('aria-checked', i === 0 ? 'true' : 'false');
      btn.addEventListener('click', () => {
        btns.forEach((b, j) => {
          b.setAttribute('aria-checked', j === i ? 'true' : 'false');
        });
        renderRun(run);
      });
      btns.push(btn);
      group.append(btn);
    });
    head.append(group);
  } else if (snapshot.gpuLedger.length > 4) {
    const label = el(doc, 'label', 'aw-bench-sort');
    label.append(el(doc, 'span', undefined, 'Capture '));
    const select = el(doc, 'select');
    select.setAttribute('aria-label', 'GPU ledger capture');
    snapshot.gpuLedger.forEach((run, i) => {
      const opt = el(
        doc,
        'option',
        undefined,
        `${run.commit.slice(0, 7)} · ${run.hostClass} · ${run.resolution} (${run.quality})`,
      );
      opt.value = String(i);
      select.append(opt);
    });
    select.addEventListener('change', () => {
      const run = snapshot.gpuLedger[Number(select.value)];
      if (run) renderRun(run);
    });
    label.append(select);
    head.append(label);
  }

  sec.append(head, tierRow, runWrap);
  if (snapshot.gpuLedger[0]) {
    renderRun(snapshot.gpuLedger[0]);
  } else {
    runWrap.append(
      el(doc, 'p', 'aw-bench-fallback', 'No verified hardware GPU runs recorded yet.'),
    );
  }
  return sec;
}

function buildColdBootSection(doc: Document, snapshot: PublicBenchmarksSnapshot): HTMLElement {
  const sec = el(doc, 'section', 'aw-bench-sec');
  const { budgets, points } = snapshot.coldBootTimeline;
  sec.append(
    el(doc, 'h2', undefined, 'Cold-Boot & Bundle Diet Timeline'),
    el(
      doc,
      'p',
      'aw-bench-lead',
      `Tracks bare / initial HTML+preload gzip against the ${formatBytes(budgets.initialHtmlAndPreloadGz)} ceiling and onboarding-boot against ${formatBytes(budgets.onboardingBootGz)} (target first view <= ${(budgets.firstViewMs / 1000).toFixed(1)} s). /benchmarks itself sits in an isolated chunk (+0 B on bare /).`,
    ),
  );

  const chartBox = el(doc, 'div', 'aw-bench-chart-box');
  chartBox.append(buildColdBootChart(doc, snapshot.coldBootTimeline));
  sec.append(chartBox);

  const tableWrap = el(doc, 'div', 'aw-bench-table-wrap');
  const table = el(doc, 'table', 'aw-bench-table');
  const thead = el(doc, 'thead');
  const hr = el(doc, 'tr');
  for (const h of [
    'Date',
    'Milestone',
    'Initial Preload Gz',
    'Onboarding Gz',
    'First Frame p50',
    'Notes',
  ]) {
    const th = el(doc, 'th', undefined, h);
    th.scope = 'col';
    hr.append(th);
  }
  thead.append(hr);
  const tbody = el(doc, 'tbody');
  for (const pt of points) {
    const tr = el(doc, 'tr');
    tr.append(
      el(doc, 'td', 'aw-bench-num', pt.date),
      el(doc, 'td', undefined, `${pt.label} (${pt.commit.slice(0, 7)})`),
      el(doc, 'td', 'aw-bench-num', formatBytes(pt.initialHtmlAndPreloadGz)),
      el(doc, 'td', 'aw-bench-num', formatBytes(pt.onboardingBootGz)),
      el(
        doc,
        'td',
        'aw-bench-num',
        pt.firstFrameP50Ms !== null ? `${Math.round(pt.firstFrameP50Ms)} ms` : '—',
      ),
      el(doc, 'td', undefined, pt.note),
    );
    tbody.append(tr);
  }
  table.append(thead, tbody);
  tableWrap.append(table);
  sec.append(tableWrap);
  return sec;
}

/** Loads `/benchmarks/data.json` and renders all `/benchmarks` sections (or static fallback). */
export async function mountBenchmarksPage(
  doc: Document,
  root: HTMLElement,
  options: MountBenchmarksOptions = {},
): Promise<BenchmarksPageHandle> {
  const fetchFn: CommunityFetchFn = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const { snapshot, errorReason } = await loadSnapshot(fetchFn, options.snapshot);

  clearChildren(root);
  const communitySec = el(doc, 'section', 'aw-bench-sec');

  if (!snapshot) {
    const fallbackSec = el(doc, 'section', 'aw-bench-sec');
    fallbackSec.append(
      el(doc, 'h2', undefined, 'Static Snapshot Unavailable'),
      el(
        doc,
        'p',
        'aw-bench-fallback',
        errorReason ?? 'Verified static ledger is currently unavailable.',
      ),
    );
    root.append(buildHeader(doc, null), fallbackSec, communitySec);
    const commHandle = mountCommunitySection(doc, communitySec, {
      fetchImpl: fetchFn,
      timeoutMs: options.communityTimeoutMs,
    });
    return {
      snapshot: null,
      destroy() {
        commHandle.destroy();
        clearChildren(root);
      },
    };
  }

  const subsystemsSec = el(doc, 'section', 'aw-bench-sec');
  root.append(
    buildHeader(doc, snapshot),
    buildExecutiveScorecards(doc, snapshot),
    buildGpuSection(doc, snapshot),
    subsystemsSec,
    buildColdBootSection(doc, snapshot),
    communitySec,
  );

  const subHandle = mountSubsystemsSection(doc, subsystemsSec, snapshot);
  const commHandle = mountCommunitySection(doc, communitySec, {
    fetchImpl: fetchFn,
    timeoutMs: options.communityTimeoutMs,
  });

  return {
    snapshot,
    destroy() {
      subHandle.destroy();
      commHandle.destroy();
      clearChildren(root);
    },
  };
}

// Verified Apple Metal 3 GPU frame & per-pass scoreboard view for `/benchmarks`.
// Safe DOM only (`createElement` / `textContent`), zero `innerHTML`.
import { renderGpuPassChart } from './charts.ts';
import { createRadioGroup, el, statusBadge } from './dom.ts';
import { formatMs, type GpuLedgerEntry, type HardwareBudgets } from './types.ts';

/** Renders hardware-tier budget reference cards and interactive Metal 3 GPU pass breakdown. */
export function renderGpuSection(
  container: HTMLElement,
  gpuLedger: readonly GpuLedgerEntry[],
  hardwareBudgets: HardwareBudgets,
): void {
  container.replaceChildren();

  // Hardware-tier ceiling reference cards
  if (hardwareBudgets.tiers.length > 0) {
    const grid = el('div', {
      className: 'bench-tier-grid',
      attrs: { 'aria-label': 'Hardware tier GPU budgets' },
    });
    for (const tier of hardwareBudgets.tiers) {
      const stretch =
        tier.stretchGpuBudgetMs !== undefined
          ? ` (stretch ${formatMs(tier.stretchGpuBudgetMs)})`
          : '';
      grid.append(
        el('div', { className: 'bench-tier-card' }, [
          el('strong', { text: `${tier.id} · ${formatMs(tier.gpuBudgetMs)} GPU` }),
          el('span', {
            className: 'bench-subtext',
            text: `${tier.target} — ${tier.resolution}${stretch}`,
          }),
        ]),
      );
    }
    container.append(grid);
  }

  if (gpuLedger.length === 0) {
    container.append(
      el('div', { className: 'bench-callout', attrs: { role: 'status' } }, [
        el('strong', { text: 'No verified Metal 3 GPU runs in this snapshot yet.' }),
        el('span', {
          text: 'Software adapters (SwiftShader / llvmpipe / WARP) are excluded from the public GPU ledger.',
        }),
      ]),
    );
    return;
  }

  let selectedIndex = 0;
  const runDetailHost = el('div', { attrs: { 'data-gpu-detail': 'true' } });

  const renderSelectedRun = (): void => {
    runDetailHost.replaceChildren();
    const entry = gpuLedger[selectedIndex];
    if (!entry) return;

    const frameStatus = entry.frameP95Ms <= hardwareBudgets.frameBudgetMs ? 'pass' : 'over';
    const meta = el('div', { className: 'bench-fleet-strip' }, [
      el('span', { text: `Adapter: ${entry.adapter}` }),
      el('span', { text: `Host: ${entry.hostClass}` }),
      el('span', { text: `Scene: ${entry.scene} (${entry.quality})` }),
      el('span', { text: `Resolution: ${entry.resolution}` }),
      el('span', { text: `Commit: ${entry.commit.slice(0, 9)}` }),
      el('span', { text: `Recorded: ${entry.recordedAt.slice(0, 10)}` }),
      statusBadge(
        frameStatus,
        `Frame p50 ${formatMs(entry.frameP50Ms)} · p95 ${formatMs(entry.frameP95Ms)} / ${formatMs(hardwareBudgets.frameBudgetMs)}`,
      ),
    ]);
    runDetailHost.append(meta);
    runDetailHost.append(renderGpuPassChart(entry, hardwareBudgets));

    // Accessible per-pass data table
    const tableWrap = el('div', {
      className: 'bench-table-wrap',
      attrs: { tabindex: '0', role: 'region', 'aria-label': 'Metal 3 per-pass GPU timings' },
    });
    const table = el('table', { className: 'bench-table' });
    const thead = el('thead', undefined, [
      el('tr', undefined, [
        el('th', { text: 'Render Pass', attrs: { scope: 'col' } }),
        el('th', { text: 'p50', className: 'bench-num', attrs: { scope: 'col' } }),
        el('th', { text: 'p95', className: 'bench-num', attrs: { scope: 'col' } }),
        el('th', { text: 'Budget', className: 'bench-num', attrs: { scope: 'col' } }),
        el('th', { text: 'Status', attrs: { scope: 'col' } }),
      ]),
    ]);
    const tbody = el('tbody');
    for (const pass of entry.passes) {
      const verdictLabel =
        pass.verdict === 'pass' ? 'Pass' : pass.verdict === 'over' ? 'Over' : 'No budget';
      tbody.append(
        el('tr', undefined, [
          el('td', { text: pass.pass }),
          el('td', { text: formatMs(pass.p50Ms), className: 'bench-num' }),
          el('td', { text: formatMs(pass.p95Ms), className: 'bench-num' }),
          el('td', {
            text: pass.budgetMs !== null ? formatMs(pass.budgetMs) : '—',
            className: 'bench-num',
          }),
          el('td', undefined, [statusBadge(pass.verdict, verdictLabel)]),
        ]),
      );
    }
    table.append(thead, tbody);
    tableWrap.append(table);
    runDetailHost.append(tableWrap);
  };

  if (gpuLedger.length > 1) {
    const controls = el('div', { className: 'bench-controls' });
    controls.append(el('span', { className: 'bench-control-label', text: 'Captured run:' }));
    const choices = gpuLedger.map((entry, idx) => ({
      value: String(idx),
      label: `${entry.scene} · ${entry.quality} (${entry.resolution})`,
    }));
    controls.append(
      createRadioGroup({
        ariaLabel: 'Select verified Metal 3 GPU capture',
        choices,
        selected: '0',
        onChange: (val) => {
          const parsed = Number.parseInt(val, 10);
          if (Number.isInteger(parsed) && parsed >= 0 && parsed < gpuLedger.length) {
            selectedIndex = parsed;
            renderSelectedRun();
          }
        },
      }),
    );
    container.append(controls);
  }

  renderSelectedRun();
  container.append(runDetailHost);
}

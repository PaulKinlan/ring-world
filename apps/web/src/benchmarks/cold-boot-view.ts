// Cold-boot JS bundle diet timeline section for `/benchmarks`.
// Safe DOM only (`createElement` / `textContent`), zero `innerHTML`.
import { renderColdBootChart } from './charts.ts';
import { el, statusBadge } from './dom.ts';
import { type ColdBootTimeline, formatBytes, formatMs } from './types.ts';

/** Renders Section 4: Cold-Boot & JS Bundle Diet Timeline chart + milestone table. */
export function renderColdBootSection(container: HTMLElement, timeline: ColdBootTimeline): void {
  container.replaceChildren();

  const {
    initialHtmlAndPreloadGz: initCap,
    onboardingBootGz: onbCap,
    firstViewMs,
  } = timeline.budgets;

  const strip = el('div', { className: 'bench-fleet-strip' }, [
    el('strong', { text: 'Cold-Boot Ratchets:' }),
    el('span', { text: `Bare / initial HTML + preload ≤ ${formatBytes(initCap)} gz` }),
    el('span', { text: `onboarding-boot ≤ ${formatBytes(onbCap)} gz` }),
    el('span', { text: `First view target ≤ ${formatMs(firstViewMs)}` }),
    statusBadge('pass', '+0 B bare / impact from /benchmarks'),
  ]);
  container.append(strip);

  if (timeline.points.length === 0) {
    container.append(
      el('div', {
        className: 'bench-callout',
        text: 'No cold-boot timeline points recorded in this snapshot.',
      }),
    );
    return;
  }

  container.append(renderColdBootChart(timeline));

  const tableWrap = el('div', {
    className: 'bench-table-wrap',
    attrs: { tabindex: '0', role: 'region', 'aria-label': 'Cold-boot bundle size history table' },
  });
  const table = el('table', { className: 'bench-table' });
  table.append(
    el('thead', undefined, [
      el('tr', undefined, [
        el('th', { text: 'Date', attrs: { scope: 'col' } }),
        el('th', { text: 'Milestone', attrs: { scope: 'col' } }),
        el('th', { text: 'Initial HTML+Preload', className: 'bench-num', attrs: { scope: 'col' } }),
        el('th', { text: 'onboarding-boot', className: 'bench-num', attrs: { scope: 'col' } }),
        el('th', { text: 'First Frame p50', className: 'bench-num', attrs: { scope: 'col' } }),
        el('th', { text: 'Budget', attrs: { scope: 'col' } }),
      ]),
    ]),
  );

  const tbody = el('tbody');
  for (const pt of [...timeline.points].reverse()) {
    const withinBudget = pt.initialHtmlAndPreloadGz <= initCap && pt.onboardingBootGz <= onbCap;
    tbody.append(
      el('tr', undefined, [
        el('td', undefined, [
          el('div', { text: pt.date }),
          el('span', { className: 'bench-subtext', text: pt.commit.slice(0, 9) }),
        ]),
        el('td', undefined, [
          el('div', { text: pt.label }),
          ...(pt.note ? [el('span', { className: 'bench-subtext', text: pt.note })] : []),
        ]),
        el('td', { text: formatBytes(pt.initialHtmlAndPreloadGz), className: 'bench-num' }),
        el('td', { text: formatBytes(pt.onboardingBootGz), className: 'bench-num' }),
        el('td', {
          text: pt.firstFrameP50Ms !== null ? formatMs(pt.firstFrameP50Ms) : '—',
          className: 'bench-num',
        }),
        el('td', undefined, [
          statusBadge(withinBudget ? 'pass' : 'over', withinBudget ? 'Within cap' : 'Over cap'),
        ]),
      ]),
    );
  }
  table.append(tbody);
  tableWrap.append(table);
  container.append(tableWrap);
}

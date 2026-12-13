// Safe inline `<svg>` chart builders for `/benchmarks` (Metal 3 GPU passes & cold-boot bundle diet).
// Uses exclusively `document.createElementNS` + `textContent` — zero `innerHTML`.
import { el, svgEl } from './dom.ts';
import {
  type ColdBootTimeline,
  formatBytes,
  formatMs,
  type GpuLedgerEntry,
  type HardwareBudgets,
} from './types.ts';

/**
 * Renders an accessible inline `<svg>` horizontal bar chart for Apple Metal 3 GPU frame & per-pass
 * p50/p95 timings with vertical budget ticks against `16.67 ms` (60 fps) and tier ceilings.
 */
export function renderGpuPassChart(
  entry: GpuLedgerEntry,
  hardwareBudgets: HardwareBudgets,
): HTMLDivElement {
  const wrap = el('div', { className: 'bench-chart-wrap' });
  const frameBudget = hardwareBudgets.frameBudgetMs || 16.67;
  const laptopBudget = hardwareBudgets.tiers.find((t) => t.id === 'laptop')?.gpuBudgetMs ?? 8;
  const desktopBudget = hardwareBudgets.tiers.find((t) => t.id === 'desktop')?.gpuBudgetMs ?? 12;

  const rows: Array<{
    readonly label: string;
    readonly p50: number;
    readonly p95: number;
    readonly budget: number | null;
    readonly status: 'pass' | 'over' | 'unknown';
    readonly isSummary?: boolean;
  }> = [
    {
      label: 'Frame total',
      p50: entry.frameP50Ms,
      p95: entry.frameP95Ms,
      budget: frameBudget,
      status: entry.frameP95Ms <= frameBudget ? 'pass' : 'over',
      isSummary: true,
    },
    {
      label: 'GPU passes sum',
      p50: entry.gpuSumP50Ms,
      p95: entry.gpuSumP95Ms,
      budget: desktopBudget,
      status: entry.gpuSumP50Ms <= desktopBudget ? 'pass' : 'over',
      isSummary: true,
    },
    ...entry.passes.map((p) => ({
      label: p.pass,
      p50: p.p50Ms,
      p95: p.p95Ms,
      budget: p.budgetMs,
      status: p.verdict,
    })),
  ];

  const maxObserved = rows.reduce(
    (acc, r) => Math.max(acc, r.p50, r.p95, r.budget ?? 0),
    frameBudget,
  );
  const scaleMax = Math.max(frameBudget * 1.12, maxObserved * 1.12);

  const width = 760;
  const labelW = 152;
  const valueW = 162;
  const plotX = labelW;
  const plotW = width - labelW - valueW;
  const rowH = 28;
  const topPad = 34;
  const bottomPad = 24;
  const height = topPad + rows.length * rowH + bottomPad;

  const xOf = (ms: number): number => plotX + (Math.max(0, ms) / scaleMax) * plotW;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': `Apple Metal 3 GPU timings for ${entry.scene} (${entry.quality}): frame p50 ${formatMs(entry.frameP50Ms)}, p95 ${formatMs(entry.frameP95Ms)} vs ${formatMs(frameBudget)} 60 fps budget`,
  });
  svg.append(
    svgEl(
      'title',
      undefined,
      `Metal 3 GPU frame and pass timings for ${entry.scene} (${entry.quality})`,
    ),
    svgEl(
      'desc',
      undefined,
      `Horizontal bars show p50 ms and whisker markers show p95 ms relative to per-pass budgets, 8 ms laptop, 12 ms desktop, and ${formatMs(frameBudget)} 60 fps ceilings.`,
    ),
  );

  // Reference vertical grid lines: 8 ms laptop, 12 ms desktop, 16.67 ms 60 fps.
  const refs: Array<{
    readonly ms: number;
    readonly label: string;
    readonly color: string;
    readonly dash: string;
  }> = [
    {
      ms: laptopBudget,
      label: `${laptopBudget}ms laptop`,
      color: 'rgba(134,224,162,0.55)',
      dash: '3 4',
    },
    {
      ms: desktopBudget,
      label: `${desktopBudget}ms desktop`,
      color: 'rgba(255,200,114,0.6)',
      dash: '5 4',
    },
    {
      ms: frameBudget,
      label: `${frameBudget.toFixed(2)}ms (60fps)`,
      color: 'rgba(255,143,143,0.75)',
      dash: '6 3',
    },
  ];

  for (const ref of refs) {
    const x = xOf(ref.ms);
    svg.append(
      svgEl('line', {
        x1: x.toFixed(1),
        y1: topPad - 8,
        x2: x.toFixed(1),
        y2: height - bottomPad + 4,
        stroke: ref.color,
        'stroke-width': 1.2,
        'stroke-dasharray': ref.dash,
      }),
      svgEl(
        'text',
        {
          x: x.toFixed(1),
          y: topPad - 14,
          fill: ref.color,
          'font-size': 10.5,
          'text-anchor': 'middle',
        },
        ref.label,
      ),
    );
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const y = topPad + i * rowH;
    const barY = y + 6;
    const barH = row.isSummary ? 15 : 12;

    // Subtle track background
    svg.append(
      svgEl('rect', {
        x: plotX,
        y: barY,
        width: plotW,
        height: barH,
        rx: 3,
        fill: 'rgba(255,255,255,0.06)',
      }),
    );

    // Row label
    svg.append(
      svgEl(
        'text',
        {
          x: plotX - 10,
          y: barY + barH - 2,
          fill: row.isSummary ? '#f3f6fb' : '#c3ccdc',
          'font-size': 12,
          'font-weight': row.isSummary ? 700 : 500,
          'text-anchor': 'end',
        },
        row.label,
      ),
    );

    const fill =
      row.status === 'over'
        ? '#ff8f8f'
        : row.status === 'pass'
          ? row.isSummary
            ? '#ffc872'
            : '#86e0a2'
          : '#9aa7bd';

    const p50W = Math.max(2, xOf(row.p50) - plotX);
    svg.append(
      svgEl('rect', {
        x: plotX,
        y: barY,
        width: p50W.toFixed(1),
        height: barH,
        rx: 3,
        fill,
        ...(row.status === 'over' ? { stroke: '#ff8f8f', 'stroke-width': 1.2 } : {}),
      }),
    );

    // p95 whisker line + diamond cap
    const x95 = xOf(row.p95);
    const x50 = plotX + p50W;
    if (x95 > x50 + 1) {
      const midY = barY + barH / 2;
      svg.append(
        svgEl('line', {
          x1: x50.toFixed(1),
          y1: midY.toFixed(1),
          x2: x95.toFixed(1),
          y2: midY.toFixed(1),
          stroke: '#f3f6fb',
          'stroke-width': 1.5,
        }),
        svgEl('line', {
          x1: x95.toFixed(1),
          y1: (barY + 2).toFixed(1),
          x2: x95.toFixed(1),
          y2: (barY + barH - 2).toFixed(1),
          stroke: '#f3f6fb',
          'stroke-width': 1.8,
        }),
      );
    }

    // Per-pass budget tick marker
    if (row.budget !== null && !row.isSummary) {
      const bx = xOf(row.budget);
      svg.append(
        svgEl('line', {
          x1: bx.toFixed(1),
          y1: barY - 2,
          x2: bx.toFixed(1),
          y2: barY + barH + 2,
          stroke: '#ffc872',
          'stroke-width': 2,
        }),
      );
    }

    // Readout text on right with non-color symbol
    const mark = row.status === 'pass' ? '✓' : row.status === 'over' ? '▲' : '—';
    svg.append(
      svgEl(
        'text',
        {
          x: plotX + plotW + 10,
          y: barY + barH - 2,
          fill: row.status === 'over' ? '#ff8f8f' : '#f3f6fb',
          'font-size': 11.5,
        },
        `${mark} ${formatMs(row.p50)} / ${formatMs(row.p95)}`,
      ),
    );
  }

  // Footer legend inside SVG
  svg.append(
    svgEl(
      'text',
      {
        x: plotX,
        y: height - 6,
        fill: '#c3ccdc',
        'font-size': 10.5,
      },
      'Solid bar = p50 ms  |  White whisker = p95 ms  |  Amber tick = pass budget  |  ✓ Pass  ▲ Over',
    ),
  );

  wrap.append(svg);
  return wrap;
}

/**
 * Renders an accessible inline `<svg>` trend chart for bare `/` cold-boot gzip weight against
 * the `170 kB` initial HTML+preload ceiling and `90 kB` `onboarding-boot` ceiling.
 */
export function renderColdBootChart(timeline: ColdBootTimeline): HTMLDivElement {
  const wrap = el('div', { className: 'bench-chart-wrap' });
  const points = timeline.points;
  const initCap = timeline.budgets.initialHtmlAndPreloadGz;
  const onbCap = timeline.budgets.onboardingBootGz;

  const width = 760;
  const height = 230;
  const padL = 64;
  const padR = 26;
  const padT = 26;
  const padB = 46;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxBytes = points.reduce(
    (acc, pt) => Math.max(acc, pt.initialHtmlAndPreloadGz, pt.onboardingBootGz),
    Math.max(initCap, onbCap),
  );
  const yMax = Math.max(10_000, maxBytes * 1.12);

  const xOf = (i: number): number =>
    points.length <= 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW;
  const yOf = (bytes: number): number => padT + plotH - (Math.max(0, bytes) / yMax) * plotH;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': `Cold-boot JS bundle diet chart across ${points.length} milestones against ${formatBytes(initCap)} initial and ${formatBytes(onbCap)} onboarding ceilings`,
  });
  svg.append(
    svgEl('title', undefined, 'Bare / cold-boot gzip bundle size timeline'),
    svgEl(
      'desc',
      undefined,
      `Amber circles plot bare / initial HTML plus preload gzip bytes against the ${formatBytes(initCap)} cap; green diamonds plot onboarding-boot gzip bytes against the ${formatBytes(onbCap)} cap.`,
    ),
  );

  // Horizontal axes & budget ceilings
  for (const tick of [0, 0.5, 1]) {
    const val = yMax * tick;
    const y = yOf(val);
    svg.append(
      svgEl('line', {
        x1: padL,
        y1: y.toFixed(1),
        x2: padL + plotW,
        y2: y.toFixed(1),
        stroke: 'rgba(255,255,255,0.1)',
        'stroke-width': 1,
      }),
      svgEl(
        'text',
        {
          x: padL - 8,
          y: (y + 4).toFixed(1),
          fill: '#c3ccdc',
          'font-size': 10.5,
          'text-anchor': 'end',
        },
        formatBytes(val),
      ),
    );
  }

  // Ceiling reference lines
  const ceilings: Array<{
    readonly val: number;
    readonly label: string;
    readonly color: string;
    readonly dash: string;
  }> = [
    { val: initCap, label: `Initial cap ${formatBytes(initCap)}`, color: '#ffc872', dash: '6 4' },
    { val: onbCap, label: `Onboarding cap ${formatBytes(onbCap)}`, color: '#86e0a2', dash: '3 4' },
  ];
  for (const c of ceilings) {
    const y = yOf(c.val);
    svg.append(
      svgEl('line', {
        x1: padL,
        y1: y.toFixed(1),
        x2: padL + plotW,
        y2: y.toFixed(1),
        stroke: c.color,
        'stroke-width': 1.4,
        'stroke-dasharray': c.dash,
      }),
      svgEl(
        'text',
        {
          x: padL + plotW,
          y: (y - 5).toFixed(1),
          fill: c.color,
          'font-size': 10.5,
          'text-anchor': 'end',
        },
        c.label,
      ),
    );
  }

  if (points.length > 0) {
    const initCoords = points.map(
      (pt, i) => `${xOf(i).toFixed(1)},${yOf(pt.initialHtmlAndPreloadGz).toFixed(1)}`,
    );
    const onbCoords = points.map(
      (pt, i) => `${xOf(i).toFixed(1)},${yOf(pt.onboardingBootGz).toFixed(1)}`,
    );

    if (points.length > 1) {
      svg.append(
        svgEl('polyline', {
          points: initCoords.join(' '),
          fill: 'none',
          stroke: '#ffc872',
          'stroke-width': 2.2,
        }),
        svgEl('polyline', {
          points: onbCoords.join(' '),
          fill: 'none',
          stroke: '#86e0a2',
          'stroke-width': 2.2,
          'stroke-dasharray': '4 2',
        }),
      );
    }

    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      if (!pt) continue;
      const x = xOf(i);
      const yInit = yOf(pt.initialHtmlAndPreloadGz);
      const yOnb = yOf(pt.onboardingBootGz);

      // Circle marker for initial HTML+preload
      svg.append(
        svgEl('circle', {
          cx: x.toFixed(1),
          cy: yInit.toFixed(1),
          r: 4.5,
          fill: pt.initialHtmlAndPreloadGz <= initCap ? '#ffc872' : '#ff8f8f',
          stroke: '#070a11',
          'stroke-width': 1.4,
        }),
      );

      // Diamond marker for onboarding-boot (distinct shape, never color alone)
      const d = 5;
      svg.append(
        svgEl('polygon', {
          points: `${x.toFixed(1)},${(yOnb - d).toFixed(1)} ${(x + d).toFixed(1)},${yOnb.toFixed(1)} ${x.toFixed(1)},${(yOnb + d).toFixed(1)} ${(x - d).toFixed(1)},${yOnb.toFixed(1)}`,
          fill: pt.onboardingBootGz <= onbCap ? '#86e0a2' : '#ff8f8f',
          stroke: '#070a11',
          'stroke-width': 1.2,
        }),
      );

      // X-axis date label
      svg.append(
        svgEl(
          'text',
          {
            x: x.toFixed(1),
            y: height - 24,
            fill: '#c3ccdc',
            'font-size': 10.5,
            'text-anchor': 'middle',
          },
          pt.date,
        ),
      );
    }
  }

  svg.append(
    svgEl(
      'text',
      {
        x: padL,
        y: height - 6,
        fill: '#c3ccdc',
        'font-size': 10.5,
      },
      '● Initial HTML + preload gz   |   ◆ onboarding-boot gz',
    ),
  );

  wrap.append(svg);
  return wrap;
}

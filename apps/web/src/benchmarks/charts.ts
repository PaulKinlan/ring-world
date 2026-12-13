// Pure createElementNS inline SVG chart builders for /benchmarks.
import { svgEl } from './dom.ts';
import type { GpuLedgerRun, PublicBenchmarksSnapshot } from './types.ts';

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function barFill(verdict: 'pass' | 'over' | 'unknown'): string {
  if (verdict === 'over') return 'var(--aw-bad, #ff8f8f)';
  if (verdict === 'pass') return 'var(--aw-good, #86e0a2)';
  return 'var(--aw-accent, #ffc872)';
}

/** Builds an accessible horizontal bar chart for one Apple Metal 3 GPU ledger run. */
export function buildGpuPassChart(
  doc: Document,
  run: GpuLedgerRun,
  frameBudgetMs: number,
): SVGSVGElement {
  const rowH = 30;
  const padTop = 28;
  const padBottom = 28;
  const labelW = 104;
  const chartW = 420;
  const rightW = 116;
  const width = labelW + chartW + rightW;
  const height = padTop + Math.max(1, run.passes.length) * rowH + padBottom;

  const maxData = run.passes.reduce((acc, p) => Math.max(acc, p.p95Ms, p.budgetMs ?? 0), 0.5);
  const maxAxisMs = Math.max(4, Math.ceil(maxData * 1.15 * 2) / 2);
  const toX = (ms: number) => labelW + clamp(ms / maxAxisMs, 0, 1) * chartW;

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': `Apple Metal 3 GPU passes for ${run.scene} (${run.resolution}, ${run.quality}), frame p50 ${run.frameP50Ms.toFixed(1)} ms of ${frameBudgetMs.toFixed(2)} ms budget`,
    class: 'aw-bench-svg',
  });
  svg.append(
    svgEl(
      doc,
      'title',
      undefined,
      `${run.adapter} ${run.scene} pass latencies (p50 solid bar, p95 whisker, dashed budget tick)`,
    ),
  );

  // Axis ticks
  const steps = 4;
  for (let i = 0; i <= steps; i++) {
    const val = (maxAxisMs * i) / steps;
    const x = toX(val);
    svg.append(
      svgEl(doc, 'line', {
        x1: x.toFixed(1),
        y1: padTop - 4,
        x2: x.toFixed(1),
        y2: height - padBottom + 4,
        class: 'aw-svg-grid',
      }),
      svgEl(
        doc,
        'text',
        {
          x: x.toFixed(1),
          y: height - 8,
          'text-anchor': 'middle',
          class: 'aw-svg-axis',
        },
        `${val.toFixed(1)} ms`,
      ),
    );
  }

  run.passes.forEach((p, idx) => {
    const y = padTop + idx * rowH;
    const barY = y + 6;
    const barH = 14;
    const w50 = Math.max(2, toX(p.p50Ms) - labelW);
    const x95 = toX(p.p95Ms);

    svg.append(
      svgEl(
        doc,
        'text',
        {
          x: labelW - 10,
          y: y + 17,
          'text-anchor': 'end',
          class: 'aw-svg-label',
        },
        p.pass,
      ),
      svgEl(doc, 'rect', {
        x: labelW,
        y: barY,
        width: chartW,
        height: barH,
        rx: 3,
        class: 'aw-svg-track',
      }),
      svgEl(doc, 'rect', {
        x: labelW,
        y: barY,
        width: w50.toFixed(1),
        height: barH,
        rx: 3,
        fill: barFill(p.verdict),
        stroke: p.verdict === 'over' ? 'var(--aw-bad, #ff8f8f)' : 'none',
        'stroke-dasharray': p.verdict === 'over' ? '4 2' : 'none',
      }),
      svgEl(doc, 'line', {
        x1: (labelW + w50).toFixed(1),
        y1: barY + barH / 2,
        x2: x95.toFixed(1),
        y2: barY + barH / 2,
        class: 'aw-svg-whisker',
      }),
      svgEl(doc, 'line', {
        x1: x95.toFixed(1),
        y1: barY + 2,
        x2: x95.toFixed(1),
        y2: barY + barH - 2,
        class: 'aw-svg-whisker',
      }),
    );

    if (p.budgetMs !== null) {
      const bx = toX(p.budgetMs);
      svg.append(
        svgEl(doc, 'line', {
          x1: bx.toFixed(1),
          y1: barY - 3,
          x2: bx.toFixed(1),
          y2: barY + barH + 3,
          class: 'aw-svg-budget',
        }),
      );
    }

    const summary = `${p.p50Ms.toFixed(2)} / ${p.p95Ms.toFixed(2)} ms`;
    svg.append(
      svgEl(
        doc,
        'text',
        {
          x: labelW + chartW + 8,
          y: y + 17,
          class: 'aw-svg-value',
        },
        summary,
      ),
    );
  });

  return svg;
}

/** Builds a cold-boot JS bundle gzip trend chart against the 170 kB / 90 kB budgets. */
export function buildColdBootChart(
  doc: Document,
  timeline: PublicBenchmarksSnapshot['coldBootTimeline'],
): SVGSVGElement {
  const width = 640;
  const height = 220;
  const padLeft = 64;
  const padRight = 24;
  const padTop = 22;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxGz = Math.max(
    timeline.budgets.initialHtmlAndPreloadGz * 1.1,
    ...timeline.points.map((p) => p.initialHtmlAndPreloadGz * 1.05),
  );
  const toY = (bytes: number) => padTop + plotH - clamp(bytes / maxGz, 0, 1) * plotH;
  const count = timeline.points.length;
  const toX = (i: number) =>
    count <= 1 ? padLeft + plotW / 2 : padLeft + (i / (count - 1)) * plotW;

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': `Cold-boot gzip bundle trend against ${Math.round(timeline.budgets.initialHtmlAndPreloadGz / 1000)} kB initial and ${Math.round(timeline.budgets.onboardingBootGz / 1000)} kB onboarding budgets`,
    class: 'aw-bench-svg',
  });
  svg.append(
    svgEl(
      doc,
      'title',
      undefined,
      'Bare / initial preload and onboarding-boot gzip sizes across commits',
    ),
  );

  // Horizontal budget reference lines
  const refs = [
    {
      bytes: timeline.budgets.initialHtmlAndPreloadGz,
      label: `${Math.round(timeline.budgets.initialHtmlAndPreloadGz / 1000)} kB cap`,
      cls: 'aw-svg-budget-warn',
    },
    {
      bytes: timeline.budgets.onboardingBootGz,
      label: `${Math.round(timeline.budgets.onboardingBootGz / 1000)} kB onboarding`,
      cls: 'aw-svg-budget',
    },
  ];
  for (const ref of refs) {
    const y = toY(ref.bytes);
    svg.append(
      svgEl(doc, 'line', {
        x1: padLeft,
        y1: y.toFixed(1),
        x2: width - padRight,
        y2: y.toFixed(1),
        class: ref.cls,
      }),
      svgEl(
        doc,
        'text',
        { x: padLeft - 6, y: (y + 4).toFixed(1), 'text-anchor': 'end', class: 'aw-svg-axis' },
        ref.label,
      ),
    );
  }

  if (count > 0) {
    const initPts = timeline.points
      .map((p, i) => `${toX(i).toFixed(1)},${toY(p.initialHtmlAndPreloadGz).toFixed(1)}`)
      .join(' ');
    const onbPts = timeline.points
      .map((p, i) => `${toX(i).toFixed(1)},${toY(p.onboardingBootGz).toFixed(1)}`)
      .join(' ');
    svg.append(
      svgEl(doc, 'polyline', { points: initPts, fill: 'none', class: 'aw-svg-line-init' }),
      svgEl(doc, 'polyline', { points: onbPts, fill: 'none', class: 'aw-svg-line-onb' }),
    );

    timeline.points.forEach((p, i) => {
      const x = toX(i);
      const yInit = toY(p.initialHtmlAndPreloadGz);
      const yOnb = toY(p.onboardingBootGz);
      svg.append(
        svgEl(doc, 'circle', {
          cx: x.toFixed(1),
          cy: yInit.toFixed(1),
          r: 4.5,
          class: 'aw-svg-dot-init',
        }),
        svgEl(doc, 'circle', {
          cx: x.toFixed(1),
          cy: yOnb.toFixed(1),
          r: 4,
          class: 'aw-svg-dot-onb',
        }),
        svgEl(
          doc,
          'text',
          { x: x.toFixed(1), y: height - 10, 'text-anchor': 'middle', class: 'aw-svg-axis' },
          p.date.slice(5),
        ),
      );
    });
  }

  return svg;
}

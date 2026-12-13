// DOM rendering helper for Perf Profiler GPU pass rows with coalesced membership hints (#5746).
import type { GpuPassSummary } from './model.ts';

/** Renders top GPU pass timing bars into `passesBox`, annotating coalesced host rows. */
export function renderPerfPassRows(
  doc: Document,
  passesBox: HTMLElement,
  passes: readonly GpuPassSummary[],
  maxPassBars: number,
): void {
  passesBox.replaceChildren();
  const topPasses = passes.slice(0, maxPassBars);
  if (topPasses.length === 0) {
    const empty = doc.createElement('div');
    empty.className = 'aw-pp-status';
    empty.textContent = 'Waiting for GPU pass telemetry…';
    passesBox.append(empty);
    return;
  }

  const scaleMs = Math.max(4, topPasses[0]?.p50Ms ?? 4);
  for (const p of topPasses) {
    const row = doc.createElement('div');
    row.className = 'aw-pp-pass-row';
    const label = doc.createElement('span');
    if (p.coalescedPasses && p.coalescedPasses.length > 0) {
      label.textContent = `${p.pass}+${p.coalescedPasses.length}`;
      row.title = `${p.pass} includes coalesced: ${p.coalescedPasses.join(', ')}`;
    } else {
      label.textContent = p.pass;
    }
    const track = doc.createElement('div');
    track.className = 'aw-pp-bar-track';
    const fill = doc.createElement('div');
    fill.className = 'aw-pp-bar-fill';
    fill.style.width = `${Math.max(4, Math.min(100, (p.p50Ms / scaleMs) * 100)).toFixed(1)}%`;
    if (p.p95Ms >= 4.0) fill.dataset.warn = 'true';
    track.append(fill);
    const val = doc.createElement('span');
    val.textContent = `${p.p50Ms.toFixed(2)}/${p.p95Ms.toFixed(2)}`;
    row.append(label, track, val);
    passesBox.append(row);
  }
}

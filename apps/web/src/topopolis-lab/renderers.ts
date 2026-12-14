// Pure 2D canvas diagram renderers for Topopolis Systems Lab:
// unrolled 4-river N-segment map, double-shell cross-section schematic, and trophic/drift sparklines.
import type { TopopolisBiosphereState, TopopolisCladeId } from '@arcward/worldgen';

export interface TopopolisHistorySample {
  readonly simYears: number;
  readonly meanDO: number;
  readonly meanTempC: number;
  readonly toolUseAptitude: number;
  readonly preSteamTechIndex: number;
  readonly clades: Readonly<Record<TopopolisCladeId, number>>;
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

/** Draws unrolled N-segment counter-flowing 4-river map onto a 2D canvas. */
export function renderQuadRiverMap(
  ctx: CanvasRenderingContext2D | null | undefined,
  width: number,
  height: number,
  state: TopopolisBiosphereState,
  selectedSegment: number,
): void {
  if (!ctx || width <= 0 || height <= 0) return;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#0c1622';
  ctx.fillRect(0, 0, width, height);

  const n = Math.max(1, state.segments.length);
  const padX = 16;
  const padY = 18;
  const mapW = Math.max(40, width - padX * 2);
  const mapH = Math.max(40, height - padY * 2);
  const segW = mapW / n;
  const laneH = mapH / 4;

  for (let i = 0; i < n; i++) {
    const seg = state.segments[i];
    if (!seg) continue;
    const x = padX + i * segW;
    ctx.fillStyle = seg.isDayPhase ? 'rgba(255, 224, 148, 0.14)' : 'rgba(20, 38, 66, 0.45)';
    ctx.fillRect(x, padY, segW - 1, mapH);

    // Boreal end ice indicator on extreme segments.
    if (seg.borealIceFraction > 0.04) {
      const iceAlpha = (0.12 + 0.55 * clamp01(seg.borealIceFraction)).toFixed(2);
      ctx.fillStyle = `rgba(186, 232, 255, ${iceAlpha})`;
      ctx.fillRect(x, padY, segW - 1, 6);
      ctx.fillRect(x, padY + mapH - 6, segW - 1, 6);
    }

    for (let k = 0; k < 4; k++) {
      const lane = seg.lanes[k];
      const ly = padY + k * laneH + laneH * 0.28;
      const lh = Math.max(8, laneH * 0.44);
      const oxy = lane ? clamp01(lane.dissolvedOxygen) : 0.7;
      const clr = lane ? clamp01(lane.clarity) : 0.7;
      const red = Math.round(40 + (1 - oxy) * 145);
      const green = Math.round(125 + oxy * 85);
      const blue = Math.round(170 + clr * 75);
      ctx.fillStyle = `rgb(${red}, ${green}, ${blue})`;
      ctx.fillRect(x + 2, ly, Math.max(4, segW - 5), lh);

      // Counter-flow direction arrow glyph.
      const dir = k % 2 === 0 ? 1 : -1;
      const cx = x + segW * 0.5;
      const cy = ly + lh * 0.5;
      ctx.strokeStyle = '#e8f7ff';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(cx - dir * 5, cy - 3);
      ctx.lineTo(cx + dir * 5, cy);
      ctx.lineTo(cx - dir * 5, cy + 3);
      ctx.stroke();
    }

    // Active segment highlight & label.
    ctx.strokeStyle = i === selectedSegment ? '#ffd166' : 'rgba(130, 170, 210, 0.28)';
    ctx.lineWidth = i === selectedSegment ? 2 : 1;
    ctx.strokeRect(x, padY, segW - 1, mapH);

    ctx.fillStyle = i === selectedSegment ? '#ffd166' : '#a8c2da';
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillText(`S${i}`, x + 4, padY - 4);
  }
}

/** Draws cross-section double-shell hull schematic, 4 stays, R/3 baffle, and maglev rings. */
export function renderDoubleShellSchematic(
  ctx: CanvasRenderingContext2D | null | undefined,
  width: number,
  height: number,
  state: TopopolisBiosphereState,
  segmentIndex: number,
): void {
  if (!ctx || width <= 0 || height <= 0) return;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#0a121d';
  ctx.fillRect(0, 0, width, height);

  const seg = state.segments[segmentIndex] ?? state.segments[0];
  const cx = width * 0.5;
  const cy = height * 0.52;
  const maxR = Math.max(28, Math.min(width, height) * 0.37);

  // Outer radiator glow scales with outer shell temperature.
  const radNorm = seg ? clamp01((seg.outerShellTempK - 220) / 140) : 0.4;
  ctx.strokeStyle = `rgba(${Math.round(110 + radNorm * 145)}, ${Math.round(150 - radNorm * 45)}, 195, 0.85)`;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
  ctx.stroke();

  // Sub-hull helical maglev tracks (-22 m local & -48 m express scaled into schematic annulus).
  ctx.strokeStyle = '#3f8cff';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, maxR * 0.91, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = '#6fe3ff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, maxR * 0.83, 0, Math.PI * 2);
  ctx.stroke();

  // 4 structural anchor stays at 90 degrees + R/3 radial light/seal baffle ring.
  ctx.strokeStyle = '#9bb2c9';
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * (maxR * 0.83), cy + Math.sin(a) * (maxR * 0.83));
    ctx.stroke();
  }

  // R/3 baffle annulus.
  ctx.strokeStyle = 'rgba(255, 198, 92, 0.72)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, maxR * 0.33, 0, Math.PI * 2);
  ctx.stroke();

  // Central axial illumination spindle.
  const lampAlpha = seg ? clamp01(0.25 + 0.75 * seg.lampOutput) : 0.8;
  ctx.fillStyle = `rgba(255, 240, 175, ${lampAlpha.toFixed(2)})`;
  ctx.beginPath();
  ctx.arc(cx, cy, 5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#cde1f5';
  ctx.font = '11px ui-monospace, monospace';
  if (seg) {
    ctx.fillText(
      `Seg ${seg.segmentIndex} | T ${seg.tempC.toFixed(1)}C | Rad ${seg.radiatorRejectionMW.toFixed(1)} MW | Thermo ${seg.thermoelectricMW.toFixed(1)} MW`,
      12,
      18,
    );
  }
}

/** Draws rolling multi-series sparklines for clades and century tool/tech drift. */
export function renderTrophicSparklines(
  ctx: CanvasRenderingContext2D | null | undefined,
  width: number,
  height: number,
  history: readonly TopopolisHistorySample[],
): void {
  if (!ctx || width <= 0 || height <= 0) return;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#0a121d';
  ctx.fillRect(0, 0, width, height);

  if (history.length < 2) {
    ctx.fillStyle = '#8fa9c2';
    ctx.font = '11px ui-monospace, monospace';
    ctx.fillText('Accumulating longitudinal samples...', 12, height * 0.5);
    return;
  }

  const series: ReadonlyArray<{
    readonly label: string;
    readonly color: string;
    readonly read: (s: TopopolisHistorySample) => number;
  }> = [
    { label: 'Flora', color: '#4cd97b', read: (s) => clamp01(s.clades.riparianTimber / 1.4) },
    { label: 'Shoals', color: '#48b9ff', read: (s) => clamp01(s.clades.riverShoals / 1.4) },
    { label: 'Apex', color: '#ff6b6b', read: (s) => clamp01(s.clades.apexRiparians / 1.2) },
    { label: 'ToolDrift', color: '#ffd166', read: (s) => clamp01(s.toolUseAptitude) },
    { label: 'TechIdx', color: '#d08cff', read: (s) => clamp01(s.preSteamTechIndex) },
  ];

  const padL = 10;
  const padT = 22;
  const plotW = Math.max(20, width - 20);
  const plotH = Math.max(20, height - padT - 12);

  for (let sIdx = 0; sIdx < series.length; sIdx++) {
    const item = series[sIdx];
    if (!item) continue;
    ctx.strokeStyle = item.color;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i < history.length; i++) {
      const sample = history[i];
      if (!sample) continue;
      const x = padL + (i / (history.length - 1)) * plotW;
      const y = padT + (1 - item.read(sample)) * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.fillStyle = item.color;
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillText(item.label, padL + sIdx * 62, 14);
  }
}

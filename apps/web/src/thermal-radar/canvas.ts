// Circular Canvas 2D pilot radar scope renderer (`?flags=thermal-radar`, Refs #331, #736).
// Draws concentric zoom rings (`2/8/25 km`), shadow-square/terminator penumbra bands,
// `@arcward/worldgen` weather cells, `@arcward/sim` thermal updraft columns, and target reticles.
import { dcos, dsin } from '@arcward/detmath';
import type { ThermalRadarSnapshot } from './model.ts';

export interface DrawThermalRadarOptions {
  readonly reducedMotion?: boolean;
  readonly forcedColors?: boolean;
  readonly sweepPhaseRad?: number;
}

const TWO_PI = 2 * Math.PI;

/**
 * Renders `snapshot` onto a circular Canvas 2D radar scope centered in `(widthPx, heightPx)`.
 */
export function drawThermalRadarCanvas(
  ctx: CanvasRenderingContext2D,
  snapshot: ThermalRadarSnapshot,
  widthPx: number,
  heightPx: number,
  opts: DrawThermalRadarOptions = {},
): void {
  if (!ctx || !snapshot || !Number.isFinite(widthPx) || !Number.isFinite(heightPx)) return;
  if (!(widthPx > 0) || !(heightPx > 0)) return;

  const cx = widthPx * 0.5;
  const cy = heightPx * 0.5;
  const scopeR = Math.max(24, Math.min(cx, cy) - 8);
  const reducedMotion = Boolean(opts.reducedMotion);
  const forcedColors = Boolean(opts.forcedColors);

  ctx.clearRect(0, 0, widthPx, heightPx);

  ctx.save();
  // Scope background circle & clip mask.
  ctx.beginPath();
  ctx.arc(cx, cy, scopeR, 0, TWO_PI);
  ctx.fillStyle = forcedColors ? 'Canvas' : 'rgba(8, 13, 21, 0.94)';
  ctx.fill();
  ctx.clip();

  // 1) Shadow-square / orbital terminator penumbra sweep band.
  if (snapshot.terminator.active) {
    const bx = cx + snapshot.terminator.screenNormX * scopeR;
    const by = cy + snapshot.terminator.screenNormY * scopeR;
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(snapshot.terminator.bandAxisAngleRad);
    const bandHalf = scopeR * 0.24;
    ctx.fillStyle = forcedColors
      ? 'rgba(128, 128, 128, 0.28)'
      : snapshot.terminator.phase === 'dawn'
        ? 'rgba(255, 198, 102, 0.16)'
        : 'rgba(116, 168, 255, 0.18)';
    ctx.fillRect(-scopeR * 1.4, -bandHalf, scopeR * 2.8, bandHalf * 2);
    ctx.strokeStyle = forcedColors ? 'Highlight' : 'rgba(255, 214, 138, 0.42)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(-scopeR * 1.4, 0);
    ctx.lineTo(scopeR * 1.4, 0);
    ctx.stroke();
    ctx.restore();
  }

  // 2) Precipitation & dense cloud cells (`rain`, `snow`, `dust`, overcast).
  for (const cell of snapshot.weatherCells) {
    const px = cx + cell.screenNormX * scopeR;
    const py = cy + cell.screenNormY * scopeR;
    const cellR = Math.max(6, Math.min(scopeR * 0.42, (cell.radiusM / snapshot.rangeM) * scopeR));
    ctx.beginPath();
    ctx.arc(px, py, cellR, 0, TWO_PI);
    if (forcedColors) {
      ctx.strokeStyle = 'CanvasText';
      ctx.lineWidth = 1;
      ctx.stroke();
    } else {
      const alpha =
        cell.precipKind !== 'none'
          ? 0.2 + cell.precipRate * 0.38
          : 0.1 + (cell.cloudCover - 0.5) * 0.22;
      ctx.fillStyle =
        cell.precipKind === 'snow'
          ? `rgba(175, 224, 255, ${alpha.toFixed(2)})`
          : cell.precipKind === 'dust'
            ? `rgba(232, 184, 114, ${alpha.toFixed(2)})`
            : cell.precipKind === 'rain'
              ? `rgba(72, 209, 174, ${alpha.toFixed(2)})`
              : `rgba(148, 168, 196, ${alpha.toFixed(2)})`;
      ctx.fill();
    }
  }

  // 3) Concentric range rings & crosshairs (`1/3`, `2/3`, `1.0`).
  ctx.strokeStyle = forcedColors ? 'ButtonBorder' : 'rgba(130, 176, 210, 0.26)';
  ctx.lineWidth = 1;
  for (const frac of [1 / 3, 2 / 3, 1]) {
    ctx.beginPath();
    ctx.arc(cx, cy, scopeR * frac, 0, TWO_PI);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(cx - scopeR, cy);
  ctx.lineTo(cx + scopeR, cy);
  ctx.moveTo(cx, cy - scopeR);
  ctx.lineTo(cx, cy + scopeR);
  ctx.stroke();

  // Subtle radar sweep beam only when reduced-motion is NOT enabled.
  if (!reducedMotion && opts.sweepPhaseRad !== undefined && Number.isFinite(opts.sweepPhaseRad)) {
    const sx = cx + dcos(opts.sweepPhaseRad) * scopeR;
    const sy = cy + dsin(opts.sweepPhaseRad) * scopeR;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(sx, sy);
    ctx.strokeStyle = forcedColors ? 'Highlight' : 'rgba(126, 231, 135, 0.36)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // 4) Thermal updraft column cores (`spire` gold-amber, `cascade`/`waterfall` cyan-emerald).
  const nearestId = snapshot.nearestThermal?.id;
  for (const blip of snapshot.thermals) {
    const px = cx + blip.screenNormX * scopeR;
    const py = cy + blip.screenNormY * scopeR;
    const colR = Math.max(4, Math.min(20, (blip.radiusM / snapshot.rangeM) * scopeR));
    const liftFactor = Math.max(0.25, Math.min(1, blip.liftMps / 7));

    ctx.beginPath();
    ctx.arc(px, py, colR, 0, TWO_PI);
    ctx.fillStyle = forcedColors
      ? 'Highlight'
      : blip.kind === 'spire'
        ? `rgba(255, 198, 92, ${(0.22 + 0.38 * liftFactor).toFixed(2)})`
        : `rgba(110, 231, 183, ${(0.22 + 0.38 * liftFactor).toFixed(2)})`;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(px, py, 2.6, 0, TWO_PI);
    ctx.fillStyle = forcedColors ? 'HighlightText' : blip.kind === 'spire' ? '#ffd37a' : '#7ee7c4';
    ctx.fill();

    if (blip.id === nearestId) {
      const bracket = colR + 4;
      ctx.strokeStyle = forcedColors ? 'Highlight' : '#ffffff';
      ctx.lineWidth = 1.25;
      ctx.strokeRect(px - bracket, py - bracket, bracket * 2, bracket * 2);
    }
  }

  // 5) Own-ship nose chevron at scope center + top orientation marker.
  ctx.fillStyle = forcedColors ? 'CanvasText' : '#f8fafc';
  ctx.beginPath();
  ctx.moveTo(cx, cy - 5);
  ctx.lineTo(cx + 4, cy + 4);
  ctx.lineTo(cx, cy + 2);
  ctx.lineTo(cx - 4, cy + 4);
  ctx.closePath();
  ctx.fill();

  ctx.restore();

  // Outer scope rim & spinward/heading lubber mark.
  ctx.beginPath();
  ctx.arc(cx, cy, scopeR, 0, TWO_PI);
  ctx.strokeStyle = forcedColors ? 'ButtonBorder' : 'rgba(164, 206, 238, 0.50)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // North/Spinward (`+S`) indicator pip on rim.
  const spinAngle =
    snapshot.orientation === 'spinward-up' ? -Math.PI * 0.5 : -Math.PI * 0.5 - snapshot.yawRad;
  const pipX = cx + dcos(spinAngle) * (scopeR + 4);
  const pipY = cy + dsin(spinAngle) * (scopeR + 4);
  ctx.fillStyle = forcedColors ? 'Highlight' : '#ffc872';
  ctx.beginPath();
  ctx.arc(pipX, pipY, 3, 0, TWO_PI);
  ctx.fill();
}

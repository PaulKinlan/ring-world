// Lightweight Canvas2D panoramic Ringworld horizon, overhead arch, and landmark renderer
// (zero WebGPU required, deterministic starfield, responsive HiDPI layout).
import type { RgbColor, RingworldPreviewData } from './horizon.ts';

function rgb(c: RgbColor, alpha = 1): string {
  return alpha >= 0.999
    ? `rgb(${c.r}, ${c.g}, ${c.b})`
    : `rgba(${c.r}, ${c.g}, ${c.b}, ${alpha.toFixed(3)})`;
}

function hashStar(i: number): number {
  let x = (i * 0x45d9f3b + 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return x / 4_294_967_296;
}

/**
 * Draws the panoramic Ringworld sky, starfield, central sun glow, overhead ring arch ribbon,
 * foreground biome/water horizon silhouette, and landmark markers onto `ctx`.
 */
export function renderPreviewHorizon(
  ctx: CanvasRenderingContext2D | null | undefined,
  width: number,
  height: number,
  data: RingworldPreviewData,
): boolean {
  if (
    !ctx ||
    !data ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return false;
  }

  const horizonY = height * 0.64;

  // 1. Sky gradient.
  const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
  skyGrad.addColorStop(0, rgb(data.sky.zenith));
  skyGrad.addColorStop(0.55, rgb(data.sky.mid));
  skyGrad.addColorStop(1, rgb(data.sky.horizon));
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, width, height);

  // 2. Deterministic starfield (visible on vacuum/night/twilight rings).
  if (data.sky.starVisibility > 0.08) {
    const azShift = (data.azimuthDeg / 360) * width;
    for (let i = 0; i < 90; i++) {
      const sx = (((hashStar(i * 3 + 1) * width - azShift) % width) + width) % width;
      const sy = hashStar(i * 3 + 2) * horizonY * 0.92;
      const bright = (0.3 + 0.7 * hashStar(i * 3 + 3)) * data.sky.starVisibility;
      const r = bright > 0.72 ? 1.5 : 1.0;
      ctx.fillStyle = `rgba(235, 244, 255, ${bright.toFixed(3)})`;
      ctx.fillRect(sx, sy, r, r);
    }
  }

  // 3. Central star / dawn glow near upper sky.
  const sunX = width * (0.5 + 0.24 * Math.sin((data.dayFraction - 0.5) * Math.PI * 2));
  const sunY = horizonY * (0.28 + 0.25 * (1 - data.summary.sunVisible));
  if (data.summary.sunVisible > 0.02) {
    const glowR = Math.min(width, height) * (0.18 + 0.14 * data.summary.sunVisible);
    const sunGrad = ctx.createRadialGradient(sunX, sunY, 2, sunX, sunY, glowR);
    sunGrad.addColorStop(0, rgb(data.sky.starTint, 0.95));
    sunGrad.addColorStop(0.25, rgb(data.sky.starTint, 0.42 * data.summary.sunVisible));
    sunGrad.addColorStop(1, rgb(data.sky.starTint, 0));
    ctx.fillStyle = sunGrad;
    ctx.fillRect(sunX - glowR, sunY - glowR, glowR * 2, glowR * 2);
  }

  // 4. Overhead Ringworld Arch sweeping across the sky from horizon to zenith.
  const archAzRad = (data.azimuthDeg * Math.PI) / 180;
  const archLean = Math.sin(archAzRad) * width * 0.26;
  const archSpanX = width * 0.36;
  const archApexY = height * 0.08;
  const pts = data.arch;
  if (pts.length >= 2) {
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (!a || !b) continue;
      const ax = width * 0.5 + a.t * archSpanX + archLean * a.elevation;
      const ay = horizonY - a.elevation * (horizonY - archApexY);
      const bx = width * 0.5 + b.t * archSpanX + archLean * b.elevation;
      const by = horizonY - b.elevation * (horizonY - archApexY);
      const ribbonW = Math.max(3, Math.min(28, width * 0.018 * a.widthNorm));
      const aerialFade = 0.22 + 0.78 * Math.min(1, a.elevation * 1.6);
      const litColor: RgbColor = {
        r: Math.round(a.color.r * (0.32 + 0.68 * a.sunlit)),
        g: Math.round(a.color.g * (0.34 + 0.66 * a.sunlit)),
        b: Math.round(a.color.b * (0.4 + 0.6 * a.sunlit)),
      };
      ctx.strokeStyle = rgb(litColor, aerialFade * 0.9);
      ctx.lineWidth = ribbonW;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    }
  }

  // 5. Foreground terrain & sea horizon silhouette.
  const samples = data.horizon;
  if (samples.length >= 2) {
    const shade = 0.3 + 0.7 * data.summary.sunVisible;
    // Far terrain body fill.
    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (!s) continue;
      const px = s.x * width;
      const elevPx = Math.max(
        -height * 0.08,
        Math.min(height * 0.22, (s.relHeightM / 700) * height * 0.16),
      );
      ctx.lineTo(px, horizonY - elevPx);
    }
    ctx.lineTo(width, height);
    ctx.closePath();

    const landGrad = ctx.createLinearGradient(0, horizonY - height * 0.12, 0, height);
    const midSample = samples[Math.floor(samples.length / 2)];
    const baseCol: RgbColor = midSample?.color ?? { r: 70, g: 108, b: 68 };
    landGrad.addColorStop(
      0,
      rgb({
        r: Math.round(baseCol.r * shade),
        g: Math.round(baseCol.g * shade),
        b: Math.round(baseCol.b * shade),
      }),
    );
    landGrad.addColorStop(
      1,
      rgb({
        r: Math.round(baseCol.r * shade * 0.42),
        g: Math.round(baseCol.g * shade * 0.46),
        b: Math.round(baseCol.b * shade * 0.52),
      }),
    );
    ctx.fillStyle = landGrad;
    ctx.fill();

    // Water sheen overlay where coarse samples report ocean/sea.
    for (let i = 0; i < samples.length - 1; i++) {
      const s = samples[i];
      const next = samples[i + 1];
      if (!s || !next || !s.water) continue;
      const x0 = s.x * width;
      const x1 = next.x * width;
      ctx.fillStyle = `rgba(38, 108, 168, ${(0.35 + 0.35 * data.summary.sunVisible).toFixed(3)})`;
      ctx.fillRect(x0, horizonY + 2, Math.max(1, x1 - x0 + 1), height - horizonY);
    }
  }

  // 6. Horizon landmark callouts visible within +/-55 deg FOV.
  ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  for (let i = 0; i < data.landmarks.length; i++) {
    const lm = data.landmarks[i];
    if (!lm || Math.abs(lm.relAngleDeg) > 52) continue;
    const lx = width * (0.5 + lm.relAngleDeg / 110);
    const ly = horizonY - 18 - (i % 2) * 14;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.beginPath();
    ctx.arc(lx, horizonY - 4, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(12, 18, 28, 0.72)';
    const label = `${lm.kind} · ${lm.distKm} km`;
    const padW = Math.max(66, label.length * 6.8 + 10);
    ctx.fillRect(lx - padW * 0.5, ly - 11, padW, 15);
    ctx.fillStyle = 'rgba(236, 245, 255, 0.95)';
    ctx.fillText(label, lx, ly);
  }

  return true;
}

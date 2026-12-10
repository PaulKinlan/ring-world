// Toggleable (`O`) 2D Canvas overlay rendering overhead ring-arch landmark ticks, crosshair
// arch identification, and shadow-square eclipse edge sightlines (`?flags=arch-sightlines`, #297).
import { floorMod, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { DEFAULT_FOV_RAD } from '@arcward/sim';
import { sectorOf } from '../world.ts';
import {
  ARCH_LANDMARK_SPECS,
  ARCH_SIGHTLINES_FLAG,
  archLocalVector,
  collectShadowEdgesOnArch,
  computeShadowEclipseStatus,
  createArchGazeHit,
  createArchLocalVec,
  createArchShadowEdge,
  createProjectedPoint,
  createShadowEclipseStatus,
  describeArchLight,
  formatAngularSpeed,
  formatArchAngle,
  formatChordDistance,
  formatCountdown,
  intersectArchCenterRay,
  isArchCleanViewActive,
  isBenchShotSearch,
  projectDirection,
  resolveLabelOffsetY,
  ringFractionOfPos,
  shouldIgnoreToggleEvent,
} from './math.ts';

/** Strictly below `.aw-ui` (`z-index: 10`) so interactive HUD panels remain unobstructed. */
export const ARCH_OVERLAY_Z_INDEX = 5;

const TWO_PI = 2 * Math.PI;
const MAX_SHADOW_MARKERS = 4;
const MAX_PLACED_LABELS = ARCH_LANDMARK_SPECS.length + MAX_SHADOW_MARKERS;
const MIN_TICK_HALF_PX = 8;
const MAX_TICK_HALF_PX = 28;
const PILL_HEIGHT_MAJOR = 30;
const PILL_HEIGHT_MINOR = 20;
const PILL_HEIGHT_SHADOW = 22;
const MARGIN_X = 12;
const MARGIN_TOP = 18;
const MARGIN_BOTTOM = 16;

export interface ArchViewSample {
  readonly pos: RingPos;
  readonly yaw: number;
  readonly pitch: number;
  readonly timeS: number;
  readonly fovRad?: number;
}

export interface ArchSightlinesOptions {
  readonly spec: RingSpec;
  readonly hostCanvas: HTMLCanvasElement;
  readonly readView: () => ArchViewSample | null;
  readonly doc?: Document;
  readonly win?: Window;
  readonly initialEnabled?: boolean;
  /** Skip attaching when `?benchShot=1` is present (defaults to inspecting `win.location.search`). */
  readonly search?: string;
}

export interface ArchSightlinesHandle {
  readonly canvas: HTMLCanvasElement | null;
  isEnabled(): boolean;
  setEnabled(enabled: boolean): void;
  /** Synchronous single-frame draw helper (used by the rAF loop and deterministic tests). */
  renderNow(): void;
  dispose(): void;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  if (!(w > 0 && h > 0)) return;
  const rad = Math.max(0, Math.min(Number.isFinite(r) ? r : 0, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export function mountArchSightlines(opts: ArchSightlinesOptions): ArchSightlinesHandle {
  const doc = opts.doc ?? document;
  const win = opts.win ?? window;
  const search = opts.search ?? win.location?.search ?? '';
  if (isBenchShotSearch(search)) {
    return {
      canvas: null,
      isEnabled: () => false,
      setEnabled: () => {},
      renderNow: () => {},
      dispose: () => {},
    };
  }

  const { spec, hostCanvas, readView } = opts;
  const overlay = doc.createElement('canvas');
  overlay.style.cssText = `position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:${ARCH_OVERLAY_Z_INDEX};`;
  overlay.dataset.flag = ARCH_SIGHTLINES_FLAG;
  overlay.setAttribute('aria-hidden', 'true');
  (hostCanvas?.parentElement ?? doc.body)?.append?.(overlay);
  const ctx2d = overlay.getContext('2d');

  let enabled = opts.initialEnabled ?? true;
  let disposed = false;
  let rafId = 0;
  let dirtyClear = false;
  overlay.dataset.enabled = enabled ? 'true' : 'false';

  let leftCss = 0;
  let topCss = 0;
  let cssW = 0;
  let cssH = 0;
  let dpr = 1;
  const syncBounds = () => {
    let rect: { left?: number; top?: number; width?: number; height?: number } | null = null;
    try {
      rect = hostCanvas?.getBoundingClientRect?.() ?? null;
    } catch {
      rect = null;
    }
    leftCss = typeof rect?.left === 'number' && Number.isFinite(rect.left) ? rect.left : 0;
    topCss = typeof rect?.top === 'number' && Number.isFinite(rect.top) ? rect.top : 0;
    const rawW =
      typeof rect?.width === 'number' && Number.isFinite(rect.width) && rect.width > 0
        ? rect.width
        : typeof win?.innerWidth === 'number' &&
            Number.isFinite(win.innerWidth) &&
            win.innerWidth > 0
          ? win.innerWidth
          : 1;
    const rawH =
      typeof rect?.height === 'number' && Number.isFinite(rect.height) && rect.height > 0
        ? rect.height
        : typeof win?.innerHeight === 'number' &&
            Number.isFinite(win.innerHeight) &&
            win.innerHeight > 0
          ? win.innerHeight
          : 1;
    cssW = Math.max(1, Math.round(rawW));
    cssH = Math.max(1, Math.round(rawH));
    const rawDpr = win.devicePixelRatio;
    dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(2, rawDpr) : 1;
    const pxW = Math.max(1, Math.round(cssW * dpr));
    const pxH = Math.max(1, Math.round(cssH * dpr));
    if (overlay.width !== pxW || overlay.height !== pxH) {
      overlay.width = pxW;
      overlay.height = pxH;
    }
    overlay.style.left = `${leftCss}px`;
    overlay.style.top = `${topCss}px`;
    overlay.style.width = `${cssW}px`;
    overlay.style.height = `${cssH}px`;
  };
  syncBounds();

  let resizeObserver: ResizeObserver | undefined;
  const ResizeObserverCtor =
    (win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver ??
    globalThis.ResizeObserver;
  if (typeof ResizeObserverCtor === 'function') {
    try {
      const observer = new ResizeObserverCtor(syncBounds);
      observer.observe(hostCanvas);
      resizeObserver = observer;
    } catch {
      resizeObserver = undefined;
    }
  }
  if (typeof win?.addEventListener === 'function') {
    try {
      win.addEventListener('resize', syncBounds);
    } catch {
      // Ignore listener errors on stub windows.
    }
  }

  // Reusable per-frame scratch storage (zero steady-state heap allocations).
  const centerVec = createArchLocalVec();
  const rimNegVec = createArchLocalVec();
  const rimPosVec = createArchLocalVec();
  const centerPt = createProjectedPoint();
  const rimNegPt = createProjectedPoint();
  const rimPosPt = createProjectedPoint();
  const gazeHit = createArchGazeHit();
  const eclipseStatus = createShadowEclipseStatus();
  const scratchLight = createLightSample();
  const shadowEdges = Array.from({ length: MAX_SHADOW_MARKERS }, () => createArchShadowEdge());
  const placedX = new Float32Array(MAX_PLACED_LABELS);
  const placedY = new Float32Array(MAX_PLACED_LABELS);
  const placedHalfW = new Float32Array(MAX_PLACED_LABELS);
  const tickHalf = new Float64Array(2);

  // Cache sector labels so steady-state frames skip repeated syllable encoding.
  let cachedCamSector = '';
  const landmarkSectors = new Array<string>(ARCH_LANDMARK_SPECS.length).fill('');
  let cachedGazeKey = '';
  let cachedGazeSector = '';
  let cachedUiRoot: Element | null = null;

  const isCleanView = (): boolean => {
    if (isArchCleanViewActive(doc)) return true;
    if (cachedUiRoot && !cachedUiRoot.isConnected) cachedUiRoot = null;
    if (!cachedUiRoot && typeof doc.querySelector === 'function') {
      try {
        cachedUiRoot = doc.querySelector('.aw-ui');
      } catch {
        cachedUiRoot = null;
      }
    }
    if (!cachedUiRoot) return false;
    return cachedUiRoot.classList.contains('aw-clean');
  };

  const ensureLandmarkSectors = (camPos: RingPos, camSNorm: number): void => {
    const camSec = sectorOf(spec, camPos).sector;
    if (camSec === cachedCamSector) return;
    cachedCamSector = camSec;
    for (let i = 0; i < ARCH_LANDMARK_SPECS.length; i++) {
      const lm = ARCH_LANDMARK_SPECS[i];
      if (!lm) continue;
      const targetNorm = floorMod(camSNorm + lm.angleRad / TWO_PI, 1);
      const targetPos = fromAbsS(targetNorm * spec.circumferenceM, spec.circumferenceM, 0, 0);
      landmarkSectors[i] = sectorOf(spec, targetPos).sector;
    }
  };

  const writeTickHalfVec = (
    phiRad: number,
    u0M: number,
    h0M: number,
    yaw: number,
    pitch: number,
    fovY: number,
    halfW: number,
  ): void => {
    archLocalVector(phiRad, -halfW, u0M, h0M, spec.radiusM, rimNegVec);
    archLocalVector(phiRad, halfW, u0M, h0M, spec.radiusM, rimPosVec);
    projectDirection(
      rimNegVec.dx,
      rimNegVec.dy,
      rimNegVec.dz,
      yaw,
      pitch,
      fovY,
      cssW,
      cssH,
      rimNegPt,
      1.5,
    );
    projectDirection(
      rimPosVec.dx,
      rimPosVec.dy,
      rimPosVec.dz,
      yaw,
      pitch,
      fovY,
      cssW,
      cssH,
      rimPosPt,
      1.5,
    );
    if (rimNegPt.visible && rimPosPt.visible) {
      const tx = (rimPosPt.x - rimNegPt.x) * 0.5;
      const ty = (rimPosPt.y - rimNegPt.y) * 0.5;
      const len = Math.hypot(tx, ty);
      if (len > 1e-3) {
        const clamped = Math.min(MAX_TICK_HALF_PX, Math.max(MIN_TICK_HALF_PX, len + 6));
        const scale = clamped / len;
        tickHalf[0] = tx * scale;
        tickHalf[1] = ty * scale;
        return;
      }
    }
    tickHalf[0] = 14;
    tickHalf[1] = 0;
  };

  const clearOverlay = () => {
    if (!ctx2d) return;
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx2d.clearRect(0, 0, cssW, cssH);
    dirtyClear = false;
  };

  const renderNow = () => {
    if (disposed || !ctx2d) return;
    if (!enabled || isCleanView()) {
      if (dirtyClear) clearOverlay();
      return;
    }
    let view: ArchViewSample | null = null;
    try {
      view = readView();
    } catch {
      view = null;
    }
    if (
      !view?.pos ||
      !Number.isFinite(view.pos.ts0) ||
      !Number.isFinite(view.pos.s) ||
      !Number.isFinite(view.pos.u) ||
      !Number.isFinite(view.pos.h) ||
      !Number.isFinite(view.yaw) ||
      !Number.isFinite(view.pitch) ||
      !Number.isFinite(view.timeS) ||
      !Number.isFinite(spec.radiusM) ||
      spec.radiusM <= 0 ||
      !Number.isFinite(spec.widthM) ||
      spec.widthM <= 0 ||
      !Number.isFinite(spec.circumferenceM) ||
      spec.circumferenceM <= 0
    ) {
      if (dirtyClear) clearOverlay();
      return;
    }

    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx2d.clearRect(0, 0, cssW, cssH);
    dirtyClear = true;

    const { pos, yaw, pitch, timeS } = view;
    const fovY =
      typeof view.fovRad === 'number' && Number.isFinite(view.fovRad) && view.fovRad > 0
        ? view.fovRad
        : DEFAULT_FOV_RAD;
    const halfW = 0.5 * spec.widthM;
    const camSNorm = ringFractionOfPos(pos, spec.circumferenceM);
    ensureLandmarkSectors(pos, camSNorm);

    let placedCount = 0;
    const maxLabelY = Math.max(MARGIN_TOP + 24, cssH - 86);
    ctx2d.textBaseline = 'middle';

    // 1. Overhead arch landmark ticks (`±45°`, `±90°`, `±135°`, `180°` Antipode).
    for (let i = 0; i < ARCH_LANDMARK_SPECS.length; i++) {
      const lm = ARCH_LANDMARK_SPECS[i];
      if (!lm) continue;
      archLocalVector(lm.angleRad, 0, pos.u, pos.h, spec.radiusM, centerVec);
      projectDirection(
        centerVec.dx,
        centerVec.dy,
        centerVec.dz,
        yaw,
        pitch,
        fovY,
        cssW,
        cssH,
        centerPt,
      );
      if (!centerPt.visible) continue;

      writeTickHalfVec(lm.angleRad, pos.u, pos.h, yaw, pitch, fovY, halfW);
      const hx = tickHalf[0] ?? 14;
      const hy = tickHalf[1] ?? 0;
      const sideSign = centerPt.x > cssW * 0.62 ? -1 : 1;
      const tickX = centerPt.x + hx * sideSign;
      const tickY = centerPt.y + hy * sideSign;

      ctx2d.save();
      ctx2d.strokeStyle = lm.major ? 'rgba(226, 238, 255, 0.90)' : 'rgba(203, 213, 225, 0.62)';
      ctx2d.lineWidth = lm.major ? 1.5 : 1;
      ctx2d.beginPath();
      ctx2d.moveTo(centerPt.x - hx, centerPt.y - hy);
      ctx2d.lineTo(centerPt.x + hx, centerPt.y + hy);
      ctx2d.stroke();

      ctx2d.fillStyle = lm.major ? '#f8fafc' : 'rgba(226, 232, 240, 0.8)';
      ctx2d.beginPath();
      ctx2d.arc(centerPt.x, centerPt.y, lm.major ? 2.5 : 1.75, 0, TWO_PI);
      ctx2d.fill();

      const targetNorm = floorMod(camSNorm + lm.angleRad / TWO_PI, 1);
      const angleLabel = formatArchAngle(lm.angleRad);
      const distLabel = formatChordDistance(centerVec.distanceM);
      const sectorName = landmarkSectors[i] ?? '';
      const pillH = lm.major ? PILL_HEIGHT_MAJOR : PILL_HEIGHT_MINOR;

      ctx2d.font = lm.major
        ? '600 11px ui-sans-serif, system-ui, -apple-system, sans-serif'
        : '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const line1 = lm.major ? `${angleLabel} · ${sectorName}` : `${angleLabel} · ${distLabel}`;
      let textW = ctx2d.measureText(line1).width;
      let line2 = '';
      if (lm.major) {
        const lightLabel = describeArchLight(spec, targetNorm, timeS, scratchLight);
        line2 = `${distLabel} · ${lightLabel}`;
        ctx2d.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        textW = Math.max(textW, ctx2d.measureText(line2).width);
      }

      const boxW = Math.ceil(textW) + 14;
      const halfBoxW = boxW * 0.5;
      const rawCenterX = tickX + sideSign * (halfBoxW + 12);
      const cx = Math.min(Math.max(rawCenterX, MARGIN_X + halfBoxW), cssW - MARGIN_X - halfBoxW);
      const cy = resolveLabelOffsetY(
        tickY,
        cx,
        halfBoxW,
        placedX,
        placedY,
        placedHalfW,
        placedCount,
        pillH + 6,
        MARGIN_TOP + pillH * 0.5,
        maxLabelY,
      );
      if (placedCount < MAX_PLACED_LABELS) {
        placedX[placedCount] = cx;
        placedY[placedCount] = cy;
        placedHalfW[placedCount] = halfBoxW;
        placedCount++;
      }

      const bx = Math.round(cx - halfBoxW);
      const by = Math.round(cy - pillH * 0.5);
      const leaderX = sideSign > 0 ? bx : bx + boxW;
      ctx2d.strokeStyle = lm.major ? 'rgba(186, 214, 255, 0.55)' : 'rgba(148, 163, 184, 0.40)';
      ctx2d.lineWidth = 1;
      ctx2d.beginPath();
      ctx2d.moveTo(tickX, tickY);
      ctx2d.lineTo(leaderX, cy);
      ctx2d.stroke();

      drawRoundedRect(ctx2d, bx, by, boxW, pillH, 6);
      ctx2d.fillStyle = lm.major ? 'rgba(9, 13, 22, 0.80)' : 'rgba(9, 13, 22, 0.64)';
      ctx2d.fill();
      ctx2d.strokeStyle = lm.major ? 'rgba(191, 219, 254, 0.42)' : 'rgba(148, 163, 184, 0.28)';
      ctx2d.stroke();

      if (lm.major) {
        ctx2d.font = '600 11px ui-sans-serif, system-ui, -apple-system, sans-serif';
        ctx2d.fillStyle = '#f8fafc';
        ctx2d.fillText(line1, bx + 7, by + 10);
        ctx2d.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx2d.fillStyle = '#cbd5e1';
        ctx2d.fillText(line2, bx + 7, by + 22);
      } else {
        ctx2d.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx2d.fillStyle = '#e2e8f0';
        ctx2d.fillText(line1, bx + 7, by + pillH * 0.5);
      }
      ctx2d.restore();
    }

    // 2. Shadow-square eclipse boundary sightlines on rings using orbiting shadow plates.
    const eclipse = computeShadowEclipseStatus(spec, camSNorm, timeS, eclipseStatus);
    if (eclipse && !eclipse.alwaysEclipsed) {
      const edgeCount = collectShadowEdgesOnArch(
        spec,
        camSNorm,
        timeS,
        MAX_SHADOW_MARKERS,
        shadowEdges,
      );
      for (let i = 0; i < edgeCount; i++) {
        const edge = shadowEdges[i];
        if (!edge) continue;
        archLocalVector(edge.phiRad, 0, pos.u, pos.h, spec.radiusM, centerVec);
        projectDirection(
          centerVec.dx,
          centerVec.dy,
          centerVec.dz,
          yaw,
          pitch,
          fovY,
          cssW,
          cssH,
          centerPt,
        );
        if (!centerPt.visible) continue;

        writeTickHalfVec(edge.phiRad, pos.u, pos.h, yaw, pitch, fovY, halfW);
        const hx = tickHalf[0] ?? 14;
        const hy = tickHalf[1] ?? 0;
        const sideSign = centerPt.x < cssW * 0.38 ? 1 : -1;
        const tickX = centerPt.x + hx * sideSign;
        const tickY = centerPt.y + hy * sideSign;

        ctx2d.save();
        ctx2d.setLineDash(edge.oncoming ? [4, 3] : [2, 3]);
        ctx2d.strokeStyle = edge.oncoming ? 'rgba(251, 191, 36, 0.95)' : 'rgba(251, 191, 36, 0.55)';
        ctx2d.lineWidth = edge.oncoming ? 1.75 : 1;
        ctx2d.beginPath();
        ctx2d.moveTo(centerPt.x - hx, centerPt.y - hy);
        ctx2d.lineTo(centerPt.x + hx, centerPt.y + hy);
        ctx2d.stroke();
        ctx2d.setLineDash([]);

        const edgeKind = edge.isLeading ? 'Dusk' : 'Dawn';
        const tag = edge.oncoming
          ? `▸ Shadow #${edge.plateIndex} ${edgeKind} · ${formatCountdown(eclipse.secondsToTransition)}`
          : `Shadow #${edge.plateIndex} ${edgeKind}`;
        ctx2d.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        const boxW = Math.ceil(ctx2d.measureText(tag).width) + 12;
        const halfBoxW = boxW * 0.5;
        const rawCenterX = tickX + sideSign * (halfBoxW + 10);
        const cx = Math.min(Math.max(rawCenterX, MARGIN_X + halfBoxW), cssW - MARGIN_X - halfBoxW);
        const cy = resolveLabelOffsetY(
          tickY,
          cx,
          halfBoxW,
          placedX,
          placedY,
          placedHalfW,
          placedCount,
          PILL_HEIGHT_SHADOW + 5,
          MARGIN_TOP + PILL_HEIGHT_SHADOW * 0.5,
          maxLabelY,
        );
        if (placedCount < MAX_PLACED_LABELS) {
          placedX[placedCount] = cx;
          placedY[placedCount] = cy;
          placedHalfW[placedCount] = halfBoxW;
          placedCount++;
        }

        const bx = Math.round(cx - halfBoxW);
        const by = Math.round(cy - PILL_HEIGHT_SHADOW * 0.5);
        drawRoundedRect(ctx2d, bx, by, boxW, PILL_HEIGHT_SHADOW, 5);
        ctx2d.fillStyle = edge.oncoming ? 'rgba(28, 19, 6, 0.86)' : 'rgba(18, 14, 7, 0.70)';
        ctx2d.fill();
        ctx2d.strokeStyle = edge.oncoming ? 'rgba(251, 191, 36, 0.72)' : 'rgba(251, 191, 36, 0.34)';
        ctx2d.stroke();
        ctx2d.fillStyle = edge.oncoming ? '#fef3c7' : '#fde68a';
        ctx2d.fillText(tag, bx + 6, by + PILL_HEIGHT_SHADOW * 0.5);
        ctx2d.restore();
      }
    }

    // 3. Compact bottom-center capsule: gaze arch identification + oncoming eclipse countdown.
    if (cssH < 400) return;
    intersectArchCenterRay(spec, pos, yaw, pitch, timeS, gazeHit);
    let gazeLine = '';
    if (gazeHit.hit) {
      const hitPos = fromAbsS(
        gazeHit.sNorm * spec.circumferenceM,
        spec.circumferenceM,
        gazeHit.uM,
        0,
      );
      const sec = sectorOf(spec, hitPos);
      const key = `${sec.i}:${sec.j}`;
      if (key !== cachedGazeKey) {
        cachedGazeKey = key;
        cachedGazeSector = sec.sector;
      }
      const lightText =
        gazeHit.plateIndex > 0
          ? `Shadow #${gazeHit.plateIndex}`
          : describeArchLight(spec, gazeHit.sNorm, timeS, scratchLight);
      gazeLine = `Arch Overhead: ${cachedGazeSector} · ${formatChordDistance(gazeHit.distanceM)} (${formatArchAngle(gazeHit.phiRad)}) · ${lightText}`;
    }

    let eclipseLine = '';
    if (eclipse) {
      const speed = formatAngularSpeed(eclipse.omegaDegPerHour);
      if (eclipse.alwaysEclipsed) {
        eclipseLine = `Continuous eclipse · ${speed} · O hide`;
      } else if (eclipse.inEclipse) {
        eclipseLine = `${eclipse.phase} (Shadow #${eclipse.plateIndex}) · Sunlit in ${formatCountdown(eclipse.secondsToTransition)} · ${speed} · O hide`;
      } else {
        eclipseLine = `Next eclipse in ${formatCountdown(eclipse.secondsToTransition)} (Shadow #${eclipse.plateIndex}) · ${speed} · O hide`;
      }
    } else if (gazeLine) {
      eclipseLine = 'Arch sightlines · O hide';
    }

    if (!gazeLine && !eclipseLine) return;

    ctx2d.save();
    ctx2d.font = '600 11px ui-sans-serif, system-ui, -apple-system, sans-serif';
    const w1 = gazeLine ? ctx2d.measureText(gazeLine).width : 0;
    ctx2d.font = '500 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const w2 = eclipseLine ? ctx2d.measureText(eclipseLine).width : 0;
    const twoLines = gazeLine.length > 0 && eclipseLine.length > 0;
    const maxCapW = Math.max(16, cssW - MARGIN_X * 2);
    const capW = Math.max(16, Math.min(maxCapW, Math.ceil(Math.max(w1, w2)) + 20));
    const capH = twoLines ? 38 : 24;
    const capX = Math.round((cssW - capW) * 0.5);
    const capY = Math.max(MARGIN_TOP, cssH - capH - MARGIN_BOTTOM);

    drawRoundedRect(ctx2d, capX, capY, capW, capH, 8);
    ctx2d.fillStyle = 'rgba(9, 13, 22, 0.80)';
    ctx2d.fill();
    ctx2d.strokeStyle = gazeHit.hit ? 'rgba(191, 219, 254, 0.42)' : 'rgba(251, 191, 36, 0.36)';
    ctx2d.lineWidth = 1;
    ctx2d.stroke();

    ctx2d.textAlign = 'center';
    const textX = capX + capW * 0.5;
    const maxTextW = Math.max(40, capW - 16);
    if (twoLines) {
      ctx2d.font = '600 11px ui-sans-serif, system-ui, -apple-system, sans-serif';
      ctx2d.fillStyle = '#f8fafc';
      ctx2d.fillText(gazeLine, textX, capY + 13, maxTextW);
      ctx2d.font = '500 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx2d.fillStyle = eclipse ? '#fde68a' : '#cbd5e1';
      ctx2d.fillText(eclipseLine, textX, capY + 27, maxTextW);
    } else if (gazeLine) {
      ctx2d.font = '600 11px ui-sans-serif, system-ui, -apple-system, sans-serif';
      ctx2d.fillStyle = '#f8fafc';
      ctx2d.fillText(gazeLine, textX, capY + capH * 0.5, maxTextW);
    } else {
      ctx2d.font = '500 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx2d.fillStyle = '#fde68a';
      ctx2d.fillText(eclipseLine, textX, capY + capH * 0.5, maxTextW);
    }
    ctx2d.restore();
  };

  const setEnabled = (next: boolean) => {
    if (disposed || enabled === next) return;
    enabled = next;
    overlay.dataset.enabled = enabled ? 'true' : 'false';
    if (!enabled) clearOverlay();
    else renderNow();
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (disposed || shouldIgnoreToggleEvent(ev, doc)) return;
    setEnabled(!enabled);
  };
  if (typeof win?.addEventListener === 'function') {
    try {
      win.addEventListener('keydown', onKeyDown);
    } catch {
      // Ignore listener errors on stub windows.
    }
  }

  const scheduleTick = () => {
    if (disposed || rafId !== 0 || doc.hidden === true) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      try {
        rafId = win.requestAnimationFrame(tick);
      } catch {
        rafId = 0;
      }
    }
  };

  const cancelTick = () => {
    if (rafId === 0) return;
    const id = rafId;
    rafId = 0;
    try {
      win.cancelAnimationFrame?.(id);
    } catch {
      // Ignore teardown errors so listeners and DOM still clean up.
    }
  };

  const tick = () => {
    rafId = 0;
    if (disposed || doc.hidden === true) return;
    scheduleTick();
    renderNow();
  };

  const onVisibilityChange = () => {
    if (disposed) return;
    if (doc.hidden === true) {
      cancelTick();
    } else {
      scheduleTick();
    }
  };
  if (typeof doc?.addEventListener === 'function') {
    try {
      doc.addEventListener('visibilitychange', onVisibilityChange);
    } catch {
      // Ignore listener errors on stub documents.
    }
  }
  scheduleTick();

  return {
    canvas: overlay,
    isEnabled: () => enabled,
    setEnabled,
    renderNow,
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelTick();
      try {
        doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      } catch {
        // Ignore listener removal errors during teardown.
      }
      try {
        win.removeEventListener('keydown', onKeyDown);
      } catch {
        // Ignore listener removal errors during teardown.
      }
      try {
        win.removeEventListener('resize', syncBounds);
      } catch {
        // Ignore listener removal errors during teardown.
      }
      try {
        resizeObserver?.disconnect();
      } catch {
        // Ignore observer errors during teardown.
      }
      resizeObserver = undefined;
      try {
        overlay.remove();
      } catch {
        // Ignore DOM removal errors during teardown.
      }
    },
  };
}

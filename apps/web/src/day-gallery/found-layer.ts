// "Found so far" shared atlas layer on BOTH the atlas strip and the overhead ring arch (#4923).
// Lights surveyed sectors proportionally to how many explorers have surveyed them; hides cleanly
// whenever the server is unreachable (`atlas === null`) or nothing has been surveyed yet.
import { parseSectorKey, type RingPos, type RingSpec } from '@arcward/core';
import { sectorSizeM } from '@arcward/ringspec';
import {
  archLocalVector,
  createArchLocalVec,
  createProjectedPoint,
  projectDirection,
  ringFractionOfPos,
  wrapSignedAngle,
} from '../arch-sightlines/math.ts';
import type { DayAtlasDocument } from './client.ts';

const TWO_PI = Math.PI * 2;
const MIN_ARCH_PHI_RAD = 0.045;
const MAX_ARCH_PINS = 64;
const ARCH_LABEL_CAP = 6;

export interface FoundSectorVisual {
  readonly sectorId: string;
  readonly sectorWord: string;
  readonly i: number;
  readonly j: number;
  readonly surveyors: number;
  readonly featuresFound: number;
  /** Normalised heat in [0.22, 1.0] (log-scaled by surveyor count). */
  readonly intensity: number;
  /** Midpoint fraction around circumference in [0, 1). */
  readonly sNorm: number;
  /** Sector angular span fraction around circumference in (0, 1]. */
  readonly sSpan: number;
  /** Midpoint across-ring offset in metres. */
  readonly uMidM: number;
}

export interface ArchFoundProjection {
  readonly sectorId: string;
  readonly sectorWord: string;
  readonly surveyors: number;
  readonly featuresFound: number;
  readonly intensity: number;
  readonly x: number;
  readonly y: number;
  readonly distanceM: number;
}

export interface FoundArchViewSample {
  readonly pos: RingPos;
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface FoundArchLayerHandle {
  readonly canvas: HTMLCanvasElement;
  update(spec: RingSpec | undefined, atlas: DayAtlasDocument | null): void;
  setEnabled(enabled: boolean): void;
  renderNow(): void;
  dispose(): void;
}

export interface FoundAtlasStripHandle {
  readonly element: HTMLElement;
  update(spec: RingSpec | undefined, atlas: DayAtlasDocument | null): void;
  dispose(): void;
}

/** True only when a reachable atlas document has at least one surveyed sector to light up. */
export function isFoundLayerVisible(atlas: DayAtlasDocument | null | undefined): boolean {
  return Boolean(atlas && atlas.sectors.length > 0);
}

/** Concise privacy-safe summary text (counts only, zero player names), or empty string when unreachable. */
export function describeFoundSummary(atlas: DayAtlasDocument | null | undefined): string {
  if (!atlas) return '';
  const people = atlas.surveyors === 1 ? '1 explorer' : `${atlas.surveyors} explorers`;
  const secs = atlas.sectorsFound === 1 ? '1 sector' : `${atlas.sectorsFound} sectors`;
  const finds = atlas.featuresFound === 1 ? '1 find' : `${atlas.featuresFound} finds`;
  return `${people} · ${secs} · ${finds}`;
}

/** Computes normalised heat and ring geometry for every surveyed sector in `atlas`. */
export function computeFoundSectors(
  spec: RingSpec | undefined,
  atlas: DayAtlasDocument | null | undefined,
): FoundSectorVisual[] {
  if (!spec || !atlas || atlas.sectors.length === 0) return [];
  const C = spec.circumferenceM;
  const W = spec.widthM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) return [];
  let S: number;
  try {
    S = sectorSizeM(spec);
  } catch {
    return [];
  }
  if (!Number.isFinite(S) || S <= 0) return [];

  let maxSurveyors = 1;
  for (const sec of atlas.sectors) {
    if (sec.surveyors > maxSurveyors) maxSurveyors = sec.surveyors;
  }
  const denom = Math.log1p(maxSurveyors);
  const halfW = W * 0.5;
  const out: FoundSectorVisual[] = [];

  for (const sec of atlas.sectors) {
    const parsed = parseSectorKey(sec.sectorId);
    if (!parsed) continue;
    const sStart = parsed.i * S;
    const sEnd = Math.min((parsed.i + 1) * S, C);
    const uStart = Math.max((parsed.j - 0.5) * S, -halfW);
    const uEnd = Math.min((parsed.j + 0.5) * S, halfW);
    if (sEnd <= sStart || uEnd <= uStart) continue;
    const sMid = 0.5 * (sStart + sEnd);
    const sNorm = (((sMid % C) + C) % C) / C;
    const sSpan = Math.min(1, Math.max(0.002, (sEnd - sStart) / C));
    const uMidM = 0.5 * (uStart + uEnd);
    const rawHeat = denom > 0 ? Math.log1p(sec.surveyors) / denom : 1;
    const intensity = Math.min(1, Math.max(0.22, rawHeat));
    out.push({
      sectorId: sec.sectorId,
      sectorWord: sec.sectorWord,
      i: parsed.i,
      j: parsed.j,
      surveyors: sec.surveyors,
      featuresFound: sec.featuresFound,
      intensity,
      sNorm,
      sSpan,
      uMidM,
    });
  }

  out.sort((a, b) => b.surveyors - a.surveyors || a.sectorId.localeCompare(b.sectorId));
  return out;
}

const localVecScratch = createArchLocalVec();
const projScratch = createProjectedPoint();

/** Projects surveyed sectors onto the overhead ring arch in viewport CSS pixels. */
export function projectFoundSectorsOnArch(
  spec: RingSpec,
  sectors: readonly FoundSectorVisual[],
  view: FoundArchViewSample,
  width: number,
  height: number,
): ArchFoundProjection[] {
  if (sectors.length === 0 || width <= 0 || height <= 0) return [];
  const C = spec.circumferenceM;
  const R = spec.radiusM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(R) || R <= 0) return [];

  const camFrac = ringFractionOfPos(view.pos, C);
  const out: ArchFoundProjection[] = [];
  const cap = Math.min(sectors.length, MAX_ARCH_PINS);

  for (let idx = 0; idx < cap; idx++) {
    const sec = sectors[idx] as FoundSectorVisual;
    const phiRad = wrapSignedAngle((sec.sNorm - camFrac) * TWO_PI);
    if (Math.abs(phiRad) < MIN_ARCH_PHI_RAD) continue;
    archLocalVector(phiRad, sec.uMidM, view.pos.u, view.pos.h, R, localVecScratch);
    projectDirection(
      localVecScratch.dx,
      localVecScratch.dy,
      localVecScratch.dz,
      view.yaw,
      view.pitch,
      view.fovRad,
      width,
      height,
      projScratch,
      0.04,
    );
    if (!projScratch.visible) continue;
    out.push({
      sectorId: sec.sectorId,
      sectorWord: sec.sectorWord,
      surveyors: sec.surveyors,
      featuresFound: sec.featuresFound,
      intensity: sec.intensity,
      x: projScratch.x,
      y: projScratch.y,
      distanceM: localVecScratch.distanceM,
    });
  }
  return out;
}

/**
 * Mounts the pointer-transparent Canvas 2D arch overlay (`z-index: 6`) lighting surveyed sectors
 * across the overhead ring arch. Stays strictly `hidden` when the server is unreachable or empty.
 */
export function mountFoundArchLayer(opts: {
  readonly hostCanvas: HTMLCanvasElement;
  readonly readView: () => FoundArchViewSample | null;
  readonly doc?: Document;
  readonly win?: Window;
}): FoundArchLayerHandle {
  const doc = opts.doc ?? document;
  const win = opts.win ?? window;
  const canvas = doc.createElement('canvas');
  canvas.className = 'aw-dg-arch';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.hidden = true;
  doc.body.append(canvas);

  let disposed = false;
  let enabled = true;
  let activeSpec: RingSpec | undefined;
  let activeAtlas: DayAtlasDocument | null = null;
  let litSectors: FoundSectorVisual[] = [];
  let rafId = 0;

  const isVisibleNow = (): boolean =>
    !disposed && enabled && activeSpec !== undefined && litSectors.length > 0;

  const stopLoop = (): void => {
    if (rafId !== 0) {
      win.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const renderNow = (): void => {
    if (!isVisibleNow() || !activeSpec) {
      canvas.hidden = true;
      return;
    }
    const rect = opts.hostCanvas.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(rect.width || win.innerWidth || 0));
    const cssH = Math.max(1, Math.round(rect.height || win.innerHeight || 0));
    const dpr = Math.min(2, Math.max(1, win.devicePixelRatio || 1));
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    canvas.hidden = false;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const view = opts.readView();
    if (!view) return;
    const projected = projectFoundSectorsOnArch(activeSpec, litSectors, view, cssW, cssH);
    if (projected.length === 0) return;

    ctx.save();
    ctx.textBaseline = 'middle';
    ctx.font = '600 11px system-ui, -apple-system, sans-serif';

    for (let i = 0; i < projected.length; i++) {
      const p = projected[i] as ArchFoundProjection;
      const radius = 5 + p.intensity * 9;
      const glow = ctx.createRadialGradient(p.x, p.y, 1, p.x, p.y, radius * 2.2);
      glow.addColorStop(0, `rgba(253, 230, 138, ${(0.45 + 0.45 * p.intensity).toFixed(3)})`);
      glow.addColorStop(0.5, `rgba(251, 191, 36, ${(0.22 + 0.35 * p.intensity).toFixed(3)})`);
      glow.addColorStop(1, 'rgba(251, 191, 36, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius * 2.2, 0, TWO_PI);
      ctx.fill();

      ctx.fillStyle = `rgba(254, 243, 199, ${(0.7 + 0.3 * p.intensity).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2.5 + p.intensity * 2.5, 0, TWO_PI);
      ctx.fill();

      if (i < ARCH_LABEL_CAP) {
        const label = `${p.sectorWord} · ${p.surveyors}`;
        const tw = ctx.measureText(label).width;
        const padX = 6;
        const bx = Math.min(cssW - tw - padX * 2 - 8, Math.max(8, p.x + radius + 4));
        const by = Math.min(cssH - 18, Math.max(18, p.y));
        ctx.fillStyle = 'rgba(11, 15, 22, 0.78)';
        ctx.strokeStyle = `rgba(251, 191, 36, ${(0.35 + 0.45 * p.intensity).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(bx, by - 10, tw + padX * 2, 20, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fef3c7';
        ctx.fillText(label, bx + padX, by);
      }
    }
    ctx.restore();
  };

  const tick = (): void => {
    rafId = 0;
    if (!isVisibleNow()) {
      canvas.hidden = true;
      return;
    }
    renderNow();
    rafId = win.requestAnimationFrame(tick);
  };

  const syncLoop = (): void => {
    if (isVisibleNow()) {
      canvas.hidden = false;
      renderNow();
      if (rafId === 0) rafId = win.requestAnimationFrame(tick);
    } else {
      stopLoop();
      canvas.hidden = true;
    }
  };

  return {
    canvas,
    update(spec, atlas) {
      activeSpec = spec;
      activeAtlas = atlas;
      litSectors = computeFoundSectors(spec, activeAtlas);
      syncLoop();
    },
    setEnabled(next) {
      enabled = next;
      syncLoop();
    },
    renderNow,
    dispose() {
      if (disposed) return;
      disposed = true;
      stopLoop();
      canvas.remove();
    },
  };
}

/**
 * Builds the horizontal "Found so far" ring band widget (mounted inside the Atlas panel and
 * inside the Day Gallery modal). Strictly `hidden = true` when the server is unreachable or empty.
 */
export function createFoundAtlasStrip(
  doc: Document,
  opts: { readonly onOpenGallery?: () => void } = {},
): FoundAtlasStripHandle {
  const root = doc.createElement('section');
  root.className = 'aw-dg-atlas-strip';
  root.setAttribute('aria-label', 'Found so far on this ring');
  root.hidden = true;

  const head = doc.createElement('div');
  head.className = 'aw-dg-strip-head';
  const title = doc.createElement('span');
  title.className = 'aw-dg-strip-title';
  title.textContent = 'Found so far';
  const summary = doc.createElement('span');
  summary.className = 'aw-dg-strip-summary';
  head.append(title, summary);
  if (opts.onOpenGallery) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-dg-btn aw-dg-btn-sm';
    btn.textContent = 'Gallery';
    btn.addEventListener('click', () => opts.onOpenGallery?.());
    head.append(btn);
  }

  const band = doc.createElement('div');
  band.className = 'aw-dg-band';
  band.setAttribute('role', 'img');

  const chips = doc.createElement('div');
  chips.className = 'aw-dg-sector-chips';

  root.append(head, band, chips);

  return {
    element: root,
    update(spec, atlas) {
      const lit = computeFoundSectors(spec, atlas);
      if (!atlas || lit.length === 0) {
        root.hidden = true;
        band.replaceChildren();
        chips.replaceChildren();
        summary.textContent = '';
        return;
      }
      root.hidden = false;
      const sumText = describeFoundSummary(atlas);
      summary.textContent = sumText;
      band.setAttribute('aria-label', `Ring circumference map: ${sumText}`);

      const bars: HTMLElement[] = [];
      for (const sec of lit.slice(0, 128)) {
        const mark = doc.createElement('span');
        mark.className = 'aw-dg-band-mark';
        // Draw the sector's own span [start, start + span), not centred on its midpoint.
        const startPct = Math.max(0, (sec.sNorm - sec.sSpan / 2) * 100);
        const leftPct = Math.min(99, startPct);
        const widthPct = Math.min(100 - leftPct, Math.max(1.2, sec.sSpan * 100));
        mark.style.left = `${leftPct.toFixed(2)}%`;
        mark.style.width = `${widthPct.toFixed(2)}%`;
        mark.style.opacity = sec.intensity.toFixed(2);
        mark.title = `${sec.sectorWord} · ${sec.surveyors === 1 ? '1 explorer' : `${sec.surveyors} explorers`}${sec.featuresFound > 0 ? ` · ${sec.featuresFound} finds` : ''}`;
        bars.push(mark);
      }
      band.replaceChildren(...bars);

      const topChips: HTMLElement[] = [];
      for (const sec of lit.slice(0, 6)) {
        const chip = doc.createElement('span');
        chip.className = 'aw-dg-sector-chip';
        const word = doc.createElement('span');
        word.className = 'aw-dg-sector-word';
        word.textContent = sec.sectorWord;
        const cnt = doc.createElement('span');
        cnt.className = 'aw-dg-sector-count';
        cnt.textContent = String(sec.surveyors);
        chip.append(word, cnt);
        topChips.push(chip);
      }
      chips.replaceChildren(...topChips);
    },
    dispose() {
      root.remove();
    },
  };
}

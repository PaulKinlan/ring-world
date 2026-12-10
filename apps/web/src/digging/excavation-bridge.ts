// M3/M5 Web Digging Option B Glass-Hull Guard, Salvage-Yield Event Bridge & Capture-Phase
// Escape Guard (#4823, Refs #1329, #331, #2219). Self-contained zero-`@arcward/core`-edit
// adapter pairing with `@arcward/sim` digging (`#3377`), `?flags=survival` (`#3299`), and
// `?flags=building` (`#3334`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

/** DOM event dispatched on `doc` whenever a player dig op yields salvageable materials. */
export const DIG_SALVAGE_YIELD_EVENT = 'arcward:dig-salvage-yield';

/** Excavation material stratum classification emitted for M5 survival & building consumers. */
export type WebDigStratum = 'soil' | 'calcite' | 'basalt' | 'builder-alloy';

export interface DigSalvageYieldDetail {
  readonly ringKey: string;
  readonly stratum: WebDigStratum;
  readonly depthBelowSurfaceM: number;
  readonly excavatedVolumeM3: number;
  readonly soil: number;
  readonly basalt: number;
  readonly calcite: number;
  readonly builderAlloy: number;
  readonly pos: RingPos;
}

const OPTION_B_WINDOW_MARGIN = 0.04;
const FOUR_THIRDS_PI = (4 / 3) * Math.PI;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for both even `bands: 6` and odd
 * `bands: 3`), returning `0` on open Ringworlds and unbanded Option A cylinders.
 */
export function resolveWebDigOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

/**
 * True when an excavation sphere `(pos, brushRadiusM)` intersects an O'Neill Option B
 * transparent window strip (`p >= 0.46` or `p < 0.04` plus angular brush clearance).
 * Strictly `false` on open Ringworlds and unbanded Option A cylinders.
 */
export function isWebDigPosOnOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> | null | undefined,
  pos: Readonly<RingPos>,
  brushRadiusM = 0,
  margin = OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!spec) return false;
  const pairs = resolveWebDigOptionBBandPairs(spec);
  const C = spec.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeR = Number.isFinite(brushRadiusM) && brushRadiusM > 0 ? brushRadiusM : 0;
  const padPhase = clamp((safeR / C) * pairs, 0, 0.2);
  const effMargin = margin + padPhase;
  const rawAbsS = pos.ts0 * TILE_BASE_M + pos.s;
  const f = floorMod(rawAbsS, C) / C;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - effMargin || p < effMargin;
}

/** Classifies excavation stratum from depth below local surface and active ring generator. */
export function classifyWebDigStratum(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
  depthBelowSurfaceM: number,
): WebDigStratum {
  const depth = Number.isFinite(depthBelowSurfaceM) ? Math.max(0, depthBelowSurfaceM) : 0;
  if (depth >= 18) return 'builder-alloy';
  const gen = spec?.generator ?? 'ring-v1';
  const isKarst =
    gen === 'limestone-cenotes-v1' ||
    gen === 'karst-towers-v1' ||
    gen === 'sea-stacks-v1' ||
    gen === 'chalk-downs-v1';
  const isVolcanic =
    gen === 'basalt-columns-v1' || gen === 'volcanic-caldera-v1' || gen === 'badlands-hoodoos-v1';

  if (depth < 2.5) return 'soil';
  if (isKarst) return 'calcite';
  if (depth >= 6.0 || isVolcanic) return 'basalt';
  return 'soil';
}

/**
 * Evaluates deterministic M5 salvage/material yields for one applied terrain `dig` op.
 */
export function evaluateWebDigSalvageYield(
  spec: Pick<RingSpec, 'generator' | 'condition'>,
  ringKeyStr: string,
  pos: Readonly<RingPos>,
  surfaceHeightM: number,
  radiusM: number,
  strength: number,
): DigSalvageYieldDetail {
  const safeSurf = Number.isFinite(surfaceHeightM) ? surfaceHeightM : pos.h;
  const depthBelowSurfaceM = Math.max(0, safeSurf - pos.h);
  const stratum = classifyWebDigStratum(spec, depthBelowSurfaceM);
  const safeR = clamp(Number.isFinite(radiusM) ? radiusM : 2, 0.5, 8);
  const safeS = clamp(Number.isFinite(strength) ? strength : 0.75, 0.05, 1);
  const vol = Math.round(FOUR_THIRDS_PI * safeR * safeR * safeR * safeS * 0.25 * 10) / 10;

  const salvageScale =
    spec.condition === 'failing' ? 1.5 : spec.condition === 'weathered' ? 1.2 : 0.85;
  const round1 = (v: number) => Math.round(v * 10) / 10;

  let soil = 0;
  let basalt = 0;
  let calcite = 0;
  let builderAlloy = 0;

  switch (stratum) {
    case 'soil':
      soil = round1(vol * 1.1);
      basalt = round1(vol * 0.15);
      break;
    case 'calcite':
      calcite = round1(vol * 0.9);
      basalt = round1(vol * 0.55);
      builderAlloy = round1(vol * 0.1 * salvageScale);
      break;
    case 'basalt':
      basalt = round1(vol * 1.25);
      calcite = round1(vol * 0.2);
      builderAlloy = round1(vol * 0.25 * salvageScale);
      break;
    case 'builder-alloy':
      basalt = round1(vol * 0.5);
      calcite = round1(vol * 0.25);
      builderAlloy = round1(vol * 0.9 * salvageScale);
      break;
  }

  return {
    ringKey: ringKeyStr,
    stratum,
    depthBelowSurfaceM: round1(depthBelowSurfaceM),
    excavatedVolumeM3: vol,
    soil,
    basalt,
    calcite,
    builderAlloy,
    pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
  };
}

/**
 * Capture-phase `Escape` guard for closing the compact Terrain Digging HUD panel.
 * Strictly respects editable targets, IME composition, modifiers, open modals, and `.aw-clean`.
 */
export function shouldCloseDiggingOnEscape(
  e: KeyboardEvent,
  doc: Document | undefined,
  panelOpen: boolean,
): boolean {
  if (!panelOpen || !e || !doc) return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  if (e.key !== 'Escape') return false;

  let pathTarget: EventTarget | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      pathTarget = e.composedPath()[0] ?? undefined;
    } catch {
      pathTarget = undefined;
    }
  }
  if (isEditableKeyTarget(pathTarget ?? e.target) || isEditableKeyTarget(doc.activeElement)) {
    return false;
  }
  if (hasOpenModalDialog(doc)) return false;
  if (
    doc.documentElement?.classList?.contains('aw-clean') ||
    doc.body?.classList?.contains('aw-clean')
  ) {
    return false;
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') !== null ||
        doc.querySelector('.aw-ui.aw-clean') !== null
      ) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

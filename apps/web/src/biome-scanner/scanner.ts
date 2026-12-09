// Deterministic Ringworld geological, climate, hydrology, and arch-shadow field survey
// math (`0` banned `Math.*`/`**`/`Date`), sector discovery log, and #5106 hotkey guards.
import { formatAddress } from '@arcward/address';
import {
  absS,
  floorMod,
  type MaterialId,
  normalisePos,
  type RingPos,
  type RingSpec,
  type WorldAddress,
} from '@arcward/core';
import { dhypot } from '@arcward/detmath';
import { createLightSample, dayFractionAt, lightAtInto } from '@arcward/light';
import { climateAt, heightAt, materialAt, type RingContext, ringContext } from '@arcward/worldgen';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { addressFromView, sectorOf } from '../world.ts';

export const BIOME_SCANNER_FLAG = 'biome-scanner';
export const BIOME_SCANNER_TOGGLE_KEY = 'KeyJ';
export const MAX_SCANNED_SECTORS = 64;

const STORAGE_PREFIX = 'arcward:biome-scanner:v1:';
const RING_CTX_CACHE = new WeakMap<RingSpec, RingContext>();
const LIGHT_SCRATCH = createLightSample();

export type TerrainZone = 'Coastal' | 'Basin' | 'Upland' | 'Rimwall Margin' | 'Arch-Shadow Band';

export type SlopeSteepness = 'Level' | 'Gentle' | 'Rolling' | 'Steep' | 'Cliff';
export type SolarExposure = 'Sunlit' | 'Penumbra' | 'Arch Eclipse' | 'Night';
export type MoistureZone = 'Arid' | 'Semi-Arid' | 'Temperate' | 'Humid' | 'Rainforest';

export interface BiomeFieldScan {
  readonly sector: string;
  readonly sharePath: string;
  readonly zone: TerrainZone;
  readonly material: string;
  readonly groundM: number;
  readonly altitudeAglM: number;
  readonly slope: number;
  readonly slopeClass: SlopeSteepness;
  readonly rainMm: number;
  readonly tempC: number;
  readonly wetness: number;
  readonly moistureZone: MoistureZone;
  readonly dayFraction: number;
  readonly solarExposure: SolarExposure;
  readonly sunVisible: number;
  readonly skyLight: number;
}

export interface ScannedSectorEntry {
  readonly sector: string;
  readonly sharePath: string;
  readonly zone: TerrainZone;
  readonly material: string;
  readonly moistureZone: MoistureZone;
  readonly groundM: number;
  readonly rainMm: number;
  readonly tempC: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getRingContext(spec: RingSpec): RingContext {
  let ctx = RING_CTX_CACHE.get(spec);
  if (!ctx) {
    ctx = ringContext(spec);
    RING_CTX_CACHE.set(spec, ctx);
  }
  return ctx;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? (v === 0 ? 0 : v) : fallback;
}

function safePositive(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

/** Classifies numerical slope (`rise / run`) into geological steepness bands. */
export function classifySlopeSteepness(slope: number): SlopeSteepness {
  const s = Number.isFinite(slope) && slope >= 0 ? slope : 0;
  if (s < 0.06) return 'Level';
  if (s < 0.18) return 'Gentle';
  if (s < 0.4) return 'Rolling';
  if (s < 0.75) return 'Steep';
  return 'Cliff';
}

/** Classifies annual climate wetness (`0..1`) into moisture regimes. */
export function classifyMoistureZone(wetness: number): MoistureZone {
  const w = Number.isFinite(wetness) ? wetness : 0;
  if (w < 0.18) return 'Arid';
  if (w < 0.34) return 'Semi-Arid';
  if (w < 0.56) return 'Temperate';
  if (w < 0.76) return 'Humid';
  return 'Rainforest';
}

/** Maps `@arcward/core` MaterialId to human-readable mineral/surface labels. */
export function formatMaterialLabel(id: MaterialId, ctx: RingContext): string {
  const m = ctx.materialIds;
  if (id === m.water) return 'Surface Water';
  if (id === m.sand) return 'Alluvial Sand';
  if (id === m.grass) return 'Meadow Soil';
  if (id === m.rock) return 'Bedrock';
  if (id === m.snow) return 'Alpine Snow';
  if (id === m.foundation) return 'Scrith Foundation';
  return 'Regolith';
}

/** Classifies solar illumination phase from `sunVisible` and local `dayFraction`. */
export function classifySolarExposure(sunVisible: number, dayFraction: number): SolarExposure {
  const vis = Number.isFinite(sunVisible) ? sunVisible : 0;
  const f = Number.isFinite(dayFraction) ? floorMod(dayFraction, 1) : 0;
  const isDayHalf = f > 0.22 && f < 0.78;
  if (vis >= 0.85) return 'Sunlit';
  if (vis > 0.1) return 'Penumbra';
  return isDayHalf ? 'Arch Eclipse' : 'Night';
}

/** Classifies the local Ringworld terrain zone cleanly from rim proximity, water, elevation, and shadow phase. */
export function classifyTerrainZone(input: {
  readonly uRatio: number;
  readonly groundM: number;
  readonly waterLevelM: number;
  readonly isWaterMaterial: boolean;
  readonly isSandMaterial: boolean;
  readonly solarExposure: SolarExposure;
}): TerrainZone {
  const absU = Number.isFinite(input.uRatio)
    ? input.uRatio < 0
      ? -input.uRatio
      : input.uRatio
    : 0;
  if (absU >= 0.78) return 'Rimwall Margin';
  if (input.solarExposure === 'Arch Eclipse') return 'Arch-Shadow Band';
  if (input.isWaterMaterial || input.isSandMaterial || input.groundM <= input.waterLevelM + 12) {
    return 'Coastal';
  }
  if (input.groundM - input.waterLevelM >= 220) return 'Upland';
  return 'Basin';
}

/**
 * Performs a deterministic Ringworld geological, climate, hydrology, and solar-band survey
 * at the given wrapped `(pos, timeS)`. Zero banned `Math.*`/`**`/`Date`.
 */
export function scanBiomeField(
  spec: RingSpec,
  baseAddress: WorldAddress,
  pos: RingPos,
  look: readonly [number, number],
  timeS: number,
): BiomeFieldScan {
  const ctx = getRingContext(spec);
  const c = safePositive(spec.circumferenceM, 1);
  const halfW = ctx.halfWidthM > 0 ? ctx.halfWidthM : 1;

  const rawPos: RingPos = {
    ts0: Math.trunc(finiteOr(pos?.ts0, 0)),
    s: finiteOr(pos?.s, 0),
    u: finiteOr(pos?.u, 0),
    h: finiteOr(pos?.h, 0),
  };
  const wrapped = normalisePos(rawPos, c);
  const rawAbsS = absS(wrapped);
  const sM = Number.isFinite(rawAbsS) ? floorMod(rawAbsS, c) : 0;
  const uClamped = Math.min(halfW, Math.max(-halfW, wrapped.u));

  const groundM = finiteOr(heightAt(ctx, wrapped.ts0, wrapped.s, uClamped), 0);
  const dhds =
    (finiteOr(heightAt(ctx, wrapped.ts0, wrapped.s + 1, uClamped), groundM) -
      finiteOr(heightAt(ctx, wrapped.ts0, wrapped.s - 1, uClamped), groundM)) *
    0.5;
  const dhdu =
    (finiteOr(heightAt(ctx, wrapped.ts0, wrapped.s, uClamped + 1), groundM) -
      finiteOr(heightAt(ctx, wrapped.ts0, wrapped.s, uClamped - 1), groundM)) *
    0.5;
  const slope = dhypot(dhds, dhdu);
  const slopeClass = classifySlopeSteepness(slope);

  const matId = materialAt(ctx, wrapped.ts0, wrapped.s, uClamped);
  const material = formatMaterialLabel(matId, ctx);

  const sNorm = floorMod(sM / c, 1);
  const uNorm = Math.min(1, Math.max(-1, uClamped / halfW));
  const clim = climateAt(ctx, sNorm, uNorm, groundM);
  const rainMm = finiteOr(clim.rainMm, 0);
  const tempC = finiteOr(clim.tempC, 14);
  const wetness = finiteOr(clim.wetness, 0);
  const moistureZone = classifyMoistureZone(wetness);

  const safeTimeS = finiteOr(timeS, 0);
  lightAtInto(spec, sM, uClamped, safeTimeS, LIGHT_SCRATCH);
  const dayFraction = finiteOr(dayFractionAt(spec, sM, safeTimeS), 0);
  const sunVisible = finiteOr(LIGHT_SCRATCH.sunVisible, 1);
  const skyLight = finiteOr(LIGHT_SCRATCH.skyLight, 1);
  const solarExposure = classifySolarExposure(sunVisible, dayFraction);

  const zone = classifyTerrainZone({
    uRatio: uNorm,
    groundM,
    waterLevelM: ctx.waterLevelM,
    isWaterMaterial: matId === ctx.materialIds.water,
    isSandMaterial: matId === ctx.materialIds.sand,
    solarExposure,
  });

  const sec = sectorOf(spec, wrapped);
  const addr = addressFromView(spec, baseAddress, {
    pos: wrapped,
    look: [finiteOr(look?.[0], 0), finiteOr(look?.[1], 0)],
    timeS: safeTimeS,
  });
  const sharePath = formatAddress(addr);

  return {
    sector: sec.sector,
    sharePath,
    zone,
    material,
    groundM,
    altitudeAglM: wrapped.h - groundM,
    slope,
    slopeClass,
    rainMm,
    tempC,
    wetness,
    moistureZone,
    dayFraction,
    solarExposure,
    sunVisible,
    skyLight,
  };
}

/** Inserts or refreshes a scanned sector entry cleanly while enforcing `MAX_SCANNED_SECTORS = 64`. */
export function recordScannedSector(
  log: readonly ScannedSectorEntry[],
  scan: BiomeFieldScan,
): readonly ScannedSectorEntry[] {
  const entry: ScannedSectorEntry = {
    sector: scan.sector,
    sharePath: scan.sharePath,
    zone: scan.zone,
    material: scan.material,
    moistureZone: scan.moistureZone,
    groundM: Math.round(scan.groundM),
    rainMm: Math.round(scan.rainMm),
    tempC: Math.round(scan.tempC * 10) / 10,
  };
  const filtered = log.filter((item) => item.sector !== entry.sector);
  const next = [entry, ...filtered];
  if (next.length <= MAX_SCANNED_SECTORS) return next;
  return next.slice(0, MAX_SCANNED_SECTORS);
}

/** Formats a clean plain-text copyable field note for the current sector survey. */
export function formatFieldScanNote(scan: BiomeFieldScan, origin = ''): string {
  const safeOrigin = typeof origin === 'string' && origin ? origin : '';
  const url = safeOrigin ? `${safeOrigin}${scan.sharePath}` : scan.sharePath;
  return [
    `Sector ${scan.sector} — ${scan.zone} (${scan.material})`,
    `Elevation ${Math.round(scan.groundM)} m, Slope ${scan.slopeClass} (${scan.slope.toFixed(2)})`,
    `Climate: ${scan.moistureZone}, ${Math.round(scan.rainMm)} mm/yr, ${scan.tempC.toFixed(1)} °C`,
    `Solar: ${scan.solarExposure} (${Math.round(scan.sunVisible * 100)}% sun)`,
    url,
  ].join(' | ');
}

function storageKeyForRing(ringName: string): string {
  const clean = typeof ringName === 'string' && ringName.trim() ? ringName.trim() : 'default';
  return `${STORAGE_PREFIX}${clean}`;
}

/** Persists unique scanned sectors safely inside `try/catch` (handles quota/private mode throws). */
export function saveScannedSectors(
  ringName: string,
  log: readonly ScannedSectorEntry[],
  storage?: StorageLike | null,
): boolean {
  const target =
    storage !== undefined
      ? storage
      : typeof globalThis !== 'undefined' && 'localStorage' in globalThis
        ? (globalThis.localStorage as StorageLike)
        : null;
  if (!target || typeof target.setItem !== 'function') return false;
  try {
    target.setItem(storageKeyForRing(ringName), JSON.stringify(log.slice(0, MAX_SCANNED_SECTORS)));
    return true;
  } catch {
    return false;
  }
}

/** Restores scanned sectors cleanly, rejecting corrupt or malformed records. */
export function loadScannedSectors(
  ringName: string,
  storage?: StorageLike | null,
): readonly ScannedSectorEntry[] {
  const target =
    storage !== undefined
      ? storage
      : typeof globalThis !== 'undefined' && 'localStorage' in globalThis
        ? (globalThis.localStorage as StorageLike)
        : null;
  if (!target || typeof target.getItem !== 'function') return [];
  try {
    const raw = target.getItem(storageKeyForRing(ringName));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: ScannedSectorEntry[] = [];
    for (let i = 0; i < parsed.length && out.length < MAX_SCANNED_SECTORS; i++) {
      const item = parsed[i] as Record<string, unknown> | null;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (
        typeof item.sector !== 'string' ||
        typeof item.sharePath !== 'string' ||
        typeof item.zone !== 'string' ||
        typeof item.material !== 'string' ||
        typeof item.moistureZone !== 'string' ||
        typeof item.groundM !== 'number' ||
        !Number.isFinite(item.groundM) ||
        typeof item.rainMm !== 'number' ||
        !Number.isFinite(item.rainMm) ||
        typeof item.tempC !== 'number' ||
        !Number.isFinite(item.tempC)
      ) {
        continue;
      }
      out.push({
        sector: item.sector,
        sharePath: item.sharePath,
        zone: item.zone as TerrainZone,
        material: item.material,
        moistureZone: item.moistureZone as MoistureZone,
        groundM: item.groundM,
        rainMm: item.rainMm,
        tempC: item.tempC,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Guards `Shift+J` against IME `isComposing`, Shadow DOM `composedPath()[0]` editable controls,
 * `<dialog open>`, `[aria-modal="true"]:not([hidden])`, and `.aw-clean` (#5106).
 */
export function shouldIgnoreBiomeScannerHotkey(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== BIOME_SCANNER_TOGGLE_KEY) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path) && path.length > 0 && isEditableKeyTarget(path[0])) {
        return true;
      }
    } catch {
      // Ignore synthetic events with throwing composedPath.
    }
  }
  if (hasOpenModalDialog(doc)) return true;
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null ||
        doc.querySelector('.aw-ui.aw-clean') != null
      ) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on stub documents.
    }
  }
  return false;
}

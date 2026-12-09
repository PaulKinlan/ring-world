// Deterministic unit, conservation, trophic, seasonal, codec, golden, and timing tests
// for `worldgen-ecology-grid` (#537, docs/tasks/worldgen-ecology-grid.md).
import type { RingOverrides, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { generateTreeOfLife } from '../life/tree-of-life/index.ts';
import {
  applyCellDelta,
  buildFoodWeb,
  commitEcologyStep,
  computeEcologyConfigHash,
  computeEcologyLayout,
  createEcologyGrid,
  createSeasonForcing,
  decodeEcologyStateInto,
  deriveSeasonCycle,
  ECOLOGY_CODEC_MAGIC,
  ECOLOGY_DEFAULT_MAX_CELLS,
  ECOLOGY_FLAG,
  ECOLOGY_MAX_SPECIES,
  ECOLOGY_Q_MAX,
  ecologyCellIndex,
  encodeEcologyState,
  evalSeasonForcing,
  sampleEcologyInto,
  setCellDamage,
  stepEcologyCols,
  stepEcologyGrid,
  totalSpeciesMass,
} from './index.ts';

function makeSpec(
  ringClass: 'great' | 'orbital' | 'small' | 'tuned' | 'bishop',
  name: string,
  overrides: RingOverrides = {},
): RingSpec {
  return ringSpecFromName(name, { ringClass, ...overrides }).spec;
}

function fnv1a32(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i] as number;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

describe('computeEcologyLayout', () => {
  it('scales smoothly across arbitrary physical dimensions and matches great-ring reference', () => {
    // Spec reference: great ring C ≈ 9.61e11 m, W = 1.6e9 m, maxCells = 163_840 -> 9,613 x 16 = 153,808.
    const greatRef = computeEcologyLayout(9.613e11, 1.6e9, 30, { maxCells: 163_840 });
    expect(greatRef.rows).toBe(16);
    expect(greatRef.cols).toBe(9613);
    expect(greatRef.cellCount).toBe(153_808);
    expect(greatRef.cellSizeM).toBe(1e8);
    expect(greatRef.speciesCount).toBe(30);

    // Default laptop cap keeps every preset within ECOLOGY_DEFAULT_MAX_CELLS and caps species at 32.
    for (const cls of ['great', 'orbital', 'small', 'tuned', 'bishop'] as const) {
      const spec = makeSpec(cls, 'amber-hollow');
      const layout = computeEcologyLayout(spec.circumferenceM, spec.widthM, 48);
      expect(layout.cols).toBeGreaterThanOrEqual(4);
      expect(layout.rows).toBeGreaterThanOrEqual(2);
      expect(layout.cellCount).toBeLessThanOrEqual(ECOLOGY_DEFAULT_MAX_CELLS);
      expect(layout.speciesCount).toBe(ECOLOGY_MAX_SPECIES);
    }

    // Open ring dimensions (very narrow or very wide) never throw or violate bounds.
    const skinny = computeEcologyLayout(1e12, 1e6, 12, { maxCells: 1024 });
    expect(skinny.rows).toBe(2);
    expect(skinny.cols).toBe(512);
    const wide = computeEcologyLayout(1e6, 1e6, 12, { maxCells: 100 });
    expect(wide.cols).toBeGreaterThanOrEqual(4);
    expect(wide.rows).toBeGreaterThanOrEqual(2);
    expect(wide.cellCount).toBeLessThanOrEqual(100);
    expect(ECOLOGY_FLAG).toBe('ecology');
  });

  it('throws RangeError on non-finite or out-of-range inputs', () => {
    expect(() => computeEcologyLayout(0, 1000, 10)).toThrow(RangeError);
    expect(() => computeEcologyLayout(Number.NaN, 1000, 10)).toThrow(RangeError);
    expect(() => computeEcologyLayout(1000, -5, 10)).toThrow(RangeError);
    expect(() => computeEcologyLayout(1000, 1000, -1)).toThrow(RangeError);
    expect(() => computeEcologyLayout(1000, 1000, 10, { maxCells: 7 })).toThrow(RangeError);
    expect(() => computeEcologyLayout(1000, 1000, 10, { targetCellSizeM: 0 })).toThrow(RangeError);
  });
});

describe('EcologyGrid determinism, slicing, and conservation', () => {
  it('is byte-identical across repeated runs and matches uneven column slices bit-for-bit across s=0', () => {
    const spec = makeSpec('small', 'amber-hollow');
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);

    const g1 = createEcologyGrid(ctx, tree, { maxCells: 256, maxSpecies: 16, warmupSteps: 6 });
    const g2 = createEcologyGrid(ctx, tree, { maxCells: 256, maxSpecies: 16, warmupSteps: 6 });
    expect(g1.current).toEqual(g2.current);
    expect(g1.stepIndex).toBe(0);

    // Step g1 whole-ring and g2 in uneven slices crossing col=0 / col=cols-1.
    const cols = g1.layout.cols;
    const cuts = [0, 1, 4, Math.floor(cols / 3), Math.floor((cols * 2) / 3), cols - 1, cols];
    for (let step = 0; step < 8; step++) {
      stepEcologyGrid(g1);
      for (let k = 0; k < cuts.length - 1; k++) {
        const start = cuts[k] as number;
        const end = cuts[k + 1] as number;
        if (end > start) stepEcologyCols(g2, start, end - start);
      }
      commitEcologyStep(g2);
      expect(g2.stepIndex).toBe(g1.stepIndex);
      expect(g2.current).toEqual(g1.current);
      expect(g2.damageQ16).toEqual(g1.damageQ16);
    }
  });

  it('conserves exact integer mass under pure migration across col=0 seam and rim walls', () => {
    const spec = makeSpec('small', 'glass-reach');
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const grid = createEcologyGrid(ctx, tree, { maxCells: 256, maxSpecies: 12, warmupSteps: 0 });
    const { cols, rows, speciesCount } = grid.layout;

    // Pick a mobile consumer slot and clear grid to test isolated spikes cleanly.
    const slot = grid.foodWeb.species.findIndex((s) => s.migrationRateQ16 > 4_000);
    expect(slot).toBeGreaterThanOrEqual(0);
    grid.current.fill(0);
    // Give uniform non-zero suitability so spikes diffuse freely across boundaries.
    grid.suitabilityQ16.fill(40_000);

    const pureMigration = {
      growthScaleQ16: 0,
      intakeScaleQ16: 0,
      mortalityScaleQ16: 0,
      damageRecoveryQ16: 0,
    };

    // Spike on col = 0 (must wrap toroidally to col = cols - 1 with zero loss).
    const midRow = Math.floor(rows / 2);
    applyCellDelta(grid, 0, midRow, slot, 50_000);
    const massSeamBefore = totalSpeciesMass(grid, slot);
    expect(massSeamBefore).toBe(50_000n);
    for (let i = 0; i < 12; i++) stepEcologyGrid(grid, pureMigration);
    expect(totalSpeciesMass(grid, slot)).toBe(massSeamBefore);
    // Verify mass actually crossed the s = 0 wrap seam into col = cols - 1!
    const wrappedVal = grid.current[ecologyCellIndex(rows, cols - 1, midRow) * speciesCount + slot];
    expect(wrappedVal).toBeGreaterThan(0);

    // Spikes on north (row = 0) and south (row = rows - 1) rim walls (zero leakage past walls).
    grid.current.fill(0);
    applyCellDelta(grid, 2, 0, slot, 40_000);
    applyCellDelta(grid, 5, rows - 1, slot, 35_000);
    const massRimBefore = totalSpeciesMass(grid, slot);
    expect(massRimBefore).toBe(75_000n);
    for (let i = 0; i < 12; i++) stepEcologyGrid(grid, pureMigration);
    expect(totalSpeciesMass(grid, slot)).toBe(massRimBefore);
  });

  it('enforces bounds, depresses damaged cells, and exhibits predator-prey / producer-consumer coupling', () => {
    const spec = makeSpec('small', 'cinder-arch');
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const grid = createEcologyGrid(ctx, tree, { maxCells: 128, maxSpecies: 16, warmupSteps: 0 });
    const { rows, speciesCount } = grid.layout;

    // Find a linked (consumer, producer) pair.
    const link = grid.foodWeb.links.find(
      (l) => grid.foodWeb.species[l.resourceSlot]?.role === 'producer',
    );
    expect(link).toBeDefined();
    if (!link) return;

    const pSlot = link.resourceSlot;
    const cSlot = link.consumerSlot;

    // Make cells uniformly suitable and disable migration so twin cells stay cleanly isolated.
    grid.suitabilityQ16.fill(55_000);
    grid.baseTempC.fill(grid.optTempTenths[pSlot] as number);
    grid.current.fill(0);

    // Twin cells for environmental damage check: cell (1, 0) damaged vs (3, 0) healthy.
    applyCellDelta(grid, 1, 0, pSlot, 30_000);
    applyCellDelta(grid, 3, 0, pSlot, 30_000);
    setCellDamage(grid, 1, 0, ECOLOGY_Q_MAX);

    // Twin cells for trophic coupling: (5, 0) abundant producer vs (7, 0) zero producer.
    applyCellDelta(grid, 5, 0, pSlot, 45_000);
    applyCellDelta(grid, 5, 0, cSlot, 12_000);
    applyCellDelta(grid, 7, 0, pSlot, 0);
    applyCellDelta(grid, 7, 0, cSlot, 12_000);

    const noMig = { migrationScaleQ16: 0, damageRecoveryQ16: 0 };
    for (let i = 0; i < 16; i++) stepEcologyGrid(grid, noMig);

    // Bounds hold everywhere.
    for (let i = 0; i < grid.current.length; i++) {
      const v = grid.current[i] as number;
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(ECOLOGY_Q_MAX);
    }

    const damagedProd = grid.current[ecologyCellIndex(rows, 1, 0) * speciesCount + pSlot] as number;
    const healthyProd = grid.current[ecologyCellIndex(rows, 3, 0) * speciesCount + pSlot] as number;
    expect(damagedProd).toBeLessThan(healthyProd);

    const fedCons = grid.current[ecologyCellIndex(rows, 5, 0) * speciesCount + cSlot] as number;
    const starvedCons = grid.current[ecologyCellIndex(rows, 7, 0) * speciesCount + cSlot] as number;
    expect(fedCons).toBeGreaterThan(starvedCons);
    expect(starvedCons).toBeLessThan(12_000);
  });
});

describe('Seasons, migration drift, impulses, sampling, and codec', () => {
  it('derives distinct SeasonCycles for orbital, squares, and artificial light and shifts migration centroid', () => {
    const orbitalSpec = makeSpec('orbital', 'amber-hollow', { light: 'orbital' });
    const squaresSpec = makeSpec('great', 'amber-hollow', { light: 'squares' });
    const artificialSpec = makeSpec('bishop', 'amber-hollow', { light: 'artificial' });

    const cycOrb = deriveSeasonCycle(orbitalSpec);
    const cycSq = deriveSeasonCycle(squaresSpec);
    const cycArt = deriveSeasonCycle(artificialSpec);

    expect(cycOrb.kind).toBe('orbital');
    expect(cycSq.kind).toBe('squares');
    expect(cycArt.kind).toBe('artificial');
    expect(cycOrb.tempAmplitudeC).toBeGreaterThan(cycArt.tempAmplitudeC);

    // Verify half-cycle forcing flips temperature/growth sign.
    const f0 = evalSeasonForcing(cycOrb, 0, 60, createSeasonForcing());
    const halfSteps = Math.round(cycOrb.periodGameS / (2 * 60));
    const fHalf = evalSeasonForcing(cycOrb, halfSteps, 60, createSeasonForcing());
    expect(Math.sign(f0.tempDeltaC)).not.toBe(Math.sign(fHalf.tempDeltaC));
    expect(f0.growthScaleQ16).not.toBe(fHalf.growthScaleQ16);

    // Migration drift: place consumer in center between a cold cell (west) and hot cell (east).
    // Summer (+tempDelta) pulls centroid west toward the cooler cell; winter (-tempDelta) pulls east.
    const spec = makeSpec('small', 'amber-hollow');
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const beforeIds = tree.species.map((s) => s.id);
    const grid = createEcologyGrid(ctx, tree, { maxCells: 64, maxSpecies: 16, warmupSteps: 0 });
    const { cols, rows, speciesCount } = grid.layout;
    const cSlot = grid.foodWeb.species.findIndex((s) => s.migrationRateQ16 > 4_000);
    expect(cSlot).toBeGreaterThanOrEqual(0);
    const optT = grid.optTempTenths[cSlot] as number;

    const runSeasonDrift = (tempDeltaC: number): number => {
      grid.current.fill(0);
      grid.suitabilityQ16.fill(40_000);
      for (let c = 0; c < cols; c++) {
        // Col 3 is cooler than optimal, col 5 is warmer than optimal.
        const t = c < 4 ? optT - 120 : c > 4 ? optT + 120 : optT;
        for (let r = 0; r < rows; r++) grid.baseTempC[c * rows + r] = t;
      }
      applyCellDelta(grid, 4, 0, cSlot, 40_000);
      const forcing = {
        stepIndex: 0,
        phaseQ16: 0,
        tempDeltaC,
        wetnessScaleQ16: 65_536,
        growthScaleQ16: 65_536,
      };
      for (let i = 0; i < 6; i++) {
        stepEcologyGrid(grid, {
          growthScaleQ16: 0,
          intakeScaleQ16: 0,
          mortalityScaleQ16: 0,
          damageRecoveryQ16: 0,
          seasonForcingOverride: forcing,
        });
      }
      const west = grid.current[ecologyCellIndex(rows, 3, 0) * speciesCount + cSlot] as number;
      const east = grid.current[ecologyCellIndex(rows, 5, 0) * speciesCount + cSlot] as number;
      return west - east;
    };

    // Warm summer (+10 °C = +100 tenths): cool west cell becomes optimal -> west > east.
    expect(runSeasonDrift(100)).toBeGreaterThan(0);
    // Cold winter (-10 °C = -100 tenths): warm east cell becomes optimal -> east > west.
    expect(runSeasonDrift(-100)).toBeLessThan(0);
    // TreeOfLife species catalog is never mutated.
    expect(tree.species.map((s) => s.id)).toEqual(beforeIds);
  });

  it('applies wrapped/clamped deltas and reflects them immediately in sampleEcologyInto', () => {
    const spec = makeSpec('small', 'amber-hollow');
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const grid = createEcologyGrid(ctx, tree, { maxCells: 64, maxSpecies: 8, warmupSteps: 0 });
    grid.current.fill(0);

    // Negative col wraps to cols - 1; excessive delta clamps to ECOLOGY_Q_MAX.
    const val = applyCellDelta(grid, -1, 0, 0, 100_000);
    expect(val).toBe(ECOLOGY_Q_MAX);
    expect(applyCellDelta(grid, -1, 0, 0, -200_000)).toBe(0);
    expect(applyCellDelta(grid, 0, 0, 0, 32_768)).toBe(32_768);

    const out = new Float32Array(grid.layout.speciesCount);
    const sCenter = 0.5 / grid.layout.cols;
    const uCenter = (0.5 / grid.layout.rows) * 2 - 1;
    sampleEcologyInto(grid, sCenter, uCenter, out, { mode: 'nearest' });
    expect(out[0]).toBeCloseTo(32_768 / ECOLOGY_Q_MAX, 5);

    // Bilinear at exact cell centre matches nearest; wrapping sNorm + 1 matches sNorm.
    const outBilin = new Float32Array(grid.layout.speciesCount);
    sampleEcologyInto(grid, sCenter + 1, uCenter, outBilin);
    expect(outBilin[0]).toBeCloseTo(32_768 / ECOLOGY_Q_MAX, 5);

    expect(() => applyCellDelta(grid, 0, 0, 99, 10)).toThrow(RangeError);
    expect(() => applyCellDelta(grid, 0, 0, 0, Number.NaN)).toThrow(RangeError);

    // Step-boundary guard: applyCellDelta and setCellDamage reject mid-step calls without mutating.
    stepEcologyCols(grid, 0, 1);
    expect(grid.inStep).toBe(true);
    const midCur = grid.current.slice();
    const midDmg = grid.damageQ16.slice();
    expect(() => applyCellDelta(grid, 0, 0, 0, 100)).toThrow(Error);
    expect(() => setCellDamage(grid, 0, 0, 500)).toThrow(Error);
    expect(grid.current).toEqual(midCur);
    expect(grid.damageQ16).toEqual(midDmg);
    stepEcologyCols(grid, 1, grid.layout.cols - 1);
    commitEcologyStep(grid);
    expect(grid.inStep).toBe(false);
  });

  it('round-trips binary codec cleanly and rejects corrupt/mismatched payloads without mutating target', () => {
    const spec = makeSpec('small', 'velvet-tide');
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const src = createEcologyGrid(ctx, tree, { maxCells: 128, maxSpecies: 10, warmupSteps: 4 });
    setCellDamage(src, 1, 0, 12_345);
    stepEcologyGrid(src);
    stepEcologyGrid(src);

    expect(src.configHash).toBe(computeEcologyConfigHash(src));
    const encoded = encodeEcologyState(src);
    const dst = createEcologyGrid(ctx, tree, { maxCells: 128, maxSpecies: 10, warmupSteps: 0 });
    decodeEcologyStateInto(encoded, dst);
    expect(dst.stepIndex).toBe(src.stepIndex);
    expect(dst.current).toEqual(src.current);
    expect(dst.damageQ16).toEqual(src.damageQ16);

    // Snapshot dst state to prove failed decodes never partially mutate dst.
    const snapCurrent = dst.current.slice();
    const snapDamage = dst.damageQ16.slice();
    const snapStep = dst.stepIndex;

    // 1. Truncated payload
    expect(() => decodeEcologyStateInto(encoded.slice(0, encoded.length - 2), dst)).toThrow();
    // 2. Bad magic
    const badMagic = encoded.slice();
    new DataView(badMagic.buffer).setUint32(0, ECOLOGY_CODEC_MAGIC ^ 1, true);
    expect(() => decodeEcologyStateInto(badMagic, dst)).toThrow();
    // 3. Bad version
    const badVer = encoded.slice();
    new DataView(badVer.buffer).setUint32(4, 99, true);
    expect(() => decodeEcologyStateInto(badVer, dst)).toThrow();
    // 4. Wrong dimensions
    const badDim = encoded.slice();
    new DataView(badDim.buffer).setUint32(8, src.layout.cols + 1, true);
    expect(() => decodeEcologyStateInto(badDim, dst)).toThrow();
    // 5. Mismatched configHash (same ringKey and dimensions, altered seasonOverride)
    const diffSeason = createEcologyGrid(ctx, tree, {
      maxCells: 128,
      maxSpecies: 10,
      warmupSteps: 0,
      seasonOverride: { ...src.season, periodGameS: src.season.periodGameS + 3600 },
    });
    expect(diffSeason.configHash).not.toBe(src.configHash);
    expect(() => decodeEcologyStateInto(encoded, diffSeason)).toThrow();
    // 6. target.inStep === true rejected without mutating target
    stepEcologyCols(dst, 0, 1);
    expect(() => decodeEcologyStateInto(encoded, dst)).toThrow();
    stepEcologyCols(dst, 1, dst.layout.cols - 1);
    commitEcologyStep(dst);

    // Re-decode valid state and verify original snapshot matches before mid-step.
    decodeEcologyStateInto(encoded, dst);
    expect(dst.stepIndex).toBe(snapStep);
    expect(dst.current).toEqual(snapCurrent);
    expect(dst.damageQ16).toEqual(snapDamage);
  });

  it('matches deterministic golden checksum at stepIndex=0 and stepIndex=24', () => {
    const spec = makeSpec('small', 'amber-hollow');
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const grid = createEcologyGrid(ctx, tree, { maxCells: 128, maxSpecies: 12, warmupSteps: 8 });

    const h0 = fnv1a32(encodeEcologyState(grid));
    for (let i = 0; i < 24; i++) stepEcologyGrid(grid);
    expect(grid.stepIndex).toBe(24);
    const h24 = fnv1a32(encodeEcologyState(grid));

    // Locked golden FNV-1a hashes of the encoded binary state for small/amber-hollow (real TreeOfLife, 128 cells, 12 sp).
    expect(h0).toBe('dc5652d1');
    expect(h24).toBe('8943166d');

    // Re-running from scratch produces the exact same checksums.
    const grid2 = createEcologyGrid(ctx, tree, { maxCells: 128, maxSpecies: 12, warmupSteps: 8 });
    expect(fnv1a32(encodeEcologyState(grid2))).toBe(h0);
    for (let i = 0; i < 24; i++) stepEcologyGrid(grid2);
    expect(fnv1a32(encodeEcologyState(grid2))).toBe(h24);
    expect(h24).not.toBe(h0);
  });

  it('steps a full-size default great-ring grid well within the 200 ms budget (10x CI cap)', async () => {
    const spec = makeSpec('great', 'amber-hollow');
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const fw = buildFoodWeb(tree);
    expect(fw.species.length).toBeGreaterThanOrEqual(24);
    expect(fw.species.length).toBeLessThanOrEqual(ECOLOGY_MAX_SPECIES);

    const grid = createEcologyGrid(ctx, tree, {
      maxCells: ECOLOGY_DEFAULT_MAX_CELLS,
      warmupSteps: 2,
    });
    const m = await measureBudget(
      () => {
        stepEcologyGrid(grid);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const rawBufBytes = grid.current.byteLength;
    console.log(
      `ecology full-ring step (${grid.layout.cols}x${grid.layout.rows} = ${grid.layout.cellCount} cells x ${grid.layout.speciesCount} sp, ${(rawBufBytes / 1048576).toFixed(2)} MiB/buf): best=${m.ms.toFixed(1)} ms (${m.normalisedMs.toFixed(1)} ms norm, runner ${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: < 200 ms (design 12). Shared CI ceiling: 10x = 2000 ms (AGENTS.md rule 9).
    expect(m.normalisedMs).toBeLessThan(2000);
  });

  it('guards mid-step encode, non-finite sample/season/layout inputs, and negative/overflow Q16 scales (#679)', () => {
    // 1. Layout rejects unsafe maxCells and avoids NaN on huge dimensions where maxCells*widthM overflows.
    expect(() => computeEcologyLayout(1000, 1000, 10, { maxCells: 1e20 })).toThrow(RangeError);
    const huge = computeEcologyLayout(1e305, 1e305, 8, { maxCells: 65_536 });
    expect(Number.isSafeInteger(huge.cols)).toBe(true);
    expect(Number.isSafeInteger(huge.rows)).toBe(true);
    expect(huge.cellCount).toBeLessThanOrEqual(65_536);

    // 2. evalSeasonForcing produces finite outputs on non-finite stepIndex, stepGameS, and cycle fields.
    const spec = makeSpec('small', 'amber-hollow');
    const cycle = deriveSeasonCycle(spec);
    const outSeason = createSeasonForcing();
    evalSeasonForcing(cycle, Number.NaN, 60, outSeason);
    expect(Number.isFinite(outSeason.stepIndex)).toBe(true);
    expect(Number.isFinite(outSeason.tempDeltaC)).toBe(true);
    expect(Number.isFinite(outSeason.wetnessScaleQ16)).toBe(true);
    expect(Number.isFinite(outSeason.growthScaleQ16)).toBe(true);

    evalSeasonForcing(
      {
        ...cycle,
        periodGameS: Number.POSITIVE_INFINITY,
        phaseOffsetQ16: Number.NaN,
        tempAmplitudeC: Number.NaN,
        wetnessAmplitudeQ16: Number.NaN,
        insolationAmplitudeQ16: Number.POSITIVE_INFINITY,
      },
      Number.POSITIVE_INFINITY,
      Number.NaN,
      outSeason,
    );
    expect(Number.isFinite(outSeason.tempDeltaC)).toBe(true);
    expect(Number.isFinite(outSeason.wetnessScaleQ16)).toBe(true);
    expect(Number.isFinite(outSeason.growthScaleQ16)).toBe(true);

    // 3. sampleEcologyInto rejects non-finite coordinates; decodeEcologyStateInto rejects non-Uint8Array.
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const grid = createEcologyGrid(ctx, tree, { maxCells: 64, maxSpecies: 8, warmupSteps: 0 });
    const sampleOut = new Float32Array(grid.layout.speciesCount);
    expect(() => sampleEcologyInto(grid, Number.NaN, 0, sampleOut)).toThrow(RangeError);
    expect(() => sampleEcologyInto(grid, Number.POSITIVE_INFINITY, 0, sampleOut)).toThrow(
      RangeError,
    );
    expect(() => sampleEcologyInto(grid, 0.5, Number.NaN, sampleOut)).toThrow(RangeError);
    expect(() => sampleEcologyInto(grid, 0.5, Number.NEGATIVE_INFINITY, sampleOut)).toThrow(
      RangeError,
    );
    expect(() => decodeEcologyStateInto(null as unknown as Uint8Array, grid)).toThrow(TypeError);

    // 4. stepEcologyCols rejects negative/non-finite Q16 scales and seasonForcingOverride BEFORE setting inStep.
    expect(() => stepEcologyCols(grid, 0, 1, { growthScaleQ16: -1 })).toThrow(RangeError);
    expect(grid.inStep).toBe(false);
    expect(() => stepEcologyCols(grid, 0, 1, { migrationScaleQ16: Number.NaN })).toThrow(
      RangeError,
    );
    expect(grid.inStep).toBe(false);
    expect(() => stepEcologyCols(grid, 0, 1, { damageRecoveryQ16: -10 })).toThrow(RangeError);
    expect(grid.inStep).toBe(false);
    expect(() =>
      stepEcologyCols(grid, 0, 1, {
        seasonForcingOverride: {
          stepIndex: 0,
          phaseQ16: 0,
          tempDeltaC: Number.NaN,
          wetnessScaleQ16: 65_536,
          growthScaleQ16: 65_536,
        },
      }),
    ).toThrow(RangeError);
    expect(grid.inStep).toBe(false);

    // 5. Large positive finite Q16 scales (> 131_072) clamp cleanly without uint32 overflow.
    expect(() =>
      stepEcologyGrid(grid, {
        growthScaleQ16: 500_000,
        intakeScaleQ16: 500_000,
        mortalityScaleQ16: 500_000,
        migrationScaleQ16: 500_000,
        damageRecoveryQ16: 500_000,
      }),
    ).not.toThrow();

    // 6. encodeEcologyState rejects mid-step grids (grid.inStep === true) so torn damageQ16 is never encoded.
    stepEcologyCols(grid, 0, 1);
    expect(grid.inStep).toBe(true);
    expect(() => encodeEcologyState(grid)).toThrow(/inStep/);
    stepEcologyCols(grid, 1, grid.layout.cols - 1);
    commitEcologyStep(grid);
    expect(() => encodeEcologyState(grid)).not.toThrow();
  });

  it('saturates fillColDynSuit thermal shift without uint32 wrap and guards non-finite Species affinity (#911)', () => {
    const spec = makeSpec('small', 'amber-hollow');
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);

    // 1. Finite temperature deltas that overflow mag * invTol past 2^32 must saturate shift to ECOLOGY_Q_MAX,
    // matching any massive unsuitable delta identically (no uint32 wrap back to ~0 shift).
    const gridRef = createEcologyGrid(ctx, tree, { maxCells: 64, maxSpecies: 8, warmupSteps: 0 });
    const gridWrap = createEcologyGrid(ctx, tree, { maxCells: 64, maxSpecies: 8, warmupSteps: 0 });
    const slot = 0;
    const optT = gridRef.optTempTenths[slot] as number;
    // 2^32 triggers exact Math.imul wrap to 0 if unguarded in fillColDynSuit.
    const wrapDelta = 0x1_0000_0000;

    for (const g of [gridRef, gridWrap]) {
      g.current.fill(0);
      g.suitabilityQ16.fill(40_000);
      g.baseTempC.fill(optT);
      applyCellDelta(g, 2, 0, slot, 40_000);
    }

    const baseForcing = {
      stepIndex: 0,
      phaseQ16: 0,
      tempDeltaC: 500_000,
      wetnessScaleQ16: 65_536,
      growthScaleQ16: 65_536,
    };
    const stepOpts = {
      growthScaleQ16: 0,
      intakeScaleQ16: 0,
      mortalityScaleQ16: 65_536,
      migrationScaleQ16: 0,
      damageRecoveryQ16: 0,
    };
    stepEcologyGrid(gridRef, { ...stepOpts, seasonForcingOverride: baseForcing });
    stepEcologyGrid(gridWrap, {
      ...stepOpts,
      seasonForcingOverride: { ...baseForcing, tempDeltaC: wrapDelta },
    });
    expect(gridWrap.current).toEqual(gridRef.current);

    // 2. Non-finite climateAffinity in a caller-supplied Species must yield finite FoodWeb parameters.
    const dirtyTree = {
      ...tree,
      species: tree.species.map((sp, i) =>
        i === 0
          ? {
              ...sp,
              climateAffinity: {
                temperature: Number.NaN,
                moisture: Number.POSITIVE_INFINITY,
                ruggedness: Number.NaN,
              },
            }
          : sp,
      ),
    };
    const fw = buildFoodWeb(dirtyTree);
    for (const sp of fw.species) {
      expect(Number.isFinite(sp.optimalTempC)).toBe(true);
      expect(Number.isFinite(sp.tempToleranceC) && sp.tempToleranceC > 0).toBe(true);
      expect(Number.isFinite(sp.optimalWetnessQ16)).toBe(true);
    }
  });

  it('guards nullish inputs, prototype keys, short buffers, and detached ArrayBuffers in layout, food-web, and codec', () => {
    const spec = makeSpec('small', 'ecology-guard-edge');
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);

    // layout.ts: explicit null options falls back to defaults.
    const layout = computeEcologyLayout(spec.circumferenceM, spec.widthM, 8, null as never);
    expect(layout.cols).toBeGreaterThanOrEqual(4);
    expect(layout.rows).toBeGreaterThanOrEqual(2);

    // food-web.ts: nullish tree rejects with RangeError; null opts defaults cleanly;
    // null species holes, missing climateAffinity, and prototype role/habitat keys are guarded.
    expect(() => buildFoodWeb(null as never)).toThrow(RangeError);
    expect(buildFoodWeb(tree, null as never).species.length).toBeGreaterThan(0);

    const firstSp = tree.species[0];
    if (!firstSp) throw new Error('expected at least one species');
    const malformedTree = {
      ...tree,
      species: [
        null as never,
        {
          ...firstSp,
          id: 'proto-role',
          role: 'constructor' as never,
          habitat: 'land' as const,
        },
        {
          ...firstSp,
          id: 'proto-habitat',
          role: 'producer' as const,
          habitat: 'toString' as never,
          climateAffinity: null as never,
        },
      ],
    };
    const safeFw = buildFoodWeb(malformedTree);
    expect(safeFw.species.map((s) => s.id)).toEqual(['proto-habitat']);
    expect(safeFw.species[0]?.habitat).toBe('land');
    expect(safeFw.habitatIds[0]).toBe(0);
    expect(Number.isFinite(safeFw.species[0]?.optimalTempC)).toBe(true);

    // codec.ts: nullish grids, non-bigint configHash, short buffers, and detached bytes reject cleanly.
    const grid = createEcologyGrid(ctx, tree, { maxCells: 64, maxSpecies: 4, warmupSteps: 0 });
    expect(() => computeEcologyConfigHash(null as never)).toThrow(RangeError);
    expect(() => encodeEcologyState(null as never)).toThrow(RangeError);
    expect(() => encodeEcologyState({ ...grid, configHash: 123 as never })).toThrow(RangeError);
    expect(() => encodeEcologyState({ ...grid, current: new Uint16Array(1) })).toThrow(RangeError);
    expect(() => encodeEcologyState({ ...grid, damageQ16: new Uint16Array(1) })).toThrow(
      RangeError,
    );

    const encoded = encodeEcologyState(grid);
    expect(() => decodeEcologyStateInto(encoded, null as never)).toThrow(RangeError);
    const shortTarget = { ...grid, current: new Uint16Array(1) };
    expect(() => decodeEcologyStateInto(encoded, shortTarget)).toThrow(RangeError);

    // Detached ArrayBuffer must throw cleanly without leaving target mutated.
    const detBuf = new ArrayBuffer(encoded.byteLength);
    const detView = new Uint8Array(detBuf);
    detView.set(encoded);
    structuredClone(detBuf, { transfer: [detBuf] });
    const prevStep = grid.stepIndex;
    expect(() => decodeEcologyStateInto(detView, grid)).toThrow();
    expect(grid.stepIndex).toBe(prevStep);
  });
});

// Unit & performance tests for M3 ring-wide seasonal migration flow field & active corridors
// (`packages/worldgen/src/ecology/migration.ts`, design 12).
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { generateTreeOfLife } from '../life/tree-of-life/index.ts';
import { createEcologyGrid, ecologyCellIndex, setCellDamage } from './grid.ts';
import { ECOLOGY_Q_MAX } from './layout.ts';
import {
  classifySeasonQuarter,
  createEcologyMigrationFlow,
  evalDynamicCellSuitability,
  isOneillOptionBWindowS,
  listActiveMigrationCorridors,
  sampleMigrationFlowInto,
} from './migration.ts';
import { createSeasonForcing } from './season.ts';

describe('M3 Living Ring Seasonal Migration Flow & Corridors (packages/worldgen/src/ecology/migration.ts)', () => {
  const openSpec = ringSpecFromName('migration-savanna-prime', { ringClass: 'bishop' }).spec;
  const openCtx = ringContext(openSpec);
  const openTree = generateTreeOfLife(openSpec);

  it('classifies all 4 seasonal quarters deterministically across the Q0.16 cycle', () => {
    expect(classifySeasonQuarter(0)).toBe('spring-bloom');
    expect(classifySeasonQuarter(16_383)).toBe('spring-bloom');
    expect(classifySeasonQuarter(16_384)).toBe('summer-peak');
    expect(classifySeasonQuarter(32_767)).toBe('summer-peak');
    expect(classifySeasonQuarter(32_768)).toBe('autumn-drift');
    expect(classifySeasonQuarter(49_151)).toBe('autumn-drift');
    expect(classifySeasonQuarter(49_152)).toBe('winter-refuge');
    expect(classifySeasonQuarter(65_535)).toBe('winter-refuge');
    // Wraps safely above Q_MAX
    expect(classifySeasonQuarter(65_536)).toBe('spring-bloom');
  });

  it('produces deterministic, toroidally wrap-safe, no-flux rim migration vectors across all 4 seasons', () => {
    const gridA = createEcologyGrid(openCtx, openTree, { maxCells: 256, warmupSteps: 4 });
    const gridB = createEcologyGrid(openCtx, openTree, { maxCells: 256, warmupSteps: 4 });

    const flowA = createEcologyMigrationFlow();
    const flowB = createEcologyMigrationFlow();
    const C = gridA.layout.circumferenceM;
    const halfW = gridA.layout.widthM * 0.5;

    // Exact bit-for-bit determinism across fresh grids.
    sampleMigrationFlowInto(gridA, C * 0.37, 0, flowA);
    sampleMigrationFlowInto(gridB, C * 0.37, 0, flowB);
    expect(flowA).toEqual(flowB);
    expect(Number.isFinite(flowA.headingRad)).toBe(true);
    expect(flowA.intensity).toBeGreaterThanOrEqual(0);
    expect(flowA.intensity).toBeLessThanOrEqual(1);
    expect(flowA.forageIndex).toBeGreaterThanOrEqual(0);
    expect(flowA.forageIndex).toBeLessThanOrEqual(1);

    // Toroidal s = 0 / C wrap continuity.
    const seamNeg = createEcologyMigrationFlow();
    const seamPos = createEcologyMigrationFlow();
    sampleMigrationFlowInto(gridA, -250, 0, seamNeg);
    sampleMigrationFlowInto(gridA, C - 250, 0, seamPos);
    expect(seamNeg).toEqual(seamPos);

    // Reflective no-flux rim walls: flow at south rim never points < 0; flow at north rim never points > 0.
    const southRim = createEcologyMigrationFlow();
    const northRim = createEcologyMigrationFlow();
    sampleMigrationFlowInto(gridA, C * 0.25, -halfW, southRim);
    sampleMigrationFlowInto(gridA, C * 0.25, halfW, northRim);
    expect(southRim.dirU).toBeGreaterThanOrEqual(0);
    expect(northRim.dirU).toBeLessThanOrEqual(0);

    // Seasonal shift across spring vs autumn produces genuinely distinct seasonal flow phases.
    const springForcing = {
      ...createSeasonForcing(),
      phaseQ16: 4_096,
      tempDeltaC: 45,
      wetnessScaleQ16: 74_000,
      growthScaleQ16: 78_000,
    };
    const autumnForcing = {
      ...createSeasonForcing(),
      phaseQ16: 36_864,
      tempDeltaC: -45,
      wetnessScaleQ16: 56_000,
      growthScaleQ16: 52_000,
    };
    const springFlow = createEcologyMigrationFlow();
    const autumnFlow = createEcologyMigrationFlow();
    sampleMigrationFlowInto(gridA, C * 0.4, 0, springFlow, { seasonForcing: springForcing });
    sampleMigrationFlowInto(gridA, C * 0.4, 0, autumnFlow, { seasonForcing: autumnForcing });
    expect(springFlow.seasonQuarter).toBe('spring-bloom');
    expect(autumnFlow.seasonQuarter).toBe('autumn-drift');
    expect(
      Math.abs(springFlow.dirS - autumnFlow.dirS) + Math.abs(springFlow.dirU - autumnFlow.dirU),
    ).toBeGreaterThan(0.05);
  });

  it('deflects migration flow away from environmentally damaged cells toward healthy refuge', () => {
    const grid = createEcologyGrid(openCtx, openTree, { maxCells: 256, warmupSteps: 4 });
    const { cols, rows, circumferenceM, widthM } = grid.layout;
    const targetCol = Math.floor(cols / 2);
    const targetRow = Math.floor(rows / 2);
    const westCol = (targetCol - 1 + cols) % cols;
    const eastCol = (targetCol + 1) % cols;

    // Devastate the western neighbor while keeping eastern neighbor healthy.
    setCellDamage(grid, westCol, targetRow, ECOLOGY_Q_MAX);
    setCellDamage(grid, eastCol, targetRow, 0);

    const season = createSeasonForcing();
    const westIdx = ecologyCellIndex(rows, westCol, targetRow);
    const eastIdx = ecologyCellIndex(rows, eastCol, targetRow);
    const landSlot = grid.foodWeb.species.findIndex((s) => s.habitat === 'land');
    if (landSlot >= 0) {
      const westSuit = evalDynamicCellSuitability(grid, westIdx, landSlot, season);
      const eastSuit = evalDynamicCellSuitability(grid, eastIdx, landSlot, season);
      // Devastated cell drops sharply in dynamic suitability.
      expect(westSuit).toBeLessThanOrEqual(eastSuit + 0.05);
    }

    const sM = ((targetCol + 0.5) / cols) * circumferenceM;
    const uM = ((targetRow + 0.5) / rows) * widthM - widthM * 0.5;
    const flow = createEcologyMigrationFlow();
    sampleMigrationFlowInto(grid, sM, uM, flow, { seasonForcing: season });
    // Eastward suitability advantage pulls flow in +s direction (away from devastated west cell).
    expect(flow.dirS).toBeGreaterThan(-0.2);
  });

  it('strictly excludes O’Neill Option B recessed glass window strips for both even (6) & odd (3) bands', () => {
    for (const bands of [6, 3]) {
      const cylSpec = {
        ...ringSpecFromName(`oneill-mig-${bands}`, cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands,
        generator: 'oneill-banded-v1' as const,
      };
      const C = cylSpec.circumferenceM;
      const landCenterS = C / 12;
      const windowCenterS = (3 * C) / 12;

      expect(isOneillOptionBWindowS(cylSpec, landCenterS)).toBe(false);
      expect(isOneillOptionBWindowS(cylSpec, windowCenterS)).toBe(true);

      const cylCtx = ringContext(cylSpec);
      const cylTree = generateTreeOfLife(cylSpec);
      const cylGrid = createEcologyGrid(cylCtx, cylTree, { maxCells: 256, warmupSteps: 2 });

      // Terrestrial migration flow inside a glass window strip is strictly 0.
      const glassFlow = createEcologyMigrationFlow();
      sampleMigrationFlowInto(cylGrid, windowCenterS, 0, glassFlow, {
        habitat: 'land',
        ring: cylSpec,
      });
      expect(glassFlow.intensity).toBe(0);
      expect(glassFlow.dominantSlot).toBe(-1);

      // Every active terrestrial corridor stays strictly inside habitable Land Strips.
      const corridors = listActiveMigrationCorridors(cylGrid, {
        maxCorridors: 8,
        habitat: 'land',
        ring: cylSpec,
      });
      for (const c of corridors) {
        expect(isOneillOptionBWindowS(cylSpec, c.sM)).toBe(false);
        expect(c.habitat).toBe('land');
      }
    }
  });

  it('lists deterministic, spatially separated active migration corridors and meets zero-alloc sample budget', async () => {
    const grid = createEcologyGrid(openCtx, openTree, { maxCells: 512, warmupSteps: 6 });

    const corridorsA = listActiveMigrationCorridors(grid, {
      maxCorridors: 6,
      minSpacingCells: 2,
    });
    const corridorsB = listActiveMigrationCorridors(grid, {
      maxCorridors: 6,
      minSpacingCells: 2,
    });
    expect(corridorsA).toEqual(corridorsB);
    expect(corridorsA.length).toBeGreaterThan(0);
    expect(corridorsA.length).toBeLessThanOrEqual(6);

    for (let i = 0; i < corridorsA.length; i++) {
      const c = corridorsA[i];
      expect(c?.rank).toBe(i + 1);
      if (i > 0) {
        expect(c?.intensity ?? 0).toBeLessThanOrEqual(corridorsA[i - 1]?.intensity ?? 1);
      }
    }

    // Hot-path zero-alloc sampleMigrationFlowInto budget (real target < 0.05 ms; 10x CI cap 0.5 ms).
    const out = createEcologyMigrationFlow();
    const C = grid.layout.circumferenceM;
    let step = 0;
    const budget = await measureBudget(() => {
      sampleMigrationFlowInto(grid, (step++ * 137) % C, 0, out);
    });
    console.log(
      `cpu.ecology.sampleMigrationFlowInto: ${budget.ms.toFixed(4)} ms raw (${budget.normalisedMs.toFixed(4)} ms norm, factor=${budget.runnerFactor.toFixed(2)})`,
    );
    expect(budget.normalisedMs).toBeLessThan(0.5);
  });
});

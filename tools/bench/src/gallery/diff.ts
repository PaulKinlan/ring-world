import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compareGalleryImages } from '../pr-gallery/diff.ts';
import type {
  GalleryBaselineManifest,
  GalleryBaselineRecord,
  GalleryCaptureMode,
  GalleryEntry,
  GalleryFailureKind,
  GalleryResolvedFacts,
} from './types.ts';

export interface EvaluateGalleryCaptureInput {
  readonly entry: GalleryEntry;
  readonly candidatePng: Uint8Array;
  readonly baselinePng: Uint8Array | null;
  readonly baselinePath: string;
  readonly mode: GalleryCaptureMode;
  readonly adapter: string;
  readonly isSoftwareAdapter: boolean;
  readonly baselineManifest?: GalleryBaselineManifest | null;
  readonly driftMismatches: readonly {
    readonly field: string;
    readonly expected: string;
    readonly observed: string;
  }[];
}

export interface EvaluatedGalleryComparison {
  readonly status: GalleryFailureKind;
  readonly passed: boolean;
  readonly diffPixels?: number;
  readonly totalPixels?: number;
  readonly diffRatio?: number;
  readonly meanAbsDiff?: number;
  readonly meanLumaDelta?: number;
  readonly maxChannelDelta?: number;
  readonly diffPng?: Uint8Array;
  readonly message?: string;
}

/**
 * Evaluates one capture through independent failure gates in strict priority order:
 * 1. `unsupported-adapter` (hardware mode refuses software WebGPU; cross-driver mismatch refused)
 * 2. `world-drift` (resolved ring/generator/pose/terrain expectations fail before art comparison)
 * 3. `blank-frame` (solid single-colour compositor frame rejected cleanly)
 * 4. `missing-baseline` (missing reference PNG fails clearly without overwriting baselines)
 * 5. `visual-regression` / `pass` (dimension check + RGBA tolerance diff via `compareGalleryImages`)
 */
export function evaluateGalleryCapture(
  input: EvaluateGalleryCaptureInput,
): EvaluatedGalleryComparison {
  if (input.mode === 'hardware' && input.isSoftwareAdapter) {
    return {
      status: 'unsupported-adapter',
      passed: false,
      message: `Hardware gallery mode refused software GPU adapter (${input.adapter})`,
    };
  }

  const baselineRec = input.baselineManifest?.records[input.entry.id];
  if (baselineRec && baselineRec.isSoftwareAdapter !== input.isSoftwareAdapter) {
    return {
      status: 'unsupported-adapter',
      passed: false,
      message: `Refused cross-driver comparison: baseline recorded on ${baselineRec.isSoftwareAdapter ? 'software' : 'hardware'} (${baselineRec.adapter}), current run is ${input.isSoftwareAdapter ? 'software' : 'hardware'} (${input.adapter})`,
    };
  }

  if (input.driftMismatches.length > 0) {
    const summary = input.driftMismatches
      .map((m) => `${m.field}: expected ${m.expected}, got ${m.observed}`)
      .join('; ');
    return {
      status: 'world-drift',
      passed: false,
      message: `World/camera drift before visual diff (${summary})`,
    };
  }

  const cmp = compareGalleryImages({
    candidatePng: input.candidatePng,
    baselinePng: input.baselinePng,
    channelThreshold: input.entry.captureConditions.channelThreshold,
    maxDiffRatio: input.entry.captureConditions.maxDiffRatio,
  });

  if (cmp.status === 'uniform-frame') {
    return {
      status: 'blank-frame',
      passed: false,
      diffPixels: cmp.diffPixels,
      totalPixels: cmp.totalPixels,
      diffRatio: cmp.diffRatio,
      meanAbsDiff: cmp.meanAbsDiff,
      meanLumaDelta: cmp.meanLumaDelta,
      maxChannelDelta: cmp.maxChannelDelta,
      message: cmp.message ?? 'Rejected blank/uniform single-colour frame',
    };
  }

  if (cmp.status === 'no-baseline') {
    return {
      status: 'missing-baseline',
      passed: false,
      diffPixels: cmp.diffPixels,
      totalPixels: cmp.totalPixels,
      diffRatio: cmp.diffRatio,
      meanAbsDiff: cmp.meanAbsDiff,
      meanLumaDelta: cmp.meanLumaDelta,
      maxChannelDelta: cmp.maxChannelDelta,
      message: `Missing baseline at ${input.baselinePath}; inspect candidate and run with --update --reason "..." if intentional`,
    };
  }

  if (cmp.status === 'dimension-mismatch' || cmp.status === 'changed') {
    return {
      status: 'visual-regression',
      passed: false,
      diffPixels: cmp.diffPixels,
      totalPixels: cmp.totalPixels,
      diffRatio: cmp.diffRatio,
      meanAbsDiff: cmp.meanAbsDiff,
      meanLumaDelta: cmp.meanLumaDelta,
      maxChannelDelta: cmp.maxChannelDelta,
      ...(cmp.diffPng ? { diffPng: cmp.diffPng } : {}),
      message:
        cmp.message ??
        `Visual diff ${(cmp.diffRatio * 100).toFixed(2)}% (${cmp.diffPixels}/${cmp.totalPixels} px, mean Δ=${cmp.meanAbsDiff.toFixed(2)}) exceeds ${(input.entry.captureConditions.maxDiffRatio * 100).toFixed(2)}%`,
    };
  }

  return {
    status: 'pass',
    passed: true,
    diffPixels: cmp.diffPixels,
    totalPixels: cmp.totalPixels,
    diffRatio: cmp.diffRatio,
    meanAbsDiff: cmp.meanAbsDiff,
    meanLumaDelta: cmp.meanLumaDelta,
    maxChannelDelta: cmp.maxChannelDelta,
    ...(cmp.diffPng ? { diffPng: cmp.diffPng } : {}),
  };
}

const BASELINE_MANIFEST_FILE = 'manifest.json';

/** Reads `manifest.json` from `baselinesDir`, returning `null` when absent. */
export async function readGalleryBaselineManifest(
  baselinesDir: string,
): Promise<GalleryBaselineManifest | null> {
  const path = join(baselinesDir, BASELINE_MANIFEST_FILE);
  if (!existsSync(path)) return null;
  const raw = await readFile(path, 'utf8');
  return JSON.parse(raw) as GalleryBaselineManifest;
}

export interface WriteGalleryBaselineInput {
  readonly baselinesDir: string;
  readonly entry: GalleryEntry;
  readonly facts: GalleryResolvedFacts;
  readonly pngBytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly mode: GalleryCaptureMode;
  readonly gitSha: string;
  readonly adapter: string;
  readonly isSoftwareAdapter: boolean;
  readonly reason: string;
  readonly allowHardwareForSoftware?: boolean;
  readonly now?: Date;
}

/**
 * Intentionally updates a single baseline PNG + provenance record. Refuses blank frames,
 * missing replacement reasons, or hardware-overwriting-software unless explicitly overridden.
 */
export async function writeGalleryBaseline(
  input: WriteGalleryBaselineInput,
): Promise<{ readonly pngPath: string; readonly record: GalleryBaselineRecord }> {
  const trimmedReason = input.reason.trim();
  if (!trimmedReason) {
    throw new Error('Intentional baseline update requires non-empty --reason "<why>"');
  }
  if (input.mode === 'hardware' && input.isSoftwareAdapter) {
    throw new Error(`Refused to write hardware baseline from software GPU (${input.adapter})`);
  }
  if (input.mode === 'software' && !input.isSoftwareAdapter && !input.allowHardwareForSoftware) {
    throw new Error(
      `Refused to overwrite software baseline using hardware GPU (${input.adapter}); pass --allow-hardware-baseline explicitly`,
    );
  }

  // Validate non-uniform frame before writing baseline.
  const blankCheck = compareGalleryImages({ candidatePng: input.pngBytes });
  if (blankCheck.status === 'uniform-frame') {
    throw new Error(`Refused to write blank/uniform frame as baseline for "${input.entry.id}"`);
  }

  await mkdir(input.baselinesDir, { recursive: true });
  const pngPath = join(input.baselinesDir, `${input.entry.id}.png`);
  await writeFile(pngPath, input.pngBytes);

  const existing = await readGalleryBaselineManifest(input.baselinesDir);
  const record: GalleryBaselineRecord = {
    id: input.entry.id,
    updatedAt: (input.now ?? new Date()).toISOString(),
    gitSha: input.gitSha,
    adapter: input.adapter,
    isSoftwareAdapter: input.isSoftwareAdapter,
    mode: input.mode,
    reason: trimmedReason,
    width: input.width,
    height: input.height,
    ringKey: input.facts.ringKey,
    specFingerprint: input.facts.specFingerprint,
  };
  const nextManifest: GalleryBaselineManifest = {
    v: 1,
    mode: input.mode,
    records: {
      ...(existing?.records ?? {}),
      [input.entry.id]: record,
    },
  };
  await writeFile(
    join(input.baselinesDir, BASELINE_MANIFEST_FILE),
    `${JSON.stringify(nextManifest, null, 2)}\n`,
  );
  return { pngPath, record };
}

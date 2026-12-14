import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { REPO_ROOT } from '../discover.ts';
import { appendLedgerEntry } from '../ledger/store.ts';
import type { BenchQuality } from '../types.ts';
import { collectFeatureAttributionRuns, type LiveCollectionBundle } from './collect-browser.ts';
import { analyzeAaControl } from './metrics.ts';
import {
  buildAttributionRerunCommand,
  resolveFeatureMatrix,
  resolveFeatureProfile,
} from './profiles.ts';
import { formatAttributionMarkdownReport } from './report.ts';
import { analyzeResidencySequence } from './residency.ts';
import {
  analyzePairComparison,
  attributionToPerfLedgerEntry,
  buildAttributionRecommendation,
} from './stats.ts';
import type {
  AttributionFeatureProfile,
  AttributionReport,
  AttributionTrialRecord,
  FeatureAttributionResult,
  ResidencyStepSample,
} from './types.ts';

interface AttributionFixtureEntry {
  readonly feature: string;
  readonly activeSceneId?: string;
  readonly dormantSceneId?: string;
  readonly onFlags?: readonly string[];
  readonly offFlags?: readonly string[];
  readonly activeRuns: readonly AttributionTrialRecord[];
  readonly dormantRuns?: readonly AttributionTrialRecord[];
  readonly aaRuns?: readonly AttributionTrialRecord[];
  readonly residencySteps?: readonly ResidencyStepSample[];
  readonly ringAAddress?: string;
  readonly ringBAddress?: string;
  readonly quality?: BenchQuality;
}

export interface AttributionFixtureFile {
  readonly v: 1;
  readonly gitSha?: string;
  readonly branch?: string;
  readonly matrixName?: string | null;
  readonly features: readonly AttributionFixtureEntry[];
}

export interface AttributionCliOptions {
  readonly feature?: string;
  readonly matrix?: string;
  readonly fixturePath?: string;
  readonly activeSceneId?: string;
  readonly dormantSceneId?: string;
  readonly onFlags: readonly string[];
  readonly offFlags: readonly string[];
  readonly quality: BenchQuality;
  readonly durationS: number;
  readonly pairs: number;
  readonly order: 'abba' | 'baab';
  readonly includeAa: boolean;
  readonly includeDormant: boolean;
  readonly includeResidency: boolean;
  readonly residencyCycles: number;
  readonly ringAAddress: string;
  readonly ringBAddress: string;
  readonly headless: boolean;
  readonly url?: string;
  readonly direct: boolean;
  readonly chromeArgs: readonly string[];
  readonly throttling: string;
  readonly outPath?: string;
  readonly mdPath?: string;
  readonly ledgerPath?: string;
  readonly allowSoftwareLedger: boolean;
  readonly hostClass: string;
  readonly json: boolean;
  readonly list: boolean;
  readonly help: boolean;
}

export function evaluateFeatureAttributionBundle(opts: {
  readonly profile: AttributionFeatureProfile;
  readonly activeRuns: readonly AttributionTrialRecord[];
  readonly dormantRuns?: readonly AttributionTrialRecord[];
  readonly aaRuns?: readonly AttributionTrialRecord[];
  readonly residencySteps?: readonly ResidencyStepSample[];
  readonly ringAAddress?: string;
  readonly ringBAddress?: string;
  readonly quality?: BenchQuality;
  readonly rerunCommand: string;
}): FeatureAttributionResult {
  const aaControl = opts.aaRuns && opts.aaRuns.length > 0 ? analyzeAaControl(opts.aaRuns) : null;
  const activePair = analyzePairComparison({
    profile: opts.profile,
    controlKind: 'active',
    runs: opts.activeRuns,
    aaControl,
  });
  const dormantPair =
    opts.dormantRuns && opts.dormantRuns.length > 0
      ? analyzePairComparison({
          profile: opts.profile,
          controlKind: 'dormant',
          runs: opts.dormantRuns,
          aaControl,
        })
      : null;
  const residency =
    opts.residencySteps && opts.residencySteps.length > 0
      ? analyzeResidencySequence({
          feature: opts.profile.feature,
          quality: opts.quality ?? activePair.quality,
          ringAAddress: opts.ringAAddress ?? '/r/amber-hollow?class=great&t=0.5',
          ringBAddress: opts.ringBAddress ?? '/r/cobalt-tide?class=small&t=0.5',
          steps: opts.residencySteps,
        })
      : null;
  const recommendation = buildAttributionRecommendation({
    profile: opts.profile,
    activePair,
    dormantPair,
    residency,
    rerunCommand: opts.rerunCommand,
  });

  return {
    profile: opts.profile,
    activePair,
    dormantPair,
    aaControl,
    residency,
    recommendation,
  };
}

function buildAttributionReport(opts: {
  readonly features: readonly FeatureAttributionResult[];
  readonly matrixName?: string | null;
  readonly rerunCommand: string;
  readonly gitSha?: string;
  readonly branch?: string;
  readonly generatedAt?: string;
}): AttributionReport {
  const firstValidEnv =
    opts.features.flatMap((f) => f.activePair.runs).find((r) => r.ok)?.environment ??
    opts.features[0]?.activePair.runs[0]?.environment ??
    null;
  const anySoftware = opts.features.some((f) => f.activePair.validity === 'functional-check-only');
  return {
    v: 1,
    generatedAt: opts.generatedAt ?? new Date().toISOString(),
    gitSha: opts.gitSha ?? firstValidEnv?.revision ?? 'unknown',
    branch: opts.branch ?? firstValidEnv?.branch ?? 'unknown',
    matrixName: opts.matrixName ?? null,
    validity: anySoftware ? 'functional-check-only' : 'hardware-comparable',
    environment: firstValidEnv,
    rerunCommand: opts.rerunCommand,
    features: opts.features,
  };
}

export function evaluateAttributionFixture(
  fixture: AttributionFixtureFile,
  opts: {
    readonly rerunCommand?: string;
  } = {},
): AttributionReport {
  if (
    !fixture ||
    typeof fixture !== 'object' ||
    fixture.v !== 1 ||
    !Array.isArray(fixture.features)
  ) {
    throw new Error('Invalid attribution fixture: expected { v: 1, features: [...] }');
  }
  const results = fixture.features.map((entry) => {
    const profile = resolveFeatureProfile(entry.feature, {
      ...(entry.activeSceneId ? { activeSceneId: entry.activeSceneId } : {}),
      ...(entry.dormantSceneId ? { dormantSceneId: entry.dormantSceneId } : {}),
      ...(entry.onFlags ? { onFlags: entry.onFlags } : {}),
      ...(entry.offFlags ? { offFlags: entry.offFlags } : {}),
    });
    const cmd =
      opts.rerunCommand ??
      buildAttributionRerunCommand({
        feature: profile.feature,
        sceneId: profile.activeSceneId,
        dormantSceneId: profile.dormantSceneId,
        quality: entry.quality ?? 'high',
      });
    return evaluateFeatureAttributionBundle({
      profile,
      activeRuns: entry.activeRuns,
      ...(entry.dormantRuns ? { dormantRuns: entry.dormantRuns } : {}),
      ...(entry.aaRuns ? { aaRuns: entry.aaRuns } : {}),
      ...(entry.residencySteps ? { residencySteps: entry.residencySteps } : {}),
      ...(entry.ringAAddress ? { ringAAddress: entry.ringAAddress } : {}),
      ...(entry.ringBAddress ? { ringBAddress: entry.ringBAddress } : {}),
      ...(entry.quality ? { quality: entry.quality } : {}),
      rerunCommand: cmd,
    });
  });

  return buildAttributionReport({
    features: results,
    matrixName: fixture.matrixName ?? null,
    rerunCommand:
      opts.rerunCommand ?? buildAttributionRerunCommand({ matrix: fixture.matrixName ?? null }),
    ...(fixture.gitSha ? { gitSha: fixture.gitSha } : {}),
    ...(fixture.branch ? { branch: fixture.branch } : {}),
  });
}

export async function runFeatureAttribution(
  opts: AttributionCliOptions,
  dependencies: {
    readonly collectLive?: (
      feature: string,
      cliOpts: AttributionCliOptions,
    ) => Promise<LiveCollectionBundle>;
    readonly log?: (line: string) => void;
  } = {},
): Promise<{
  readonly report: AttributionReport;
  readonly markdown: string;
  readonly outPath: string | null;
  readonly mdPath: string | null;
  readonly ledgerAppended: number;
}> {
  const log = dependencies.log ?? (() => {});
  let report: AttributionReport;

  if (opts.fixturePath) {
    const rawText = readFileSync(resolve(opts.fixturePath), 'utf8');
    const parsed = JSON.parse(rawText) as AttributionFixtureFile;
    report = evaluateAttributionFixture(parsed);
  } else {
    const collect =
      dependencies.collectLive ??
      ((feature: string, cli: AttributionCliOptions) =>
        collectFeatureAttributionRuns({
          feature,
          ...(cli.activeSceneId ? { activeSceneId: cli.activeSceneId } : {}),
          ...(cli.dormantSceneId ? { dormantSceneId: cli.dormantSceneId } : {}),
          ...(cli.onFlags.length > 0 ? { onFlags: cli.onFlags } : {}),
          ...(cli.offFlags.length > 0 ? { offFlags: cli.offFlags } : {}),
          quality: cli.quality,
          durationS: cli.durationS,
          pairs: cli.pairs,
          order: cli.order,
          includeAa: cli.includeAa,
          includeDormant: cli.includeDormant,
          includeResidency: cli.includeResidency,
          residencyCycles: cli.residencyCycles,
          ringAAddress: cli.ringAAddress,
          ringBAddress: cli.ringBAddress,
          headless: cli.headless,
          ...(cli.url ? { url: cli.url } : {}),
          direct: cli.direct,
          chromeArgs: cli.chromeArgs,
          throttling: cli.throttling,
          log,
        }));

    const featureNames = opts.matrix
      ? resolveFeatureMatrix(opts.matrix)
      : [opts.feature ?? 'caves-lighting'];
    const matrixLabel = opts.matrix ?? (featureNames.length > 1 ? featureNames.join(',') : null);
    const results: FeatureAttributionResult[] = [];

    for (const feat of featureNames) {
      const bundle = await collect(feat, opts);
      const rerunCommand = buildAttributionRerunCommand({
        feature: feat,
        matrix: matrixLabel,
        sceneId: opts.activeSceneId ?? bundle.profile.activeSceneId,
        dormantSceneId: opts.dormantSceneId ?? bundle.profile.dormantSceneId,
        quality: opts.quality,
        pairs: opts.pairs,
        durationS: opts.durationS,
        headless: opts.headless,
      });
      results.push(
        evaluateFeatureAttributionBundle({
          profile: bundle.profile,
          activeRuns: bundle.activeRuns,
          dormantRuns: bundle.dormantRuns,
          aaRuns: bundle.aaRuns,
          residencySteps: bundle.residencySteps,
          ringAAddress: opts.ringAAddress,
          ringBAddress: opts.ringBAddress,
          quality: opts.quality,
          rerunCommand,
        }),
      );
    }

    report = buildAttributionReport({
      features: results,
      matrixName: matrixLabel,
      rerunCommand: buildAttributionRerunCommand({
        feature: featureNames.length === 1 ? featureNames[0] : undefined,
        matrix: matrixLabel,
        sceneId: opts.activeSceneId,
        dormantSceneId: opts.dormantSceneId,
        quality: opts.quality,
        pairs: opts.pairs,
        durationS: opts.durationS,
        headless: opts.headless,
      }),
    });
  }

  const markdown = formatAttributionMarkdownReport(report);
  const outPath = opts.outPath
    ? resolve(opts.outPath)
    : opts.fixturePath
      ? null
      : join(REPO_ROOT, '.logs', 'bench', 'attribution-latest.json');
  if (outPath) {
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  const mdPath = opts.mdPath ? resolve(opts.mdPath) : null;
  if (mdPath) {
    await mkdir(dirname(mdPath), { recursive: true });
    await writeFile(mdPath, `${markdown}\n`, 'utf8');
  }

  let ledgerAppended = 0;
  if (opts.ledgerPath) {
    const resolvedLedger = resolve(opts.ledgerPath);
    for (const f of report.features) {
      if (
        f.activePair.status === 'failed' ||
        f.activePair.status === 'ineffective-toggle' ||
        f.activePair.status === 'unsupported-tier'
      ) {
        continue;
      }
      const entry = attributionToPerfLedgerEntry({
        pair: f.activePair,
        revision: report.gitSha,
        hostClass: opts.hostClass,
      });
      await appendLedgerEntry(resolvedLedger, entry, {
        allowSoftware: opts.allowSoftwareLedger,
      });
      ledgerAppended++;
    }
  }

  return { report, markdown, outPath, mdPath, ledgerAppended };
}

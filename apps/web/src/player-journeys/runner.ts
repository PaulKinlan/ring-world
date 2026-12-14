// Scenario catalog, matrix runner (single / smoke / full / reversed), and Markdown reporter (`#5992`).
import {
  runAddWorldScenario,
  runFailedImportScenario,
  runFirstLapResumeScenario,
  runTwoTabsScenario,
  type ScenarioRunOptions,
} from './scenarios-core.ts';
import { runDiscoveryScenario } from './scenarios-discovery.ts';
import {
  runArrivalScenario,
  runJournalScenario,
  runLiveOptionsScenario,
  runReconnectScenario,
  runRingSwitchScenario,
} from './scenarios-extended.ts';
import type {
  JourneyMatrixReport,
  JourneyMatrixSubset,
  JourneyResult,
  JourneyScenarioId,
  JourneyScenarioMeta,
} from './types.ts';

export const JOURNEY_SCENARIOS: readonly JourneyScenarioMeta[] = [
  {
    id: 'first-lap-resume',
    title: 'First Lap resume',
    issueRef: '#4929',
    smoke: false,
    reproducedFailure: false,
    flags: ['first-lap'],
    fixtureRings: ['cylinder:1:islandThree'],
    collectorDependency: 'none',
    slowTier: 'fast',
  },
  {
    id: 'two-tabs',
    title: 'Two tabs (#5976)',
    issueRef: '#5976',
    smoke: true,
    reproducedFailure: true,
    flags: ['first-lap'],
    fixtureRings: ['cylinder:1:islandThree'],
    collectorDependency: 'none',
    slowTier: 'fast',
  },
  {
    id: 'add-a-world',
    title: 'Add a world (#5974)',
    issueRef: '#5974',
    smoke: true,
    reproducedFailure: true,
    flags: [],
    fixtureRings: ['amber-hollow', 'tessaly-dawn'],
    collectorDependency: 'none',
    slowTier: 'fast',
  },
  {
    id: 'failed-import',
    title: 'Failed import (#5975)',
    issueRef: '#5975',
    smoke: true,
    reproducedFailure: true,
    flags: [],
    fixtureRings: ['amber-hollow'],
    collectorDependency: 'none',
    slowTier: 'fast',
  },
  {
    id: 'discovery',
    title: 'Discovery',
    issueRef: '#5979',
    smoke: false,
    reproducedFailure: false,
    flags: ['first-light', 'lore-decoder', 'expedition-journal'],
    fixtureRings: ['amber-hollow', 'tessaly-dawn'],
    collectorDependency: 'none',
    slowTier: 'medium',
  },
  {
    id: 'ring-switch',
    title: 'Ring switch',
    issueRef: '#5992',
    smoke: false,
    reproducedFailure: false,
    flags: ['first-lap'],
    fixtureRings: ['amber-hollow', 'amber-hollow-2'],
    collectorDependency: 'none',
    slowTier: 'fast',
  },
  {
    id: 'arrival',
    title: 'Arrival (#5977)',
    issueRef: '#5977',
    smoke: true,
    reproducedFailure: false,
    flags: ['first-lap', 'vista-hunts', 'lore-decoder'],
    fixtureRings: ['tessaly-dawn', 'cylinder:1:islandThree'],
    collectorDependency: 'none',
    slowTier: 'fast',
  },
  {
    id: 'live-options',
    title: 'Live options (#5982)',
    issueRef: '#5982',
    smoke: false,
    reproducedFailure: false,
    flags: ['first-lap', 'options-drawer'],
    fixtureRings: ['cylinder:1:islandThree'],
    collectorDependency: 'none',
    slowTier: 'fast',
  },
  {
    id: 'reconnect',
    title: 'Reconnect',
    issueRef: '#5992',
    smoke: false,
    reproducedFailure: false,
    flags: ['live-presence'],
    fixtureRings: ['amber-hollow'],
    collectorDependency: 'optional-local',
    slowTier: 'fast',
  },
  {
    id: 'journal',
    title: 'Journal (#5978)',
    issueRef: '#5978',
    smoke: true,
    reproducedFailure: false,
    flags: ['expedition-journal'],
    fixtureRings: ['amber-hollow'],
    collectorDependency: 'none',
    slowTier: 'fast',
  },
];

export function runJourneyScenario(
  id: JourneyScenarioId,
  opts: ScenarioRunOptions = {},
): Promise<JourneyResult> {
  switch (id) {
    case 'first-lap-resume':
      return runFirstLapResumeScenario();
    case 'two-tabs':
      return runTwoTabsScenario(opts);
    case 'add-a-world':
      return runAddWorldScenario(opts);
    case 'failed-import':
      return runFailedImportScenario(opts);
    case 'discovery':
      return runDiscoveryScenario();
    case 'ring-switch':
      return runRingSwitchScenario();
    case 'arrival':
      return runArrivalScenario();
    case 'live-options':
      return runLiveOptionsScenario();
    case 'reconnect':
      return runReconnectScenario();
    case 'journal':
      return runJournalScenario();
  }
}

export async function runJourneyMatrix(
  options: {
    readonly runLabel?: string;
    readonly subset?: JourneyMatrixSubset;
    readonly reverse?: boolean;
  } = {},
): Promise<JourneyMatrixReport> {
  const subset = options.subset ?? 'full';
  const selected = JOURNEY_SCENARIOS.filter((meta) => {
    if (subset === 'smoke') return meta.smoke;
    if (subset === 'fault-repro') return meta.reproducedFailure;
    return true;
  });
  const ordered = options.reverse ? [...selected].reverse() : selected;

  const t0 = performance.now();
  const rows: JourneyResult[] = [];
  for (const meta of ordered) {
    rows.push(await runJourneyScenario(meta.id));
  }
  const totalMs = Math.round((performance.now() - t0) * 100) / 100;

  let pass = 0;
  let fail = 0;
  let blocked = 0;
  let unsupported = 0;
  for (const row of rows) {
    if (row.status === 'pass') pass += 1;
    else if (row.status === 'fail') fail += 1;
    else if (row.status === 'blocked') blocked += 1;
    else unsupported += 1;
  }

  return {
    runLabel: options.runLabel ?? `${subset}-${options.reverse ? 'reverse' : 'forward'}`,
    subset,
    order: options.reverse ? 'reverse' : 'forward',
    totalMs,
    counts: { pass, fail, blocked, unsupported },
    rows,
  };
}

export function formatJourneyMatrixMarkdown(report: JourneyMatrixReport): string {
  const lines = [
    `### Player Journeys Report (${report.runLabel}, order=${report.order}, total=${report.totalMs} ms)`,
    '',
    '| Scenario | Issue | Status | Layer | Fresh Reader | Duration (ms) | Notes |',
    '| --- | --- | --- | --- | --- | ---: | --- |',
  ];
  for (const row of report.rows) {
    lines.push(
      `| ${row.id} | ${row.issueRef} | ${row.status} | ${row.layer} | ${row.freshReaderVerified ? 'yes' : 'no'} | ${row.durationMs} | ${row.notes} |`,
    );
  }
  return lines.join('\n');
}

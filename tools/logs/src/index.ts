// @arcward/tool-logs: `pnpm logs`: read local telemetry from the dev collector database.
// Public entry point. Other packages may import only from here.
export {
  ACTIVITY_HABITAT_TYPES,
  type ActivityAgentProviderStat,
  type ActivityAgentStat,
  type ActivityAgentSummary,
  type ActivityAuthorFilter,
  type ActivityAuthorType,
  type ActivityEntry,
  type ActivityFilterOptions,
  type ActivityGeneratorStat,
  type ActivityHabitatStat,
  type ActivityHabitatType,
  type ActivityReport,
  type ActivitySource,
  type ActivitySummary,
  type ActivityWorldRow,
  filterActivityReport,
  formatActivityReport,
  parseActivityReport,
  queryLocalActivity,
} from './activity.ts';
export {
  ACTIVITY_MILESTONE_LABELS,
  type ActivityFormatOptions,
  type ActivityJoinSpec,
  type ActivityMilestoneId,
  type ActivityMilestoneStat,
  buildActivityJoinSpec,
  buildMilestoneBreakdown,
  classifyActivityMilestone,
  collectActivityJoinSpecs,
  formatActivityMarkdown,
  isStrictObservatoryRingKey,
} from './activity-digest.ts';
export { type Command, type LogsArgs, parseArgs, parseSince } from './args.ts';
export { candidateFiles, NoDatabase, openDatabase } from './db.ts';
export {
  appendLines,
  Follower,
  type FollowLine,
  logFile,
  type Table,
  tablesFor,
} from './follow.ts';
export {
  type ErrorRow,
  type EventRow,
  type HistSummary,
  queryErrors,
  queryEvents,
  queryFrames,
  queryReports,
  querySlow,
  type ReportRow,
  type SlowFrame,
  type SlowReport,
  type SpanRow,
} from './queries.ts';
export { RemoteError, remoteUrl, runRemote } from './remote.ts';
export { followLine, runOnce } from './run.ts';
export {
  formatWorldSummary,
  parseWorldSummary,
  queryLocalWorlds,
  type WorldAgentStat,
  type WorldRingEntry,
  type WorldSummary,
} from './worlds.ts';

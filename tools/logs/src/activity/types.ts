// Activity report types, closed vocabularies, limits and ring-key validation (split from `activity.ts`, #7094).
import type { ActivityMilestoneStat } from '../activity-digest.ts';

export type ActivityAuthorFilter = 'all' | 'agent' | 'human';
export type ActivityAuthorType = 'agent' | 'human';
export type ActivitySource = 'shared_edit' | 'world_op';
export type ActivityHabitatType = 'open' | 'oneill-option-a' | 'oneill-option-b';

export const ACTIVITY_HABITAT_TYPES = ['open', 'oneill-option-a', 'oneill-option-b'] as const;
export const MAX_ACTIVITY_LIMIT = 100;
export const DEFAULT_ACTIVITY_LIMIT = 50;
export const MAX_ACTIVE_WORLDS = 25;
export const MAX_TOP_AGENTS = 10;
const VALID_RING_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
export const VALID_GENERATOR_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** Validates a shared-world ring key, rejecting path traversal (`..`) and colons (`:`). */
export function isValidActivityRingKey(raw: string): boolean {
  const k = raw.trim();
  return VALID_RING_KEY_RE.test(k) && !k.includes('..');
}

export const KNOWN_GENERATOR_SLUGS: readonly { readonly id: string; readonly prefix: string }[] = [
  { id: 'oneill-banded-v1', prefix: 'oneill-banded' },
  { id: 'oneill-habitat-v1', prefix: 'oneill-habitat' },
  { id: 'volcanic-caldera-v1', prefix: 'volcanic-caldera' },
  { id: 'terraced-garden-v1', prefix: 'terraced-garden' },
  { id: 'glacial-lagoons-v1', prefix: 'glacial-lagoons' },
  { id: 'badlands-hoodoos-v1', prefix: 'badlands-hoodoos' },
  { id: 'glacial-icecap-v1', prefix: 'glacial-icecap' },
  { id: 'basalt-columns-v1', prefix: 'basalt-columns' },
  { id: 'braided-delta-v1', prefix: 'braided-delta' },
  { id: 'cloud-forest-v1', prefix: 'cloud-forest' },
  { id: 'alpine-fjord-v1', prefix: 'alpine-fjord' },
  { id: 'desert-dunes-v1', prefix: 'desert-dunes' },
  { id: 'karst-towers-v1', prefix: 'karst-towers' },
  { id: 'fist-of-god-v1', prefix: 'fist-of-god' },
  { id: 'canyon-rift-v1', prefix: 'canyon-rift' },
  { id: 'coral-atoll-v1', prefix: 'coral-atoll' },
  { id: 'mesa-buttes-v1', prefix: 'mesa-buttes' },
  { id: 'archipelago-v1', prefix: 'archipelago' },
  { id: 'salt-flats-v1', prefix: 'salt-flats' },
  { id: 'sea-stacks-v1', prefix: 'sea-stacks' },
  { id: 'limestone-cenotes-v1', prefix: 'limestone-cenotes' },
  { id: 'mangrove-deltas-v1', prefix: 'mangrove-deltas' },
  { id: 'obsidian-steppes-v1', prefix: 'obsidian-steppes' },
  { id: 'ring-v1', prefix: 'ring' },
];

export interface ActivityWorldRow {
  readonly ringKey: string;
  readonly generator?: string;
  readonly habitatType?: ActivityHabitatType;
  readonly habitatLabel?: string;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
  readonly visitUrl: string | null;
}

export interface ActivityGeneratorStat {
  readonly generator: string;
  readonly worldsCount: number;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
}

export interface ActivityHabitatStat {
  readonly habitatType: ActivityHabitatType;
  readonly habitatLabel: string;
  readonly worldsCount: number;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
}

export interface ActivityAgentProviderStat {
  readonly provider: string;
  readonly distinctAgents: number;
  readonly totalOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
}

export interface ActivityAgentStat {
  readonly authorId: string;
  readonly provider: string;
  readonly totalOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly worldsCount: number;
  readonly lastActivityMs: number;
}

export interface ActivityAgentSummary {
  readonly totalAgentOps: number;
  readonly distinctAgents: number;
  readonly agentSharePct: number;
  readonly agentActiveWorlds: number;
  readonly providers: readonly ActivityAgentProviderStat[];
  readonly topAgents: readonly ActivityAgentStat[];
}

export interface ActivityEntry {
  readonly source: ActivitySource;
  readonly seq: number;
  readonly ringKey: string;
  readonly region: { readonly rs: number; readonly ru: number };
  readonly kind: string;
  readonly action: string;
  readonly entityId: string;
  readonly authorId: string;
  readonly authorType: ActivityAuthorType;
  readonly createdAt: number;
  readonly simTimeS: number;
  readonly summary: string;
  readonly visitUrl: string | null;
}

export interface ActivitySummary {
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharedEditsCount: number;
  readonly worldOpsCount: number;
  readonly distinctHumans: number;
  readonly distinctAgents: number;
  readonly activeWorldsCount: number;
}

export interface ActivityReport {
  readonly db: 'prod' | 'preview';
  readonly scope: 'ring' | 'global';
  readonly ringKey: string | null;
  readonly authorFilter: ActivityAuthorFilter;
  readonly limit: number;
  readonly summary: ActivitySummary;
  readonly generatorBreakdown?: readonly ActivityGeneratorStat[];
  readonly habitatBreakdown?: readonly ActivityHabitatStat[];
  readonly agentSummary?: ActivityAgentSummary;
  readonly milestoneBreakdown?: readonly ActivityMilestoneStat[];
  readonly activeWorlds: readonly ActivityWorldRow[];
  readonly entries: readonly ActivityEntry[];
}

export interface ActivityFilterOptions {
  readonly generator?: string;
  readonly habitat?: ActivityHabitatType;
  readonly since?: number;
}

export interface LocalActivityOptions extends ActivityFilterOptions {
  readonly ring?: string;
  readonly author?: ActivityAuthorFilter;
  readonly limit?: number;
}

export interface RawOpRow {
  readonly seq: number;
  readonly ring_key: string;
  readonly rs: number;
  readonly ru: number;
  readonly kind: string;
  readonly action: string;
  readonly entity_id: string;
  readonly author_id: string;
  readonly author_kind: string;
  readonly sim_time_s: number;
  readonly created_at: number;
  readonly payload_json: string;
}

export interface RawWorldAggRow {
  readonly ring_key: string;
  readonly total_ops: number;
  readonly human_ops: number;
  readonly agent_ops: number;
  readonly last_activity_ms: number;
}

export interface RawAuthorRow {
  readonly author_id: string;
  readonly author_kind: string;
}

export interface RawAgentAggRow {
  readonly author_id: string;
  readonly ring_key: string;
  readonly total_ops: number;
  readonly last_activity_ms: number;
}

export interface PayloadHints {
  readonly generator?: string;
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
}

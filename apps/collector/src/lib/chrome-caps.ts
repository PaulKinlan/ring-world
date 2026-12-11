import type { Env } from '../env.ts';
import {
  type AnalyticsCapabilityCountRow,
  hasAnalyticsEngineConfig,
  queryAnalyticsCapabilityCounts,
} from './analytics-sql.ts';

export const CHROME_CAP_EVENT_NAMES = [
  'storage.persist',
  'client.cpu_performance',
  'web.pressure.start',
  'web.pressure.change',
  'web.gpu.compat',
  'render.fatal',
] as const;

export const CHROME_CAP_COUNT_NAMES = [
  'storage.persist.attempt',
  'storage.persist.granted',
  'storage.persist.denied',
  'storage.persist.already_granted',
  'storage.persist.unsupported',
  'storage.persist.error',
  'web.pressure.state',
  'web.pressure.transitions',
  'web.gpu.compat_only',
] as const;

export const CPU_PERF_TIER_LABELS = ['unknown', 'low', 'medium', 'high', 'ultra'] as const;
export const PRESSURE_STATES = ['nominal', 'fair', 'serious', 'critical'] as const;
export const RESCUABLE_FATAL_CATEGORIES = new Set(['no-adapter', 'device-create']);
export const MAX_CAPABILITY_EVENT_ROWS = 5_000;
export const DEFAULT_RECENT_CAPABILITY_ITEMS = 20;
export const MAX_RECENT_CAPABILITY_ITEMS = 100;

export type PressureStateName = (typeof PRESSURE_STATES)[number];

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PRESSURE_STATE_LEVEL = new Map<string, number>(
  PRESSURE_STATES.map((state, idx) => [state, idx]),
);

export interface CapabilityEventRowInput {
  received_at: number;
  session: string;
  build: string | null;
  name: string;
  data_json: string | null;
}

export interface CapabilityEventCountInput {
  name: string;
  n: number;
}

export interface CapabilityCountBucketInput {
  name: string;
  bucket_value: number | null;
  samples: number;
  total: number;
}

export interface StoragePersistOutcomeRow {
  outcome: string;
  count: number;
  sharePct: number | null;
}

export interface StoragePersistTriggerRow {
  trigger: string;
  attempts: number;
  granted: number;
  denied: number;
  alreadyGranted: number;
  unsupported: number;
  error: number;
  grantRatePct: number | null;
}

export interface StoragePersistSummary {
  attempts: number;
  granted: number;
  denied: number;
  alreadyGranted: number;
  unsupported: number;
  error: number;
  eventsTotal: number;
  grantRatePct: number | null;
  effectivePersistedPct: number | null;
  byOutcome: StoragePersistOutcomeRow[];
  byTrigger: StoragePersistTriggerRow[];
  byReason: { reason: string; count: number }[];
}

export interface CpuPerformanceSummary {
  samples: number;
  supportedCount: number;
  unsupportedCount: number;
  supportRatePct: number | null;
  byTier: { tier: number; label: string; count: number; sharePct: number | null }[];
  hardwareConcurrency: {
    samples: number;
    min: number | null;
    max: number | null;
    avg: number | null;
    distribution: { cores: number; count: number }[];
  };
}

export interface ComputePressureSummary {
  sessions: number;
  startEvents: number;
  changeEvents: number;
  transitionsMetric: number;
  stateSamples: number;
  avgLevel: number | null;
  maxLevel: number | null;
  byState: {
    state: PressureStateName;
    level: number;
    gaugeSamples: number;
    eventReadings: number;
    sharePct: number | null;
  }[];
  transitions: { from: string; to: string; count: number }[];
  bySource: { source: string; count: number }[];
}

export interface WebGpuCompatSummary {
  probes: number;
  compatOnlyCount: number;
  coreSupportedCount: number;
  noneFoundCount: number;
  renderFatalTotal: number;
  renderFatalEligible: number;
  rescuableSharePct: number | null;
  byCategory: { category: string; renderFatal: number; probes: number; compatOnly: number }[];
  byVendor: { vendor: string; probes: number; compatOnly: number; coreSupported: number }[];
  adapters: {
    vendor: string;
    architecture: string;
    device: string;
    description: string;
    probes: number;
    compatOnly: number;
    coreSupported: number;
  }[];
}

export interface CapabilityRecentEvent {
  received_at: number;
  session: string;
  build: string | null;
  name: string;
  data: Record<string, unknown> | null;
}

export interface ChromeCapabilitiesSummary {
  storagePersist: StoragePersistSummary;
  cpuPerformance: CpuPerformanceSummary;
  computePressure: ComputePressureSummary;
  webgpuCompat: WebGpuCompatSummary;
}

export interface ChromeCapabilitiesReport extends ChromeCapabilitiesSummary {
  db: 'prod' | 'preview';
  since: number;
  countsSource: 'd1' | 'analytics-engine' | 'analytics-engine+d1';
  analyticsFallback?: boolean;
  sampledEventRows: number;
  totalEventRows: number;
  truncated: boolean;
  recentEvents?: CapabilityRecentEvent[];
}

export interface SummarizeCapabilitiesInput {
  eventRows: readonly CapabilityEventRowInput[];
  eventTotals?: readonly CapabilityEventCountInput[];
  countBuckets?: readonly CapabilityCountBucketInput[];
  includeRecent?: boolean;
  recentLimit?: number;
}

function roundPct(part: number, total: number): number | null {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return null;
  return Math.round((part / total) * 1000) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function finiteNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const parsed = Number(v);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function sanitizeLabel(raw: unknown, fallback = 'unknown', maxLen = 128): string {
  if (typeof raw !== 'string') return fallback;
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) cleaned += raw[i];
  }
  const trimmed = cleaned.trim().slice(0, maxLen);
  if (!trimmed || FORBIDDEN_KEYS.has(trimmed)) return fallback;
  return trimmed;
}

function sanitizeDataRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const nested = sanitizeDataRecord(v);
      if (nested) out[k] = nested;
    } else {
      out[k] = v;
    }
  }
  return out;
}

function parseDataJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    return sanitizeDataRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

function incrementMap(map: Map<string, number>, key: string, by = 1): void {
  if (!Number.isFinite(by) || by <= 0) return;
  map.set(key, (map.get(key) ?? 0) + by);
}

function pressureStateFromValue(raw: unknown): PressureStateName | null {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (PRESSURE_STATE_LEVEL.has(lower)) return lower as PressureStateName;
  }
  const num = finiteNumber(raw);
  if (num !== null) {
    const idx = Math.round(num);
    if (idx >= 0 && idx < PRESSURE_STATES.length) {
      return PRESSURE_STATES[idx] ?? null;
    }
  }
  return null;
}

/**
 * Pure aggregation over Chrome Capability telemetry events and count buckets.
 * Combines D1 events (`storage.persist`, `client.cpu_performance`, `web.pressure.*`,
 * `web.gpu.compat`, `render.fatal`) with disjoint D1 / Analytics Engine count buckets
 * using `max(metric, event)` per signal so dev/preview and prod never double-count.
 */
export function summarizeChromeCapabilities(input: SummarizeCapabilitiesInput): {
  summary: ChromeCapabilitiesSummary;
  sampledEventRows: number;
  totalEventRows: number;
  truncated: boolean;
  recentEvents?: CapabilityRecentEvent[];
} {
  const countTotals = new Map<string, number>();
  const pressureGaugeByState = new Map<PressureStateName, number>();
  let pressureGaugeSamples = 0;
  let pressureGaugeLevelSum = 0;
  let pressureGaugeMaxLevel: number | null = null;

  for (const bucket of input.countBuckets ?? []) {
    const samples = finiteNumber(bucket.samples) ?? 0;
    const total = finiteNumber(bucket.total) ?? 0;
    if (samples <= 0 && total <= 0) continue;
    incrementMap(countTotals, bucket.name, total);
    if (bucket.name === 'web.pressure.state') {
      const state = pressureStateFromValue(bucket.bucket_value);
      if (state && samples > 0) {
        incrementMap(pressureGaugeByState, state, samples);
        const level = PRESSURE_STATE_LEVEL.get(state) ?? 0;
        pressureGaugeSamples += samples;
        pressureGaugeLevelSum += level * samples;
        pressureGaugeMaxLevel =
          pressureGaugeMaxLevel === null ? level : Math.max(pressureGaugeMaxLevel, level);
      }
    }
  }

  const eventCountTotals = new Map<string, number>();
  for (const row of input.eventTotals ?? []) {
    const n = finiteNumber(row.n) ?? 0;
    if (n > 0) incrementMap(eventCountTotals, row.name, n);
  }

  let persistEventTotal = 0;
  const persistEventOutcomes = new Map<string, number>();
  const persistReasons = new Map<string, number>();
  const persistTriggers = new Map<
    string,
    {
      attempts: number;
      granted: number;
      denied: number;
      alreadyGranted: number;
      unsupported: number;
      error: number;
    }
  >();

  let cpuSamples = 0;
  let cpuSupported = 0;
  let cpuUnsupported = 0;
  const cpuTiers = new Map<number, { label: string; count: number }>();
  const cpuCoresDist = new Map<number, number>();
  let cpuCoreSamples = 0;
  let cpuCoreSum = 0;
  let cpuCoreMin: number | null = null;
  let cpuCoreMax: number | null = null;

  const pressureSessions = new Set<string>();
  let pressureStartEvents = 0;
  let pressureChangeEvents = 0;
  const pressureEventByState = new Map<PressureStateName, number>();
  const pressureTransitions = new Map<string, { from: string; to: string; count: number }>();
  const pressureSources = new Map<string, number>();
  let pressureEventLevelSum = 0;
  let pressureEventLevelCount = 0;
  let pressureEventMaxLevel: number | null = null;

  let compatProbes = 0;
  let compatOnlyEvents = 0;
  let compatCoreSupported = 0;
  let compatNoneFound = 0;
  let renderFatalTotal = 0;
  let renderFatalEligible = 0;
  const compatCategories = new Map<
    string,
    { renderFatal: number; probes: number; compatOnly: number }
  >();
  const compatVendors = new Map<
    string,
    { probes: number; compatOnly: number; coreSupported: number }
  >();
  const compatAdapters = new Map<
    string,
    {
      vendor: string;
      architecture: string;
      device: string;
      description: string;
      probes: number;
      compatOnly: number;
      coreSupported: number;
    }
  >();

  const recentEvents: CapabilityRecentEvent[] = [];
  const wantRecent = Boolean(input.includeRecent);
  const recentLimit = Math.min(
    MAX_RECENT_CAPABILITY_ITEMS,
    Math.max(1, Math.trunc(input.recentLimit ?? DEFAULT_RECENT_CAPABILITY_ITEMS)),
  );

  for (const row of input.eventRows) {
    const data = parseDataJson(row.data_json);
    if (wantRecent && recentEvents.length < recentLimit) {
      recentEvents.push({
        received_at: row.received_at,
        session: row.session,
        build: row.build,
        name: row.name,
        data,
      });
    }

    switch (row.name) {
      case 'storage.persist': {
        persistEventTotal += 1;
        const outcome = sanitizeLabel(data?.outcome, 'unknown');
        incrementMap(persistEventOutcomes, outcome);
        const reason = sanitizeLabel(data?.reason, 'unknown');
        incrementMap(persistReasons, reason);
        const trigger = sanitizeLabel(data?.trigger, 'unknown');
        let trig = persistTriggers.get(trigger);
        if (!trig) {
          trig = {
            attempts: 0,
            granted: 0,
            denied: 0,
            alreadyGranted: 0,
            unsupported: 0,
            error: 0,
          };
          persistTriggers.set(trigger, trig);
        }
        if (outcome === 'granted') {
          trig.attempts += 1;
          trig.granted += 1;
        } else if (outcome === 'denied') {
          trig.attempts += 1;
          trig.denied += 1;
        } else if (outcome === 'already-granted') {
          trig.alreadyGranted += 1;
        } else if (outcome === 'unsupported') {
          trig.unsupported += 1;
        } else if (outcome === 'error') {
          trig.attempts += 1;
          trig.error += 1;
        }
        break;
      }

      case 'client.cpu_performance': {
        cpuSamples += 1;
        const supported = data?.supported === true;
        if (supported) cpuSupported += 1;
        else cpuUnsupported += 1;

        const rawTier = finiteNumber(data?.tier);
        const tier =
          rawTier !== null && Number.isInteger(rawTier) && rawTier >= 0 && rawTier <= 16
            ? rawTier
            : 0;
        const defaultLabel = CPU_PERF_TIER_LABELS[tier] ?? `tier-${tier}`;
        const label = sanitizeLabel(data?.label, defaultLabel, 32);
        const existing = cpuTiers.get(tier);
        if (existing) {
          existing.count += 1;
        } else {
          cpuTiers.set(tier, { label, count: 1 });
        }

        const cores = finiteNumber(data?.hardwareConcurrency);
        if (cores !== null && cores > 0 && cores <= 4096) {
          const intCores = Math.round(cores);
          cpuCoreSamples += 1;
          cpuCoreSum += intCores;
          cpuCoreMin = cpuCoreMin === null ? intCores : Math.min(cpuCoreMin, intCores);
          cpuCoreMax = cpuCoreMax === null ? intCores : Math.max(cpuCoreMax, intCores);
          cpuCoresDist.set(intCores, (cpuCoresDist.get(intCores) ?? 0) + 1);
        }
        break;
      }

      case 'web.pressure.start':
      case 'web.pressure.change': {
        if (row.session) pressureSessions.add(row.session);
        const source = sanitizeLabel(data?.source, 'unknown', 32);
        incrementMap(pressureSources, source);

        let targetState: PressureStateName | null = null;
        if (row.name === 'web.pressure.start') {
          pressureStartEvents += 1;
          targetState = pressureStateFromValue(data?.state) ?? pressureStateFromValue(data?.level);
        } else {
          pressureChangeEvents += 1;
          targetState = pressureStateFromValue(data?.to) ?? pressureStateFromValue(data?.level);
          const from = sanitizeLabel(data?.from, 'unknown', 32);
          const to = sanitizeLabel(data?.to, targetState ?? 'unknown', 32);
          const tKey = `${from}\u0000${to}`;
          const existing = pressureTransitions.get(tKey);
          if (existing) existing.count += 1;
          else pressureTransitions.set(tKey, { from, to, count: 1 });
        }

        if (targetState) incrementMap(pressureEventByState, targetState);

        const level =
          finiteNumber(data?.level) ??
          (targetState ? (PRESSURE_STATE_LEVEL.get(targetState) ?? null) : null);
        if (level !== null && level >= 0 && level <= 3) {
          pressureEventLevelSum += level;
          pressureEventLevelCount += 1;
          pressureEventMaxLevel =
            pressureEventMaxLevel === null ? level : Math.max(pressureEventMaxLevel, level);
        }
        break;
      }

      case 'web.gpu.compat': {
        compatProbes += 1;
        const compatOnly = data?.compatOnly === true;
        const core = data?.core === true;
        const found = data?.found === true;
        if (compatOnly) compatOnlyEvents += 1;
        if (core) compatCoreSupported += 1;
        if (!found) compatNoneFound += 1;

        const category = sanitizeLabel(data?.category, 'unknown', 64);
        const catEntry = compatCategories.get(category) ?? {
          renderFatal: 0,
          probes: 0,
          compatOnly: 0,
        };
        catEntry.probes += 1;
        if (compatOnly) catEntry.compatOnly += 1;
        compatCategories.set(category, catEntry);

        const vendor = sanitizeLabel(data?.vendor, 'unknown', 64);
        const vendorEntry = compatVendors.get(vendor) ?? {
          probes: 0,
          compatOnly: 0,
          coreSupported: 0,
        };
        vendorEntry.probes += 1;
        if (compatOnly) vendorEntry.compatOnly += 1;
        if (core) vendorEntry.coreSupported += 1;
        compatVendors.set(vendor, vendorEntry);

        const hasAdapterMeta =
          Boolean(data?.vendor) ||
          Boolean(data?.architecture) ||
          Boolean(data?.device) ||
          Boolean(data?.description);
        if (hasAdapterMeta) {
          const architecture = sanitizeLabel(data?.architecture, '', 64);
          const device = sanitizeLabel(data?.device, '', 64);
          const description = sanitizeLabel(data?.description, '', 128);
          const aKey = `${vendor}\u0000${architecture}\u0000${device}\u0000${description}`;
          const existing = compatAdapters.get(aKey) ?? {
            vendor,
            architecture,
            device,
            description,
            probes: 0,
            compatOnly: 0,
            coreSupported: 0,
          };
          existing.probes += 1;
          if (compatOnly) existing.compatOnly += 1;
          if (core) existing.coreSupported += 1;
          compatAdapters.set(aKey, existing);
        }
        break;
      }

      case 'render.fatal': {
        renderFatalTotal += 1;
        const category = sanitizeLabel(data?.category, 'unknown', 64);
        if (RESCUABLE_FATAL_CATEGORIES.has(category)) {
          renderFatalEligible += 1;
        }
        const catEntry = compatCategories.get(category) ?? {
          renderFatal: 0,
          probes: 0,
          compatOnly: 0,
        };
        catEntry.renderFatal += 1;
        compatCategories.set(category, catEntry);
        break;
      }

      default:
        break;
    }
  }

  // Merge storage.persist counts with D1 event counts cleanly.
  const granted = Math.max(
    countTotals.get('storage.persist.granted') ?? 0,
    persistEventOutcomes.get('granted') ?? 0,
  );
  const denied = Math.max(
    countTotals.get('storage.persist.denied') ?? 0,
    persistEventOutcomes.get('denied') ?? 0,
  );
  const alreadyGranted = Math.max(
    countTotals.get('storage.persist.already_granted') ?? 0,
    persistEventOutcomes.get('already-granted') ?? 0,
  );
  const unsupported = Math.max(
    countTotals.get('storage.persist.unsupported') ?? 0,
    persistEventOutcomes.get('unsupported') ?? 0,
  );
  const error = Math.max(
    countTotals.get('storage.persist.error') ?? 0,
    persistEventOutcomes.get('error') ?? 0,
  );
  const attempts = Math.max(
    countTotals.get('storage.persist.attempt') ?? 0,
    granted + denied + error,
  );

  const mergedOutcomeTotals = new Map<string, number>(persistEventOutcomes);
  if (granted > 0) mergedOutcomeTotals.set('granted', granted);
  if (denied > 0) mergedOutcomeTotals.set('denied', denied);
  if (alreadyGranted > 0) mergedOutcomeTotals.set('already-granted', alreadyGranted);
  if (unsupported > 0) mergedOutcomeTotals.set('unsupported', unsupported);
  if (error > 0) mergedOutcomeTotals.set('error', error);

  let totalOutcomes = 0;
  for (const n of mergedOutcomeTotals.values()) totalOutcomes += n;

  const persistTotalFromSql = Math.max(
    eventCountTotals.get('storage.persist') ?? 0,
    persistEventTotal,
  );

  const byOutcome: StoragePersistOutcomeRow[] = [...mergedOutcomeTotals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([outcome, count]) => ({
      outcome,
      count,
      sharePct: roundPct(count, totalOutcomes),
    }));

  const byTrigger: StoragePersistTriggerRow[] = [...persistTriggers.entries()]
    .sort(
      (a, b) =>
        b[1].attempts - a[1].attempts ||
        b[1].alreadyGranted - a[1].alreadyGranted ||
        a[0].localeCompare(b[0]),
    )
    .map(([trigger, v]) => ({
      trigger,
      attempts: v.attempts,
      granted: v.granted,
      denied: v.denied,
      alreadyGranted: v.alreadyGranted,
      unsupported: v.unsupported,
      error: v.error,
      grantRatePct: roundPct(v.granted, v.granted + v.denied),
    }));

  const byReason = [...persistReasons.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([reason, count]) => ({ reason, count }));

  // CPU performance summary
  const cpuTotalSamples = Math.max(eventCountTotals.get('client.cpu_performance') ?? 0, cpuSamples);
  const tierIndices = new Set<number>([0, 1, 2, 3, 4, ...cpuTiers.keys()]);
  const byTier = [...tierIndices]
    .sort((a, b) => a - b)
    .map((tier) => {
      const entry = cpuTiers.get(tier);
      const count = entry?.count ?? 0;
      const label = entry?.label ?? CPU_PERF_TIER_LABELS[tier] ?? `tier-${tier}`;
      return {
        tier,
        label,
        count,
        sharePct: roundPct(count, cpuSamples),
      };
    });

  // Compute pressure summary
  const totalEventStart = Math.max(
    eventCountTotals.get('web.pressure.start') ?? 0,
    pressureStartEvents,
  );
  const totalEventChange = Math.max(
    eventCountTotals.get('web.pressure.change') ?? 0,
    pressureChangeEvents,
  );
  const transitionsMetric = Math.max(
    countTotals.get('web.pressure.transitions') ?? 0,
    totalEventChange,
  );
  let totalEventStateReadings = 0;
  for (const n of pressureEventByState.values()) totalEventStateReadings += n;

  const pressureByState = PRESSURE_STATES.map((state, level) => {
    const gaugeSamples = pressureGaugeByState.get(state) ?? 0;
    const eventReadings = pressureEventByState.get(state) ?? 0;
    const sharePct =
      pressureGaugeSamples > 0
        ? roundPct(gaugeSamples, pressureGaugeSamples)
        : roundPct(eventReadings, totalEventStateReadings);
    return {
      state,
      level,
      gaugeSamples,
      eventReadings,
      sharePct,
    };
  });

  const avgPressureLevel =
    pressureGaugeSamples > 0
      ? round2(pressureGaugeLevelSum / pressureGaugeSamples)
      : pressureEventLevelCount > 0
        ? round2(pressureEventLevelSum / pressureEventLevelCount)
        : null;
  const maxPressureLevel =
    pressureGaugeMaxLevel !== null && pressureEventMaxLevel !== null
      ? Math.max(pressureGaugeMaxLevel, pressureEventMaxLevel)
      : (pressureGaugeMaxLevel ?? pressureEventMaxLevel);

  // WebGPU compatibility summary
  const totalCompatProbes = Math.max(eventCountTotals.get('web.gpu.compat') ?? 0, compatProbes);
  const compatOnlyCount = Math.max(countTotals.get('web.gpu.compat_only') ?? 0, compatOnlyEvents);
  const totalRenderFatal = Math.max(eventCountTotals.get('render.fatal') ?? 0, renderFatalTotal);

  let totalEventRows = 0;
  for (const n of eventCountTotals.values()) totalEventRows += n;
  if (totalEventRows < input.eventRows.length) totalEventRows = input.eventRows.length;

  const summary: ChromeCapabilitiesSummary = {
    storagePersist: {
      attempts,
      granted,
      denied,
      alreadyGranted,
      unsupported,
      error,
      eventsTotal: persistTotalFromSql,
      grantRatePct: roundPct(granted, granted + denied),
      effectivePersistedPct: roundPct(granted + alreadyGranted, totalOutcomes),
      byOutcome,
      byTrigger,
      byReason,
    },
    cpuPerformance: {
      samples: cpuTotalSamples,
      supportedCount: cpuSupported,
      unsupportedCount: cpuUnsupported,
      supportRatePct: roundPct(cpuSupported, cpuSamples),
      byTier,
      hardwareConcurrency: {
        samples: cpuCoreSamples,
        min: cpuCoreMin,
        max: cpuCoreMax,
        avg: cpuCoreSamples > 0 ? round2(cpuCoreSum / cpuCoreSamples) : null,
        distribution: [...cpuCoresDist.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([cores, count]) => ({ cores, count })),
      },
    },
    computePressure: {
      sessions: pressureSessions.size,
      startEvents: totalEventStart,
      changeEvents: totalEventChange,
      transitionsMetric,
      stateSamples: pressureGaugeSamples,
      avgLevel: avgPressureLevel,
      maxLevel: maxPressureLevel,
      byState: pressureByState,
      transitions: [...pressureTransitions.values()].sort(
        (a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
      ),
      bySource: [...pressureSources.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([source, count]) => ({ source, count })),
    },
    webgpuCompat: {
      probes: totalCompatProbes,
      compatOnlyCount,
      coreSupportedCount: compatCoreSupported,
      noneFoundCount: compatNoneFound,
      renderFatalTotal: totalRenderFatal,
      renderFatalEligible,
      rescuableSharePct: roundPct(compatOnlyCount, renderFatalEligible),
      byCategory: [...compatCategories.entries()]
        .sort(
          (a, b) =>
            b[1].renderFatal + b[1].probes - (a[1].renderFatal + a[1].probes) ||
            a[0].localeCompare(b[0]),
        )
        .map(([category, v]) => ({ category, ...v })),
      byVendor: [...compatVendors.entries()]
        .sort((a, b) => b[1].probes - a[1].probes || a[0].localeCompare(b[0]))
        .map(([vendor, v]) => ({ vendor, ...v })),
      adapters: [...compatAdapters.values()]
        .sort((a, b) => b.probes - a.probes || a.vendor.localeCompare(b.vendor))
        .slice(0, 20),
    },
  };

  const sampledEventRows = input.eventRows.length;
  const truncated =
    sampledEventRows >= MAX_CAPABILITY_EVENT_ROWS || totalEventRows > sampledEventRows;

  return {
    summary,
    sampledEventRows,
    totalEventRows,
    truncated,
    ...(wantRecent ? { recentEvents } : {}),
  };
}

export interface QueryCapabilitiesOptions {
  dbName: 'prod' | 'preview';
  env: Env;
  since: number;
  build?: string;
  session?: string;
  includeRecent?: boolean;
  limit?: number;
  fetchFn?: typeof fetch;
}

function buildCapabilityFilter(
  since: number,
  build: string | undefined,
  session: string | undefined,
  names: readonly string[],
): { whereSql: string; binds: (string | number)[] } {
  const clauses: string[] = ['received_at >= ?'];
  const binds: (string | number)[] = [since];
  if (build) {
    clauses.push('build = ?');
    binds.push(build);
  }
  if (session) {
    clauses.push('session = ?');
    binds.push(session);
  }
  const placeholders = names.map(() => '?').join(', ');
  clauses.push(`name IN (${placeholders})`);
  for (const name of names) binds.push(name);
  return { whereSql: clauses.join(' AND '), binds };
}

function mapAeCapabilityRows(
  rows: readonly AnalyticsCapabilityCountRow[],
): CapabilityCountBucketInput[] {
  return rows.map((r) => ({
    name: r.name,
    bucket_value: r.bucketValue,
    samples: r.samples,
    total: r.total,
  }));
}

/**
 * Query D1 events + D1/Analytics Engine count metrics and compute Chrome Capabilities telemetry.
 */
export async function queryChromeCapabilities(
  db: D1Database,
  opts: QueryCapabilitiesOptions,
): Promise<ChromeCapabilitiesReport> {
  const eventFilter = buildCapabilityFilter(
    opts.since,
    opts.build,
    opts.session,
    CHROME_CAP_EVENT_NAMES,
  );
  const countFilter = buildCapabilityFilter(
    opts.since,
    opts.build,
    opts.session,
    CHROME_CAP_COUNT_NAMES,
  );

  const eventRowsPromise = db
    .prepare(
      `SELECT received_at, session, build, name, data_json
       FROM events
       WHERE ${eventFilter.whereSql}
       ORDER BY received_at DESC
       LIMIT ?`,
    )
    .bind(...eventFilter.binds, MAX_CAPABILITY_EVENT_ROWS)
    .all<CapabilityEventRowInput>();

  const eventTotalsPromise = db
    .prepare(
      `SELECT name, COUNT(*) AS n
       FROM events
       WHERE ${eventFilter.whereSql}
       GROUP BY name`,
    )
    .bind(...eventFilter.binds)
    .all<CapabilityEventCountInput>();

  const d1CountsPromise = db
    .prepare(
      `SELECT name, CAST(ROUND(value) AS INTEGER) AS bucket_value, COUNT(*) AS samples, SUM(value) AS total
       FROM counts
       WHERE ${countFilter.whereSql}
       GROUP BY name, bucket_value`,
    )
    .bind(...countFilter.binds)
    .all<CapabilityCountBucketInput>();

  // AE blobs store build/thread/name/ring (no session), so skip AE when filtered to a single session.
  const useAe = opts.dbName === 'prod' && !opts.session && hasAnalyticsEngineConfig(opts.env);
  let countsSource: ChromeCapabilitiesReport['countsSource'] = 'd1';
  let analyticsFallback = false;

  const aePromise: Promise<CapabilityCountBucketInput[]> = useAe
    ? queryAnalyticsCapabilityCounts(
        {
          accountId: opts.env.CF_ACCOUNT_ID as string,
          apiToken: opts.env.AE_API_TOKEN as string,
          dataset: opts.env.AE_DATASET,
        },
        {
          since: opts.since,
          build: opts.build,
          names: CHROME_CAP_COUNT_NAMES,
          limit: 200,
        },
        opts.fetchFn,
      ).then(mapAeCapabilityRows)
    : Promise.resolve([]);

  const [eventRowsRes, eventTotalsRes, d1CountsRes, aeCountsRes] = await Promise.all([
    eventRowsPromise,
    eventTotalsPromise,
    d1CountsPromise,
    aePromise.catch((err) => {
      console.error('analytics_engine_capabilities_fallback', {
        message: err instanceof Error ? err.message : String(err),
      });
      analyticsFallback = true;
      return [] as CapabilityCountBucketInput[];
    }),
  ]);

  const d1Buckets = (d1CountsRes.results ?? []).filter(
    (b) => (finiteNumber(b.samples) ?? 0) > 0 || (finiteNumber(b.total) ?? 0) > 0,
  );
  if (useAe && !analyticsFallback) {
    countsSource = d1Buckets.length > 0 ? 'analytics-engine+d1' : 'analytics-engine';
  }

  const aggregated = summarizeChromeCapabilities({
    eventRows: eventRowsRes.results ?? [],
    eventTotals: eventTotalsRes.results ?? [],
    countBuckets: [...d1Buckets, ...aeCountsRes],
    includeRecent: opts.includeRecent,
    recentLimit: opts.limit,
  });

  return {
    db: opts.dbName,
    since: opts.since,
    countsSource,
    ...(analyticsFallback ? { analyticsFallback: true } : {}),
    sampledEventRows: aggregated.sampledEventRows,
    totalEventRows: aggregated.totalEventRows,
    truncated: aggregated.truncated,
    ...aggregated.summary,
    ...(aggregated.recentEvents !== undefined ? { recentEvents: aggregated.recentEvents } : {}),
  };
}

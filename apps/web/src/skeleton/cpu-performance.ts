// Progressive CPU Performance API telemetry helper (`navigator.cpuPerformance`, #4797).
// Reads Chrome's low-entropy integer CPU capability tier (0 = unknown, 1..4 = low..ultra)
// and logs it once via `@arcward/obs` without altering `#4603` bare `/` quality defaults.
import { obs } from '@arcward/obs';

export type CpuPerformanceTier = 0 | 1 | 2 | 3 | 4;
export type CpuPerformanceLabel = 'unknown' | 'low' | 'medium' | 'high' | 'ultra';

export interface CpuPerformanceNavigatorLike {
  readonly cpuPerformance?: unknown;
  readonly hardwareConcurrency?: unknown;
}

export interface CpuPerformanceTelemetry {
  readonly tier: CpuPerformanceTier;
  readonly label: CpuPerformanceLabel;
  readonly supported: boolean;
  readonly hardwareConcurrency: number | null;
}

export interface ReportCpuPerformanceOptions {
  readonly navigator?: CpuPerformanceNavigatorLike | null;
  readonly obsEvent?: (name: string, data: Record<string, unknown>) => void;
  readonly force?: boolean;
}

const TIER_LABELS: readonly CpuPerformanceLabel[] = Object.freeze([
  'unknown',
  'low',
  'medium',
  'high',
  'ultra',
]);

let reportedOnce = false;

function readHardwareConcurrency(
  nav: CpuPerformanceNavigatorLike | null | undefined,
): number | null {
  try {
    const raw = nav?.hardwareConcurrency;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 1) {
      return Math.min(256, Math.floor(raw));
    }
  } catch {
    // Ignore restricted navigator getters.
  }
  return null;
}

/**
 * Reads `navigator.cpuPerformance` (`0..4`) safely with zero throws.
 * Returns `tier: 0, label: 'unknown', supported: false` when unsupported or out of range.
 */
export function readCpuPerformance(
  nav: CpuPerformanceNavigatorLike | null | undefined = typeof globalThis.navigator !== 'undefined'
    ? (globalThis.navigator as CpuPerformanceNavigatorLike)
    : null,
): CpuPerformanceTelemetry {
  const hardwareConcurrency = readHardwareConcurrency(nav);
  let raw: unknown;
  try {
    raw = nav?.cpuPerformance;
  } catch {
    raw = undefined;
  }
  if (
    typeof raw === 'number' &&
    Number.isFinite(raw) &&
    Number.isInteger(raw) &&
    raw >= 0 &&
    raw <= 4
  ) {
    const tier = raw as CpuPerformanceTier;
    return {
      tier,
      label: TIER_LABELS[tier] ?? 'unknown',
      supported: true,
      hardwareConcurrency,
    };
  }
  return {
    tier: 0,
    label: 'unknown',
    supported: false,
    hardwareConcurrency,
  };
}

/**
 * Logs low-entropy CPU capability tier telemetry via `obs.event('client.cpu_performance', ...)`
 * once per page session (pass `force: true` to emit unconditionally). Never throws.
 */
export function reportCpuPerformance(
  opts: ReportCpuPerformanceOptions = {},
): CpuPerformanceTelemetry {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const telemetry = readCpuPerformance(safeOpts.navigator);
  if (reportedOnce && safeOpts.force !== true) {
    return telemetry;
  }
  if (safeOpts.force !== true) {
    reportedOnce = true;
  }
  const emit =
    typeof safeOpts.obsEvent === 'function'
      ? safeOpts.obsEvent
      : (name: string, data: Record<string, unknown>) => obs.event(name, data);
  try {
    emit('client.cpu_performance', {
      tier: telemetry.tier,
      label: telemetry.label,
      supported: telemetry.supported,
      hardwareConcurrency: telemetry.hardwareConcurrency,
    });
  } catch {
    // Telemetry reporting must never throw on boot.
  }
  return telemetry;
}

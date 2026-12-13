// Pure-TS benchmark suite for `@arcward/ui` (`docs/tasks/bench-platform-packages-suite.md`).
// Covers zero-DOM HUD metric store & grouping, 16-waypoint cylindrical float64 projection,
// adaptive scrim luminance contrast, compass/mode formatters, weather & error queue sanitization,
// key-label/i18n formatting, warm-loop heap delta, and cold ESM parse cost against `FRAME_BUDGET_MS.ui`.
import {
  FRAME_BUDGET_MS,
  FRAME_INTERVAL_METRIC,
  frameMetric,
  gpuPassMetric,
  memMetric,
  type ObsRecord,
  type RingPos,
  renderPhaseMetric,
  tickMetric,
  tilesMetric,
  UI_UPDATE_METRIC,
} from '@arcward/core';
import { afterAll, describe, test } from 'vitest';
import { formatBytes, formatDayClock, formatDuration, formatLength, formatMs } from './format.ts';
import { interpolateMessage, tForLocale } from './i18n/index.ts';
import { formatShortcut } from './key-labels.ts';
import {
  buildCompassTicks,
  compassTapeOffsetPx,
  formatCompassReadout,
} from './panels/compass/format.ts';
import { normalizeErrorRecord } from './panels/errors/panel.ts';
import { formatModeReadout, stepFlySpeedLog10 } from './panels/mode/format.ts';
import { FrameRing } from './panels/perf-hud/frames.ts';
import { buildPerfSnapshot, groupMetrics, MetricStore } from './panels/perf-hud/metrics.ts';
import {
  type ProjectedMarker,
  projectRingPosInto,
  type ViewPose,
} from './panels/waypoints/project.ts';
import {
  deriveStormSeverity,
  formatForecastBanner,
  formatPressureReadout,
  formatWindReadout,
  normalizeWeatherHudDetail,
} from './panels/weather-hud/types.ts';
import { formatScrimAlpha, parseDatasetLuminance, scrimAlphaForLuminance } from './scrim.ts';

interface WarmMetrics {
  readonly label: string;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly opsPerSec: number;
  readonly heapDeltaBytesPerOp: number;
}

type BuiltinFs = {
  readdirSync(
    path: string,
    opts: { withFileTypes: true },
  ): Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
  readFileSync(path: string, enc: 'utf8'): string;
};
type BuiltinPath = { join(...parts: string[]): string; dirname(p: string): string };
type BuiltinUrl = { fileURLToPath(url: string): string };
type BuiltinModule = {
  stripTypeScriptTypes?(code: string, opts?: { mode?: 'strip' | 'transform' }): string;
};
type BuiltinVm = {
  SourceTextModule?: new (code: string, opts?: { identifier?: string }) => unknown;
};
type NodeProcessLike = {
  memoryUsage?: () => { heapUsed: number };
  getBuiltinModule?: (id: string) => unknown;
};

const NODE_PROC = (globalThis as { process?: NodeProcessLike }).process;
const RUN_OPTS = { time: 160, warmupTime: 40 };
let checksumSink = 0;

function percentileSorted(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))] ?? 0;
}

function measureWarmLoop(
  label: string,
  batchSize: number,
  rounds: number,
  fn: (iter: number) => number,
): WarmMetrics {
  for (let i = 0; i < batchSize * 3; i++) checksumSink = (checksumSink + fn(i)) | 0;
  const samplesMs: number[] = [];
  const heapBefore = NODE_PROC?.memoryUsage?.().heapUsed ?? 0;
  let totalCalls = 0;
  for (let r = 0; r < rounds; r++) {
    const t0 = performance.now();
    for (let k = 0; k < batchSize; k++) {
      checksumSink = (checksumSink + fn(totalCalls++)) | 0;
    }
    samplesMs.push((performance.now() - t0) / batchSize);
  }
  const heapAfter = NODE_PROC?.memoryUsage?.().heapUsed ?? 0;
  const sorted = samplesMs.slice().sort((a, b) => a - b);
  const meanMs = samplesMs.reduce((a, b) => a + b, 0) / samplesMs.length;
  return {
    label,
    p50Ms: percentileSorted(sorted, 0.5),
    p95Ms: percentileSorted(sorted, 0.95),
    opsPerSec: meanMs > 0 ? 1000 / meanMs : 0,
    heapDeltaBytesPerOp: totalCalls > 0 ? (heapAfter - heapBefore) / totalCalls : 0,
  };
}

function measureColdEsmParse(): { files: number; jsBytes: number; parseMs: number | null } {
  const fs = NODE_PROC?.getBuiltinModule?.('node:fs') as BuiltinFs | undefined;
  const path = NODE_PROC?.getBuiltinModule?.('node:path') as BuiltinPath | undefined;
  const url = NODE_PROC?.getBuiltinModule?.('node:url') as BuiltinUrl | undefined;
  const mod = NODE_PROC?.getBuiltinModule?.('node:module') as BuiltinModule | undefined;
  const vm = NODE_PROC?.getBuiltinModule?.('node:vm') as BuiltinVm | undefined;
  if (!fs || !path || !url) return { files: 0, jsBytes: 0, parseMs: null };
  const srcDir = path.dirname(url.fileURLToPath(import.meta.url));
  const sources: Array<{ id: string; code: string }> = [];
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name !== 'fixtures' && ent.name !== 'test-workers') walk(full);
      } else if (
        ent.isFile() &&
        ent.name.endsWith('.ts') &&
        !ent.name.endsWith('.test.ts') &&
        !ent.name.endsWith('.bench.ts')
      ) {
        const ts = fs.readFileSync(full, 'utf8');
        const js = mod?.stripTypeScriptTypes ? mod.stripTypeScriptTypes(ts, { mode: 'strip' }) : ts;
        sources.push({ id: `cold-parse://${full}`, code: js });
      }
    }
  };
  walk(srcDir);
  const jsBytes = sources.reduce((sum, s) => sum + s.code.length, 0);
  const STM = vm?.SourceTextModule;
  if (typeof STM !== 'function') return { files: sources.length, jsBytes, parseMs: null };
  const t0 = performance.now();
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i] as { id: string; code: string };
    const m = new STM(s.code, { identifier: `${s.id}?cold=${i}` });
    if (m) checksumSink = (checksumSink + s.code.length) | 0;
  }
  return { files: sources.length, jsBytes, parseMs: performance.now() - t0 };
}

const histRec = (th: ObsRecord['th'], n: string, p95: number, t = 10_000): ObsRecord => ({
  k: 'hist',
  n,
  th,
  t,
  count: 60,
  p50: p95 * 0.65,
  p95,
  p99: p95 * 1.15,
  max: p95 * 1.35,
});

const OBS_BATCH: readonly ObsRecord[] = [
  histRec('main', frameMetric('main'), 0.9),
  histRec('render', frameMetric('render'), 1.7),
  histRec('render', FRAME_INTERVAL_METRIC, 16.6),
  histRec('sim', tickMetric('sim'), 0.8),
  histRec('main', UI_UPDATE_METRIC, 0.12),
  histRec('render', gpuPassMetric('sky'), 0.95),
  histRec('render', gpuPassMetric('terrain'), 2.1),
  histRec('render', gpuPassMetric('water'), 0.45),
  histRec('render', gpuPassMetric('reflections'), 0.35),
  histRec('render', renderPhaseMetric('cull'), 0.32),
  { k: 'count', n: tilesMetric('queue'), th: 'render', t: 10_000, v: 8 },
  { k: 'count', n: memMetric('ua.bytes'), th: 'main', t: 10_000, v: 2.1e8 },
];

const METRIC_STORE = new MetricStore();
METRIC_STORE.add(OBS_BATCH);
const FRAME_RING = new FrameRing(120);
for (let i = 0; i < 120; i++) FRAME_RING.push(16.6 + (i % 5) * 0.1);
const PERF_STATE = {
  address: {
    ring: 'spinward-bench',
    sector: 'moss',
    x: 120_000,
    y: 0,
    t: 0.5,
    look: [0, 0] as [number, number],
    overrides: {},
    flags: [],
  },
};
const PERF_API = { origin: 'https://arcward.app' };

const RING_RADIUS_M = 1.53e11;
const VIEW_POSE: ViewPose = {
  pos: { ts0: 2500, s: 185.25, u: -120.5, h: 42 },
  yaw: 0.42,
  pitch: 0.08,
  fovRad: 1.15,
};
const WAYPOINTS: readonly RingPos[] = Array.from({ length: 16 }, (_, i) => ({
  ts0: 2500 + (i - 8) * 12,
  s: 60 + i * 19.5,
  u: ((i % 5) - 2) * 850,
  h: 15 + (i % 6) * 40,
}));
const MARKER_OUT: ProjectedMarker = {
  x: 0,
  y: 0,
  distanceM: 0,
  offScreen: false,
  behind: false,
  arrowDeg: 0,
};

const WEATHER_RAW = {
  active: true,
  visible: true,
  airDensity: 1.2,
  precipKind: 'rain',
  precipRate: 0.45,
  windSpeedMps: 16.5,
  windDirDeg: 225,
  cloudCover: 0.72,
  visibilityM: 4200,
  stormCellDistM: 6400,
  tempC: 11.4,
  pressureHpa: 1001.5,
  pressureTrend: 'falling',
};

const RAW_ERRORS = Array.from({ length: 20 }, (_, i) => ({
  k: 'error',
  th: i % 3 === 0 ? 'render' : 'sim',
  msg: `Shader/frame check warning #${i}\n\tat step ${i * 7}`,
}));

const AZERTY_MAP = { get: (code: string) => (code === 'KeyW' ? 'z' : undefined) };
let headingDeg = 45;

describe('@arcward/ui pure-JS/TS suite', () => {
  test('HUD MetricStore ingestion, grouping, and snapshot export', async ({ bench }) => {
    await bench.compare(
      bench('MetricStore.add (12 records) + groupMetrics', () => {
        METRIC_STORE.add(OBS_BATCH);
        const grouped = groupMetrics(METRIC_STORE, 10_500);
        checksumSink = (checksumSink + grouped.passes.length + grouped.threads.length) | 0;
      }),
      bench('buildPerfSnapshot JSON model export', () => {
        FRAME_RING.push(16.65);
        const snap = buildPerfSnapshot(METRIC_STORE, PERF_STATE, PERF_API, FRAME_RING, 10_500);
        checksumSink =
          (checksumSink + snap.mainThread.count + Object.keys(snap.histograms).length) | 0;
      }),
      RUN_OPTS,
    );
  });

  test('16-waypoint ring projection, scrim contrast, and compass/mode readouts', async ({
    bench,
  }) => {
    await bench.compare(
      bench('projectRingPosInto (16 waypoints, zero-alloc)', () => {
        for (let i = 0; i < WAYPOINTS.length; i++) {
          projectRingPosInto(
            VIEW_POSE,
            WAYPOINTS[i] as RingPos,
            RING_RADIUS_M,
            undefined,
            1440,
            900,
            MARKER_OUT,
          );
          checksumSink = (checksumSink + (MARKER_OUT.x | 0) + (MARKER_OUT.offScreen ? 1 : 0)) | 0;
        }
      }),
      bench('scrim contrast + compass tape + mode readout per-frame', () => {
        headingDeg = (headingDeg + 0.5) % 360;
        const lum = parseDatasetLuminance('0.42');
        const alpha = scrimAlphaForLuminance(lum);
        const alphaStr = formatScrimAlpha(lum);
        const offsetPx = compassTapeOffsetPx(headingDeg);
        const readout = formatCompassReadout(headingDeg);
        const speedLog = stepFlySpeedLog10(2, 1);
        const modeChip = formatModeReadout({
          mode: 'fly',
          sector: 'Spinward Ridge',
          altitudeM: 412,
          speedMps: 128,
          flySpeedLog10: speedLog,
        });
        checksumSink =
          (checksumSink +
            ((alpha * 100) | 0) +
            alphaStr.length +
            (offsetPx | 0) +
            readout.length +
            modeChip.length) |
          0;
      }),
      bench('buildCompassTicks(15) 720-deg ruler rebuild', () => {
        const ticks = buildCompassTicks(15);
        checksumSink = (checksumSink + ticks.length) | 0;
      }),
      RUN_OPTS,
    );
  });

  test('weather/error sanitization, unit formatters, i18n, and full pure-TS frame update', async ({
    bench,
  }) => {
    await bench.compare(
      bench('weather HUD normalize + severity + readouts + 20 errors', () => {
        const w = normalizeWeatherHudDetail(WEATHER_RAW);
        if (w) {
          const sev = deriveStormSeverity(w);
          const p = formatPressureReadout(w);
          const wd = formatWindReadout(w);
          const f = formatForecastBanner(w);
          checksumSink = (checksumSink + sev.length + p.length + wd.length + f.length) | 0;
        }
        let validErrors = 0;
        for (let i = 0; i < RAW_ERRORS.length; i++) {
          if (normalizeErrorRecord(RAW_ERRORS[i])) validErrors++;
        }
        checksumSink = (checksumSink + validErrors) | 0;
      }),
      bench('unit formatters + shortcut + i18n interpolation', () => {
        const a = formatLength(12_345);
        const b = formatDuration(185);
        const c = formatMs(0.314);
        const d = formatBytes(4_800_000);
        const e = formatDayClock(0.375);
        const k = formatShortcut('Mod+Shift+KeyW', { platform: 'mac', layoutMap: AZERTY_MAP });
        const msg = tForLocale('en', 'hud.cleanViewHint');
        const interp = interpolateMessage('{name} · {count}', { name: 'Spinward', count: 16 });
        checksumSink =
          (checksumSink +
            a.length +
            b.length +
            c.length +
            d.length +
            e.length +
            k.length +
            msg.length +
            interp.length) |
          0;
      }),
      bench('full pure-TS UI frame bundle (vs FRAME_BUDGET_MS.ui = 1.0 ms)', () => {
        METRIC_STORE.add(OBS_BATCH);
        const grouped = groupMetrics(METRIC_STORE, 10_500);
        for (let i = 0; i < WAYPOINTS.length; i++) {
          projectRingPosInto(
            VIEW_POSE,
            WAYPOINTS[i] as RingPos,
            RING_RADIUS_M,
            undefined,
            1440,
            900,
            MARKER_OUT,
          );
        }
        const scrim = formatScrimAlpha(0.42);
        const cmp = formatCompassReadout(headingDeg);
        const modeStr = formatModeReadout({ mode: 'fly', altitudeM: 412, speedMps: 128 });
        checksumSink =
          (checksumSink +
            grouped.passes.length +
            scrim.length +
            cmp.length +
            modeStr.length +
            (FRAME_BUDGET_MS.ui | 0)) |
          0;
      }),
      RUN_OPTS,
    );
  });

  afterAll(() => {
    const summary: WarmMetrics[] = [
      measureWarmLoop('hud-metrics-add-group', 500, 25, () => {
        METRIC_STORE.add(OBS_BATCH);
        return groupMetrics(METRIC_STORE, 10_500).passes.length;
      }),
      measureWarmLoop('hud-perf-snapshot-export', 200, 25, () => {
        FRAME_RING.push(16.6);
        return buildPerfSnapshot(METRIC_STORE, PERF_STATE, PERF_API, FRAME_RING, 10_500).mainThread
          .count;
      }),
      measureWarmLoop('waypoints-16-project-zero-alloc', 500, 25, () => {
        let sum = 0;
        for (let i = 0; i < WAYPOINTS.length; i++) {
          projectRingPosInto(
            VIEW_POSE,
            WAYPOINTS[i] as RingPos,
            RING_RADIUS_M,
            undefined,
            1440,
            900,
            MARKER_OUT,
          );
          sum += MARKER_OUT.x | 0;
        }
        return sum;
      }),
      measureWarmLoop('scrim-compass-mode-frame', 1000, 25, (iter) => {
        const a = scrimAlphaForLuminance((iter & 15) / 15);
        const px = compassTapeOffsetPx(iter % 360);
        const mode = formatModeReadout({ mode: 'fly', altitudeM: 412, speedMps: 128 });
        return ((a * 100) | 0) + (px | 0) + mode.length;
      }),
      measureWarmLoop('weather-and-errors-queue', 500, 25, () => {
        const w = normalizeWeatherHudDetail(WEATHER_RAW);
        let ok = w ? deriveStormSeverity(w).length : 0;
        for (let i = 0; i < RAW_ERRORS.length; i++) {
          if (normalizeErrorRecord(RAW_ERRORS[i])) ok++;
        }
        return ok;
      }),
      measureWarmLoop('formatters-shortcut-i18n', 1000, 25, (iter) => {
        return (
          formatLength(1000 + iter).length +
          formatMs(0.31).length +
          formatShortcut('Mod+KeyW', { platform: 'mac', layoutMap: AZERTY_MAP }).length +
          tForLocale('en', 'hud.cleanViewHint').length
        );
      }),
      measureWarmLoop('full-pure-ts-ui-frame-bundle', 500, 25, () => {
        METRIC_STORE.add(OBS_BATCH);
        const grouped = groupMetrics(METRIC_STORE, 10_500);
        for (let i = 0; i < WAYPOINTS.length; i++) {
          projectRingPosInto(
            VIEW_POSE,
            WAYPOINTS[i] as RingPos,
            RING_RADIUS_M,
            undefined,
            1440,
            900,
            MARKER_OUT,
          );
        }
        return grouped.passes.length + formatCompassReadout(headingDeg).length;
      }),
    ];
    const cold = measureColdEsmParse();
    console.log(
      `[bench:platform:ui] ${JSON.stringify({ checksumSink, coldParse: cold, summary })}`,
    );
  });
});

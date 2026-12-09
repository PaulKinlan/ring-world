// The maths and the event of the phone report (task bench-phone-report, issue #380).
// Pure functions only: the page (entry.ts) and the run (run.ts) call these, and the tests
// feed them recorded windows.
import type { PathKeyframe, Quality } from '@arcward/core';
import { scrubContextAddress } from '@arcward/obs';
import type { BenchSceneConfig } from '../types.ts';

/** The obs event the report is sent as; `pnpm logs phone-report` reads it back. */
export const PHONE_EVENT = 'bench.phone';
/** A frame interval over this counts as a slow frame in the report (ms). */
export const SLOW_FRAME_MS = 20;
/** Bumped when the event's fields change, so the CLI can tell old reports apart. */
export const PHONE_REPORT_VERSION = 1;

/** The first ring is small (decision 2026-12-08-first-ring-is-small). */
export const PHONE_DEFAULT_ADDRESS = '/r/amber-hollow?class=small&t=0.5';

/**
 * 30 s on the first ring: walk, look up at the arch, fly up and come back down.
 * Look is [yaw, pitch] in radians, as the M1 bench scenes use it.
 */
export const PHONE_PATH: readonly PathKeyframe[] = [
  { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 1.7 }, look: [0, 0.05] },
  { atS: 6, pos: { ts0: 0, s: 40, u: 4, h: 1.7 }, look: [0.25, 0.08] },
  { atS: 10, pos: { ts0: 0, s: 70, u: 0, h: 1.7 }, look: [0, 0.5] },
  { atS: 14, pos: { ts0: 0, s: 90, u: 0, h: 1.7 }, look: [0.05, 0.95] },
  { atS: 19, pos: { ts0: 0, s: 140, u: 20, h: 300 }, look: [0.3, 0.2] },
  { atS: 23, pos: { ts0: 0, s: 200, u: 40, h: 600 }, look: [-0.4, -0.25] },
  { atS: 27, pos: { ts0: 0, s: 240, u: 20, h: 60 }, look: [0, -0.1] },
  { atS: 30, pos: { ts0: 0, s: 260, u: 0, h: 1.7 }, look: [0, 0.05] },
];

/** The phone scene for `runBench`, at the page's current address and quality. */
export function phoneScene(address: string, quality: Quality, durationS = 30): BenchSceneConfig {
  const safeDurationS = Number.isFinite(durationS) && durationS > 0 ? durationS : 30;
  const last = PHONE_PATH[PHONE_PATH.length - 1]?.atS ?? 30;
  const k = safeDurationS / last;
  return {
    id: 'phone-walk',
    description: 'First ring: walk, look up at the arch, fly up and back down.',
    address,
    quality,
    durationS: safeDurationS,
    keyframes: PHONE_PATH.map((p) => ({
      atS: Math.round(p.atS * k * 1000) / 1000,
      pos: { ...p.pos },
      look: [p.look[0], p.look[1]],
    })),
  };
}

/** One 5 s window of the `render.interval` histogram, as the obs hist record carries it. */
export interface IntervalWindow {
  /** When the window was flushed (epoch ms); it covers the time since the previous flush. */
  t?: number;
  /** When the window began (epoch ms): the previous flush on the same thread. */
  t0?: number;
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface IntervalSummary {
  /** Frames measured. */
  frames: number;
  /** Median interval (count-weighted median of the windows' medians), ms. */
  p50: number;
  /** Worst window's p95, ms: a slow stretch is never averaged away. */
  p95: number;
  /** Longest interval, ms. */
  worst: number;
  /** Share of frames over SLOW_FRAME_MS, 0..1, estimated from each window's quantiles. */
  over20: number;
  /** Frames per second at the median interval. */
  fps: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Share of one window's frames over `ms`. The obs histogram sends quantiles, not buckets,
 * so this interpolates the distribution linearly between the known points (p50, p95, p99,
 * max) and assumes the fastest frame is 90% of the median (frame intervals cluster at the
 * display's refresh). Exact at those points; an estimate between them.
 */
export function shareOver(w: IntervalWindow, ms: number): number {
  if (
    !w ||
    typeof w !== 'object' ||
    !Number.isFinite(ms) ||
    !Number.isFinite(w.count) ||
    w.count <= 0 ||
    !Number.isFinite(w.p50) ||
    !Number.isFinite(w.p95) ||
    !Number.isFinite(w.p99) ||
    !Number.isFinite(w.max) ||
    ms >= w.max
  ) {
    return 0;
  }
  const pts: Array<[number, number]> = [
    [0.9 * w.p50, 0],
    [w.p50, 0.5],
    [w.p95, 0.95],
    [w.p99, 0.99],
    [w.max, 1],
  ];
  if (ms < (pts[0] as [number, number])[0]) return 1;
  for (let i = 1; i < pts.length; i++) {
    const [v1, q1] = pts[i] as [number, number];
    const [v0, q0] = pts[i - 1] as [number, number];
    if (ms < v1) {
      const q = v1 > v0 ? q0 + ((ms - v0) / (v1 - v0)) * (q1 - q0) : q1;
      return 1 - q;
    }
  }
  return 0;
}

/**
 * The windows that lie wholly inside the run (from `startEpoch`), and the time they cover.
 * The window open when Start was tapped holds frames from before the run (loading, the
 * tap itself), so it is left out; the run is long enough to lose those few seconds.
 */
export function windowsInRun(
  windows: readonly IntervalWindow[],
  startEpoch: number,
): { windows: IntervalWindow[]; measuredS: number } {
  const kept: IntervalWindow[] = [];
  if (!Array.isArray(windows) || !Number.isFinite(startEpoch)) {
    return { windows: kept, measuredS: 0 };
  }
  let ms = 0;
  for (const w of windows) {
    if (
      !w ||
      typeof w !== 'object' ||
      w.t === undefined ||
      w.t0 === undefined ||
      !Number.isFinite(w.t) ||
      !Number.isFinite(w.t0) ||
      w.t0 < startEpoch ||
      w.t < w.t0
    ) {
      continue;
    }
    kept.push(w);
    ms += w.t - w.t0;
  }
  return { windows: kept, measuredS: ms / 1000 };
}

/** Merges the run's windows into the numbers the report shows. */
export function summariseIntervals(windows: readonly IntervalWindow[]): IntervalSummary {
  const ws = Array.isArray(windows)
    ? windows.filter(
        (w) =>
          w !== null &&
          typeof w === 'object' &&
          Number.isFinite(w.count) &&
          w.count > 0 &&
          Number.isFinite(w.p50) &&
          Number.isFinite(w.p95) &&
          Number.isFinite(w.p99) &&
          Number.isFinite(w.max),
      )
    : [];
  let frames = 0;
  let p95 = 0;
  let worst = 0;
  let slow = 0;
  for (const w of ws) {
    frames += w.count;
    if (w.p95 > p95) p95 = w.p95;
    if (w.max > worst) worst = w.max;
    slow += shareOver(w, SLOW_FRAME_MS) * w.count;
  }
  let p50 = 0;
  const sorted = [...ws].sort((a, b) => a.p50 - b.p50);
  let seen = 0;
  for (const w of sorted) {
    seen += w.count;
    if (seen > frames / 2) {
      p50 = w.p50;
      break;
    }
  }
  return {
    frames,
    p50: r1(p50),
    p95: r1(p95),
    worst: r1(worst),
    over20: frames > 0 ? r3(slow / frames) : 0,
    fps: p50 > 0 ? r1(1000 / p50) : 0,
  };
}

export type Grant = 'granted' | 'denied' | 'unsupported';

export interface PhoneCanvas {
  /** Drawing buffer size, device pixels. */
  width: number;
  height: number;
  /** CSS size of the canvas. */
  cssWidth: number;
  cssHeight: number;
  /** The scale the renderer used (devicePixelRatio after the quality cap). */
  dpr: number;
  /** The device's own devicePixelRatio. */
  rawDpr: number;
}

export interface PhoneAdapter {
  vendor: string;
  architecture: string;
  description: string;
  device?: string;
}

/** The `bench.phone` event's data: everything on the report screen. */
export interface PhoneReport {
  v: number;
  run: string;
  scene: string;
  address: string;
  quality: Quality;
  durationS: number;
  frames: number;
  p50: number;
  p95: number;
  worst: number;
  /** Share of frames over 20 ms, 0..1 (estimated, see `shareOver`). */
  over20: number;
  fps: number;
  /**
   * Frames per second over the whole run: frames / measuredS. Intervals over 1 s are not
   * recorded (FRAME_INTERVAL_MAX_MS in @arcward/render), so a very slow device shows a good
   * median from its few quick frames; this number does not hide that.
   */
  avgFps: number;
  /** Seconds the frames were counted over. */
  measuredS: number;
  firstFrameMs: number | null;
  canvas: PhoneCanvas;
  adapter: PhoneAdapter;
  features: string[];
  /** GPU pass timings are available (timestamp-query); often not on phones. */
  timestamps: boolean;
  fullscreen: Grant;
  wakeLock: Grant;
  orientationLock: Grant;
  errors: string[];
}

export interface PhoneReportInput {
  run: string;
  scene: BenchSceneConfig;
  windows: readonly IntervalWindow[];
  /** Seconds from the start of measuring to the last window. */
  measuredS: number;
  firstFrameMs: number | null;
  canvas: PhoneCanvas;
  adapter: PhoneAdapter;
  features: readonly string[];
  grants: { fullscreen: Grant; wakeLock: Grant; orientationLock: Grant };
  errors: readonly string[];
}

/** Builds the event data. Nothing that identifies the device beyond what the adapter says. */
export function buildPhoneReport(i: PhoneReportInput): PhoneReport {
  const s = summariseIntervals(i.windows);
  const measuredS = Number.isFinite(i.measuredS) && i.measuredS > 0 ? i.measuredS : 0;
  const firstFrameMs =
    i.firstFrameMs !== null && Number.isFinite(i.firstFrameMs) && i.firstFrameMs >= 0
      ? r1(i.firstFrameMs)
      : null;
  const safeFeatures = Array.isArray(i.features) ? [...i.features].sort() : [];
  const safeErrors = Array.isArray(i.errors)
    ? i.errors.slice(0, 5).map((e) => String(e).slice(0, 200))
    : [];
  const safeAdapter =
    i.adapter && typeof i.adapter === 'object'
      ? i.adapter
      : { vendor: '', architecture: '', description: '' };
  return {
    v: PHONE_REPORT_VERSION,
    run: i.run,
    scene: i.scene.id,
    // Event data is stored as sent: scrub the link as the hub scrubs `ctx.address`.
    address: scrubContextAddress(i.scene.address),
    quality: i.scene.quality,
    durationS: Number.isFinite(i.scene.durationS) && i.scene.durationS > 0 ? i.scene.durationS : 0,
    frames: s.frames,
    p50: s.p50,
    p95: s.p95,
    worst: s.worst,
    over20: s.over20,
    fps: s.fps,
    avgFps: measuredS > 0 ? r1(s.frames / measuredS) : 0,
    measuredS: r1(measuredS),
    firstFrameMs,
    canvas: {
      ...i.canvas,
      dpr: Number.isFinite(i.canvas.dpr) ? r3(i.canvas.dpr) : 1,
      rawDpr: Number.isFinite(i.canvas.rawDpr) ? r3(i.canvas.rawDpr) : 1,
    },
    adapter: {
      vendor: safeAdapter.vendor ?? '',
      architecture: safeAdapter.architecture ?? '',
      description: safeAdapter.description ?? '',
      ...(safeAdapter.device ? { device: safeAdapter.device } : {}),
    },
    features: safeFeatures,
    timestamps: safeFeatures.includes('timestamp-query'),
    fullscreen: i.grants.fullscreen,
    wakeLock: i.grants.wakeLock,
    orientationLock: i.grants.orientationLock,
    // The collector keeps 4 KB of event data: keep the errors short.
    errors: safeErrors,
  };
}

/** The frame rate to judge by: the lower of the median's and the whole run's. */
export function honestFps(r: Pick<PhoneReport, 'fps' | 'avgFps'>): number {
  if (!r || typeof r !== 'object') return 0;
  const fps = Number.isFinite(r.fps) && r.fps > 0 ? r.fps : 0;
  const avg = Number.isFinite(r.avgFps) && r.avgFps > 0 ? r.avgFps : 0;
  return Math.min(fps, avg);
}

const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

/** A short run id people can read out: six characters, no 0/o/1/l/i. */
export function newRunId(random: (n: number) => Uint8Array = randomBytes): string {
  const bytes = random(6);
  let id = '';
  for (const b of bytes) id += ALPHABET[b % ALPHABET.length];
  return id;
}

function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

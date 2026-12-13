// Render-worker side of `?flags=year-scrub` (#4950), and the page's sender.
// Found by `workers/render-bridges` from its file name; the page hands the worker a private
// port in a `{ __arcwardYearScrubPort: true, port }` message.
//
// The page sends the season state of 24 days round the year (computed from worldgen), then
// "show the view N degrees of year past today" or "leave". This side owns a `SeasonPreview`
// (`@arcward/render`) over the ecology and weather passes. It never touches a clock.
import {
  createSeasonLook,
  type RenderPass,
  type RingSpec,
  type SeasonLook,
  sanitizeSeasonLook,
  type WorkerScope,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  bracketSeasonDayInto,
  type EcologySeasonTarget,
  ecologySeasonChannel,
  type RenderWorkerHooks,
  type SeasonChannel,
  type SeasonLookTarget,
  SeasonPreview,
  type SetterChannel,
  seasonLookChannel,
  type WeatherSeasonTarget,
  weatherSeasonChannel,
} from '@arcward/render';
import { wrapDeg, YEAR_DEGREES, YEAR_KEYFRAMES, YEAR_STEP_DEG } from './model.ts';

export const YEAR_SCRUB_PORT_FLAG = '__arcwardYearScrubPort';

export interface YearScrubPortMessage {
  readonly __arcwardYearScrubPort: true;
  readonly port: MessagePort;
}

type EcologyState = Parameters<EcologySeasonTarget['setEcologyState']>[0] & object;
type WeatherSample = Parameters<WeatherSeasonTarget['setWeatherSample']>[0] & object;

/** The season state of one keyframe day, as the page computes it. */
export interface YearKeyframe {
  /** Degrees of year past today: a multiple of 15. */
  readonly offsetDeg: number;
  /** Season phase that day, degrees (0 = mid spring). */
  readonly phaseDeg: number;
  /** Growth and wetness the season gives that day (1 = the yearly mean). */
  readonly growthScale: number;
  readonly wetnessScale: number;
  /** The weather that day where the player stands, or null if weather is unknown. */
  readonly weather: WeatherSample | null;
  /** The season look that day where the player stands (`#5211`, Design 62), or null if absent. */
  readonly seasonLook?: SeasonLook | null;
}

export type YearScrubPayload =
  | {
      readonly type: 'keyframes';
      readonly frames: readonly YearKeyframe[];
      readonly seasonLookEnabled?: boolean;
    }
  | { readonly type: 'show'; readonly offsetDeg: number; readonly reducedMotion: boolean }
  | { readonly type: 'leave' };

export interface YearScrubSender {
  keyframes(frames: readonly YearKeyframe[], seasonLookEnabled?: boolean): void;
  show(offsetDeg: number, reducedMotion: boolean): void;
  leave(): void;
  close(): void;
}

/** The page's end of the port. */
export function createYearScrubSender(port: MessagePort): YearScrubSender {
  let closed = false;
  const post = (payload: YearScrubPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // The worker has gone; the next page load starts a new one.
    }
  };
  return {
    keyframes: (frames, seasonLookEnabled) =>
      post({
        type: 'keyframes',
        frames,
        ...(seasonLookEnabled !== undefined ? { seasonLookEnabled } : {}),
      }),
    show: (offsetDeg, reducedMotion) => post({ type: 'show', offsetDeg, reducedMotion }),
    leave: () => post({ type: 'leave' }),
    close() {
      if (closed) return;
      post({ type: 'leave' });
      closed = true;
      try {
        port.close();
      } catch {
        // Already closed.
      }
    },
  };
}

const PRECIP_KINDS = new Set(['none', 'rain', 'snow', 'dust']);

function num(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
}

function own(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

/** Checks a weather sample that arrived over the port; anything odd becomes a safe value. */
export function sanitizeYearWeather(raw: unknown): WeatherSample | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const kind = own(r, 'precipKind');
  return {
    precipKind: (typeof kind === 'string' && PRECIP_KINDS.has(kind)
      ? kind
      : 'none') as WeatherSample['precipKind'],
    precipRate: num(own(r, 'precipRate'), 0, 1, 0),
    windS_mps: num(own(r, 'windS_mps'), -200, 200, 0),
    windU_mps: num(own(r, 'windU_mps'), -200, 200, 0),
    cloudCover: num(own(r, 'cloudCover'), 0, 1, 0),
    visibilityM: num(own(r, 'visibilityM'), 0, 1e7, 20_000),
    stormCellDistM: num(own(r, 'stormCellDistM'), 0, 1e9, 1e9),
    seasonPhase: num(own(r, 'seasonPhase'), 0, 1, 0),
    tempC: num(own(r, 'tempC'), -200, 200, 14),
    airDensity: num(own(r, 'airDensity'), 0, 100, 1.2),
  };
}

/** Checks a season look that arrived over the port; anything odd becomes safe clamped values. */
export function sanitizeYearSeasonLook(raw: unknown): SeasonLook | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  return sanitizeSeasonLook(
    {
      leaf: own(r, 'leaf') as number,
      turn: own(r, 'turn') as number,
      snow: own(r, 'snow') as number,
      dry: own(r, 'dry') as number,
      bloom: own(r, 'bloom') as number,
      phaseSin: own(r, 'phaseSin') as number,
      phaseCos: own(r, 'phaseCos') as number,
      snowLineShiftM: own(r, 'snowLineShiftM') as number,
    },
    createSeasonLook(),
  );
}

/** Checks the keyframe list: at most 24, each on a 15 degree step, the last one for a step wins. */
export function sanitizeYearKeyframes(raw: unknown): Map<number, YearKeyframe> {
  const out = new Map<number, YearKeyframe>();
  if (!Array.isArray(raw)) return out;
  for (let i = 0; i < raw.length && i < YEAR_KEYFRAMES * 2; i++) {
    const f = raw[i] as Record<string, unknown> | null;
    if (!f || typeof f !== 'object') continue;
    const o = own(f, 'offsetDeg');
    if (typeof o !== 'number' || !Number.isFinite(o)) continue;
    const offsetDeg = wrapDeg(Math.round(o / YEAR_STEP_DEG) * YEAR_STEP_DEG);
    const seasonLook = sanitizeYearSeasonLook(own(f, 'seasonLook'));
    out.set(offsetDeg, {
      offsetDeg,
      phaseDeg: wrapDeg(num(own(f, 'phaseDeg'), -1e6, 1e6, 0)),
      growthScale: num(own(f, 'growthScale'), 0, 4, 1),
      wetnessScale: num(own(f, 'wetnessScale'), 0, 4, 1),
      weather: sanitizeYearWeather(own(f, 'weather')),
      ...(seasonLook !== null ? { seasonLook } : {}),
    });
  }
  return out;
}

/**
 * The ecology state of a keyframe day: today's own state with the season moved on. Day 0 is
 * today's state itself, so the view at "today" is the normal view exactly.
 */
export function ecologyForKeyframe(
  normal: EcologyState | null,
  today: YearKeyframe | undefined,
  frame: YearKeyframe,
): EcologyState | null {
  if (frame.offsetDeg === 0) return normal;
  if (!normal) {
    return {
      seasonPhaseDeg: frame.phaseDeg,
      growthScale: frame.growthScale,
      wetnessScale: frame.wetnessScale,
    };
  }
  const basePhase = normal.seasonPhaseDeg ?? today?.phaseDeg ?? 0;
  const g0 = today && today.growthScale > 1e-3 ? today.growthScale : 1;
  const w0 = today && today.wetnessScale > 1e-3 ? today.wetnessScale : 1;
  return {
    ...normal,
    seasonPhaseDeg: wrapDeg(basePhase + frame.offsetDeg),
    growthScale:
      normal.growthScale !== undefined
        ? (normal.growthScale * frame.growthScale) / g0
        : frame.growthScale,
    wetnessScale:
      normal.wetnessScale !== undefined
        ? (normal.wetnessScale * frame.wetnessScale) / w0
        : frame.wetnessScale,
  };
}

const takesEcology = (p: RenderPass): p is RenderPass & EcologySeasonTarget =>
  !!p && typeof (p as Partial<EcologySeasonTarget>).setEcologyState === 'function';
const takesWeather = (p: RenderPass): p is RenderPass & WeatherSeasonTarget =>
  !!p && typeof (p as Partial<WeatherSeasonTarget>).setWeatherSample === 'function';

/** The render worker's end: receives the port, then previews the year on the passes it finds. */
export function attachRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let frames = new Map<number, YearKeyframe>();
  let preview: SeasonPreview | null = null;
  let lastPasses: readonly RenderPass[] = [];
  let seasonTarget: SeasonLookTarget | null = null;
  let seasonLookEnabled = true;
  let lastSeasonChannel: SetterChannel<SeasonLook> | null = null;
  const bracket = { dayA: 0, dayB: 0, mix: 0 };

  const build = (): void => {
    const prevSeasonNormal = lastSeasonChannel?.normal ?? null;
    preview?.destroy();
    preview = null;
    lastSeasonChannel = null;
    // biome-ignore lint/suspicious/noExplicitAny: channels of three state types share the list.
    const channels: SeasonChannel<any>[] = [];
    for (const pass of lastPasses) {
      if (takesEcology(pass)) {
        const ch: SetterChannel<EcologyState> = ecologySeasonChannel(pass, (deg) => {
          const f = frames.get(deg);
          return f ? ecologyForKeyframe(ch.normal, frames.get(0), f) : undefined;
        });
        channels.push(ch);
      }
      if (takesWeather(pass)) {
        const ch: SetterChannel<WeatherSample> = weatherSeasonChannel(pass, (deg) => {
          const f = frames.get(deg);
          if (!f) return undefined;
          return deg === 0 ? (ch.normal ?? f.weather) : f.weather;
        });
        channels.push(ch);
      }
    }
    if (seasonTarget && seasonLookEnabled) {
      const ch: SetterChannel<SeasonLook> = seasonLookChannel(
        seasonTarget,
        (deg) => {
          const f = frames.get(deg);
          if (!f) return undefined;
          if (deg === 0) return ch.normal ?? f.seasonLook ?? null;
          return f.seasonLook ?? null;
        },
        prevSeasonNormal,
      );
      lastSeasonChannel = ch;
      channels.push(ch);
    }
    if (channels.length > 0) {
      preview = new SeasonPreview({ daysPerYear: YEAR_DEGREES, channels });
    }
  };

  const show = (offsetDeg: number, reducedMotion: boolean): void => {
    if (!preview) return;
    preview.setReducedMotion(reducedMotion);
    bracketSeasonDayInto(wrapDeg(offsetDeg), YEAR_KEYFRAMES, YEAR_DEGREES, bracket);
    // Day 0 holds today's live state, which moves on: make it afresh each time it is an end.
    if (bracket.dayA === 0 || bracket.dayB === 0) {
      if (!preview.active) preview.invalidate();
    }
    preview.prepare(bracket.dayA);
    preview.prepare(bracket.dayB);
    for (let i = 0; i < 4 && preview.pump(); i++);
    preview.show(bracket.dayA, bracket.dayB, bracket.mix);
  };

  const onPayload = (e: MessageEvent): void => {
    const d = e.data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object') return;
    try {
      if (d.type === 'keyframes') {
        const wasActive = preview?.active === true;
        const nextSeasonLookEnabled = d.seasonLookEnabled !== false;
        frames = sanitizeYearKeyframes(d.frames);
        if (nextSeasonLookEnabled !== seasonLookEnabled) {
          seasonLookEnabled = nextSeasonLookEnabled;
          build();
        } else if (!wasActive) {
          preview?.invalidate();
        }
      } else if (d.type === 'show') {
        if (typeof d.offsetDeg === 'number' && Number.isFinite(d.offsetDeg)) {
          show(d.offsetDeg, d.reducedMotion === true);
        }
      } else if (d.type === 'leave') {
        preview?.leave();
        preview?.invalidate();
      }
    } catch (err) {
      obs.error(err, { kind: 'render.year-scrub' });
    }
  };

  scope.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as Partial<YearScrubPortMessage> | null;
    if (!d || typeof d !== 'object' || d.__arcwardYearScrubPort !== true || !d.port) return;
    d.port.onmessage = onPayload;
  });

  return {
    ...baseHooks,
    onRing(spec: RingSpec) {
      baseHooks.onRing?.(spec);
      // Another ring: the old keyframes are not its year.
      preview?.leave();
      preview?.invalidate();
      frames = new Map();
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      baseHooks.onPasses?.(passes, ring);
      lastPasses = passes;
      try {
        build();
      } catch (err) {
        obs.error(err, { kind: 'render.year-scrub.passes' });
      }
    },
    onSeasonLook(target: SeasonLookTarget) {
      baseHooks.onSeasonLook?.(target);
      seasonTarget = target;
      try {
        build();
      } catch (err) {
        obs.error(err, { kind: 'render.year-scrub.season-look' });
      }
    },
  };
}

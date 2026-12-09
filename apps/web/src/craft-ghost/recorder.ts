// Quantized 10 Hz flight trajectory recorder, shortest-arc deltaPosS ghost interpolator,
// deterministic Ring-Champion ghost synthesizer, and validated private localStorage PB store
// (`?flags=craft-ghost`, Refs #331, #1115).
import { absS, deltaPosS, floorMod, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import type { GhostDisplayMode, GhostRenderInput, GhostTrailNodeInput } from './render-bridge.ts';

const TWO_PI = Math.PI * 2;

/** Recording cadence (10 Hz = every 100 ms). */
export const GHOST_SAMPLE_INTERVAL_MS = 100;

/** Strict sample cap per recording (1,800 samples = 3 min at 10 Hz) to bound memory & storage. */
export const MAX_GHOST_SAMPLES = 1800;

/** Maximum trailing wake nodes sent to CraftGhostPass per frame. */
export const MAX_GHOST_TRAIL_NODES = 32;

export const GHOST_PB_STORAGE_PREFIX = 'arcward:craft-ghost:pb:v1:';

export interface GhostSample {
  readonly tMs: number;
  readonly sM: number;
  readonly uM: number;
  readonly hM: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly roll: number;
  readonly speed: number;
  readonly boostActive: boolean;
}

export interface GhostRecording {
  readonly version: 1;
  readonly ringKey: string;
  readonly durationMs: number;
  readonly samples: readonly GhostSample[];
}

export interface SampledGhostPose {
  readonly sample: GhostSample;
  readonly pos: RingPos;
  readonly trail: readonly GhostTrailNodeInput[];
}

function quantize(v: number, decimals: number): number {
  const scale = 10 ** decimals;
  const q = Math.round(v * scale) / scale;
  return q === 0 ? 0 : q;
}

function clampFinite(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  const c = Math.max(lo, Math.min(hi, v));
  return c === 0 ? 0 : c;
}

function wrapAngleRad(a: number): number {
  if (!Number.isFinite(a)) return 0;
  if (a > -Math.PI && a <= Math.PI) return a === 0 ? 0 : a;
  let r = (a + Math.PI) % TWO_PI;
  if (r <= 0) r += TWO_PI;
  const out = r - Math.PI;
  return out === 0 ? 0 : out;
}

function lerpAngleRad(a: number, b: number, t: number): number {
  const diff = wrapAngleRad(b - a);
  return wrapAngleRad(a + diff * t);
}

function nextChampRand01(state: { value: number }): number {
  let z = (state.value + 0x9e37_79b9) | 0;
  state.value = z;
  z = Math.imul(z ^ (z >>> 16), 0x85eb_ca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2_ae35);
  return ((z ^ (z >>> 16)) >>> 0) / 4_294_967_296;
}

/**
 * Quantized 10 Hz trajectory recorder that prevents backward-clock stalls and keeps
 * recordings strictly bounded at `MAX_GHOST_SAMPLES` by 2x decimation when overflowing.
 */
export class GhostRecorder {
  readonly #ringKey: string;
  readonly #circM: number;
  readonly #samples: GhostSample[] = [];
  #lastRecordedMs = Number.NEGATIVE_INFINITY;
  #startMs: number | null = null;
  #intervalMs = GHOST_SAMPLE_INTERVAL_MS;

  constructor(ringKey: string, circumferenceM: number) {
    this.#ringKey = ringKey;
    this.#circM = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 1e6;
  }

  get count(): number {
    return this.#samples.length;
  }

  record(
    nowMs: number,
    pos: Readonly<RingPos>,
    pose: {
      readonly yaw: number;
      readonly pitch: number;
      readonly roll: number;
      readonly speed: number;
      readonly boostActive: boolean;
    },
    force = false,
  ): boolean {
    if (!pos || !Number.isFinite(nowMs)) return false;
    const tMs = Math.max(0, Math.round(nowMs));
    if (this.#startMs === null) {
      this.#startMs = tMs;
    }
    const relMs = Math.max(0, tMs - this.#startMs);
    const safeRelMs =
      this.#samples.length > 0
        ? Math.max(this.#samples[this.#samples.length - 1]?.tMs ?? 0, relMs)
        : relMs;

    if (!force && safeRelMs - this.#lastRecordedMs < this.#intervalMs) {
      return false;
    }

    if (this.#samples.length >= MAX_GHOST_SAMPLES) {
      // Decimate odd interior samples cleanly so arbitrarily long flights remain bounded.
      const keep: GhostSample[] = [];
      for (let i = 0; i < this.#samples.length; i += 2) {
        const s = this.#samples[i];
        if (s) keep.push(s);
      }
      this.#samples.length = 0;
      for (const s of keep) this.#samples.push(s);
      this.#intervalMs = Math.min(2000, this.#intervalMs * 2);
    }

    const rawAbs = absS(pos);
    const sWrapped = Number.isFinite(rawAbs) ? floorMod(rawAbs, this.#circM) : 0;
    const sample: GhostSample = {
      tMs: safeRelMs,
      sM: quantize(sWrapped, 2),
      uM: quantize(clampFinite(pos.u, -1e6, 1e6, 0), 2),
      hM: quantize(clampFinite(pos.h, -1e4, 1e6, 0), 2),
      yaw: quantize(wrapAngleRad(pose.yaw), 4),
      pitch: quantize(clampFinite(pose.pitch, -1.55, 1.55, 0), 4),
      roll: quantize(clampFinite(pose.roll, -1.55, 1.55, 0), 4),
      speed: quantize(clampFinite(pose.speed, 0, 2500, 0), 2),
      boostActive: Boolean(pose.boostActive),
    };
    this.#samples.push(sample);
    this.#lastRecordedMs = safeRelMs;
    return true;
  }

  finish(): GhostRecording {
    const durationMs =
      this.#samples.length > 0 ? (this.#samples[this.#samples.length - 1]?.tMs ?? 0) : 0;
    return {
      version: 1,
      ringKey: this.#ringKey,
      durationMs,
      samples: this.#samples.slice(),
    };
  }
}

/** Binary search + ring-seam `deltaPosS` shortest-arc interpolation for smooth 60/120 Hz playback. */
export function sampleGhostAt(
  recording: Readonly<GhostRecording> | null | undefined,
  elapsedMs: number,
  circumferenceM: number,
): SampledGhostPose | null {
  if (!recording || !Array.isArray(recording.samples) || recording.samples.length === 0) {
    return null;
  }
  const circM = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 1e6;
  const samples = recording.samples;
  const duration = Math.max(1, Number.isFinite(recording.durationMs) ? recording.durationMs : 1);
  const clampedT = Number.isFinite(elapsedMs) ? floorMod(elapsedMs, duration + 1) : 0;

  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    const midS = samples[mid];
    if (!midS || midS.tMs <= clampedT) lo = mid;
    else hi = mid;
  }
  const s0 = samples[lo];
  const s1 = samples[Math.min(lo + 1, samples.length - 1)] ?? s0;
  if (!s0 || !s1) return null;

  const span = s1.tMs - s0.tMs;
  const alpha = span > 0 ? Math.max(0, Math.min(1, (clampedT - s0.tMs) / span)) : 0;
  const p0 = fromAbsS(s0.sM, circM, s0.uM, s0.hM);
  const p1 = fromAbsS(s1.sM, circM, s1.uM, s1.hM);
  const ds = deltaPosS(p0, p1, circM);
  const sM = floorMod(s0.sM + ds * alpha, circM);
  const uM = s0.uM + (s1.uM - s0.uM) * alpha;
  const hM = s0.hM + (s1.hM - s0.hM) * alpha;
  const yaw = lerpAngleRad(s0.yaw, s1.yaw, alpha);
  const pitch = s0.pitch + (s1.pitch - s0.pitch) * alpha;
  const roll = s0.roll + (s1.roll - s0.roll) * alpha;
  const speed = s0.speed + (s1.speed - s0.speed) * alpha;
  const boostActive = alpha < 0.5 ? s0.boostActive : s1.boostActive;

  const trail: GhostTrailNodeInput[] = [];
  for (let offset = 1; offset <= MAX_GHOST_TRAIL_NODES; offset++) {
    const idx = lo - offset + 1;
    if (idx < 0) break;
    const prev = samples[idx];
    if (!prev) continue;
    trail.push({
      pos: fromAbsS(prev.sM, circM, prev.uM, prev.hM),
      age01: offset / MAX_GHOST_TRAIL_NODES,
      boostActive: prev.boostActive,
    });
  }

  return {
    sample: { tMs: clampedT, sM, uM, hM, yaw, pitch, roll, speed, boostActive },
    pos: fromAbsS(sM, circM, uM, hM),
    trail,
  };
}

/** Converts a sampled ghost pose directly into a `CraftGhostPass` bridge payload. */
export function toGhostRenderInput(
  pose: SampledGhostPose,
  mode: GhostDisplayMode,
): GhostRenderInput {
  return {
    pos: pose.pos,
    yaw: pose.sample.yaw,
    pitch: pose.sample.pitch,
    roll: pose.sample.roll,
    speedMps: pose.sample.speed,
    boostActive: pose.sample.boostActive,
    mode,
    trail: pose.trail,
  };
}

/** Computes signed ahead/behind distance along ring axis `s` (`>0` = player is ahead of ghost). */
export function computeSplitLeadM(
  playerPos: Readonly<RingPos>,
  ghostPos: Readonly<RingPos>,
  circumferenceM: number,
): number {
  const circM = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 1e6;
  const ds = deltaPosS(ghostPos, playerPos, circM);
  return Number.isFinite(ds) ? ds : 0;
}

/**
 * Deterministically synthesizes an immediate Ring-Champion 20-second slalom benchmark
 * ghost starting near `origin` so players always have a rival ghost on their first run.
 */
export function synthesizeChampionGhost(
  spec: Readonly<RingSpec> | null | undefined,
  ringKeyStr: string,
  origin: Readonly<RingPos> | null | undefined,
  groundHeightAt?: (pos: RingPos) => number,
): GhostRecording {
  const circM =
    spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM >= 100
      ? spec.circumferenceM
      : 1e6;
  const widthM = spec && Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM : 4000;
  const halfRim = Math.max(0, widthM * 0.42);
  const rawOriginS = origin ? absS(origin) : 0;
  const startS = Number.isFinite(rawOriginS) ? floorMod(rawOriginS + 30, circM) : 30;
  const startU = clampFinite(origin?.u, -halfRim, halfRim, 0);

  const seedLo = spec && typeof spec.seed === 'bigint' ? Number(BigInt.asUintN(32, spec.seed)) : 77;
  const prng = { value: (seedLo ^ 0x5f37_59df) >>> 0 };
  const slalomAmp = Math.min(halfRim * 0.4, 240 + nextChampRand01(prng) * 180);
  const baseSpeed = 92; // fast flycycle cruise (m/s)
  const durationMs = 20_000;
  const samples: GhostSample[] = [];

  for (let tMs = 0; tMs <= durationMs; tMs += GHOST_SAMPLE_INTERVAL_MS) {
    const tS = tMs / 1000;
    const boostWave = Math.sin(tS * 0.7);
    const boostActive = boostWave > 0.45;
    const speed = baseSpeed + (boostActive ? 34 : 0);
    const curS = floorMod(startS + tS * baseSpeed + (boostActive ? 8 : 0), circM);
    const phase = tS * 0.45;
    const curU = Math.max(-halfRim, Math.min(halfRim, startU + Math.sin(phase) * slalomAmp));
    const probe = fromAbsS(curS, circM, curU, 0);
    let groundH = 0;
    if (typeof groundHeightAt === 'function') {
      try {
        const g = groundHeightAt(probe);
        if (Number.isFinite(g)) groundH = g;
      } catch {
        groundH = 0;
      }
    }
    const hM = Math.max(0, groundH) + 32 + Math.cos(phase * 1.3) * 8;
    const duDt = Math.cos(phase) * slalomAmp * 0.45;
    const yaw = wrapAngleRad(Math.atan2(duDt, baseSpeed));
    const roll = Math.max(-0.55, Math.min(0.55, -duDt * 0.008));

    samples.push({
      tMs,
      sM: quantize(curS, 2),
      uM: quantize(curU, 2),
      hM: quantize(hM, 2),
      yaw: quantize(yaw, 4),
      pitch: 0,
      roll: quantize(roll, 4),
      speed: quantize(speed, 2),
      boostActive,
    });
  }

  return {
    version: 1,
    ringKey: ringKeyStr,
    durationMs,
    samples,
  };
}

function validateGhostSample(raw: unknown): GhostSample | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const tMs = rec.tMs;
  const sM = rec.sM;
  const uM = rec.uM;
  const hM = rec.hM;
  const yaw = rec.yaw;
  const pitch = rec.pitch;
  const roll = rec.roll;
  const speed = rec.speed;
  if (
    typeof tMs !== 'number' ||
    !Number.isFinite(tMs) ||
    tMs < 0 ||
    typeof sM !== 'number' ||
    !Number.isFinite(sM) ||
    typeof uM !== 'number' ||
    !Number.isFinite(uM) ||
    typeof hM !== 'number' ||
    !Number.isFinite(hM) ||
    typeof yaw !== 'number' ||
    !Number.isFinite(yaw) ||
    typeof pitch !== 'number' ||
    !Number.isFinite(pitch) ||
    typeof roll !== 'number' ||
    !Number.isFinite(roll) ||
    typeof speed !== 'number' ||
    !Number.isFinite(speed) ||
    speed < 0
  ) {
    return null;
  }
  return {
    tMs,
    sM,
    uM,
    hM,
    yaw: wrapAngleRad(yaw),
    pitch: clampFinite(pitch, -1.55, 1.55, 0),
    roll: clampFinite(roll, -1.55, 1.55, 0),
    speed: clampFinite(speed, 0, 2500, 0),
    boostActive: rec.boostActive === true,
  };
}

export function exportGhostJson(recording: Readonly<GhostRecording>): string {
  return JSON.stringify(recording);
}

export function importGhostJson(json: string): GhostRecording | null {
  if (typeof json !== 'string' || json.length === 0 || json.length > 512_000) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const rec = parsed as Record<string, unknown>;
  if (
    rec.version !== 1 ||
    typeof rec.ringKey !== 'string' ||
    rec.ringKey.length === 0 ||
    typeof rec.durationMs !== 'number' ||
    !Number.isFinite(rec.durationMs) ||
    rec.durationMs < 0 ||
    !Array.isArray(rec.samples) ||
    rec.samples.length === 0 ||
    rec.samples.length > MAX_GHOST_SAMPLES
  ) {
    return null;
  }
  const cleanSamples: GhostSample[] = [];
  for (const rawSample of rec.samples) {
    const clean = validateGhostSample(rawSample);
    if (!clean) return null;
    cleanSamples.push(clean);
  }
  return {
    version: 1,
    ringKey: rec.ringKey,
    durationMs: rec.durationMs,
    samples: cleanSamples,
  };
}

export function loadPbGhost(
  ringKeyStr: string,
  storage?: Pick<Storage, 'getItem'> | null,
): GhostRecording | null {
  if (!ringKeyStr) return null;
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (!store || typeof store.getItem !== 'function') return null;
    const raw = store.getItem(`${GHOST_PB_STORAGE_PREFIX}${ringKeyStr}`);
    if (!raw) return null;
    const loaded = importGhostJson(raw);
    return loaded && loaded.ringKey === ringKeyStr ? loaded : null;
  } catch {
    return null;
  }
}

export function savePbGhost(
  recording: Readonly<GhostRecording>,
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  if (!recording.ringKey) return false;
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (!store || typeof store.setItem !== 'function') return false;
    store.setItem(`${GHOST_PB_STORAGE_PREFIX}${recording.ringKey}`, exportGhostJson(recording));
    return true;
  } catch {
    return false;
  }
}

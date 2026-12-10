// Quantized 10 Hz flight trajectory recorder, shortest-arc deltaPosS ghost interpolator,
// deterministic Ring-Champion ghost synthesizer, and validated private localStorage PB store
// (`?flags=craft-ghost`, Refs #331, #1115).
import {
  deltaPosS,
  floorMod,
  fromAbsS,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import type { GhostDisplayMode, GhostRenderInput, GhostTrailNodeInput } from './render-bridge.ts';

const TWO_PI = Math.PI * 2;

/** Recording cadence (10 Hz = every 100 ms). */
export const GHOST_SAMPLE_INTERVAL_MS = 100;

/** Strict sample cap per recording (1,800 samples = 3 min at 10 Hz) to bound memory & storage. */
export const MAX_GHOST_SAMPLES = 1800;

/** Maximum trailing wake nodes sent to CraftGhostPass per frame. */
export const MAX_GHOST_TRAIL_NODES = 32;

/** Upper bound on persisted ghost ringKey length. */
export const MAX_GHOST_RING_KEY_CHARS = 256;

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

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

function ownProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

/** Overflow-safe modular `absS` in `[0, circM)` (finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`). */
export function wrapCraftGhostAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const rawTs0 = Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const tilesPerRing = circM / TILE_BASE_M;
  const tilePart = Number.isInteger(tilesPerRing)
    ? floorMod(rawTs0, tilesPerRing) * TILE_BASE_M
    : floorMod(rawTs0, circM) * TILE_BASE_M;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circM) : 0;
  const sWrapped = Number.isFinite(rawS) ? floorMod(rawS, circM) : 0;
  const sum = tileWrapped + sWrapped;
  const wrapped = Number.isFinite(sum) ? floorMod(sum, circM) : floorMod(tileWrapped, circM);
  return normZero(wrapped);
}

/** Overflow-safe shortest signed `s` delta across a ring (finite at `ts0 = 1e305`, `s = 1e308`). */
export function safeCraftGhostDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (
    !from ||
    typeof from !== 'object' ||
    Array.isArray(from) ||
    !to ||
    typeof to !== 'object' ||
    Array.isArray(to) ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return 0;
  }
  if (
    Number.isFinite(from.ts0) &&
    Number.isFinite(to.ts0) &&
    Number.isFinite(from.s) &&
    Number.isFinite(to.s) &&
    Math.abs(from.ts0) <= 1e11 &&
    Math.abs(to.ts0) <= 1e11 &&
    Math.abs(from.s) <= circM * 4 &&
    Math.abs(to.s) <= circM * 4
  ) {
    const fast = deltaPosS(from, to, circM);
    if (Number.isFinite(fast)) return normZero(fast);
  }
  const a = wrapCraftGhostAbsS(from, circM);
  const b = wrapCraftGhostAbsS(to, circM);
  let d = floorMod(b - a, circM);
  if (d > circM * 0.5) d -= circM;
  return normZero(d);
}

function quantize(v: number, decimals: number): number {
  if (!Number.isFinite(v)) return 0;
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
    this.#ringKey = typeof ringKey === 'string' ? ringKey.slice(0, MAX_GHOST_RING_KEY_CHARS) : '';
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
    if (
      !pos ||
      typeof pos !== 'object' ||
      Array.isArray(pos) ||
      !pose ||
      typeof pose !== 'object' ||
      Array.isArray(pose) ||
      !Number.isFinite(nowMs)
    ) {
      return false;
    }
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

    const sWrapped = wrapCraftGhostAbsS(pos, this.#circM);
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
  if (
    !recording ||
    typeof recording !== 'object' ||
    Array.isArray(recording) ||
    !Array.isArray(recording.samples) ||
    recording.samples.length === 0
  ) {
    return null;
  }
  const circM = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 1e6;
  const samples = recording.samples;
  const duration = Math.max(1, Number.isFinite(recording.durationMs) ? recording.durationMs : 1);
  const clampedT = normZero(Number.isFinite(elapsedMs) ? floorMod(elapsedMs, duration + 1) : 0);

  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    const midS = samples[mid];
    if (!midS || !Number.isFinite(midS.tMs) || midS.tMs <= clampedT) lo = mid;
    else hi = mid;
  }
  const s0 = samples[lo];
  const s1 = samples[Math.min(lo + 1, samples.length - 1)] ?? s0;
  if (!s0 || !s1) return null;

  const t0 = Number.isFinite(s0.tMs) ? s0.tMs : 0;
  const t1 = Number.isFinite(s1.tMs) ? s1.tMs : t0;
  const span = t1 - t0;
  const alpha = span > 0 ? Math.max(0, Math.min(1, (clampedT - t0) / span)) : 0;
  const s0M = Number.isFinite(s0.sM) ? floorMod(s0.sM, circM) : 0;
  const s1M = Number.isFinite(s1.sM) ? floorMod(s1.sM, circM) : s0M;
  const u0M = clampFinite(s0.uM, -1e6, 1e6, 0);
  const u1M = clampFinite(s1.uM, -1e6, 1e6, u0M);
  const h0M = clampFinite(s0.hM, -1e4, 1e6, 0);
  const h1M = clampFinite(s1.hM, -1e4, 1e6, h0M);
  const p0 = fromAbsS(s0M, circM, u0M, h0M);
  const p1 = fromAbsS(s1M, circM, u1M, h1M);
  const ds = safeCraftGhostDeltaS(p0, p1, circM);
  const sM = normZero(floorMod(s0M + ds * alpha, circM));
  const uM = normZero(u0M + (u1M - u0M) * alpha);
  const hM = normZero(h0M + (h1M - h0M) * alpha);
  const yaw = lerpAngleRad(
    Number.isFinite(s0.yaw) ? s0.yaw : 0,
    Number.isFinite(s1.yaw) ? s1.yaw : 0,
    alpha,
  );
  const pitch0 = clampFinite(s0.pitch, -1.55, 1.55, 0);
  const pitch1 = clampFinite(s1.pitch, -1.55, 1.55, pitch0);
  const pitch = normZero(pitch0 + (pitch1 - pitch0) * alpha);
  const roll0 = clampFinite(s0.roll, -1.55, 1.55, 0);
  const roll1 = clampFinite(s1.roll, -1.55, 1.55, roll0);
  const roll = normZero(roll0 + (roll1 - roll0) * alpha);
  const speed0 = clampFinite(s0.speed, 0, 2500, 0);
  const speed1 = clampFinite(s1.speed, 0, 2500, speed0);
  const speed = normZero(speed0 + (speed1 - speed0) * alpha);
  const boostActive = alpha < 0.5 ? Boolean(s0.boostActive) : Boolean(s1.boostActive);

  const trail: GhostTrailNodeInput[] = [];
  for (let offset = 1; offset <= MAX_GHOST_TRAIL_NODES; offset++) {
    const idx = lo - offset + 1;
    if (idx < 0) break;
    const prev = samples[idx];
    if (!prev) continue;
    const prevS = Number.isFinite(prev.sM) ? floorMod(prev.sM, circM) : sM;
    const prevU = clampFinite(prev.uM, -1e6, 1e6, uM);
    const prevH = clampFinite(prev.hM, -1e4, 1e6, hM);
    trail.push({
      pos: fromAbsS(prevS, circM, prevU, prevH),
      age01: offset / MAX_GHOST_TRAIL_NODES,
      boostActive: Boolean(prev.boostActive),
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
  return safeCraftGhostDeltaS(ghostPos, playerPos, circM);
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
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : undefined;
  const safeOrigin =
    origin && typeof origin === 'object' && !Array.isArray(origin) ? origin : undefined;
  const circM =
    safeSpec && Number.isFinite(safeSpec.circumferenceM) && safeSpec.circumferenceM >= 100
      ? safeSpec.circumferenceM
      : 1e6;
  const widthM =
    safeSpec && Number.isFinite(safeSpec.widthM) && safeSpec.widthM > 0 ? safeSpec.widthM : 4000;
  const halfRim = Math.max(0, widthM * 0.42);
  const startS = safeOrigin ? floorMod(wrapCraftGhostAbsS(safeOrigin, circM) + 30, circM) : 30;
  const startU = clampFinite(safeOrigin?.u, -halfRim, halfRim, 0);

  const rawSeed = safeSpec?.seed as unknown;
  const seedLo =
    typeof rawSeed === 'bigint'
      ? Number(BigInt.asUintN(32, rawSeed))
      : typeof rawSeed === 'number' && Number.isFinite(rawSeed)
        ? Math.trunc(rawSeed) >>> 0
        : 77;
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
  const tMs = ownProp(raw, 'tMs');
  const sM = ownProp(raw, 'sM');
  const uM = ownProp(raw, 'uM');
  const hM = ownProp(raw, 'hM');
  const yaw = ownProp(raw, 'yaw');
  const pitch = ownProp(raw, 'pitch');
  const roll = ownProp(raw, 'roll');
  const speed = ownProp(raw, 'speed');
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
    tMs: normZero(tMs),
    sM: normZero(sM),
    uM: normZero(uM),
    hM: normZero(hM),
    yaw: wrapAngleRad(yaw),
    pitch: clampFinite(pitch, -1.55, 1.55, 0),
    roll: clampFinite(roll, -1.55, 1.55, 0),
    speed: clampFinite(speed, 0, 2500, 0),
    boostActive: ownProp(raw, 'boostActive') === true,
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
  const version = ownProp(parsed, 'version');
  const ringKeyVal = ownProp(parsed, 'ringKey');
  const durationMs = ownProp(parsed, 'durationMs');
  const samples = ownProp(parsed, 'samples');
  if (
    version !== 1 ||
    typeof ringKeyVal !== 'string' ||
    ringKeyVal.length === 0 ||
    ringKeyVal.length > MAX_GHOST_RING_KEY_CHARS ||
    typeof durationMs !== 'number' ||
    !Number.isFinite(durationMs) ||
    durationMs < 0 ||
    !Array.isArray(samples) ||
    samples.length === 0 ||
    samples.length > MAX_GHOST_SAMPLES
  ) {
    return null;
  }
  const cleanSamples: GhostSample[] = [];
  for (const rawSample of samples) {
    const clean = validateGhostSample(rawSample);
    if (!clean) return null;
    cleanSamples.push(clean);
  }
  return {
    version: 1,
    ringKey: ringKeyVal,
    durationMs: normZero(durationMs),
    samples: cleanSamples,
  };
}

export function loadPbGhost(
  ringKeyStr: string,
  storage?: Pick<Storage, 'getItem'> | null,
): GhostRecording | null {
  if (
    typeof ringKeyStr !== 'string' ||
    ringKeyStr.length === 0 ||
    ringKeyStr.length > MAX_GHOST_RING_KEY_CHARS
  ) {
    return null;
  }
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
  if (
    !recording ||
    typeof recording !== 'object' ||
    Array.isArray(recording) ||
    typeof recording.ringKey !== 'string' ||
    recording.ringKey.length === 0 ||
    recording.ringKey.length > MAX_GHOST_RING_KEY_CHARS
  ) {
    return false;
  }
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (!store || typeof store.setItem !== 'function') return false;
    store.setItem(`${GHOST_PB_STORAGE_PREFIX}${recording.ringKey}`, exportGhostJson(recording));
    return true;
  } catch {
    return false;
  }
}

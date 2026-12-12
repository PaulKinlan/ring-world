// Zero-sample Web Audio spatial compass ear-cons, stereo-panned landmark ping bell,
// and WCAG-calm airborne glide variometer (`apps/web/src/audio-compass/`).
import type { RingPos, RingSpec } from '@arcward/core';

export type CardinalId = 'spinward' | 'port-rim' | 'anti-spinward' | 'starboard-rim';

export interface CardinalEarcon {
  readonly id: CardinalId;
  readonly label: string;
  readonly bearingDeg: number;
  readonly freqHz: number;
}

export const CARDINAL_EARCONS: readonly CardinalEarcon[] = [
  { id: 'spinward', label: 'Spinward', bearingDeg: 0, freqHz: 587.33 }, // D5
  { id: 'port-rim', label: 'Port Rim', bearingDeg: 90, freqHz: 440.0 }, // A4
  { id: 'anti-spinward', label: 'Anti-Spinward', bearingDeg: 180, freqHz: 392.0 }, // G4
  { id: 'starboard-rim', label: 'Starboard Rim', bearingDeg: 270, freqHz: 493.88 }, // B4
] as const;

export interface LandmarkTarget {
  readonly label: string;
  readonly bearingRad: number;
  readonly distanceM: number;
  readonly s: number;
  readonly u: number;
}

export interface VariometerCueState {
  readonly active: boolean;
  readonly kind: 'silent' | 'climb' | 'sink';
  readonly freqHz: number;
  readonly pulseHz: number;
  readonly gain: number;
}

export interface AudioCompassSynthParams {
  readonly gain: number;
  readonly mono: boolean;
  readonly reducedMotion: boolean;
  readonly muted: boolean;
}

export interface SpatialAudioCompassSynth {
  /** True once an AudioContext is attached (shared or lazy local). */
  readonly hasContext: boolean;
  /** Unlocks/resumes or lazily attaches the AudioContext on a user gesture. */
  unlock(): void;
  /** Plays a subtle zero-sample cardinal crossing harmonic tick. */
  playCardinalTick(cardinal: CardinalEarcon, params: AudioCompassSynthParams): boolean;
  /** Plays a stereo-panned harmonic landmark ping whose pan = azimuth and pitch = distance. */
  playLandmarkPing(
    relativeAzimuthRad: number,
    distanceM: number,
    params: AudioCompassSynthParams,
  ): { played: boolean; pan: number; freqHz: number };
  /** Updates the gentle airborne climb/sink variometer tone (silent in level cruise / grounded). */
  updateVariometer(
    aglM: number,
    climbMps: number,
    enabled: boolean,
    params: AudioCompassSynthParams,
  ): VariometerCueState;
  /** Stops all active oscillators/nodes cleanly without ever closing a shared AudioContext. */
  stop(): void;
}

export interface CreateSpatialAudioCompassSynthOptions {
  /** Optional shared `BaseAudioContext` (never closed by `stop()`). */
  readonly context?: BaseAudioContext | null;
  /** Optional factory used lazily on `unlock()` when `context` is not supplied. */
  readonly createContext?: () => BaseAudioContext | null;
  /** Optional output node (defaults to `ctx.destination`). */
  readonly destination?: AudioNode | null;
}

const TWO_PI = Math.PI * 2;
const LANDMARK_NAMES = [
  'Ridge Beacon',
  'Arch Cairn',
  'Basin Spire',
  'Rim Overlook',
  'Valley Marker',
  'Coastal Pillar',
] as const;

/** Wraps any finite radian angle into `(-pi, pi]`. */
export function normalizeAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  let a = ((((rad + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI) - Math.PI;
  if (a <= -Math.PI) a += TWO_PI;
  return a;
}

/** Converts camera yaw (`0 = +s` Spinward, `+pi/2 = +u` Port Rim) to `[0, 360)` compass degrees. */
export function yawRadToBearingDeg(yawRad: number): number {
  if (!Number.isFinite(yawRad)) return 0;
  const deg = ((((yawRad * 180) / Math.PI) % 360) + 360) % 360;
  return Math.round(deg) % 360;
}

/** Returns the nearest Ringworld cardinal label for a given yaw in radians. */
export function nearestCardinalForYaw(yawRad: number): CardinalEarcon {
  const deg = yawRadToBearingDeg(yawRad);
  if (deg >= 315 || deg < 45) return CARDINAL_EARCONS[0] as CardinalEarcon;
  if (deg >= 45 && deg < 135) return CARDINAL_EARCONS[1] as CardinalEarcon;
  if (deg >= 135 && deg < 225) return CARDINAL_EARCONS[2] as CardinalEarcon;
  return CARDINAL_EARCONS[3] as CardinalEarcon;
}

/**
 * Detects whether turning from `prevYawRad` to `nextYawRad` crossed one of the 4 Ringworld
 * cardinals (`0`, `±pi/2`, `pi`) within a normal interactive turn (`|delta| < pi/2`).
 */
export function detectCardinalCrossing(
  prevYawRad: number,
  nextYawRad: number,
): CardinalEarcon | null {
  if (!Number.isFinite(prevYawRad) || !Number.isFinite(nextYawRad)) return null;
  const delta = normalizeAngleRad(nextYawRad - prevYawRad);
  if (Math.abs(delta) < 1e-4 || Math.abs(delta) >= Math.PI * 0.5) return null;

  const cardinalAngles = [0, Math.PI * 0.5, Math.PI, -Math.PI * 0.5];
  for (let i = 0; i < cardinalAngles.length; i++) {
    const target = cardinalAngles[i] as number;
    const dPrev = normalizeAngleRad(prevYawRad - target);
    const dNext = normalizeAngleRad(nextYawRad - target);
    // Crossing occurs when signs differ and both points lie on the same side of the antipode.
    if (Math.abs(dPrev) < Math.PI * 0.5 && Math.abs(dNext) < Math.PI * 0.5) {
      if ((dPrev < 0 && dNext >= 0) || (dPrev > 0 && dNext <= 0)) {
        return CARDINAL_EARCONS[i] as CardinalEarcon;
      }
    }
  }
  return null;
}

/**
 * Projects a relative azimuth (`targetBearingRad - listenerYawRad`) into stereo pan `[-1, 1]`.
 * Positive relative azimuth (`+pi/2`, Port / left of forward in right-handed ring coords? Wait:
 * matches `audio-director` `projectDirectionPan`: `-sin(yaw)*ds + cos(yaw)*du = sin(bearing - yaw)`).
 * Collapses strictly to `0` when `mono === true`.
 */
export function bearingToStereoPan(relativeAzimuthRad: number, mono = false): number {
  if (mono || !Number.isFinite(relativeAzimuthRad)) return 0;
  const raw = Math.sin(normalizeAngleRad(relativeAzimuthRad));
  if (!Number.isFinite(raw)) return 0;
  const clamped = Math.max(-1, Math.min(1, raw));
  return Math.abs(clamped) < 1e-4 ? 0 : Math.round(clamped * 100) / 100;
}

/** Describes relative azimuth in plain accessible words (`ahead`, `left`, `right`, `behind`). */
export function describeRelativeDirection(relativeAzimuthRad: number): {
  readonly phrase: string;
  readonly panDirection: 'left' | 'center' | 'right';
} {
  const a = normalizeAngleRad(relativeAzimuthRad);
  const pan = Math.sin(a);
  const panDirection: 'left' | 'center' | 'right' =
    pan <= -0.25 ? 'left' : pan >= 0.25 ? 'right' : 'center';
  const absDeg = Math.abs((a * 180) / Math.PI);
  if (absDeg <= 22) return { phrase: 'ahead', panDirection };
  if (absDeg >= 158) return { phrase: 'behind', panDirection };
  const side = pan >= 0 ? 'right' : 'left';
  if (absDeg < 68) return { phrase: `ahead-${side}`, panDirection };
  if (absDeg <= 112) return { phrase: side, panDirection };
  return { phrase: `behind-${side}`, panDirection };
}

/** Maps landmark distance (`10 m .. 5,000 m`) logarithmically to harmonic bell pitch (`880 .. 293.66 Hz`). */
export function landmarkDistanceToPitchHz(distanceM: number): number {
  if (!Number.isFinite(distanceM) || distanceM <= 10) return 880;
  const t = Math.min(1, Math.max(0, Math.log10(distanceM / 10) / Math.log10(500)));
  // Interpolate exponentially from 880 Hz (A5, close) down to 293.66 Hz (D4, 5 km far).
  const hz = 880 * (293.66 / 880) ** t;
  return Math.round(hz * 10) / 10;
}

/**
 * Computes WCAG-calm airborne glide variometer cue parameters.
 * Strictly silent when grounded (`aglM <= 15 m`) or in calm level cruise (`-1.4..+0.6 m/s`).
 * Disables pulse cadence (`pulseHz = 0`) under `prefers-reduced-motion`.
 */
export function computeVariometerCue(
  aglM: number,
  climbMps: number,
  reducedMotion: boolean,
): VariometerCueState {
  if (!Number.isFinite(aglM) || !Number.isFinite(climbMps) || aglM <= 15) {
    return { active: false, kind: 'silent', freqHz: 0, pulseHz: 0, gain: 0 };
  }
  if (climbMps > 0.6) {
    const norm = Math.min(1, (climbMps - 0.6) / 7.4);
    const freqHz = Math.round((520 + norm * 520) * 10) / 10;
    const pulseHz = reducedMotion ? 0 : Math.round((1.4 + norm * 2.8) * 10) / 10;
    const gain = Math.round((0.05 + norm * 0.08) * 1000) / 1000;
    return { active: true, kind: 'climb', freqHz, pulseHz, gain };
  }
  if (climbMps < -1.4) {
    const norm = Math.min(1, (-climbMps - 1.4) / 10);
    const freqHz = Math.round((330 - norm * 120) * 10) / 10;
    const gain = Math.round((0.03 + norm * 0.045) * 1000) / 1000;
    return { active: true, kind: 'sink', freqHz, pulseHz: 0, gain };
  }
  return { active: false, kind: 'silent', freqHz: 0, pulseHz: 0, gain: 0 };
}

function hashCell(seed: number, cx: number, cu: number): number {
  let h = (seed ^ Math.imul(cx | 0, 0x27d4_eb2d) ^ Math.imul(cu | 0, 0x1656_67b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85eb_ca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2_ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Deterministically locates the nearest ring-seeded landmark beacon around `pos` on a 1,200 m
 * ring-aligned grid using full circumferential `worldS = (pos.ts0 ?? 0) * 64 + pos.s` and
 * wrap-safe shortest-arc distance across `spec.circumferenceM` (zero `@arcward/worldgen` import).
 */
export function findNearestRingLandmark(
  spec:
    | (Pick<RingSpec, 'seed' | 'widthM'> & { readonly circumferenceM?: number })
    | null
    | undefined,
  pos: Pick<RingPos, 's' | 'u'> & { readonly ts0?: number },
): LandmarkTarget {
  const seed =
    typeof spec?.seed === 'bigint' ? Number(spec.seed & 0xffff_ffffn) >>> 0 : 0x4a7c_19e3;
  const rawCirc =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM >= 1_200
      ? spec.circumferenceM
      : 0;
  const cellsAround = rawCirc > 0 ? Math.max(2, Math.round(rawCirc / 1_200)) : 0;
  const cellM = cellsAround > 0 ? rawCirc / cellsAround : 1_200;
  const halfW =
    typeof spec?.widthM === 'number' && Number.isFinite(spec.widthM) && spec.widthM > 0
      ? spec.widthM * 0.45
      : 100_000;
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const localS = Number.isFinite(pos.s) ? pos.s : 0;
  const rawWorldS = ts0 * 64 + localS;
  const curS = rawCirc > 0 ? ((rawWorldS % rawCirc) + rawCirc) % rawCirc : rawWorldS;
  const curU = Number.isFinite(pos.u) ? pos.u : 0;
  const baseCs = Math.floor(curS / cellM);
  const baseCu = Math.floor(curU / cellM);

  let bestDistSq = Number.POSITIVE_INFINITY;
  let bestTarget: LandmarkTarget | null = null;

  for (let dsCell = -1; dsCell <= 1; dsCell++) {
    for (let duCell = -1; duCell <= 1; duCell++) {
      const csRaw = baseCs + dsCell;
      const cs = cellsAround > 0 ? ((csRaw % cellsAround) + cellsAround) % cellsAround : csRaw;
      const cu = baseCu + duCell;
      const h1 = hashCell(seed, cs, cu);
      const h2 = hashCell(seed ^ 0x9e37_79b9, cs, cu);
      const lx = (cs + 0.15 + (h1 / 0xffff_ffff) * 0.7) * cellM;
      const luRaw = (cu + 0.15 + (h2 / 0xffff_ffff) * 0.7) * cellM;
      const lu = Math.max(-halfW, Math.min(halfW, luRaw));
      let dS = lx - curS;
      if (rawCirc > 0) {
        if (dS > rawCirc * 0.5) dS -= rawCirc;
        else if (dS < -rawCirc * 0.5) dS += rawCirc;
      }
      const dU = lu - curU;
      const distSq = dS * dS + dU * dU;
      if (distSq >= 25 && distSq < bestDistSq) {
        bestDistSq = distSq;
        const label = LANDMARK_NAMES[h1 % LANDMARK_NAMES.length] ?? 'Ridge Beacon';
        bestTarget = {
          label,
          bearingRad: Math.atan2(dU, dS),
          distanceM: Math.round(Math.sqrt(distSq)),
          s: lx,
          u: lu,
        };
      }
    }
  }

  return (
    bestTarget ?? {
      label: 'Ridge Beacon',
      bearingRad: 0,
      distanceM: 600,
      s: curS + 600,
      u: curU,
    }
  );
}

/**
 * Creates a zero-sample Web Audio synthesizer for cardinal ticks, stereo-panned landmark bells,
 * and airborne glide variometer tones. Never closes a shared `BaseAudioContext` on `stop()`.
 */
export function createSpatialAudioCompassSynth(
  opts: CreateSpatialAudioCompassSynthOptions = {},
): SpatialAudioCompassSynth {
  let ctx: BaseAudioContext | null = opts.context ?? null;
  const ownsContext = opts.context === undefined || opts.context === null;
  let stopped = false;

  // Persistent gentle variometer nodes (lazily created only when airborne & active).
  let varioOsc: OscillatorNode | null = null;
  let varioGain: GainNode | null = null;
  let varioLfo: OscillatorNode | null = null;
  let varioLfoDepth: GainNode | null = null;
  const activeOneShots = new Set<OscillatorNode>();

  const getDest = (): AudioNode | null => {
    if (!ctx) return null;
    return opts.destination ?? ctx.destination ?? null;
  };

  const ensureContext = (): BaseAudioContext | null => {
    if (stopped) return null;
    if (ctx) return ctx;
    if (typeof opts.createContext === 'function') {
      try {
        ctx = opts.createContext();
      } catch {
        ctx = null;
      }
      return ctx;
    }
    const g = globalThis as { AudioContext?: new () => AudioContext };
    if (typeof g.AudioContext === 'function') {
      try {
        ctx = new g.AudioContext();
      } catch {
        ctx = null;
      }
    }
    return ctx;
  };

  const stopVarioNodes = (): void => {
    if (varioLfo) {
      try {
        varioLfo.stop();
        varioLfo.disconnect();
      } catch {
        // Ignore already-stopped node.
      }
      varioLfo = null;
    }
    if (varioLfoDepth) {
      try {
        varioLfoDepth.disconnect();
      } catch {
        // Ignore disconnect error.
      }
      varioLfoDepth = null;
    }
    if (varioOsc) {
      try {
        varioOsc.stop();
        varioOsc.disconnect();
      } catch {
        // Ignore already-stopped node.
      }
      varioOsc = null;
    }
    if (varioGain) {
      try {
        varioGain.disconnect();
      } catch {
        // Ignore disconnect error.
      }
      varioGain = null;
    }
  };

  const playTone = (
    freqHz: number,
    durationS: number,
    peakGain: number,
    pan: number,
    harmonicRatio = 0,
  ): boolean => {
    if (stopped || !ctx || peakGain <= 0.0005) return false;
    const dest = getDest();
    if (
      !dest ||
      typeof ctx.createOscillator !== 'function' ||
      typeof ctx.createGain !== 'function'
    ) {
      return false;
    }
    const now = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
    try {
      const env = ctx.createGain();
      env.gain.setValueAtTime?.(0.0001, now);
      env.gain.linearRampToValueAtTime?.(peakGain, now + 0.008);
      env.gain.exponentialRampToValueAtTime?.(0.0001, now + durationS);

      let outNode: AudioNode = env;
      if (typeof ctx.createStereoPanner === 'function') {
        const panner = ctx.createStereoPanner();
        if (panner.pan) panner.pan.value = Math.max(-1, Math.min(1, pan));
        env.connect(panner);
        outNode = panner;
      }
      outNode.connect(dest);

      const osc = ctx.createOscillator();
      osc.type = 'sine';
      if (osc.frequency) osc.frequency.value = freqHz;
      osc.connect(env);
      activeOneShots.add(osc);
      osc.onended = () => {
        activeOneShots.delete(osc);
        try {
          osc.disconnect();
          env.disconnect();
          if (outNode !== env) outNode.disconnect();
        } catch {
          // Ignore teardown errors.
        }
      };
      osc.start(now);
      osc.stop(now + durationS + 0.015);

      if (harmonicRatio > 1) {
        const overtone = ctx.createOscillator();
        const overGain = ctx.createGain();
        overtone.type = 'triangle';
        if (overtone.frequency) overtone.frequency.value = freqHz * harmonicRatio;
        const overEnd = now + durationS * 0.72;
        if (overGain.gain) {
          if (
            typeof overGain.gain.setValueAtTime === 'function' &&
            typeof overGain.gain.exponentialRampToValueAtTime === 'function'
          ) {
            overGain.gain.setValueAtTime(0.28, now);
            overGain.gain.exponentialRampToValueAtTime(0.0001, overEnd);
          } else {
            overGain.gain.value = 0.28;
          }
        }
        overtone.connect(overGain);
        overGain.connect(env);
        activeOneShots.add(overtone);
        overtone.onended = () => {
          activeOneShots.delete(overtone);
          try {
            overtone.disconnect();
            overGain.disconnect();
          } catch {
            // Ignore teardown errors.
          }
        };
        overtone.start(now);
        overtone.stop(overEnd + 0.015);
      }
      return true;
    } catch {
      return false;
    }
  };

  return {
    get hasContext(): boolean {
      return ctx !== null && !stopped;
    },
    unlock(): void {
      if (stopped) return;
      const c = ensureContext();
      if (c && 'resume' in c && typeof (c as AudioContext).resume === 'function') {
        void Promise.resolve((c as AudioContext).resume()).catch(() => {});
      }
    },
    playCardinalTick(cardinal, params): boolean {
      if (stopped || params.muted || params.gain <= 0) return false;
      const peak = Math.min(0.16, 0.11 * Math.max(0, Math.min(1.5, params.gain)));
      return playTone(cardinal.freqHz, 0.065, peak, 0, 0);
    },
    playLandmarkPing(relativeAzimuthRad, distanceM, params) {
      const pan = bearingToStereoPan(relativeAzimuthRad, params.mono);
      const freqHz = landmarkDistanceToPitchHz(distanceM);
      if (stopped || params.muted || params.gain <= 0) {
        return { played: false, pan, freqHz };
      }
      const peak = Math.min(0.2, 0.16 * Math.max(0, Math.min(1.5, params.gain)));
      const played = playTone(freqHz, 0.36, peak, pan, 2.0);
      return { played, pan, freqHz };
    },
    updateVariometer(aglM, climbMps, enabled, params): VariometerCueState {
      const cue =
        !enabled || stopped || params.muted || params.gain <= 0
          ? ({ active: false, kind: 'silent', freqHz: 0, pulseHz: 0, gain: 0 } as const)
          : computeVariometerCue(aglM, climbMps, params.reducedMotion);

      if (!cue.active || !ctx) {
        if (varioGain && ctx) {
          const now = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
          try {
            varioGain.gain.setTargetAtTime?.(0, now, 0.04);
          } catch {
            varioGain.gain.value = 0;
          }
        }
        return cue;
      }

      const dest = getDest();
      if (
        !dest ||
        typeof ctx.createOscillator !== 'function' ||
        typeof ctx.createGain !== 'function'
      ) {
        return cue;
      }

      const now = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
      const targetGain = Math.min(0.14, cue.gain * Math.max(0, Math.min(1.5, params.gain)));

      if (!varioOsc || !varioGain) {
        try {
          varioGain = ctx.createGain();
          varioGain.gain.value = 0;
          varioGain.connect(dest);

          varioOsc = ctx.createOscillator();
          varioOsc.type = 'sine';
          varioOsc.frequency.value = cue.freqHz;
          varioOsc.connect(varioGain);
          varioOsc.start(now);
        } catch {
          stopVarioNodes();
          return cue;
        }
      }

      try {
        varioOsc.frequency.setTargetAtTime?.(cue.freqHz, now, 0.035);
        varioGain.gain.setTargetAtTime?.(targetGain, now, 0.045);

        if (cue.pulseHz > 0) {
          if (!varioLfo || !varioLfoDepth) {
            varioLfo = ctx.createOscillator();
            varioLfoDepth = ctx.createGain();
            varioLfo.type = 'sine';
            varioLfo.frequency.value = cue.pulseHz;
            varioLfoDepth.gain.value = 0;
            varioLfoDepth.gain.setTargetAtTime?.(targetGain * 0.45, now, 0.03);
            varioLfo.connect(varioLfoDepth);
            varioLfoDepth.connect(varioGain.gain);
            varioLfo.start(now);
          } else {
            varioLfo.frequency.setTargetAtTime?.(cue.pulseHz, now, 0.05);
            varioLfoDepth.gain.setTargetAtTime?.(targetGain * 0.45, now, 0.05);
          }
        } else if (varioLfo || varioLfoDepth) {
          const stoppingLfo = varioLfo;
          const stoppingDepth = varioLfoDepth;
          varioLfo = null;
          varioLfoDepth = null;
          try {
            stoppingDepth?.gain.setTargetAtTime?.(0, now, 0.02);
            if (stoppingLfo) {
              stoppingLfo.onended = () => {
                try {
                  stoppingLfo.disconnect();
                  stoppingDepth?.disconnect();
                } catch {
                  // Ignore stop cleanup error.
                }
              };
              stoppingLfo.stop(now + 0.09);
            } else {
              stoppingDepth?.disconnect();
            }
          } catch {
            try {
              stoppingLfo?.stop();
              stoppingLfo?.disconnect();
              stoppingDepth?.disconnect();
            } catch {
              // Ignore stop error.
            }
          }
        }
      } catch {
        // Isolate Web Audio param errors.
      }

      return cue;
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      stopVarioNodes();
      for (const osc of Array.from(activeOneShots)) {
        try {
          osc.stop();
          osc.disconnect();
        } catch {
          // Ignore already-stopped one-shot oscillator.
        }
      }
      activeOneShots.clear();
      // Only close an AudioContext that we created ourselves; NEVER close a shared AudioContext!
      if (
        ownsContext &&
        ctx &&
        'close' in ctx &&
        typeof (ctx as AudioContext).close === 'function'
      ) {
        void Promise.resolve((ctx as AudioContext).close()).catch(() => {});
      }
      ctx = null;
    },
  };
}

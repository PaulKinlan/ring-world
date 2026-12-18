// A bird stays in one place for a phrase. Insects answer in short trains,
// with stretches of silence between them. All time is measured in audio frames.
import { nextXorshift32 } from '../dsp-wasm/dsp-shared.ts';
import {
  NSVF_AUX_ACTIVE,
  NSVF_AUX_DECAY,
  NSVF_AUX_ENV,
  NSVF_AUX_INC,
  NSVF_AUX_PANL,
  NSVF_AUX_PANR,
  NSVF_AUX_PHASE,
  NSVF_AUX_SWEEP,
  NSVF_AUX_TARGET,
} from '../dsp-wasm/noise-svf-simd/index.ts';

export class FieldCalls {
  readonly #sr: number;
  #seed = 1;
  #rest = 0;
  #notes = 0;
  #pitch = 0;
  #angle = 0;
  #insectTime = 0;
  #period = 0;
  #train = 0;
  #side = 0;
  #level = 0;
  #attack = 0;
  #slot = 0;
  #release = 0;

  constructor(sampleRate: number) {
    this.#sr = sampleRate;
  }

  #random(): number {
    this.#seed = nextXorshift32(this.#seed);
    return (this.#seed >>> 0) / 0x1_0000_0000;
  }

  reset(seed: number, distant: boolean): void {
    this.#seed = (seed ^ (distant ? 0x531d43ad : 0x671b80cf)) >>> 0 || 1;
    this.#rest = this.#sr * (distant ? 1.35 + 1.1 * this.#random() : 0.22 + 0.24 * this.#random());
    this.#notes = 0;
    this.#attack = 0;
    this.#insectTime = distant ? -this.#sr * 0.16 : 0;
    this.#train = 0;
    this.#side = this.#random() < 0.5 ? 0 : 1;
  }

  insects(
    f32: Float32Array,
    first: number,
    frames: number,
    activity: number,
    reduced: boolean,
  ): void {
    // Only one carrier at a time. Avoid a continuous, beating two-tone whistle.
    let gain = 0;
    if (activity > 0 && frames > 0) {
      this.#insectTime += frames;
      if (this.#insectTime >= this.#train) {
        if (this.#train > 0) {
          this.#insectTime = -this.#sr * (1.4 + 4.8 * this.#random()) * (reduced ? 1.6 : 1);
          this.#train = 0;
        } else {
          this.#period = this.#sr * (0.095 + 0.052 * this.#random()) * (reduced ? 1.5 : 1);
          this.#train = this.#period * (3 + Math.floor(4 * this.#random()));
          this.#level = 0.035 + 0.022 * this.#random();
          this.#side = 1 - this.#side;
        }
      }
      if (this.#insectTime >= 0) {
        const phase = (this.#insectTime % this.#period) / this.#period;
        const pulse = Math.sin(Math.PI * Math.min(1, phase / 0.74));
        gain = activity * this.#level * pulse * pulse;
      }
    }
    f32[NSVF_AUX_TARGET + first] = this.#side === 0 ? gain : 0;
    f32[NSVF_AUX_TARGET + first + 1] = this.#side === 1 ? gain : 0;
  }

  birds(
    i32: Int32Array,
    f32: Float32Array,
    first: number,
    frames: number,
    activity: number,
    reduced: boolean,
    pitchScale: number,
  ): void {
    // A short attack before the exponential tail avoids a hard oscillator onset.
    if (this.#attack > 0) {
      this.#attack -= frames;
      if (this.#attack <= 0) {
        f32[NSVF_AUX_TARGET + this.#slot] = -1;
        f32[NSVF_AUX_DECAY + this.#slot] = this.#release;
      }
    }
    if (activity <= 0.02) {
      if (this.#notes > 0) {
        this.#notes = 0;
        this.#rest = this.#sr * 2;
      }
      return;
    }
    this.#rest -= frames;
    if (this.#rest > 0) return;
    const slot = i32[NSVF_AUX_ACTIVE + first] === 0 ? first : first + 1;
    if (i32[NSVF_AUX_ACTIVE + slot] !== 0) return;
    if (this.#notes === 0) {
      this.#notes = this.#random() < 0.65 ? 2 : 1;
      this.#pitch = (1250 + 1050 * this.#random()) * pitchScale;
      this.#angle = ((0.22 + 0.56 * this.#random()) * Math.PI) / 2;
    }
    const answer = --this.#notes === 0;
    const duration = (0.105 + 0.075 * this.#random()) * this.#sr;
    const hz = this.#pitch * (answer ? 0.9 + 0.07 * this.#random() : 1);
    i32[NSVF_AUX_ACTIVE + slot] = -1;
    f32[NSVF_AUX_PHASE + slot] = 0;
    f32[NSVF_AUX_INC + slot] = Math.min(0.35, hz / this.#sr);
    f32[NSVF_AUX_SWEEP + slot] = Math.exp((answer ? -0.15 : 0.11) / duration);
    f32[NSVF_AUX_ENV + slot] = 0;
    f32[NSVF_AUX_TARGET + slot] = (answer ? 0.044 : 0.061) * activity;
    f32[NSVF_AUX_DECAY + slot] = 1 - Math.exp(-1 / (0.004 * this.#sr));
    f32[NSVF_AUX_PANL + slot] = Math.cos(this.#angle);
    f32[NSVF_AUX_PANR + slot] = Math.sin(this.#angle);
    this.#slot = slot;
    this.#attack = 0.012 * this.#sr;
    this.#release = Math.exp(-4.8 / duration);
    this.#rest =
      this.#sr *
      (answer
        ? (3.5 + 5 * this.#random() + 3 * (1 - activity)) * (reduced ? 1.8 : 1)
        : 0.19 + 0.12 * this.#random());
  }
}

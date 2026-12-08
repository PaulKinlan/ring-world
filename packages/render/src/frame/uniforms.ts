// Fills core's 528-byte FrameUniforms block for one frame (M1 base plus M1.5 temporal, sizing,
// exposure, wind and art-dial tail). One object, reused every frame: nothing here allocates
// after construction.
import {
  ART_DIAL_DEFAULTS,
  FRAME_UNIFORM_FLOATS,
  type FrameUniformValues,
  LIGHT_BLOCK_FLOATS,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
  writeFrameUniforms,
} from '@arcward/core';
import { applyJitter, buildPrevViewProj, invert, mat4, viewProjection } from './camera.ts';
import { TELEPORT_RESET_M } from './hifi-hooks.ts';
import { deltaAlong, ringFraction } from './view.ts';

type V4 = [number, number, number, number];

export interface UniformInputs {
  view: ViewState;
  ring: RingSpec | null;
  /** Camera minus floating origin, metres (s, u, h). */
  toCamera: Float64Array;
  /** Internal drawing width in px (size of `colorView` and `depthView`). */
  width: number;
  /** Internal drawing height in px (size of `colorView` and `depthView`). */
  height: number;
  /** Output width in px after upscaling (defaults to `width`). */
  outputWidth?: number;
  /** Output height in px after upscaling (defaults to `height`). */
  outputHeight?: number;
  /** Sub-pixel NDC jitter applied to `viewProj` as `clip.xy += jitter.xy * clip.w` (default 0). */
  jitterX?: number;
  jitterY?: number;
  frameIndex: number;
  exposure: number;
  /** User exposure compensation in EV stops (default 0). */
  exposureCompensationStops?: number;
  /** Camera-relative position to cloud shadow UV matrix (defaults to identity). */
  cloudShadow?: ArrayLike<number>;
  /** Wind velocity along +s/+u (m/s), gust strength 0..1, wind time (s). */
  wind?: readonly [number, number, number, number];
  /** Art-dial multipliers: hazeScale, archBrightness, bloom, grain (defaults to all 1). */
  artDials?: readonly [number, number, number, number];
  /** Forces `prevViewProj` to match the current unjittered `viewProj` (no cross-frame reprojection). */
  resetHistory?: boolean;
}

/**
 * Fills the light part of the uniforms (sunDir, sunColor, the light block and the time
 * vector). @arcward/light provides the real one (`lightUniforms`) when its task lands;
 * until then `defaultLight` gives a fixed overhead star.
 */
export type LightFill = (
  ring: RingSpec,
  view: ViewState,
  sunDir: V4,
  sunColor: V4,
  light: Float32Array,
  time: V4,
  repairedMask?: number,
) => void;

/** A star straight overhead, white, fully visible. Time is the sim's game time. */
export const defaultLight: LightFill = (ring, view, sunDir, sunColor, light, time) => {
  sunDir[0] = 0;
  sunDir[1] = 0;
  sunDir[2] = 1;
  sunDir[3] = 1;
  const c = ring.star.colorRGB;
  sunColor[0] = c[0];
  sunColor[1] = c[1];
  sunColor[2] = c[2];
  sunColor[3] = ring.star.angularRadiusRad;
  light.fill(0);
  time[0] = view.timeS;
  time[1] = 0.5;
};

export class FrameUniformWriter {
  /** The bytes to upload: FRAME_UNIFORMS_BYTES (528 bytes). */
  readonly data = new Float32Array(FRAME_UNIFORM_FLOATS);
  /** Jittered camera-relative view-projection matrix for this frame. */
  readonly viewProj = mat4();
  /** Unjittered camera-relative view-projection matrix for this frame. */
  readonly unjitteredViewProj = mat4();
  readonly invViewProj = mat4();
  /** Maps this frame's camera-relative position into last frame's unjittered clip space. */
  readonly prevViewProj = mat4();
  /** True after the most recent `write()` reset temporal history (ring change, teleport, or flag). */
  teleported = false;
  /** Active 24-bit repaired Scheme C artificial-light segment bitmask (#264). */
  artificialRepairs = 0;
  lightFill: LightFill = defaultLight;

  readonly #prevUnjitteredVP = mat4();
  readonly #values: FrameUniformValues & {
    originToCamera: V4;
    ring: V4;
    cameraRing: V4;
    sunDir: V4;
    sunColor: V4;
    viewport: V4;
    time: V4;
    jitter: V4;
    internalSize: V4;
    outputSize: V4;
    exposure: V4;
    wind: V4;
    artDials: V4;
  };
  readonly #light = new Float32Array(LIGHT_BLOCK_FLOATS);
  #hasPrev = false;
  #prevRing: RingSpec | null = null;
  #prevTs0 = 0;
  #prevS = 0;
  #prevU = 0;
  #prevH = 0;
  #prevJitterX = 0;
  #prevJitterY = 0;
  #prevExposure = 1;

  constructor() {
    this.#values = {
      viewProj: this.viewProj,
      invViewProj: this.invViewProj,
      originToCamera: [0, 0, 0, 0],
      ring: [0, 0, 0, 0],
      cameraRing: [0, 0, 0, 0],
      sunDir: [0, 0, 1, 1],
      sunColor: [1, 1, 1, 0],
      light: this.#light,
      viewport: [1, 1, 1, 1],
      time: [0, 0, 0, 1],
      prevViewProj: this.prevViewProj,
      cloudShadow: undefined,
      jitter: [0, 0, 0, 0],
      internalSize: [1, 1, 1, 1],
      outputSize: [1, 1, 1, 1],
      exposure: [1, 1, 0, 0],
      wind: [0, 0, 0, 0],
      artDials: [...ART_DIAL_DEFAULTS],
    };
  }

  /** Reused 4-tuple `[hazeScale, archBrightness, bloom, grain]` from the latest `write()`. */
  get artDials(): readonly [number, number, number, number] {
    return this.#values.artDials;
  }

  /** Drops stored previous-frame camera state so the next `write()` outputs zero motion. */
  resetHistory(): void {
    this.#hasPrev = false;
    this.#prevJitterX = 0;
    this.#prevJitterY = 0;
  }

  write(i: UniformInputs): Float32Array {
    const v = this.#values;
    const w = Math.max(1, i.width);
    const h = Math.max(1, i.height);
    const ow = Math.max(1, i.outputWidth ?? w);
    const oh = Math.max(1, i.outputHeight ?? h);
    const jx = i.jitterX ?? 0;
    const jy = i.jitterY ?? 0;
    const ring = i.ring;

    viewProjection(i.view.yaw, i.view.pitch, i.view.fovRad, w / h, this.unjitteredViewProj);
    if (jx !== 0 || jy !== 0) {
      applyJitter(this.unjitteredViewProj, jx, jy, this.viewProj);
    } else {
      this.viewProj.set(this.unjitteredViewProj);
    }
    invert(this.viewProj, this.invViewProj);

    const ringChanged = this.#hasPrev && ring !== this.#prevRing;
    let dx = 0;
    let dy = 0;
    let dz = 0;
    let jumped = false;
    if (this.#hasPrev && !ringChanged && !i.resetHistory) {
      dx = ring
        ? deltaAlong(this.#prevTs0, this.#prevS, i.view.ts0, i.view.s, ring.circumferenceM)
        : (i.view.ts0 - this.#prevTs0) * TILE_BASE_M + (i.view.s - this.#prevS);
      dy = i.view.u - this.#prevU;
      dz = i.view.h - this.#prevH;
      jumped = Math.hypot(dx, dy, dz) > TELEPORT_RESET_M;
    }

    const reset = !this.#hasPrev || ringChanged || jumped || !!i.resetHistory;
    this.teleported = this.#hasPrev && (ringChanged || jumped || !!i.resetHistory);
    if (reset) {
      this.prevViewProj.set(this.unjitteredViewProj);
      v.jitter[2] = 0;
      v.jitter[3] = 0;
    } else {
      buildPrevViewProj(
        this.#prevUnjitteredVP,
        dx,
        dy,
        dz,
        this.prevViewProj,
        ring ? Math.max(1000, ring.radiusM) : Number.POSITIVE_INFINITY,
        i.view.h,
      );
      v.jitter[2] = this.#prevJitterX;
      v.jitter[3] = this.#prevJitterY;
    }
    v.jitter[0] = jx;
    v.jitter[1] = jy;

    v.originToCamera[0] = i.toCamera[0] ?? 0;
    v.originToCamera[1] = i.toCamera[1] ?? 0;
    v.originToCamera[2] = i.toCamera[2] ?? 0;
    // Height above ground needs the terrain; until render-terrain provides it this is the
    // height above the foundation datum.
    v.originToCamera[3] = i.view.h;

    v.viewport[0] = w;
    v.viewport[1] = h;
    v.viewport[2] = 1 / w;
    v.viewport[3] = 1 / h;
    v.internalSize[0] = w;
    v.internalSize[1] = h;
    v.internalSize[2] = 1 / w;
    v.internalSize[3] = 1 / h;
    v.outputSize[0] = ow;
    v.outputSize[1] = oh;
    v.outputSize[2] = 1 / ow;
    v.outputSize[3] = 1 / oh;

    if (ring) {
      v.ring[0] = ring.radiusM;
      v.ring[1] = ring.widthM;
      v.ring[2] = ring.rimWallHeightM;
      v.ring[3] = ring.gravityG;
      const f = ringFraction(i.view.ts0, i.view.s, ring.circumferenceM);
      v.cameraRing[0] = f * 2 * Math.PI;
      v.cameraRing[1] = i.view.u;
      v.cameraRing[2] = i.view.h;
      v.cameraRing[3] = f;
      this.lightFill(
        ring,
        i.view,
        v.sunDir,
        v.sunColor,
        this.#light,
        v.time,
        this.artificialRepairs,
      );
    } else {
      v.time[0] = i.view.timeS;
    }
    v.time[2] = i.frameIndex % 16777216; // stays exact in float32
    v.time[3] = i.exposure;

    v.exposure[0] = i.exposure;
    v.exposure[1] = reset ? i.exposure : this.#prevExposure;
    v.exposure[2] = i.exposureCompensationStops ?? 0;
    v.exposure[3] = 0;

    v.cloudShadow = i.cloudShadow;
    const wind = i.wind;
    if (wind) {
      v.wind[0] = wind[0];
      v.wind[1] = wind[1];
      v.wind[2] = wind[2];
      v.wind[3] = wind[3];
    } else {
      v.wind[0] = 0;
      v.wind[1] = 0;
      v.wind[2] = 0;
      v.wind[3] = 0;
    }
    const dials = i.artDials ?? ART_DIAL_DEFAULTS;
    v.artDials[0] = dials[0];
    v.artDials[1] = dials[1];
    v.artDials[2] = dials[2];
    v.artDials[3] = dials[3];

    writeFrameUniforms(v, this.data);

    this.#prevUnjitteredVP.set(this.unjitteredViewProj);
    this.#prevRing = ring;
    this.#prevTs0 = i.view.ts0;
    this.#prevS = i.view.s;
    this.#prevU = i.view.u;
    this.#prevH = i.view.h;
    this.#prevJitterX = jx;
    this.#prevJitterY = jy;
    this.#prevExposure = i.exposure;
    this.#hasPrev = true;
    return this.data;
  }
}

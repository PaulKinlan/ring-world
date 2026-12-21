// Fills core's 560-byte FrameUniforms block for one frame (M1 base plus M1.5 temporal, sizing,
// exposure, wind, art-dial and season-look tail). One object, reused every frame: nothing here allocates
// after construction.
import {
  ART_DIAL_DEFAULTS,
  FRAME_UNIFORM_FLOATS,
  type FrameUniformValues,
  LIGHT_BLOCK_FLOATS,
  NEUTRAL_SEASON_LOOK,
  type RingSpec,
  type SeasonLook,
  TILE_BASE_M,
  type ViewState,
  writeFrameUniforms,
} from '@arcward/core';
import { applyJitter, buildPrevViewProj, invert, mat4, viewProjection } from './camera.ts';
import { TELEPORT_RESET_M } from './hifi-hooks.ts';
import { deltaAlong, ringFraction } from './view.ts';

type V4 = [number, number, number, number];

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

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
  /**
   * Season look at the camera's place (62), already sanitised (`Renderer.setSeasonLook` does
   * that). Defaults to `NEUTRAL_SEASON_LOOK`, today's look.
   */
  season?: Readonly<SeasonLook>;
  /** Subtle camera bank roll in radians around the forward look axis (default 0). */
  rollRad?: number;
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
  /** The bytes to upload: FRAME_UNIFORMS_BYTES (560 bytes). */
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
  /** HDR headroom as a multiple of standard white, 1..4 (42-hdr-sky). 1 or less: off. */
  hdrHeadroom = 1;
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
    const w = Math.max(1, finiteOr(i.width, 1));
    const h = Math.max(1, finiteOr(i.height, 1));
    const ow = Math.max(1, finiteOr(i.outputWidth, w));
    const oh = Math.max(1, finiteOr(i.outputHeight, h));
    const jx = finiteOr(i.jitterX, 0);
    const jy = finiteOr(i.jitterY, 0);
    const ring = i.ring;
    const rawExposure = finiteOr(i.exposure, 1);
    const exposure = rawExposure > 0 ? Math.min(rawExposure, 65504) : 1;
    const camTs0 = finiteOr(i.view.ts0, 0);
    const camS = finiteOr(i.view.s, 0);
    const camU = finiteOr(i.view.u, 0);
    const camH = finiteOr(i.view.h, 0);
    const yaw = finiteOr(i.view.yaw, 0);
    const pitch = finiteOr(i.view.pitch, 0);
    const fovRad = finiteOr(i.view.fovRad, 1.2);
    const rollRad = finiteOr(i.rollRad, 0);

    viewProjection(yaw, pitch, fovRad, w / h, this.unjitteredViewProj, rollRad);

    const ringChanged = this.#hasPrev && ring !== this.#prevRing;
    let dx = 0;
    let dy = 0;
    let dz = 0;
    let jumped = false;
    if (this.#hasPrev && !ringChanged && !i.resetHistory) {
      const validCirc =
        ring !== null && Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0;
      dx = validCirc
        ? deltaAlong(this.#prevTs0, this.#prevS, camTs0, camS, ring.circumferenceM)
        : (camTs0 - this.#prevTs0) * TILE_BASE_M + (camS - this.#prevS);
      dy = camU - this.#prevU;
      dz = camH - this.#prevH;
      const dist = Math.hypot(dx, dy, dz);
      jumped = !Number.isFinite(dist) || dist > TELEPORT_RESET_M;
    }

    const reset = !this.#hasPrev || ringChanged || jumped || !!i.resetHistory;
    this.teleported = this.#hasPrev && (ringChanged || jumped || !!i.resetHistory);
    // Zero sub-pixel jitter on temporal-reset frames so discarded history never boils by +/-0.5 px.
    const suppressJitter = this.teleported || i.resetHistory;
    const effJx = suppressJitter ? 0 : jx;
    const effJy = suppressJitter ? 0 : jy;
    if (effJx !== 0 || effJy !== 0) {
      applyJitter(this.unjitteredViewProj, effJx, effJy, this.viewProj);
    } else {
      this.viewProj.set(this.unjitteredViewProj);
    }
    invert(this.viewProj, this.invViewProj);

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
        ring && Number.isFinite(ring.radiusM) && ring.radiusM > 0
          ? Math.max(1000, ring.radiusM)
          : Number.POSITIVE_INFINITY,
        camH,
      );
      v.jitter[2] = this.#prevJitterX;
      v.jitter[3] = this.#prevJitterY;
    }
    v.jitter[0] = effJx;
    v.jitter[1] = effJy;

    v.originToCamera[0] = finiteOr(i.toCamera[0], 0);
    v.originToCamera[1] = finiteOr(i.toCamera[1], 0);
    v.originToCamera[2] = finiteOr(i.toCamera[2], 0);
    // Height above ground needs the terrain; until render-terrain provides it this is the
    // height above the foundation datum.
    v.originToCamera[3] = camH;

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
      v.ring[0] = finiteOr(ring.radiusM, 0);
      v.ring[1] = finiteOr(ring.widthM, 0);
      v.ring[2] = finiteOr(ring.rimWallHeightM, 0);
      v.ring[3] = finiteOr(ring.gravityG, 0);
      const validCirc = Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0;
      const f = validCirc ? ringFraction(camTs0, camS, ring.circumferenceM) : 0;
      v.cameraRing[0] = f * 2 * Math.PI;
      v.cameraRing[1] = camU;
      v.cameraRing[2] = camH;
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
      v.ring[0] = 0;
      v.ring[1] = 0;
      v.ring[2] = 0;
      v.ring[3] = 0;
      v.cameraRing[0] = 0;
      v.cameraRing[1] = camU;
      v.cameraRing[2] = camH;
      v.cameraRing[3] = 0;
      this.#light.fill(0);
      v.time[0] = finiteOr(i.view.timeS, 0);
      v.time[1] = 0.5;
    }
    const frameIdx = Math.trunc(finiteOr(i.frameIndex, 0));
    v.time[2] = ((frameIdx % 16777216) + 16777216) % 16777216; // stays exact and non-negative in float32
    v.time[3] = exposure;

    v.exposure[0] = exposure;
    v.exposure[1] = reset ? exposure : this.#prevExposure;
    v.exposure[2] = finiteOr(i.exposureCompensationStops, 0);
    // The hdrHeadroom dial (42-hdr-sky): 0 is off, as before; the tone map reads max(H, 1).
    v.exposure[3] = this.hdrHeadroom > 1 ? Math.min(this.hdrHeadroom, 4) : 0;

    v.cloudShadow = i.cloudShadow;
    const wind = i.wind;
    if (wind) {
      v.wind[0] = finiteOr(wind[0], 0);
      v.wind[1] = finiteOr(wind[1], 0);
      v.wind[2] = finiteOr(wind[2], 0);
      v.wind[3] = finiteOr(wind[3], 0);
    } else {
      v.wind[0] = 0;
      v.wind[1] = 0;
      v.wind[2] = 0;
      v.wind[3] = 0;
    }
    const dials = i.artDials ?? ART_DIAL_DEFAULTS;
    v.artDials[0] = finiteOr(dials[0], ART_DIAL_DEFAULTS[0]);
    v.artDials[1] = finiteOr(dials[1], ART_DIAL_DEFAULTS[1]);
    v.artDials[2] = finiteOr(dials[2], ART_DIAL_DEFAULTS[2]);
    v.artDials[3] = finiteOr(dials[3], ART_DIAL_DEFAULTS[3]);
    v.season = i.season ?? NEUTRAL_SEASON_LOOK;

    writeFrameUniforms(v, this.data);

    this.#prevUnjitteredVP.set(this.unjitteredViewProj);
    this.#prevRing = ring;
    this.#prevTs0 = camTs0;
    this.#prevS = camS;
    this.#prevU = camU;
    this.#prevH = camH;
    this.#prevJitterX = effJx;
    this.#prevJitterY = effJy;
    this.#prevExposure = exposure;
    this.#hasPrev = true;
    return this.data;
  }
}

// Fills core's FrameUniforms block for one frame. One object, reused every frame: nothing
// here allocates after construction.
import {
  FRAME_UNIFORM_FLOATS,
  type FrameUniformValues,
  LIGHT_BLOCK_FLOATS,
  type RingSpec,
  type ViewState,
  writeFrameUniforms,
} from '@arcward/core';
import { invert, mat4, viewProjection } from './camera.ts';
import { ringFraction } from './view.ts';

type V4 = [number, number, number, number];

export interface UniformInputs {
  view: ViewState;
  ring: RingSpec | null;
  /** Camera minus floating origin, metres (s, u, h). */
  toCamera: Float64Array;
  width: number;
  height: number;
  frameIndex: number;
  exposure: number;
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
  /** The bytes to upload: FRAME_UNIFORMS_BYTES. */
  readonly data = new Float32Array(FRAME_UNIFORM_FLOATS);
  readonly viewProj = mat4();
  readonly invViewProj = mat4();
  lightFill: LightFill = defaultLight;
  readonly #values: FrameUniformValues & {
    originToCamera: V4;
    ring: V4;
    cameraRing: V4;
    sunDir: V4;
    sunColor: V4;
    viewport: V4;
    time: V4;
  };
  readonly #light = new Float32Array(LIGHT_BLOCK_FLOATS);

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
    };
  }

  write(i: UniformInputs): Float32Array {
    const v = this.#values;
    const w = Math.max(1, i.width);
    const h = Math.max(1, i.height);
    viewProjection(i.view.yaw, i.view.pitch, i.view.fovRad, w / h, this.viewProj);
    invert(this.viewProj, this.invViewProj);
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
    const ring = i.ring;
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
      this.lightFill(ring, i.view, v.sunDir, v.sunColor, this.#light, v.time);
    } else {
      v.time[0] = i.view.timeS;
    }
    v.time[2] = i.frameIndex % 16777216; // stays exact in float32
    v.time[3] = i.exposure;
    writeFrameUniforms(v, this.data);
    return this.data;
  }
}

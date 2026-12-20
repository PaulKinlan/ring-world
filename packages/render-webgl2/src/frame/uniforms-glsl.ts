// GLSL ES 3.00 (`#version 300 es`) `std140` FrameUniforms block — byte-for-byte identical
// to `@arcward/core`'s 560-byte `FrameUniforms` WGSL layout (`FRAME_UNIFORM_OFFSETS`).
import {
  ART_DIAL_DEFAULTS,
  absS,
  FRAME_UNIFORM_FLOATS,
  type FRAME_UNIFORM_OFFSETS,
  FRAME_UNIFORMS_BYTES,
  type FrameUniformValues,
  floorMod,
  LIGHT_BLOCK_FLOATS,
  NEUTRAL_SEASON_LOOK,
  type RingSpec,
  type SeasonLook,
  type ViewState,
  writeFrameUniforms,
} from '@arcward/core';
import { createLightSample, dayLengthS, lightAtInto, lightUniforms } from '@arcward/light';
import { WebGl2Budgets } from '../context/contract-mirror.ts';
import { webgl2Invert, webgl2Mat4, webgl2ViewProjection } from './camera.ts';

/**
 * `#version 300 es` `layout(std140)` uniform block matching `@arcward/core`'s 560-byte
 * `FrameUniforms` byte-for-byte. Prepend `#version 300 es` and precision qualifiers before
 * including this block in vertex or fragment shaders. Bound at `FRAME_UNIFORMS_UBO_BINDING` (0).
 */
export const FRAME_UNIFORMS_GLSL = /* glsl */ `
layout(std140) uniform FrameUniforms {
  mat4 viewProj;
  mat4 invViewProj;
  vec4 originToCamera;
  vec4 ring;
  vec4 cameraRing;
  vec4 sunDir;
  vec4 sunColor;
  vec4 light[4];
  vec4 viewport;
  vec4 time;
  mat4 prevViewProj;
  mat4 cloudShadow;
  vec4 jitter;
  vec4 internalSize;
  vec4 outputSize;
  vec4 exposure;
  vec4 wind;
  vec4 artDials;
  vec4 season;
  vec4 seasonExtra;
};
`;

export interface GlslUniformFieldSpec {
  readonly name: keyof typeof FRAME_UNIFORM_OFFSETS;
  readonly glslType: 'mat4' | 'vec4' | 'vec4[4]';
  readonly floatOffset: number;
  readonly byteOffset: number;
  readonly floatCount: number;
  readonly byteSize: number;
}

/** Ordered `std140` field table matching `FRAME_UNIFORMS_GLSL` and `FRAME_UNIFORM_OFFSETS`. */
export const FRAME_UNIFORMS_GLSL_FIELDS: readonly GlslUniformFieldSpec[] = [
  {
    name: 'viewProj',
    glslType: 'mat4',
    floatOffset: 0,
    byteOffset: 0,
    floatCount: 16,
    byteSize: 64,
  },
  {
    name: 'invViewProj',
    glslType: 'mat4',
    floatOffset: 16,
    byteOffset: 64,
    floatCount: 16,
    byteSize: 64,
  },
  {
    name: 'originToCamera',
    glslType: 'vec4',
    floatOffset: 32,
    byteOffset: 128,
    floatCount: 4,
    byteSize: 16,
  },
  { name: 'ring', glslType: 'vec4', floatOffset: 36, byteOffset: 144, floatCount: 4, byteSize: 16 },
  {
    name: 'cameraRing',
    glslType: 'vec4',
    floatOffset: 40,
    byteOffset: 160,
    floatCount: 4,
    byteSize: 16,
  },
  {
    name: 'sunDir',
    glslType: 'vec4',
    floatOffset: 44,
    byteOffset: 176,
    floatCount: 4,
    byteSize: 16,
  },
  {
    name: 'sunColor',
    glslType: 'vec4',
    floatOffset: 48,
    byteOffset: 192,
    floatCount: 4,
    byteSize: 16,
  },
  {
    name: 'light',
    glslType: 'vec4[4]',
    floatOffset: 52,
    byteOffset: 208,
    floatCount: 16,
    byteSize: 64,
  },
  {
    name: 'viewport',
    glslType: 'vec4',
    floatOffset: 68,
    byteOffset: 272,
    floatCount: 4,
    byteSize: 16,
  },
  { name: 'time', glslType: 'vec4', floatOffset: 72, byteOffset: 288, floatCount: 4, byteSize: 16 },
  {
    name: 'prevViewProj',
    glslType: 'mat4',
    floatOffset: 76,
    byteOffset: 304,
    floatCount: 16,
    byteSize: 64,
  },
  {
    name: 'cloudShadow',
    glslType: 'mat4',
    floatOffset: 92,
    byteOffset: 368,
    floatCount: 16,
    byteSize: 64,
  },
  {
    name: 'jitter',
    glslType: 'vec4',
    floatOffset: 108,
    byteOffset: 432,
    floatCount: 4,
    byteSize: 16,
  },
  {
    name: 'internalSize',
    glslType: 'vec4',
    floatOffset: 112,
    byteOffset: 448,
    floatCount: 4,
    byteSize: 16,
  },
  {
    name: 'outputSize',
    glslType: 'vec4',
    floatOffset: 116,
    byteOffset: 464,
    floatCount: 4,
    byteSize: 16,
  },
  {
    name: 'exposure',
    glslType: 'vec4',
    floatOffset: 120,
    byteOffset: 480,
    floatCount: 4,
    byteSize: 16,
  },
  {
    name: 'wind',
    glslType: 'vec4',
    floatOffset: 124,
    byteOffset: 496,
    floatCount: 4,
    byteSize: 16,
  },
  {
    name: 'artDials',
    glslType: 'vec4',
    floatOffset: 128,
    byteOffset: 512,
    floatCount: 4,
    byteSize: 16,
  },
  {
    name: 'season',
    glslType: 'vec4',
    floatOffset: 132,
    byteOffset: 528,
    floatCount: 4,
    byteSize: 16,
  },
  {
    name: 'seasonExtra',
    glslType: 'vec4',
    floatOffset: 136,
    byteOffset: 544,
    floatCount: 4,
    byteSize: 16,
  },
] as const;

type MutableV4 = [number, number, number, number];

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

/** Allocation-free per-frame writer producing the 560-byte `FrameUniforms` Float32Array. */
export class WebGl2UniformWriter {
  readonly data = new Float32Array(FRAME_UNIFORM_FLOATS);
  readonly viewProj = webgl2Mat4();
  readonly invViewProj = webgl2Mat4();

  private readonly originToCamera: MutableV4 = [0, 0, 0, 0];
  private readonly ringVec: MutableV4 = [1_000_000, 100_000, 1_000, 1];
  private readonly cameraRing: MutableV4 = [0, 0, 0, 0];
  private readonly sunDir: MutableV4 = [0, 0, 1, 1];
  private readonly sunColor: MutableV4 = [1, 1, 1, 0.0046];
  private readonly lightBlock = new Float32Array(LIGHT_BLOCK_FLOATS);
  private readonly viewport: MutableV4 = [1, 1, 1, 1];
  private readonly outputSize: MutableV4 = [1, 1, 1, 1];
  private readonly timeVec: MutableV4 = [0, 0.5, 0, 1];
  private readonly lightSample = createLightSample();
  private readonly values: FrameUniformValues;

  constructor() {
    this.values = {
      viewProj: this.viewProj,
      invViewProj: this.invViewProj,
      originToCamera: this.originToCamera,
      ring: this.ringVec,
      cameraRing: this.cameraRing,
      sunDir: this.sunDir,
      sunColor: this.sunColor,
      light: this.lightBlock,
      viewport: this.viewport,
      internalSize: this.viewport,
      outputSize: this.outputSize,
      time: this.timeVec,
      artDials: ART_DIAL_DEFAULTS,
      season: NEUTRAL_SEASON_LOOK,
    };
  }

  get byteLength(): number {
    return FRAME_UNIFORMS_BYTES;
  }

  write(
    view: ViewState,
    ring: RingSpec | null,
    internalW: number,
    internalH: number,
    outputW: number,
    outputH: number,
    frameIndex: number,
    repairedMask: number,
    season: Readonly<SeasonLook>,
  ): Float32Array {
    const safeW = Math.max(1, Math.floor(finiteOr(internalW, 1)));
    const safeH = Math.max(1, Math.floor(finiteOr(internalH, 1)));
    const safeOutW = Math.max(1, Math.floor(finiteOr(outputW, safeW)));
    const safeOutH = Math.max(1, Math.floor(finiteOr(outputH, safeH)));

    webgl2ViewProjection(
      view.yaw,
      view.pitch,
      finiteOr(view.fovRad, 1.2),
      safeW / safeH,
      WebGl2Budgets.nearM,
      WebGl2Budgets.farM,
      this.viewProj,
    );
    webgl2Invert(this.viewProj, this.invViewProj);

    this.originToCamera[0] = 0;
    this.originToCamera[1] = 0;
    this.originToCamera[2] = 0;
    this.originToCamera[3] = finiteOr(view.h, 0);

    this.viewport[0] = safeW;
    this.viewport[1] = safeH;
    this.viewport[2] = 1 / safeW;
    this.viewport[3] = 1 / safeH;

    this.outputSize[0] = safeOutW;
    this.outputSize[1] = safeOutH;
    this.outputSize[2] = 1 / safeOutW;
    this.outputSize[3] = 1 / safeOutH;

    const safeTimeS = finiteOr(view.timeS, 0);
    this.timeVec[0] = safeTimeS;
    this.timeVec[1] = 0.5;
    this.timeVec[2] = frameIndex;
    this.timeVec[3] = 1;

    if (ring) {
      const circ = Math.max(1, finiteOr(ring.circumferenceM, 1));
      const sM = finiteOr(absS(view), 0);
      const sNorm = floorMod(sM, circ) / circ;
      const theta = sNorm * Math.PI * 2;
      this.ringVec[0] = finiteOr(ring.radiusM, 1_000_000);
      this.ringVec[1] = finiteOr(ring.widthM, 100_000);
      this.ringVec[2] = finiteOr(ring.rimWallHeightM, 1_000);
      this.ringVec[3] = finiteOr(ring.gravityG, 1);

      this.cameraRing[0] = theta;
      this.cameraRing[1] = finiteOr(view.u, 0);
      this.cameraRing[2] = finiteOr(view.h, 0);
      this.cameraRing[3] = sNorm;

      lightUniforms(ring, safeTimeS, this.lightBlock, repairedMask);
      for (let i = 0; i < this.lightBlock.length; i++) {
        if (!Number.isFinite(this.lightBlock[i])) this.lightBlock[i] = 0;
      }
      lightAtInto(ring, sM, finiteOr(view.u, 0), safeTimeS, this.lightSample, repairedMask);
      this.sunDir[0] = finiteOr(this.lightSample.sunDirLocal[0], 0);
      this.sunDir[1] = finiteOr(this.lightSample.sunDirLocal[1], 0);
      this.sunDir[2] = finiteOr(this.lightSample.sunDirLocal[2], 1);
      this.sunDir[3] = finiteOr(this.lightSample.sunVisible, 1);
      this.sunColor[0] = finiteOr(ring.star.colorRGB[0], 1);
      this.sunColor[1] = finiteOr(ring.star.colorRGB[1], 1);
      this.sunColor[2] = finiteOr(ring.star.colorRGB[2], 1);
      this.sunColor[3] = finiteOr(ring.star.angularRadiusRad, 0.0046);
      const dayLen = dayLengthS(ring);
      if (Number.isFinite(dayLen) && dayLen > 0) {
        this.timeVec[0] = floorMod(safeTimeS, dayLen);
        this.timeVec[1] = this.timeVec[0] / dayLen;
      }
    } else {
      this.lightBlock.fill(0);
      this.sunDir[0] = 0;
      this.sunDir[1] = 0;
      this.sunDir[2] = 1;
      this.sunDir[3] = 1;
      this.sunColor[0] = 1;
      this.sunColor[1] = 1;
      this.sunColor[2] = 1;
      this.sunColor[3] = 0.0046;
      this.cameraRing[0] = 0;
      this.cameraRing[1] = finiteOr(view.u, 0);
      this.cameraRing[2] = finiteOr(view.h, 0);
      this.cameraRing[3] = 0;
    }

    this.values.season = season;
    writeFrameUniforms(this.values, this.data);
    return this.data;
  }
}

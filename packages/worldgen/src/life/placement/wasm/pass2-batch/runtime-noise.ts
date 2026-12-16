// Pass-2 batch noise evaluation, terrace adjustment, and mode-dispatched carving.
import { dcos, dsin } from '@arcward/detmath';
import { type RingContext, TERRACE_STRENGTH } from '../../../../context/ring-context.ts';
import { type CarveSet, carveInSet, emptyWaterInfo } from '../../../../water/carve/valley.ts';
import type { Pass2BatchKernel, Pass2NoiseDualKernel, Pass2NoiseV2Kernel } from './kernel-types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;

const mode0Water = emptyWaterInfo();

/** Evaluates V1/V2 noise + terrace deltas for one Pass-2 stage (`center`/`dx`/`dy`) and applies water carving. */
export function evalNoiseAndCombineStage(
  k: Pass2BatchKernel,
  ctx: RingContext,
  pts: number,
  isDx: boolean,
  isCenter: boolean,
  survCount: number,
  effMode: number,
  carveSet: CarveSet,
  dualNoise: Pass2NoiseDualKernel | null,
  v2Noise: Pass2NoiseV2Kernel | null,
  noWrap: number,
): void {
  const nRidged = k.prepI32[964 >> 2] as number;
  const anyTerrace = k.prepI32[968 >> 2] as number;

  const bandsOut = v2Noise ? v2Noise.inBands : dualNoise ? dualNoise.inBands : k.singleInBands;
  if (isDx) {
    bandsOut.set(k.prepPtBands.subarray(0, pts));
  } else {
    const bandAmp = ctx.builderBandAmp;
    const phaseArr = k.prepPtPhase;
    if (bandAmp === 0) {
      bandsOut.fill(0, 0, pts);
      if (isCenter) k.prepSRowBands.fill(0, 0, pts);
    } else if (isCenter) {
      const rowBands = k.prepSRowBands;
      for (let i = 0; i < pts; i++) {
        const b = dcos(phaseArr[i] as number) * bandAmp;
        bandsOut[i] = b;
        rowBands[i] = b;
      }
    } else {
      for (let i = 0; i < pts; i++) {
        bandsOut[i] = dcos(phaseArr[i] as number) * bandAmp;
      }
    }
  }

  let baseHArr: Float64Array;
  if (v2Noise) {
    k.singleInXB.set(k.prepPtXB.subarray(0, pts));
    k.singleInYB.set(k.prepPtYB.subarray(0, pts));
    k.evalBuilder(pts, ctx.builderPeriodS, noWrap);

    v2Noise.inX.set(k.prepPtXL.subarray(0, pts));
    v2Noise.inY.set(k.prepPtYL.subarray(0, pts));
    v2Noise.inBuilder.set(k.singleOutBuilder.subarray(0, pts));
    v2Noise.inRim.set(k.prepPtRim.subarray(0, pts));
    v2Noise.inAmp.set(k.prepPtAmp.subarray(0, pts));
    v2Noise.inRidgeW.set(k.prepPtRidgeW.subarray(0, pts));
    v2Noise.evalPreTerrace(pts, ctx.localPeriodS, ctx.builderSeaOffset, noWrap);

    baseHArr = v2Noise.outBaseH;
    if (anyTerrace !== 0) {
      const terFlag = k.prepPtTerFlag;
      const terCntArr = k.prepPtTerCount;
      const terW = k.prepPtTerW;
      const terStep = k.prepPtTerStep;
      for (let i = 0; i < pts; i++) {
        if (terFlag[i] === 0) continue;
        let h = baseHArr[i] as number;
        const cnt = terCntArr[i] as number;
        const base4 = i << 2;
        for (let t = 0; t < cnt; t++) {
          const step = terStep[base4 + t] as number;
          h +=
            (terW[base4 + t] as number) *
            (-TERRACE_STRENGTH * (step * INV_TWO_PI) * dsin((TWO_PI * h) / step));
        }
        baseHArr[i] = h;
      }
    }
    v2Noise.evalFineAndFinish(pts, ctx.localPeriodS, noWrap);
  } else {
    let deltaOut: Float64Array;
    if (dualNoise) {
      k.singleInXB.set(k.prepPtXB.subarray(0, pts));
      k.singleInYB.set(k.prepPtYB.subarray(0, pts));
      k.evalBuilder(pts, ctx.builderPeriodS, noWrap);

      dualNoise.inX.set(k.prepPtXL.subarray(0, pts));
      dualNoise.inY.set(k.prepPtYL.subarray(0, pts));
      dualNoise.inBuilder.set(k.singleOutBuilder.subarray(0, pts));
      dualNoise.inRim.set(k.prepPtRim.subarray(0, pts));
      dualNoise.inAmp.set(k.prepPtAmp.subarray(0, pts));
      dualNoise.inRidgeW.set(k.prepPtRidgeW.subarray(0, pts));
      if (anyTerrace !== 0) {
        dualNoise.ptTer.set(k.prepPtTerFlag.subarray(0, pts));
      }
      dualNoise.evalAndCombine(pts, ctx.localPeriodS, ctx.builderSeaOffset, anyTerrace, noWrap);
      baseHArr = dualNoise.outBaseH;
      deltaOut = dualNoise.inTerDelta;
    } else {
      k.singleInX.set(k.prepPtXL.subarray(0, pts));
      k.singleInY.set(k.prepPtYL.subarray(0, pts));
      k.singleInXB.set(k.prepPtXB.subarray(0, pts));
      k.singleInYB.set(k.prepPtYB.subarray(0, pts));
      k.singleInRim.set(k.prepPtRim.subarray(0, pts));
      k.singleInAmp.set(k.prepPtAmp.subarray(0, pts));
      k.singleInRidgeW.set(k.prepPtRidgeW.subarray(0, pts));
      if (anyTerrace !== 0) {
        k.singlePtTer.set(k.prepPtTerFlag.subarray(0, pts));
      }
      if (nRidged > 0) {
        k.singleRidgedIdx.set(k.prepPtRidgedIdx.subarray(0, nRidged));
      }
      k.singleEvalAndCombine(
        pts,
        ctx.localPeriodS,
        ctx.builderPeriodS,
        ctx.builderSeaOffset,
        nRidged,
        anyTerrace,
        noWrap,
      );
      baseHArr = k.singleOutBaseH;
      deltaOut = k.singleInTerDelta;
    }

    if (anyTerrace !== 0) {
      const terFlag = k.prepPtTerFlag;
      const terCntArr = k.prepPtTerCount;
      const terW = k.prepPtTerW;
      const terStep = k.prepPtTerStep;
      for (let i = 0; i < pts; i++) {
        if (terFlag[i] === 0) continue;
        const baseH = baseHArr[i] as number;
        const cnt = terCntArr[i] as number;
        const base4 = i << 2;
        if (cnt === 1 && terW[base4] === 1) {
          const step = terStep[base4] as number;
          deltaOut[i] = -TERRACE_STRENGTH * (step * INV_TWO_PI) * dsin((TWO_PI * baseH) / step);
        } else {
          let td = 0;
          for (let t = 0; t < cnt; t++) {
            const step = terStep[base4 + t] as number;
            td +=
              (terW[base4 + t] as number) *
              (-TERRACE_STRENGTH * (step * INV_TWO_PI) * dsin((TWO_PI * baseH) / step));
          }
          deltaOut[i] = td;
        }
      }
      if (dualNoise) dualNoise.finishTerrace(pts);
      else k.singleFinishTerrace(pts);
    }
  }

  if (effMode === 0) {
    const sArr = k.prepPtSAbs;
    const uArr = k.prepPtU;
    const outH = k.filtPtH;
    if (isCenter) {
      const surfOut = k.filtSSurfM;
      for (let i = 0; i < pts; i++) {
        outH[i] = carveInSet(
          carveSet,
          sArr[i] as number,
          uArr[i] as number,
          baseHArr[i] as number,
          true,
          mode0Water,
        );
        surfOut[i] = mode0Water.surfaceM;
      }
    } else {
      for (let i = 0; i < pts; i++) {
        outH[i] = carveInSet(
          carveSet,
          sArr[i] as number,
          uArr[i] as number,
          baseHArr[i] as number,
          true,
          null,
        );
      }
    }
  } else if (effMode === 1) {
    k.filtPtH.set(baseHArr.subarray(0, pts));
  } else {
    k.gullyInBaseH.set(baseHArr.subarray(0, pts));
    k.gullyInSAbs.set(k.prepPtSAbs.subarray(0, pts));
    k.gullyInU.set(k.prepPtU.subarray(0, pts));
    if (isCenter) {
      k.applyCarveCenter(pts);
      if (effMode === 5) {
        k.filtSSurfM.set(k.gullyOutSurfM.subarray(0, pts));
      }
    } else {
      k.applyCarvePairs(survCount);
    }
    k.filtPtH.set(k.gullyInBaseH.subarray(0, pts));
  }
}

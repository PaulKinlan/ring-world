;; Zero-import deterministic stereo DSP kernel for `@arcward/audio` `TraversalAudioEngine`
;; (`packages/audio/src/traversal-audio/engine.ts`).
;;
;; Strictly <= 4,096 bytes with static single-page linear memory (zero `memory.grow` and zero
;; imports) so `new WebAssembly.Module(bytes)` compiles synchronously across AudioWorkletGlobalScope,
;; Web Workers, browsers, and Node.
;;
;; Linear Memory (1 page = 65,536 B):
;;   0..63       scalI32 / rngU32 (16 x i32):
;;                 +0 rng (u32), +4 aeroActive (0|1), +8 anyVoiceActive (0|1), +12 mono (0|1)
;;   64..319     scalF64 (32 x f64):
;;                 +64  lpCoeffL, +72 lpCoeffR, +80 hpCoeff, +88 wingF,
;;                 +96  aeroGainL, +104 aeroGainR, +112 wingGainL, +120 wingGainR,
;;                 +128 wingAmp, +136 lfoInc, +144 outScale, +152 blockPeak,
;;                 +192 windLpL1, +200 windLpL2, +208 windHpL,
;;                 +216 windLpR1, +224 windLpR2, +232 windHpR,
;;                 +240 wingBandL, +248 wingLowL, +256 wingBandR, +264 wingLowR,
;;                 +272 lfoPhase
;;   512..2047   6 x ImpulseVoiceSlot (stride 256 B = 512 + (slot << 8)):
;;                 +0  active (i32), +4 age (i32), +8 samplesLeft (i32), +12 totalSamples (i32),
;;                 +16 gainL (f64), +24 gainR (f64), +32 noiseEnv (f64), +40 noiseDecay (f64),
;;                 +48 svfLow (f64), +56 svfBand (f64), +64 svfF (f64), +72 svfQ (f64),
;;                 +80 bodyEnv (f64), +88 bodyDecay (f64), +96 bodyPhase (f64),
;;                 +104 bodyInc (f64), +112 bodyIncEnd (f64),
;;                 +120 ringEnv (f64), +128 ringDecay (f64), +136 ringPhase (f64), +144 ringInc (f64)
;;   2048..18431 outL[4096] (f32)
;;   18432..34815 outR[4096] (f32)

(module
  (memory (export "mem") 1 1)

  (func $flush (param $x f64) (result f64)
    (select
      (local.get $x)
      (f64.const 0.0)
      (f64.ge (f64.abs (local.get $x)) (f64.const 1e-24))
    )
  )

  (func $wrapPhase (param $p f64) (result f64)
    (if (result f64) (f64.ge (local.get $p) (f64.const 6.283185307179586))
      (then (f64.sub (local.get $p) (f64.const 6.283185307179586)))
      (else (local.get $p))
    )
  )

  (func $softLimit (param $x f64) (result f64)
    (local $ax f64)
    (local $headroom f64)
    (local $excess f64)
    (local $limited f64)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.le (local.get $ax) (f64.const 0.68))
      (then (return (local.get $x)))
    )
    (local.set $headroom (f64.sub (f64.const 0.9) (f64.const 0.68)))
    (local.set $excess (f64.div (f64.sub (local.get $ax) (f64.const 0.68)) (local.get $headroom)))
    (local.set $limited
      (f64.add
        (f64.const 0.68)
        (f64.div
          (f64.mul (local.get $headroom) (local.get $excess))
          (f64.add (f64.const 1.0) (local.get $excess))
        )
      )
    )
    (if (result f64) (f64.lt (local.get $x) (f64.const 0.0))
      (then (f64.neg (local.get $limited)))
      (else (local.get $limited))
    )
  )

  (func $nextSigned (result f64)
    (local $x i32)
    (local.set $x (i32.load (i32.const 0)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (if (i32.eqz (local.get $x))
      (then (local.set $x (i32.const 1)))
    )
    (i32.store (i32.const 0) (local.get $x))
    (f64.sub
      (f64.mul
        (f64.mul (f64.convert_i32_u (local.get $x)) (f64.const 2.3283064365386963e-10))
        (f64.const 2.0)
      )
      (f64.const 1.0)
    )
  )

  ;; Quadrant-folded 13th-degree Taylor sine on f64 (< 7e-10 max error).
  (func $sin (param $x f64) (result f64)
    (local $k f64)
    (local $r f64)
    (local $r2 f64)
    (local $poly f64)
    (local $q i32)
    (if (i32.or
          (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
          (f64.ge (f64.abs (local.get $x)) (f64.const 1e9))
        )
      (then (return (f64.const 0.0)))
    )
    (local.set $k (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $r
      (f64.sub
        (f64.sub
          (f64.sub (local.get $x) (f64.mul (local.get $k) (f64.const 1.5707963267341256)))
          (f64.mul (local.get $k) (f64.const 6.077100506303966e-11))
        )
        (f64.mul (local.get $k) (f64.const 2.0222662487959506e-21))
      )
    )
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $q (i32.and (i32.trunc_sat_f64_s (local.get $k)) (i32.const 3)))
    (if (i32.and (local.get $q) (i32.const 1))
      (then
        (local.set $poly
          (f64.add (f64.const 1.0)
            (f64.mul (local.get $r2)
              (f64.add (f64.const -0.5)
                (f64.mul (local.get $r2)
                  (f64.add (f64.const 0.041666666666666664)
                    (f64.mul (local.get $r2)
                      (f64.add (f64.const -0.001388888888888889)
                        (f64.mul (local.get $r2)
                          (f64.add (f64.const 2.48015873015873e-5)
                            (f64.mul (local.get $r2)
                              (f64.add (f64.const -2.7557319223985893e-7)
                                (f64.mul (local.get $r2) (f64.const 2.08767569878681e-9))
                              )
                            )
                          )
                        )
                      )
                    )
                  )
                )
              )
            )
          )
        )
      )
      (else
        (local.set $poly
          (f64.mul (local.get $r)
            (f64.add (f64.const 1.0)
              (f64.mul (local.get $r2)
                (f64.add (f64.const -0.16666666666666666)
                  (f64.mul (local.get $r2)
                    (f64.add (f64.const 0.008333333333333333)
                      (f64.mul (local.get $r2)
                        (f64.add (f64.const -0.0001984126984126984)
                          (f64.mul (local.get $r2)
                            (f64.add (f64.const 2.7557319223985893e-6)
                              (f64.mul (local.get $r2)
                                (f64.add (f64.const -2.505210838544172e-8)
                                  (f64.mul (local.get $r2) (f64.const 1.6059043836821613e-10))
                                )
                              )
                            )
                          )
                        )
                      )
                    )
                  )
                )
              )
            )
          )
        )
      )
    )
    (if (result f64) (i32.ge_s (local.get $q) (i32.const 2))
      (then (f64.neg (local.get $poly)))
      (else (local.get $poly))
    )
  )

  ;; Renders up to 4,096 stereo samples into f32 outL (2048) and outR (18432).
  (func (export "renderBlock") (param $count i32)
    (local $i i32) (local $aeroActive i32) (local $anyVoice i32) (local $mono i32)

    ;; Block parameters
    (local $lpCoeffL f64) (local $lpCoeffR f64) (local $hpCoeff f64) (local $wingF f64)
    (local $aeroGainL f64) (local $aeroGainR f64) (local $wingGainL f64) (local $wingGainR f64)
    (local $wingAmp f64) (local $lfoInc f64) (local $outScale f64) (local $blockPeak f64)

    ;; Persistent aero filter states
    (local $windLpL1 f64) (local $windLpL2 f64) (local $windHpL f64)
    (local $windLpR1 f64) (local $windLpR2 f64) (local $windHpR f64)
    (local $wingBandL f64) (local $wingLowL f64) (local $wingBandR f64) (local $wingLowR f64)
    (local $lfoPhase f64)

    ;; Loop temporaries
    (local $sumL f64) (local $sumR f64)
    (local $nL f64) (local $nR f64) (local $rushL f64) (local $rushR f64)
    (local $lfoMod f64) (local $hpW f64)
    (local $vIdx i32) (local $base i32) (local $n f64) (local $hp f64)
    (local $svfLow f64) (local $svfBand f64) (local $svfF f64) (local $noiseOut f64) (local $noiseEnv f64)
    (local $left i32) (local $progress f64) (local $curInc f64) (local $bodyPh f64) (local $bodyEnv f64) (local $bodyOut f64)
    (local $ringOut f64) (local $ringEnv f64) (local $ringPh f64) (local $sample f64)
    (local $finalL f64) (local $finalR f64) (local $aL f64) (local $aR f64) (local $m f64) (local $off4 i32)
    (local $vL v128) (local $vR v128) (local $axL v128) (local $axR v128) (local $pk4 v128)
    (local $knee4 v128) (local $head4 v128) (local $one4 v128) (local $signM v128)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $count) (i32.const 4096))
      (then (local.set $count (i32.const 4096)))
    )

    (local.set $aeroActive (i32.load offset=4 (i32.const 0)))
    (local.set $anyVoice (i32.load offset=8 (i32.const 0)))
    (local.set $mono (i32.load offset=12 (i32.const 0)))

    (local.set $lpCoeffL (f64.load offset=64 (i32.const 0)))
    (local.set $lpCoeffR (f64.load offset=72 (i32.const 0)))
    (local.set $hpCoeff (f64.load offset=80 (i32.const 0)))
    (local.set $wingF (f64.load offset=88 (i32.const 0)))
    (local.set $aeroGainL (f64.load offset=96 (i32.const 0)))
    (local.set $aeroGainR (f64.load offset=104 (i32.const 0)))
    (local.set $wingGainL (f64.load offset=112 (i32.const 0)))
    (local.set $wingGainR (f64.load offset=120 (i32.const 0)))
    (local.set $wingAmp (f64.load offset=128 (i32.const 0)))
    (local.set $lfoInc (f64.load offset=136 (i32.const 0)))
    (local.set $outScale (f64.load offset=144 (i32.const 0)))
    (local.set $blockPeak (f64.load offset=152 (i32.const 0)))

    (local.set $windLpL1 (f64.load offset=192 (i32.const 0)))
    (local.set $windLpL2 (f64.load offset=200 (i32.const 0)))
    (local.set $windHpL (f64.load offset=208 (i32.const 0)))
    (local.set $windLpR1 (f64.load offset=216 (i32.const 0)))
    (local.set $windLpR2 (f64.load offset=224 (i32.const 0)))
    (local.set $windHpR (f64.load offset=232 (i32.const 0)))
    (local.set $wingBandL (f64.load offset=240 (i32.const 0)))
    (local.set $wingLowL (f64.load offset=248 (i32.const 0)))
    (local.set $wingBandR (f64.load offset=256 (i32.const 0)))
    (local.set $wingLowR (f64.load offset=264 (i32.const 0)))
    (local.set $lfoPhase (f64.load offset=272 (i32.const 0)))

    (local.set $i (i32.const 0))
    (block $loop_end
      (loop $sample_loop
        (br_if $loop_end (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $sumL (f64.const 0.0))
        (local.set $sumR (f64.const 0.0))

        ;; 1. Laminar aero-slipstream + wingtip harmonic rush
        (if (local.get $aeroActive)
          (then
            (local.set $nL (call $nextSigned))
            (if (result f64) (local.get $mono)
              (then (local.get $nL))
              (else (call $nextSigned))
            )
            (local.set $nR)

            (local.set $windLpL1
              (f64.add (local.get $windLpL1) (f64.mul (f64.sub (local.get $nL) (local.get $windLpL1)) (local.get $lpCoeffL)))
            )
            (local.set $windLpL2
              (f64.add (local.get $windLpL2) (f64.mul (f64.sub (local.get $windLpL1) (local.get $windLpL2)) (local.get $lpCoeffL)))
            )
            (local.set $windHpL
              (f64.add (local.get $windHpL) (f64.mul (f64.sub (local.get $windLpL2) (local.get $windHpL)) (local.get $hpCoeff)))
            )
            (local.set $rushL (f64.sub (local.get $windLpL2) (local.get $windHpL)))

            (local.set $windLpR1
              (f64.add (local.get $windLpR1) (f64.mul (f64.sub (local.get $nR) (local.get $windLpR1)) (local.get $lpCoeffR)))
            )
            (local.set $windLpR2
              (f64.add (local.get $windLpR2) (f64.mul (f64.sub (local.get $windLpR1) (local.get $windLpR2)) (local.get $lpCoeffR)))
            )
            (local.set $windHpR
              (f64.add (local.get $windHpR) (f64.mul (f64.sub (local.get $windLpR2) (local.get $windHpR)) (local.get $hpCoeff)))
            )
            (local.set $rushR (f64.sub (local.get $windLpR2) (local.get $windHpR)))

            (local.set $lfoMod (f64.const 1.0))
            (if (f64.gt (local.get $lfoInc) (f64.const 0.0))
              (then
                (local.set $lfoPhase (call $wrapPhase (f64.add (local.get $lfoPhase) (local.get $lfoInc))))
                (local.set $lfoMod (f64.add (f64.const 0.92) (f64.mul (f64.const 0.08) (call $sin (local.get $lfoPhase)))))
              )
            )
            (local.set $sumL
              (f64.add (local.get $sumL) (f64.mul (f64.mul (local.get $rushL) (local.get $aeroGainL)) (local.get $lfoMod)))
            )
            (local.set $sumR
              (f64.add (local.get $sumR) (f64.mul (f64.mul (local.get $rushR) (local.get $aeroGainR)) (local.get $lfoMod)))
            )

            (if (f64.gt (local.get $wingAmp) (f64.const 1e-5))
              (then
                (local.set $hpW
                  (f64.sub (f64.sub (local.get $nL) (local.get $wingLowL)) (f64.mul (f64.const 0.16) (local.get $wingBandL)))
                )
                (local.set $wingBandL (f64.add (local.get $wingBandL) (f64.mul (local.get $wingF) (local.get $hpW))))
                (local.set $wingLowL (f64.add (local.get $wingLowL) (f64.mul (local.get $wingF) (local.get $wingBandL))))

                (local.set $hpW
                  (f64.sub (f64.sub (local.get $nR) (local.get $wingLowR)) (f64.mul (f64.const 0.16) (local.get $wingBandR)))
                )
                (local.set $wingBandR (f64.add (local.get $wingBandR) (f64.mul (local.get $wingF) (local.get $hpW))))
                (local.set $wingLowR (f64.add (local.get $wingLowR) (f64.mul (local.get $wingF) (local.get $wingBandR))))

                (local.set $sumL (f64.add (local.get $sumL) (f64.mul (local.get $wingBandL) (local.get $wingGainL))))
                (local.set $sumR (f64.add (local.get $sumR) (f64.mul (local.get $wingBandR) (local.get $wingGainR))))
              )
            )
          )
        )

        ;; 2. Active impulse voices (6 slots)
        (if (local.get $anyVoice)
          (then
            (local.set $vIdx (i32.const 0))
            (block $v_done
              (loop $v_loop
                (br_if $v_done (i32.ge_s (local.get $vIdx) (i32.const 6)))
                (local.set $base (i32.add (i32.const 512) (i32.shl (local.get $vIdx) (i32.const 8))))
                (if (i32.ne (i32.load (local.get $base)) (i32.const 0))
                  (then
                    (local.set $n (call $nextSigned))
                    (local.set $svfLow (f64.load offset=48 (local.get $base)))
                    (local.set $svfBand (f64.load offset=56 (local.get $base)))
                    (local.set $svfF (f64.load offset=64 (local.get $base)))
                    (local.set $hp
                      (f64.sub
                        (f64.sub (local.get $n) (local.get $svfLow))
                        (f64.mul (f64.load offset=72 (local.get $base)) (local.get $svfBand))
                      )
                    )
                    (local.set $svfBand (f64.add (local.get $svfBand) (f64.mul (local.get $svfF) (local.get $hp))))
                    (local.set $svfLow (f64.add (local.get $svfLow) (f64.mul (local.get $svfF) (local.get $svfBand))))
                    (f64.store offset=48 (local.get $base) (local.get $svfLow))
                    (f64.store offset=56 (local.get $base) (local.get $svfBand))

                    (local.set $noiseEnv (f64.load offset=32 (local.get $base)))
                    (local.set $noiseOut (f64.mul (local.get $svfBand) (local.get $noiseEnv)))
                    (f64.store offset=32 (local.get $base)
                      (f64.mul (local.get $noiseEnv) (f64.load offset=40 (local.get $base)))
                    )

                    (local.set $left (i32.load offset=8 (local.get $base)))
                    (local.set $progress
                      (f64.sub
                        (f64.const 1.0)
                        (f64.div
                          (f64.convert_i32_s (local.get $left))
                          (f64.convert_i32_s (i32.load offset=12 (local.get $base)))
                        )
                      )
                    )
                    (local.set $curInc
                      (f64.add
                        (f64.load offset=104 (local.get $base))
                        (f64.mul
                          (f64.sub (f64.load offset=112 (local.get $base)) (f64.load offset=104 (local.get $base)))
                          (local.get $progress)
                        )
                      )
                    )
                    (local.set $bodyPh
                      (call $wrapPhase (f64.add (f64.load offset=96 (local.get $base)) (local.get $curInc)))
                    )
                    (f64.store offset=96 (local.get $base) (local.get $bodyPh))
                    (local.set $bodyEnv (f64.load offset=80 (local.get $base)))
                    (local.set $bodyOut (f64.mul (call $sin (local.get $bodyPh)) (local.get $bodyEnv)))
                    (f64.store offset=80 (local.get $base)
                      (f64.mul (local.get $bodyEnv) (f64.load offset=88 (local.get $base)))
                    )

                    (local.set $ringOut (f64.const 0.0))
                    (local.set $ringEnv (f64.load offset=120 (local.get $base)))
                    (if (f64.gt (local.get $ringEnv) (f64.const 1e-5))
                      (then
                        (local.set $ringPh
                          (call $wrapPhase
                            (f64.add (f64.load offset=136 (local.get $base)) (f64.load offset=144 (local.get $base)))
                          )
                        )
                        (f64.store offset=136 (local.get $base) (local.get $ringPh))
                        (local.set $ringOut (f64.mul (call $sin (local.get $ringPh)) (local.get $ringEnv)))
                        (f64.store offset=120 (local.get $base)
                          (f64.mul (local.get $ringEnv) (f64.load offset=128 (local.get $base)))
                        )
                      )
                    )

                    (local.set $sample (f64.add (f64.add (local.get $noiseOut) (local.get $bodyOut)) (local.get $ringOut)))
                    (local.set $sumL (f64.add (local.get $sumL) (f64.mul (local.get $sample) (f64.load offset=16 (local.get $base)))))
                    (local.set $sumR (f64.add (local.get $sumR) (f64.mul (local.get $sample) (f64.load offset=24 (local.get $base)))))

                    (local.set $left (i32.sub (local.get $left) (i32.const 1)))
                    (i32.store offset=8 (local.get $base) (local.get $left))
                    (if (i32.le_s (local.get $left) (i32.const 0))
                      (then (i32.store (local.get $base) (i32.const 0)))
                    )
                  )
                )
                (local.set $vIdx (i32.add (local.get $vIdx) (i32.const 1)))
                (br $v_loop)
              )
            )
          )
        )

        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (f32.store (i32.add (i32.const 2048) (local.get $off4))
          (f32.demote_f64 (f64.mul (local.get $sumL) (local.get $outScale)))
        )
        (f32.store (i32.add (i32.const 18432) (local.get $off4))
          (f32.demote_f64 (f64.mul (local.get $sumR) (local.get $outScale)))
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sample_loop)
      )
    )

    ;; Fixed-Width v128 SIMD f32x4 C1 soft-knee limiter + mono fold + peak reduction.
    (local.set $knee4 (f32x4.splat (f32.const 0.68)))
    (local.set $head4 (f32x4.splat (f32.const 0.22)))
    (local.set $one4 (f32x4.splat (f32.const 1.0)))
    (local.set $signM (i32x4.splat (i32.const 0x80000000)))
    (local.set $pk4 (f32x4.splat (f32.demote_f64 (local.get $blockPeak))))
    (local.set $i (i32.const 0))
    (block $simd_done
      (loop $simd_loop
        (br_if $simd_done (i32.gt_s (i32.add (local.get $i) (i32.const 4)) (local.get $count)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))

        (local.set $vL (v128.load (i32.add (i32.const 2048) (local.get $off4))))
        (local.set $axL (f32x4.abs (local.get $vL)))
        (local.set $vL
          (v128.bitselect
            (local.get $vL)
            (v128.or
              (v128.and (local.get $vL) (local.get $signM))
              (f32x4.add
                (local.get $knee4)
                (f32x4.div
                  (f32x4.mul (local.get $head4) (f32x4.div (f32x4.sub (local.get $axL) (local.get $knee4)) (local.get $head4)))
                  (f32x4.add (local.get $one4) (f32x4.div (f32x4.sub (local.get $axL) (local.get $knee4)) (local.get $head4)))
                )
              )
            )
            (f32x4.le (local.get $axL) (local.get $knee4))
          )
        )

        (local.set $vR (v128.load (i32.add (i32.const 18432) (local.get $off4))))
        (local.set $axR (f32x4.abs (local.get $vR)))
        (local.set $vR
          (v128.bitselect
            (local.get $vR)
            (v128.or
              (v128.and (local.get $vR) (local.get $signM))
              (f32x4.add
                (local.get $knee4)
                (f32x4.div
                  (f32x4.mul (local.get $head4) (f32x4.div (f32x4.sub (local.get $axR) (local.get $knee4)) (local.get $head4)))
                  (f32x4.add (local.get $one4) (f32x4.div (f32x4.sub (local.get $axR) (local.get $knee4)) (local.get $head4)))
                )
              )
            )
            (f32x4.le (local.get $axR) (local.get $knee4))
          )
        )

        (if (local.get $mono)
          (then
            (local.set $vL (f32x4.mul (f32x4.splat (f32.const 0.5)) (f32x4.add (local.get $vL) (local.get $vR))))
            (local.set $vR (local.get $vL))
          )
        )
        (v128.store (i32.add (i32.const 2048) (local.get $off4)) (local.get $vL))
        (v128.store (i32.add (i32.const 18432) (local.get $off4)) (local.get $vR))
        (local.set $pk4 (f32x4.max (local.get $pk4) (f32x4.max (f32x4.abs (local.get $vL)) (f32x4.abs (local.get $vR)))))

        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $simd_loop)
      )
    )
    (local.set $blockPeak
      (f64.promote_f32
        (f32.max
          (f32.max (f32x4.extract_lane 0 (local.get $pk4)) (f32x4.extract_lane 1 (local.get $pk4)))
          (f32.max (f32x4.extract_lane 2 (local.get $pk4)) (f32x4.extract_lane 3 (local.get $pk4)))
        )
      )
    )
    (block $tail_done
      (loop $tail_loop
        (br_if $tail_done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $finalL (call $softLimit (f64.promote_f32 (f32.load (i32.add (i32.const 2048) (local.get $off4))))))
        (local.set $finalR (call $softLimit (f64.promote_f32 (f32.load (i32.add (i32.const 18432) (local.get $off4))))))
        (if (local.get $mono)
          (then
            (local.set $m (f64.mul (f64.const 0.5) (f64.add (local.get $finalL) (local.get $finalR))))
            (local.set $finalL (local.get $m))
            (local.set $finalR (local.get $m))
          )
        )
        (f32.store (i32.add (i32.const 2048) (local.get $off4)) (f32.demote_f64 (local.get $finalL)))
        (f32.store (i32.add (i32.const 18432) (local.get $off4)) (f32.demote_f64 (local.get $finalR)))
        (local.set $aL (f64.abs (local.get $finalL)))
        (local.set $aR (f64.abs (local.get $finalR)))
        (if (f64.gt (local.get $aL) (local.get $blockPeak)) (then (local.set $blockPeak (local.get $aL))))
        (if (f64.gt (local.get $aR) (local.get $blockPeak)) (then (local.set $blockPeak (local.get $aR))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tail_loop)
      )
    )

    ;; Flush denormals and save state
    (f64.store offset=152 (i32.const 0) (local.get $blockPeak))

    (f64.store offset=192 (i32.const 0) (call $flush (local.get $windLpL1)))
    (f64.store offset=200 (i32.const 0) (call $flush (local.get $windLpL2)))
    (f64.store offset=208 (i32.const 0) (call $flush (local.get $windHpL)))
    (f64.store offset=216 (i32.const 0) (call $flush (local.get $windLpR1)))
    (f64.store offset=224 (i32.const 0) (call $flush (local.get $windLpR2)))
    (f64.store offset=232 (i32.const 0) (call $flush (local.get $windHpR)))
    (f64.store offset=240 (i32.const 0) (call $flush (local.get $wingBandL)))
    (f64.store offset=248 (i32.const 0) (call $flush (local.get $wingLowL)))
    (f64.store offset=256 (i32.const 0) (call $flush (local.get $wingBandR)))
    (f64.store offset=264 (i32.const 0) (call $flush (local.get $wingLowR)))
    (f64.store offset=272 (i32.const 0) (local.get $lfoPhase))
  )
)

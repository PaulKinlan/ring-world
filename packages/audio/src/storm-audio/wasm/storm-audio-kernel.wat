;; Zero-import deterministic stereo DSP kernel for `@arcward/audio` `WeatherAudioEngine`
;; (`packages/audio/src/storm-audio/engine.ts`).
;;
;; Strictly <= 4,096 bytes with static single-page linear memory (zero `memory.grow` and zero
;; imports) so `new WebAssembly.Module(bytes)` compiles synchronously across AudioWorkletGlobalScope,
;; Web Workers, browsers, and Node.
;;
;; Linear Memory (1 page = 65,536 B):
;;   0..63      scalI32 / rngU32 (16 x i32):
;;                +0 rng (u32), +4 precipActive (0|1), +8 anyThunder (0|1), +12 mono (0|1)
;;   64..383    scalF64 (40 x f64):
;;                +64  invSampleRate, +72 precipEnv, +80 rainWeight, +88 snowWeight, +96 dustWeight,
;;                +104 lpCoeff, +112 hpCoeff, +120 howlF, +128 gustInc, +136 dropRate, +144 dropDecay,
;;                +152 outScale, +160 blockPeak,
;;                +192 bedLpL1, +200 bedLpL2, +208 bedHpL,
;;                +216 bedLpR1, +224 bedLpR2, +232 bedHpR,
;;                +240 howlBandL, +248 howlLowL, +256 howlBandR, +264 howlLowR,
;;                +272 dropEnvL, +280 dropEnvR, +288 dropPhaseL, +296 dropPhaseR,
;;                +304 dropIncL, +312 dropIncR, +320 gustPhase
;;   512..1023  4 x ThunderSlot (stride 128 B = 512 + (slot << 7)):
;;                +0 active (i32), +4 age (i32), +8 delaySamples (i32), +12 samplesLeft (i32),
;;                +16 totalSamples (i32),
;;                +24 gainL (f64), +32 gainR (f64), +40 crackEnv (f64), +48 crackDecay (f64),
;;                +56 lpCoeff (f64), +64 lp1 (f64), +72 lp2 (f64),
;;                +80 subPhase (f64), +88 subInc (f64), +96 bouncePhase (f64), +104 bounceInc (f64),
;;                +112 rumbleAmp (f64)
;;   1024..17407  outL[4096] (f32)
;;   17408..33791 outR[4096] (f32)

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

  (func $nextUnit (result f64)
    (local $x i32)
    (local.set $x (i32.load (i32.const 0)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (if (i32.eqz (local.get $x))
      (then (local.set $x (i32.const 1)))
    )
    (i32.store (i32.const 0) (local.get $x))
    (f64.mul (f64.convert_i32_u (local.get $x)) (f64.const 2.3283064365386963e-10))
  )

  (func $nextSigned (result f64)
    (f64.sub (f64.mul (call $nextUnit) (f64.const 2.0)) (f64.const 1.0))
  )

  ;; Fast symmetric 13th-degree Taylor sin(theta) on [0, 2*PI] (< 7e-10 error).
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

  ;; Renders up to 4,096 stereo samples into outL (1024) and outR (17408).
  (func (export "renderBlock") (param $count i32)
    (local $i i32)
    (local $precipActive i32) (local $anyThunder i32) (local $mono i32)

    ;; Block parameters
    (local $invSr f64) (local $precipEnv f64)
    (local $rainWeight f64) (local $snowWeight f64) (local $dustWeight f64)
    (local $lpCoeff f64) (local $hpCoeff f64) (local $howlF f64)
    (local $gustInc f64) (local $dropRate f64) (local $dropDecay f64) (local $outScale f64)
    (local $blockPeak f64)

    ;; Bed filter & droplet state
    (local $bedLpL1 f64) (local $bedLpL2 f64) (local $bedHpL f64)
    (local $bedLpR1 f64) (local $bedLpR2 f64) (local $bedHpR f64)
    (local $howlBandL f64) (local $howlLowL f64) (local $howlBandR f64) (local $howlLowR f64)
    (local $dropEnvL f64) (local $dropEnvR f64)
    (local $dropPhaseL f64) (local $dropPhaseR f64)
    (local $dropIncL f64) (local $dropIncR f64)
    (local $gustPhase f64)

    ;; Loop temporaries
    (local $sumL f64) (local $sumR f64)
    (local $nL f64) (local $nR f64) (local $shapedL f64) (local $shapedR f64)
    (local $gust f64) (local $gritL f64) (local $gritR f64)
    (local $hpH f64) (local $howlL f64) (local $howlR f64)
    (local $dropL f64) (local $dropR f64)

    (local $tIdx i32) (local $base i32) (local $delay i32) (local $left i32)
    (local $progress f64) (local $attack f64) (local $tail f64)
    (local $bouncePh f64) (local $bounceMod f64) (local $rawNoise f64)
    (local $lpC f64) (local $lp1 f64) (local $lp2 f64) (local $subPh f64) (local $subBody f64)
    (local $crackEnv f64) (local $crack f64) (local $thSample f64)

    (local $finalL f64) (local $finalR f64) (local $absL f64) (local $absR f64) (local $m f64)
    (local $off4 i32)
    (local $vL v128) (local $vR v128) (local $vKnee v128) (local $vHead v128)
    (local $vSign v128) (local $vAbs v128) (local $vEx v128) (local $vPeak v128) (local $p f32)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $count) (i32.const 4096))
      (then (local.set $count (i32.const 4096)))
    )

    (local.set $precipActive (i32.load offset=4 (i32.const 0)))
    (local.set $anyThunder (i32.load offset=8 (i32.const 0)))
    (local.set $mono (i32.load offset=12 (i32.const 0)))

    (local.set $invSr (f64.load offset=64 (i32.const 0)))
    (local.set $precipEnv (f64.load offset=72 (i32.const 0)))
    (local.set $rainWeight (f64.load offset=80 (i32.const 0)))
    (local.set $snowWeight (f64.load offset=88 (i32.const 0)))
    (local.set $dustWeight (f64.load offset=96 (i32.const 0)))
    (local.set $lpCoeff (f64.load offset=104 (i32.const 0)))
    (local.set $hpCoeff (f64.load offset=112 (i32.const 0)))
    (local.set $howlF (f64.load offset=120 (i32.const 0)))
    (local.set $gustInc (f64.load offset=128 (i32.const 0)))
    (local.set $dropRate (f64.load offset=136 (i32.const 0)))
    (local.set $dropDecay (f64.load offset=144 (i32.const 0)))
    (local.set $outScale (f64.load offset=152 (i32.const 0)))
    (local.set $blockPeak (f64.load offset=160 (i32.const 0)))

    (local.set $bedLpL1 (f64.load offset=192 (i32.const 0)))
    (local.set $bedLpL2 (f64.load offset=200 (i32.const 0)))
    (local.set $bedHpL (f64.load offset=208 (i32.const 0)))
    (local.set $bedLpR1 (f64.load offset=216 (i32.const 0)))
    (local.set $bedLpR2 (f64.load offset=224 (i32.const 0)))
    (local.set $bedHpR (f64.load offset=232 (i32.const 0)))
    (local.set $howlBandL (f64.load offset=240 (i32.const 0)))
    (local.set $howlLowL (f64.load offset=248 (i32.const 0)))
    (local.set $howlBandR (f64.load offset=256 (i32.const 0)))
    (local.set $howlLowR (f64.load offset=264 (i32.const 0)))
    (local.set $dropEnvL (f64.load offset=272 (i32.const 0)))
    (local.set $dropEnvR (f64.load offset=280 (i32.const 0)))
    (local.set $dropPhaseL (f64.load offset=288 (i32.const 0)))
    (local.set $dropPhaseR (f64.load offset=296 (i32.const 0)))
    (local.set $dropIncL (f64.load offset=304 (i32.const 0)))
    (local.set $dropIncR (f64.load offset=312 (i32.const 0)))
    (local.set $gustPhase (f64.load offset=320 (i32.const 0)))

    (local.set $i (i32.const 0))
    (block $loop_end
      (loop $sample_loop
        (br_if $loop_end (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $sumL (f64.const 0.0))
        (local.set $sumR (f64.const 0.0))

        ;; 1. Precipitation-kind texture bed
        (if (local.get $precipActive)
          (then
            (local.set $nL (call $nextSigned))
            (if (result f64) (local.get $mono)
              (then (local.get $nL))
              (else (call $nextSigned))
            )
            (local.set $nR)

            (local.set $bedLpL1
              (f64.add (local.get $bedLpL1)
                (f64.mul (f64.sub (local.get $nL) (local.get $bedLpL1)) (local.get $lpCoeff))
              )
            )
            (local.set $bedLpL2
              (f64.add (local.get $bedLpL2)
                (f64.mul (f64.sub (local.get $bedLpL1) (local.get $bedLpL2)) (local.get $lpCoeff))
              )
            )
            (local.set $bedHpL
              (f64.add (local.get $bedHpL)
                (f64.mul (f64.sub (local.get $bedLpL2) (local.get $bedHpL)) (local.get $hpCoeff))
              )
            )
            (local.set $shapedL (f64.sub (local.get $bedLpL2) (local.get $bedHpL)))

            (local.set $bedLpR1
              (f64.add (local.get $bedLpR1)
                (f64.mul (f64.sub (local.get $nR) (local.get $bedLpR1)) (local.get $lpCoeff))
              )
            )
            (local.set $bedLpR2
              (f64.add (local.get $bedLpR2)
                (f64.mul (f64.sub (local.get $bedLpR1) (local.get $bedLpR2)) (local.get $lpCoeff))
              )
            )
            (local.set $bedHpR
              (f64.add (local.get $bedHpR)
                (f64.mul (f64.sub (local.get $bedLpR2) (local.get $bedHpR)) (local.get $hpCoeff))
              )
            )
            (local.set $shapedR (f64.sub (local.get $bedLpR2) (local.get $bedHpR)))

            (local.set $gust (f64.const 1.0))
            (if (f64.gt (local.get $gustInc) (f64.const 0.0))
              (then
                (local.set $gustPhase
                  (call $wrapPhase (f64.add (local.get $gustPhase) (local.get $gustInc)))
                )
                (local.set $gust
                  (f64.add (f64.const 0.88) (f64.mul (f64.const 0.12) (call $sin (local.get $gustPhase))))
                )
              )
            )

            (if (f64.gt (local.get $dustWeight) (f64.const 0.01))
              (then
                (local.set $gritL
                  (f64.mul
                    (f64.mul (f64.sub (local.get $nL) (local.get $bedHpL)) (local.get $dustWeight))
                    (f64.const 0.42)
                  )
                )
                (local.set $gritR
                  (f64.mul
                    (f64.mul (f64.sub (local.get $nR) (local.get $bedHpR)) (local.get $dustWeight))
                    (f64.const 0.42)
                  )
                )
              )
              (else
                (local.set $gritL (f64.const 0.0))
                (local.set $gritR (f64.const 0.0))
              )
            )

            (local.set $howlL (f64.const 0.0))
            (local.set $howlR (f64.const 0.0))
            (if (f64.gt (local.get $snowWeight) (f64.const 0.01))
              (then
                (local.set $hpH
                  (f64.sub
                    (f64.sub (local.get $nL) (local.get $howlLowL))
                    (f64.mul (f64.const 0.18) (local.get $howlBandL))
                  )
                )
                (local.set $howlBandL
                  (f64.add (local.get $howlBandL) (f64.mul (local.get $howlF) (local.get $hpH)))
                )
                (local.set $howlLowL
                  (f64.add (local.get $howlLowL) (f64.mul (local.get $howlF) (local.get $howlBandL)))
                )
                (local.set $howlL
                  (f64.mul (f64.mul (local.get $howlBandL) (local.get $snowWeight)) (f64.const 0.34))
                )

                (local.set $hpH
                  (f64.sub
                    (f64.sub (local.get $nR) (local.get $howlLowR))
                    (f64.mul (f64.const 0.18) (local.get $howlBandR))
                  )
                )
                (local.set $howlBandR
                  (f64.add (local.get $howlBandR) (f64.mul (local.get $howlF) (local.get $hpH)))
                )
                (local.set $howlLowR
                  (f64.add (local.get $howlLowR) (f64.mul (local.get $howlF) (local.get $howlBandR)))
                )
                (local.set $howlR
                  (f64.mul (f64.mul (local.get $howlBandR) (local.get $snowWeight)) (f64.const 0.34))
                )
              )
            )

            (local.set $dropL (f64.const 0.0))
            (local.set $dropR (f64.const 0.0))
            (if (f64.gt (local.get $dropRate) (f64.const 0.0001))
              (then
                (if (f64.lt (local.get $dropEnvL) (f64.const 0.02))
                  (then
                    (if (f64.lt (call $nextUnit) (local.get $dropRate))
                      (then
                        (local.set $dropEnvL
                          (f64.add (f64.const 0.32) (f64.mul (call $nextUnit) (f64.const 0.45)))
                        )
                        (local.set $dropIncL
                          (f64.mul
                            (f64.mul
                              (f64.const 6.283185307179586)
                              (f64.add (f64.const 1500.0) (f64.mul (call $nextUnit) (f64.const 2400.0)))
                            )
                            (local.get $invSr)
                          )
                        )
                      )
                    )
                  )
                )
                (if (f64.gt (local.get $dropEnvL) (f64.const 1e-4))
                  (then
                    (local.set $dropPhaseL
                      (call $wrapPhase (f64.add (local.get $dropPhaseL) (local.get $dropIncL)))
                    )
                    (local.set $dropL
                      (f64.mul
                        (f64.mul (call $sin (local.get $dropPhaseL)) (local.get $dropEnvL))
                        (f64.mul (local.get $rainWeight) (f64.const 0.35))
                      )
                    )
                    (local.set $dropEnvL (f64.mul (local.get $dropEnvL) (local.get $dropDecay)))
                  )
                )
                (if (local.get $mono)
                  (then (local.set $dropR (local.get $dropL)))
                  (else
                    (if (f64.lt (local.get $dropEnvR) (f64.const 0.02))
                      (then
                        (if (f64.lt (call $nextUnit) (local.get $dropRate))
                          (then
                            (local.set $dropEnvR
                              (f64.add (f64.const 0.32) (f64.mul (call $nextUnit) (f64.const 0.45)))
                            )
                            (local.set $dropIncR
                              (f64.mul
                                (f64.mul
                                  (f64.const 6.283185307179586)
                                  (f64.add (f64.const 1500.0) (f64.mul (call $nextUnit) (f64.const 2400.0)))
                                )
                                (local.get $invSr)
                              )
                            )
                          )
                        )
                      )
                    )
                    (if (f64.gt (local.get $dropEnvR) (f64.const 1e-4))
                      (then
                        (local.set $dropPhaseR
                          (call $wrapPhase (f64.add (local.get $dropPhaseR) (local.get $dropIncR)))
                        )
                        (local.set $dropR
                          (f64.mul
                            (f64.mul (call $sin (local.get $dropPhaseR)) (local.get $dropEnvR))
                            (f64.mul (local.get $rainWeight) (f64.const 0.35))
                          )
                        )
                        (local.set $dropEnvR (f64.mul (local.get $dropEnvR) (local.get $dropDecay)))
                      )
                    )
                  )
                )
              )
            )

            (local.set $sumL
              (f64.add
                (local.get $sumL)
                (f64.mul
                  (f64.add
                    (f64.add (local.get $shapedL) (local.get $gritL))
                    (f64.add (local.get $howlL) (local.get $dropL))
                  )
                  (f64.mul (local.get $precipEnv) (local.get $gust))
                )
              )
            )
            (local.set $sumR
              (f64.add
                (local.get $sumR)
                (f64.mul
                  (f64.add
                    (f64.add (local.get $shapedR) (local.get $gritR))
                    (f64.add (local.get $howlR) (local.get $dropR))
                  )
                  (f64.mul (local.get $precipEnv) (local.get $gust))
                )
              )
            )
          )
        )

        ;; 2. Distance-delayed rolling thunder slots
        (if (local.get $anyThunder)
          (then
            (local.set $tIdx (i32.const 0))
            (block $th_end
              (loop $th_loop
                (br_if $th_end (i32.ge_s (local.get $tIdx) (i32.const 4)))
                (local.set $base (i32.add (i32.const 512) (i32.shl (local.get $tIdx) (i32.const 7))))
                (if (i32.ne (i32.load (local.get $base)) (i32.const 0))
                  (then
                    (local.set $delay (i32.load offset=8 (local.get $base)))
                    (if (i32.gt_s (local.get $delay) (i32.const 0))
                      (then
                        (i32.store offset=8 (local.get $base) (i32.sub (local.get $delay) (i32.const 1)))
                      )
                      (else
                        (local.set $left (i32.load offset=12 (local.get $base)))
                        (local.set $progress
                          (f64.sub
                            (f64.const 1.0)
                            (f64.div
                              (f64.convert_i32_s (local.get $left))
                              (f64.convert_i32_s (i32.load offset=16 (local.get $base)))
                            )
                          )
                        )
                        (if (f64.lt (local.get $progress) (f64.const 0.03))
                          (then (local.set $attack (f64.div (local.get $progress) (f64.const 0.03))))
                          (else (local.set $attack (f64.const 1.0)))
                        )
                        (local.set $tail
                          (f64.mul
                            (f64.sub (f64.const 1.0) (local.get $progress))
                            (f64.sub (f64.const 1.0) (local.get $progress))
                          )
                        )
                        (local.set $bouncePh
                          (call $wrapPhase
                            (f64.add
                              (f64.load offset=96 (local.get $base))
                              (f64.load offset=104 (local.get $base))
                            )
                          )
                        )
                        (f64.store offset=96 (local.get $base) (local.get $bouncePh))
                        (local.set $bounceMod
                          (f64.add (f64.const 0.62) (f64.mul (f64.const 0.38) (call $sin (local.get $bouncePh))))
                        )

                        (local.set $rawNoise (call $nextSigned))
                        (local.set $lpC (f64.load offset=56 (local.get $base)))
                        (local.set $lp1 (f64.load offset=64 (local.get $base)))
                        (local.set $lp2 (f64.load offset=72 (local.get $base)))
                        (local.set $lp1
                          (f64.add (local.get $lp1) (f64.mul (f64.sub (local.get $rawNoise) (local.get $lp1)) (local.get $lpC)))
                        )
                        (local.set $lp2
                          (f64.add (local.get $lp2) (f64.mul (f64.sub (local.get $lp1) (local.get $lp2)) (local.get $lpC)))
                        )
                        (f64.store offset=64 (local.get $base) (local.get $lp1))
                        (f64.store offset=72 (local.get $base) (local.get $lp2))

                        (local.set $subPh
                          (call $wrapPhase
                            (f64.add
                              (f64.load offset=80 (local.get $base))
                              (f64.load offset=88 (local.get $base))
                            )
                          )
                        )
                        (f64.store offset=80 (local.get $base) (local.get $subPh))
                        (local.set $subBody
                          (f64.mul
                            (f64.mul (call $sin (local.get $subPh)) (f64.const 0.28))
                            (f64.mul (local.get $tail) (local.get $attack))
                          )
                        )

                        (local.set $crack (f64.const 0.0))
                        (local.set $crackEnv (f64.load offset=40 (local.get $base)))
                        (if (f64.gt (local.get $crackEnv) (f64.const 1e-4))
                          (then
                            (local.set $crack
                              (f64.mul (f64.mul (local.get $rawNoise) (local.get $crackEnv)) (f64.const 0.72))
                            )
                            (f64.store offset=40 (local.get $base)
                              (f64.mul (local.get $crackEnv) (f64.load offset=48 (local.get $base)))
                            )
                          )
                        )

                        (local.set $thSample
                          (f64.add
                            (f64.mul
                              (f64.add
                                (f64.mul
                                  (f64.mul (local.get $lp2) (f64.const 1.85))
                                  (f64.mul (f64.mul (local.get $attack) (local.get $tail)) (local.get $bounceMod))
                                )
                                (local.get $subBody)
                              )
                              (f64.load offset=112 (local.get $base))
                            )
                            (local.get $crack)
                          )
                        )
                        (local.set $sumL
                          (f64.add (local.get $sumL) (f64.mul (local.get $thSample) (f64.load offset=24 (local.get $base))))
                        )
                        (local.set $sumR
                          (f64.add (local.get $sumR) (f64.mul (local.get $thSample) (f64.load offset=32 (local.get $base))))
                        )

                        (local.set $left (i32.sub (local.get $left) (i32.const 1)))
                        (i32.store offset=12 (local.get $base) (local.get $left))
                        (if (i32.le_s (local.get $left) (i32.const 0))
                          (then (i32.store (local.get $base) (i32.const 0)))
                        )
                      )
                    )
                  )
                )
                (local.set $tIdx (i32.add (local.get $tIdx) (i32.const 1)))
                (br $th_loop)
              )
            )
          )
        )

        ;; Store scaled stereo mix for vectorized v128 limiter + mono fold + peak reduction.
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (f32.store (i32.add (i32.const 1024) (local.get $off4)) (f32.demote_f64 (f64.mul (local.get $sumL) (local.get $outScale))))
        (f32.store (i32.add (i32.const 17408) (local.get $off4)) (f32.demote_f64 (f64.mul (local.get $sumR) (local.get $outScale))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sample_loop)
      )
    )

    ;; Vectorized v128 f32x4 C1 limiter, mono fold-down, and blockPeak reduction
    (local.set $vKnee (f32x4.splat (f32.const 0.68)))
    (local.set $vHead (f32x4.splat (f32.const 0.22)))
    (local.set $vSign (i32x4.splat (i32.const -2147483648)))
    (local.set $vPeak (f32x4.splat (f32.demote_f64 (local.get $blockPeak))))
    (local.set $i (i32.const 0))
    (block $simd_done
      (loop $simd_loop
        (br_if $simd_done (i32.gt_s (i32.add (local.get $i) (i32.const 4)) (local.get $count)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))

        ;; Limit L
        (local.set $vL (v128.load (i32.add (i32.const 1024) (local.get $off4))))
        (local.set $vAbs (f32x4.abs (local.get $vL)))
        (local.set $vEx (f32x4.div (f32x4.sub (local.get $vAbs) (local.get $vKnee)) (local.get $vHead)))
        (local.set $vEx
          (f32x4.add
            (local.get $vKnee)
            (f32x4.div
              (f32x4.mul (local.get $vHead) (local.get $vEx))
              (f32x4.add (f32x4.splat (f32.const 1.0)) (local.get $vEx))
            )
          )
        )
        (local.set $vL
          (v128.and
            (v128.or
              (v128.and (local.get $vL) (local.get $vSign))
              (v128.bitselect (local.get $vAbs) (local.get $vEx) (f32x4.le (local.get $vAbs) (local.get $vKnee)))
            )
            (f32x4.eq (local.get $vL) (local.get $vL))
          )
        )

        ;; Limit R
        (local.set $vR (v128.load (i32.add (i32.const 17408) (local.get $off4))))
        (local.set $vAbs (f32x4.abs (local.get $vR)))
        (local.set $vEx (f32x4.div (f32x4.sub (local.get $vAbs) (local.get $vKnee)) (local.get $vHead)))
        (local.set $vEx
          (f32x4.add
            (local.get $vKnee)
            (f32x4.div
              (f32x4.mul (local.get $vHead) (local.get $vEx))
              (f32x4.add (f32x4.splat (f32.const 1.0)) (local.get $vEx))
            )
          )
        )
        (local.set $vR
          (v128.and
            (v128.or
              (v128.and (local.get $vR) (local.get $vSign))
              (v128.bitselect (local.get $vAbs) (local.get $vEx) (f32x4.le (local.get $vAbs) (local.get $vKnee)))
            )
            (f32x4.eq (local.get $vR) (local.get $vR))
          )
        )

        (if (local.get $mono)
          (then
            (local.set $vL (f32x4.mul (f32x4.add (local.get $vL) (local.get $vR)) (f32x4.splat (f32.const 0.5))))
            (local.set $vR (local.get $vL))
          )
        )

        (v128.store (i32.add (i32.const 1024) (local.get $off4)) (local.get $vL))
        (v128.store (i32.add (i32.const 17408) (local.get $off4)) (local.get $vR))
        (local.set $vPeak (f32x4.max (local.get $vPeak) (f32x4.max (f32x4.abs (local.get $vL)) (f32x4.abs (local.get $vR)))))

        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $simd_loop)
      )
    )
    (local.set $p (f32x4.extract_lane 0 (local.get $vPeak)))
    (local.set $p (f32.max (local.get $p) (f32x4.extract_lane 1 (local.get $vPeak))))
    (local.set $p (f32.max (local.get $p) (f32x4.extract_lane 2 (local.get $vPeak))))
    (local.set $p (f32.max (local.get $p) (f32x4.extract_lane 3 (local.get $vPeak))))
    (local.set $blockPeak (f64.max (local.get $blockPeak) (f64.promote_f32 (local.get $p))))
    (block $tail_done
      (loop $tail_loop
        (br_if $tail_done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $finalL (call $softLimit (f64.promote_f32 (f32.load (i32.add (i32.const 1024) (local.get $off4))))))
        (local.set $finalR (call $softLimit (f64.promote_f32 (f32.load (i32.add (i32.const 17408) (local.get $off4))))))
        (if (local.get $mono)
          (then
            (local.set $m (f64.mul (f64.const 0.5) (f64.add (local.get $finalL) (local.get $finalR))))
            (local.set $finalL (local.get $m))
            (local.set $finalR (local.get $m))
          )
        )
        (f32.store (i32.add (i32.const 1024) (local.get $off4)) (f32.demote_f64 (local.get $finalL)))
        (f32.store (i32.add (i32.const 17408) (local.get $off4)) (f32.demote_f64 (local.get $finalR)))
        (local.set $absL (f64.abs (local.get $finalL)))
        (local.set $absR (f64.abs (local.get $finalR)))
        (if (f64.gt (local.get $absL) (local.get $blockPeak)) (then (local.set $blockPeak (local.get $absL))))
        (if (f64.gt (local.get $absR) (local.get $blockPeak)) (then (local.set $blockPeak (local.get $absR))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tail_loop)
      )
    )

    ;; Flush denormals and persist state back to linear memory
    (f64.store offset=160 (i32.const 0) (local.get $blockPeak))

    (f64.store offset=192 (i32.const 0) (call $flush (local.get $bedLpL1)))
    (f64.store offset=200 (i32.const 0) (call $flush (local.get $bedLpL2)))
    (f64.store offset=208 (i32.const 0) (call $flush (local.get $bedHpL)))
    (f64.store offset=216 (i32.const 0) (call $flush (local.get $bedLpR1)))
    (f64.store offset=224 (i32.const 0) (call $flush (local.get $bedLpR2)))
    (f64.store offset=232 (i32.const 0) (call $flush (local.get $bedHpR)))
    (f64.store offset=240 (i32.const 0) (call $flush (local.get $howlBandL)))
    (f64.store offset=248 (i32.const 0) (call $flush (local.get $howlLowL)))
    (f64.store offset=256 (i32.const 0) (call $flush (local.get $howlBandR)))
    (f64.store offset=264 (i32.const 0) (call $flush (local.get $howlLowR)))
    (f64.store offset=272 (i32.const 0) (local.get $dropEnvL))
    (f64.store offset=280 (i32.const 0) (local.get $dropEnvR))
    (f64.store offset=288 (i32.const 0) (local.get $dropPhaseL))
    (f64.store offset=296 (i32.const 0) (local.get $dropPhaseR))
    (f64.store offset=304 (i32.const 0) (local.get $dropIncL))
    (f64.store offset=312 (i32.const 0) (local.get $dropIncR))
    (f64.store offset=320 (i32.const 0) (local.get $gustPhase))

    (local.set $tIdx (i32.const 0))
    (block $flush_end
      (loop $flush_loop
        (br_if $flush_end (i32.ge_s (local.get $tIdx) (i32.const 4)))
        (local.set $base (i32.add (i32.const 512) (i32.shl (local.get $tIdx) (i32.const 7))))
        (f64.store offset=64 (local.get $base) (call $flush (f64.load offset=64 (local.get $base))))
        (f64.store offset=72 (local.get $base) (call $flush (f64.load offset=72 (local.get $base))))
        (local.set $tIdx (i32.add (local.get $tIdx) (i32.const 1)))
        (br $flush_loop)
      )
    )
  )
)

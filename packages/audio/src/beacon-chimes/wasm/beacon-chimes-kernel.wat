;; Zero-import deterministic stereo DSP kernel for `@arcward/audio` `BeaconChimesEngine`
;; (`packages/audio/src/beacon-chimes/engine.ts`).
;;
;; Strictly <= 4,096 bytes with static single-page linear memory (zero `memory.grow` and zero
;; imports) so `new WebAssembly.Module(bytes)` compiles synchronously across AudioWorkletGlobalScope,
;; Web Workers, browsers, and Node.
;;
;; Linear Memory (1 page = 65,536 B):
;;   0..63      scalI32 / rngU32 (16 x i32):
;;                +0 rng (u32), +4 silentTarget (0|1), +8 mono (0|1), +12 reduced (0|1)
;;   64..191    scalF64 (16 x f64):
;;                +64 sampleRate, +72 invSr, +80 twoPiInvSr, +88 rampAlpha,
;;                +96 targetMaster, +104 masterEnv, +112 blockPeak
;;   256..1279  4 x VoiceSlot (stride 256 B = 256 + (slot << 8)):
;;                +0  activeTarget (i32), +4 chimeCountdownSamples (i32),
;;                +8  gainL (f64), +16 gainR (f64), +24 targetGainL (f64), +32 targetGainR (f64),
;;                +40 freqHz (f64), +48 targetFreqHz (f64),
;;                +56 partial2Ratio (f64), +64 partial3Ratio (f64),
;;                +72 partial2Amp (f64), +80 partial3Amp (f64), +88 bedAmp (f64),
;;                +96 chimeDecayCoeff (f64), +104 shimmerInc (f64),
;;                +112 phase1 (f64), +120 phase2 (f64), +128 phase3 (f64),
;;                +136 shimmerPhase (f64), +144 chimeEnv (f64)
;;   2048..18431  outL[4096] (f32)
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

  (func $nextUniform (result f64)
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
    (local $i i32) (local $s i32) (local $base i32) (local $off4 i32)
    (local $silentTarget i32) (local $mono i32) (local $reduced i32)

    ;; Global scalar parameters
    (local $sr f64) (local $twoPiInvSr f64) (local $rampAlpha f64)
    (local $targetMaster f64) (local $master f64) (local $blockPeak f64)

    ;; Voice slot parameters & cached state
    (local $activeTarget i32) (local $countdown i32)
    (local $tGL f64) (local $tGR f64) (local $tFreq f64)
    (local $r2 f64) (local $r3 f64) (local $a2 f64) (local $a3 f64)
    (local $bedAmp f64) (local $decay f64) (local $shimInc f64)
    (local $gL f64) (local $gR f64) (local $freq f64)
    (local $ph1 f64) (local $ph2 f64) (local $ph3 f64) (local $shimPh f64) (local $chimeEnv f64)

    ;; Sample temporaries
    (local $minGapS f64) (local $spanS f64) (local $inc f64)
    (local $shimmerMod f64) (local $s1 f64) (local $s2 f64) (local $s3 f64)
    (local $bedSig f64) (local $chimeSig f64) (local $voiceSig f64)
    (local $l f64) (local $r f64) (local $m f64) (local $a f64)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $count) (i32.const 4096))
      (then (local.set $count (i32.const 4096)))
    )

    (local.set $silentTarget (i32.load offset=4 (i32.const 0)))
    (local.set $mono (i32.load offset=8 (i32.const 0)))
    (local.set $reduced (i32.load offset=12 (i32.const 0)))

    (local.set $sr (f64.load offset=64 (i32.const 0)))
    (local.set $twoPiInvSr (f64.load offset=80 (i32.const 0)))
    (local.set $rampAlpha (f64.load offset=88 (i32.const 0)))
    (local.set $targetMaster (f64.load offset=96 (i32.const 0)))
    (local.set $master (f64.load offset=104 (i32.const 0)))

    ;; Zero output buffers before summing active spatial voices.
    (local.set $i (i32.const 0))
    (block $zero_done
      (loop $zero_loop
        (br_if $zero_done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (f32.store (i32.add (i32.const 2048) (local.get $off4)) (f32.const 0.0))
        (f32.store (i32.add (i32.const 18432) (local.get $off4)) (f32.const 0.0))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $zero_loop)
      )
    )

    ;; Render each active spatial voice slot into outL/outR.
    (local.set $s (i32.const 0))
    (block $slots_done
      (loop $slots_loop
        (br_if $slots_done (i32.ge_s (local.get $s) (i32.const 4)))
        (local.set $base (i32.add (i32.const 256) (i32.shl (local.get $s) (i32.const 8))))
        (local.set $activeTarget (i32.load (local.get $base)))
        (local.set $gL (f64.load offset=8 (local.get $base)))
        (local.set $gR (f64.load offset=16 (local.get $base)))
        (local.set $chimeEnv (f64.load offset=144 (local.get $base)))

        (if (i32.and
              (i32.eqz (local.get $activeTarget))
              (i32.and
                (f64.le (local.get $gL) (f64.const 1e-6))
                (i32.and
                  (f64.le (local.get $gR) (f64.const 1e-6))
                  (f64.le (local.get $chimeEnv) (f64.const 1e-6))
                )
              )
            )
          (then
            (f64.store offset=8 (local.get $base) (f64.const 0.0))
            (f64.store offset=16 (local.get $base) (f64.const 0.0))
            (f64.store offset=144 (local.get $base) (f64.const 0.0))
          )
          (else
            (if (local.get $silentTarget)
              (then
                (local.set $tGL (f64.const 0.0))
                (local.set $tGR (f64.const 0.0))
              )
              (else
                (local.set $tGL (f64.load offset=24 (local.get $base)))
                (local.set $tGR (f64.load offset=32 (local.get $base)))
              )
            )
            (local.set $tFreq (f64.load offset=48 (local.get $base)))
            (local.set $r2 (f64.load offset=56 (local.get $base)))
            (local.set $r3 (f64.load offset=64 (local.get $base)))
            (local.set $a2 (f64.load offset=72 (local.get $base)))
            (local.set $a3 (f64.load offset=80 (local.get $base)))
            (local.set $bedAmp (f64.load offset=88 (local.get $base)))
            (local.set $decay (f64.load offset=96 (local.get $base)))
            (local.set $shimInc (f64.load offset=104 (local.get $base)))

            (local.set $freq (f64.load offset=40 (local.get $base)))
            (local.set $ph1 (f64.load offset=112 (local.get $base)))
            (local.set $ph2 (f64.load offset=120 (local.get $base)))
            (local.set $ph3 (f64.load offset=128 (local.get $base)))
            (local.set $shimPh (f64.load offset=136 (local.get $base)))
            (local.set $countdown (i32.load offset=4 (local.get $base)))

            (local.set $i (i32.const 0))
            (block $v_done
              (loop $v_loop
                (br_if $v_done (i32.ge_s (local.get $i) (local.get $count)))

                (local.set $gL
                  (f64.add (local.get $gL) (f64.mul (f64.sub (local.get $tGL) (local.get $gL)) (local.get $rampAlpha)))
                )
                (local.set $gR
                  (f64.add (local.get $gR) (f64.mul (f64.sub (local.get $tGR) (local.get $gR)) (local.get $rampAlpha)))
                )
                (local.set $freq
                  (f64.add (local.get $freq) (f64.mul (f64.sub (local.get $tFreq) (local.get $freq)) (local.get $rampAlpha)))
                )

                (if (i32.and (local.get $activeTarget) (i32.eqz (local.get $silentTarget)))
                  (then
                    (local.set $countdown (i32.sub (local.get $countdown) (i32.const 1)))
                    (if (i32.le_s (local.get $countdown) (i32.const 0))
                      (then
                        (if (local.get $reduced)
                          (then
                            (local.set $chimeEnv (f64.const 0.45))
                            (local.set $minGapS (f64.const 2.4))
                            (local.set $spanS (f64.const 2.8))
                          )
                          (else
                            (local.set $chimeEnv (f64.const 0.78))
                            (local.set $minGapS (f64.const 1.1))
                            (local.set $spanS (f64.const 1.8))
                          )
                        )
                        (local.set $countdown
                          (i32.trunc_sat_f64_s
                            (f64.floor
                              (f64.mul
                                (f64.add (local.get $minGapS) (f64.mul (call $nextUniform) (local.get $spanS)))
                                (local.get $sr)
                              )
                            )
                          )
                        )
                      )
                    )
                  )
                )

                (local.set $inc (f64.mul (local.get $freq) (local.get $twoPiInvSr)))
                (local.set $ph1 (call $wrapPhase (f64.add (local.get $ph1) (local.get $inc))))
                (local.set $ph2
                  (call $wrapPhase (f64.add (local.get $ph2) (f64.mul (local.get $inc) (local.get $r2))))
                )
                (local.set $ph3
                  (call $wrapPhase (f64.add (local.get $ph3) (f64.mul (local.get $inc) (local.get $r3))))
                )
                (local.set $shimPh (call $wrapPhase (f64.add (local.get $shimPh) (local.get $shimInc))))

                (if (local.get $reduced)
                  (then (local.set $shimmerMod (f64.const 0.85)))
                  (else
                    (local.set $shimmerMod
                      (f64.add (f64.const 0.72) (f64.mul (f64.const 0.28) (call $sin (local.get $shimPh))))
                    )
                  )
                )

                (local.set $s1 (call $sin (local.get $ph1)))
                (local.set $s2 (f64.mul (call $sin (local.get $ph2)) (local.get $a2)))
                (local.set $s3 (f64.mul (call $sin (local.get $ph3)) (local.get $a3)))

                (local.set $bedSig
                  (f64.mul
                    (f64.mul (f64.add (local.get $s1) (f64.mul (local.get $s2) (f64.const 0.55))) (local.get $bedAmp))
                    (local.get $shimmerMod)
                  )
                )
                (local.set $chimeSig
                  (f64.mul
                    (f64.mul
                      (f64.add
                        (f64.add (local.get $s1) (local.get $s2))
                        (f64.mul (local.get $s3) (f64.add (f64.const 0.4) (f64.mul (f64.const 0.6) (local.get $chimeEnv))))
                      )
                      (local.get $chimeEnv)
                    )
                    (f64.const 0.55)
                  )
                )
                (local.set $voiceSig (f64.add (local.get $bedSig) (local.get $chimeSig)))
                (local.set $chimeEnv (f64.mul (local.get $chimeEnv) (local.get $decay)))

                (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
                (f32.store (i32.add (i32.const 2048) (local.get $off4))
                  (f32.demote_f64
                    (f64.add
                      (f64.promote_f32 (f32.load (i32.add (i32.const 2048) (local.get $off4))))
                      (f64.mul (local.get $voiceSig) (local.get $gL))
                    )
                  )
                )
                (f32.store (i32.add (i32.const 18432) (local.get $off4))
                  (f32.demote_f64
                    (f64.add
                      (f64.promote_f32 (f32.load (i32.add (i32.const 18432) (local.get $off4))))
                      (f64.mul (local.get $voiceSig) (local.get $gR))
                    )
                  )
                )

                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $v_loop)
              )
            )

            (f64.store offset=8 (local.get $base) (call $flush (local.get $gL)))
            (f64.store offset=16 (local.get $base) (call $flush (local.get $gR)))
            (f64.store offset=40 (local.get $base) (local.get $freq))
            (f64.store offset=112 (local.get $base) (local.get $ph1))
            (f64.store offset=120 (local.get $base) (local.get $ph2))
            (f64.store offset=128 (local.get $base) (local.get $ph3))
            (f64.store offset=136 (local.get $base) (local.get $shimPh))
            (if (f64.lt (local.get $chimeEnv) (f64.const 1e-6))
              (then (f64.store offset=144 (local.get $base) (f64.const 0.0)))
              (else (f64.store offset=144 (local.get $base) (call $flush (local.get $chimeEnv))))
            )
            (i32.store offset=4 (local.get $base) (local.get $countdown))
          )
        )
        (local.set $s (i32.add (local.get $s) (i32.const 1)))
        (br $slots_loop)
      )
    )

    ;; Apply master envelope ramp, mono fold-down, and C1 soft-knee limiter.
    (local.set $blockPeak (f64.const 0.0))
    (local.set $i (i32.const 0))
    (block $master_done
      (loop $master_loop
        (br_if $master_done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $master
          (f64.add (local.get $master) (f64.mul (f64.sub (local.get $targetMaster) (local.get $master)) (local.get $rampAlpha)))
        )
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $l
          (f64.mul (f64.promote_f32 (f32.load (i32.add (i32.const 2048) (local.get $off4)))) (local.get $master))
        )
        (local.set $r
          (f64.mul (f64.promote_f32 (f32.load (i32.add (i32.const 18432) (local.get $off4)))) (local.get $master))
        )
        (if (local.get $mono)
          (then
            (local.set $m (f64.mul (f64.const 0.5) (f64.add (local.get $l) (local.get $r))))
            (local.set $l (local.get $m))
            (local.set $r (local.get $m))
          )
        )
        (local.set $l (call $softLimit (local.get $l)))
        (local.set $r (call $softLimit (local.get $r)))
        (f32.store (i32.add (i32.const 2048) (local.get $off4)) (f32.demote_f64 (local.get $l)))
        (f32.store (i32.add (i32.const 18432) (local.get $off4)) (f32.demote_f64 (local.get $r)))

        (local.set $a (f64.max (f64.abs (local.get $l)) (f64.abs (local.get $r))))
        (if (f64.gt (local.get $a) (local.get $blockPeak))
          (then (local.set $blockPeak (local.get $a)))
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $master_loop)
      )
    )

    (if (i32.and (f64.lt (local.get $master) (f64.const 1e-6)) (f64.eq (local.get $targetMaster) (f64.const 0.0)))
      (then (f64.store offset=104 (i32.const 0) (f64.const 0.0)))
      (else (f64.store offset=104 (i32.const 0) (call $flush (local.get $master))))
    )
    (if (f64.gt (local.get $blockPeak) (f64.load offset=112 (i32.const 0)))
      (then (f64.store offset=112 (i32.const 0) (local.get $blockPeak)))
    )
  )
)

;; Shared Fixed-Width v128 SIMD (f32x4) Modal / Harmonic / Chirp Partial Bank Kernel
;; for `@arcward/audio` (`packages/audio/src/dsp-wasm/modal-simd/`).
;; Strictly <= 4,096 B, 0 imports, static 1-page bounded memory (65,536 B), no relaxed SIMD.
;;
;; Memory map (65,536 B, all quad arrays 16-byte aligned, MAX_QUADS = 16 -> 64 slots):
;;   0..15       ctrlI32[4]    [0]=quadCount(1..16), [1]=mono(0|1), [2]=svfEnable(0|1), [3]=activeCount(out)
;;   16..31      rng4          i32x4 xorshift32 noise state
;;   32..47      lim4          f32x4 [knee, ceil, peakAbsL(out), peakAbsR(out)]
;;   48..63      noiseGain4    f32x4 [noiseGainL, noiseGainR, svfLpW, svfBpW]
;;   64..79      svfCoeff4     f32x4 [a1, a2, a3, svfHpW]
;;   80..95      svfState4     f32x4 [ic1L, ic2L, ic1R, ic2R]
;;   96..111     master4       f32x4 [masterEnv, targetMaster, rampAlpha, clipNorm]
;;   Quad SoA arrays (each 16 quads * 16 B = 256 B; quad q offset = base + (q << 4)):
;;     256:  active[16]        i32x4 (-1 = active, 0 = inactive)
;;     512:  delaySamples[16]  i32x4
;;     768:  elapsedSamples[16] i32x4
;;     1024: attackSamples[16] i32x4 (>= 1)
;;     1280: phase[16]         f32x4 (turns)
;;     1536: phaseInc[16]      f32x4 (cycles/sample)
;;     1792: sweepMul[16]      f32x4 (1.0 = fixed pitch)
;;     2048: env[16]           f32x4
;;     2304: decayMul[16]      f32x4 (decay mul when targetAmp < 0, else ramp alpha)
;;     2560: targetAmp[16]     f32x4 (< 0 = one-shot decay; >= 0 = continuous target)
;;     2816: panL[16]          f32x4
;;     3072: panR[16]          f32x4
;;     3328: shimmerPhase[16]  f32x4 (turns)
;;     3584: shimmerInc[16]    f32x4 (cycles/sample)
;;     3840: shimmerDepth[16]  f32x4
;;     4096: overtoneRatio[16] f32x4
;;     4352: overtoneAmp[16]   f32x4
;;   8192..24575   outL[4096]    f32
;;   24576..40959  outR[4096]    f32

(module
  (memory (export "mem") 1 1)

  ;; Branchless 4-lane sin(2 * PI * turns) in f32x4 (< 2e-7 error over all finite phases).
  (func $sin4 (param $turns v128) (result v128)
    (local $t v128)
    (local $half v128)
    (local $u v128)
    (local $x v128)
    (local $z v128)
    (local $p v128)
    ;; Wrap turns to [-0.5, 0.5]
    (local.set $t (f32x4.sub (local.get $turns) (f32x4.nearest (local.get $turns))))
    ;; Fold [-0.5, 0.5] -> [-0.25, 0.25]: copysign(0.5, t) - t when |t| > 0.25
    (local.set $half
      (v128.or
        (f32x4.splat (f32.const 0.5))
        (v128.and (local.get $t) (v128.const i32x4 0x80000000 0x80000000 0x80000000 0x80000000))
      )
    )
    (local.set $u
      (v128.bitselect
        (f32x4.sub (local.get $half) (local.get $t))
        (local.get $t)
        (f32x4.gt (f32x4.abs (local.get $t)) (f32x4.splat (f32.const 0.25)))
      )
    )
    (local.set $x (f32x4.mul (local.get $u) (f32x4.splat (f32.const 6.2831855))))
    (local.set $z (f32x4.mul (local.get $x) (local.get $x)))
    (local.set $p (f32x4.splat (f32.const -2.5052108e-8)))
    (local.set $p (f32x4.add (f32x4.splat (f32.const 2.7557319e-6)) (f32x4.mul (local.get $z) (local.get $p))))
    (local.set $p (f32x4.add (f32x4.splat (f32.const -1.984127e-4)) (f32x4.mul (local.get $z) (local.get $p))))
    (local.set $p (f32x4.add (f32x4.splat (f32.const 8.333333e-3)) (f32x4.mul (local.get $z) (local.get $p))))
    (local.set $p (f32x4.add (f32x4.splat (f32.const -1.6666667e-1)) (f32x4.mul (local.get $z) (local.get $p))))
    (f32x4.mul
      (local.get $x)
      (f32x4.add (f32x4.splat (f32.const 1.0)) (f32x4.mul (local.get $z) (local.get $p)))
    )
  )

  ;; Horizontal sum of 4 f32 lanes.
  (func $hsum4 (param $v v128) (result f32)
    (local $s1 v128)
    (local $s2 v128)
    (local.set $s1 (f32x4.add (local.get $v) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $v) (local.get $v))))
    (local.set $s2 (f32x4.add (local.get $s1) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $s1) (local.get $s1))))
    (f32x4.extract_lane 0 (local.get $s2))
  )

  ;; Branchless 4-lane rational soft-knee limiter + denormal flush (< 1e-20 -> 0).
  (func $softLimit4 (param $x v128) (param $knee4 v128) (param $head4 v128) (result v128)
    (local $ax v128)
    (local $excess v128)
    (local $limited v128)
    (local $signedLim v128)
    (local $zero v128)
    (local $clean v128)
    (local.set $zero (f32x4.splat (f32.const 0.0)))
    ;; NaN / Inf / subnormal flush
    (local.set $ax (f32x4.abs (local.get $x)))
    (local.set $clean
      (v128.bitselect
        (local.get $x)
        (local.get $zero)
        (v128.and
          (f32x4.gt (local.get $ax) (f32x4.splat (f32.const 1e-20)))
          (f32x4.lt (local.get $ax) (f32x4.splat (f32.const 1e20)))
        )
      )
    )
    (local.set $ax (f32x4.abs (local.get $clean)))
    (local.set $excess (f32x4.div (f32x4.sub (local.get $ax) (local.get $knee4)) (local.get $head4)))
    (local.set $limited
      (f32x4.add
        (local.get $knee4)
        (f32x4.div
          (f32x4.mul (local.get $head4) (local.get $excess))
          (f32x4.add (f32x4.splat (f32.const 1.0)) (local.get $excess))
        )
      )
    )
    ;; Reapply sign bit from $clean
    (local.set $signedLim
      (v128.or
        (local.get $limited)
        (v128.and (local.get $clean) (v128.const i32x4 0x80000000 0x80000000 0x80000000 0x80000000))
      )
    )
    (v128.bitselect
      (local.get $signedLim)
      (local.get $clean)
      (f32x4.gt (local.get $ax) (local.get $knee4))
    )
  )

  (func (export "renderBlock") (param $frames i32)
    (local $q i32)
    (local $quadCount i32)
    (local $qOff i32)
    (local $i i32)
    (local $byteIdx i32)
    (local $mono i32)
    (local $svfEn i32)
    (local $actCount i32)
    ;; Per-quad SIMD locals
    (local $act4 v128) (local $del4 v128) (local $elap4 v128) (local $att4 v128)
    (local $ph4 v128) (local $inc4 v128) (local $swp4 v128)
    (local $env4 v128) (local $dec4 v128) (local $tgt4 v128)
    (local $panL4 v128) (local $panR4 v128)
    (local $shPh4 v128) (local $shInc4 v128) (local $shDep4 v128)
    (local $ovR4 v128) (local $ovA4 v128)
    (local $hasOv i32) (local $hasShim i32) (local $hasCont i32)
    ;; Inner step temporaries
    (local $ready4 v128) (local $sound4 v128)
    (local $attRamp4 v128) (local $sig4 v128) (local $mod4 v128)
    (local $contEnv4 v128) (local $decEnv4 v128) (local $oneShotAlive4 v128)
    ;; Finalize / SVF locals
    (local $knee4 v128) (local $head4 v128) (local $peak4 v128)
    (local $mEnv f32) (local $mTgt f32) (local $mAlpha f32)
    (local $l4 v128) (local $r4 v128) (local $m4 v128) (local $gain4 v128)
    (local $rng4 v128) (local $nGainL f32) (local $nGainR f32)
    (local $lpW f32) (local $bpW f32) (local $hpW f32)
    (local $a1 f32) (local $a2 f32) (local $a3 f32)
    (local $ic1L f32) (local $ic2L f32) (local $ic1R f32) (local $ic2R f32)
    (local $inL f32) (local $inR f32) (local $v1 f32) (local $v2 f32) (local $v3 f32)
    (local $zero4 v128)

    (if (i32.le_s (local.get $frames) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $frames) (i32.const 4096))
      (then (local.set $frames (i32.const 4096)))
    )

    (local.set $zero4 (f32x4.splat (f32.const 0.0)))
    (local.set $quadCount (i32.load (i32.const 0)))
    (if (i32.lt_s (local.get $quadCount) (i32.const 0)) (then (local.set $quadCount (i32.const 0))))
    (if (i32.gt_s (local.get $quadCount) (i32.const 16)) (then (local.set $quadCount (i32.const 16))))
    (local.set $mono (i32.load (i32.const 4)))
    (local.set $svfEn (i32.load (i32.const 8)))

    ;; 1. Zero outL and outR cleanly via v128.store + scalar tail
    (local.set $i (i32.const 0))
    (loop $zeroLoop4
      (if (i32.le_s (i32.add (local.get $i) (i32.const 4)) (local.get $frames))
        (then
          (local.set $byteIdx (i32.shl (local.get $i) (i32.const 2)))
          (v128.store (i32.add (i32.const 8192) (local.get $byteIdx)) (local.get $zero4))
          (v128.store (i32.add (i32.const 24576) (local.get $byteIdx)) (local.get $zero4))
          (local.set $i (i32.add (local.get $i) (i32.const 4)))
          (br $zeroLoop4)
        )
      )
    )
    (loop $zeroLoopTail
      (if (i32.lt_s (local.get $i) (local.get $frames))
        (then
          (local.set $byteIdx (i32.shl (local.get $i) (i32.const 2)))
          (f32.store (i32.add (i32.const 8192) (local.get $byteIdx)) (f32.const 0.0))
          (f32.store (i32.add (i32.const 24576) (local.get $byteIdx)) (f32.const 0.0))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $zeroLoopTail)
        )
      )
    )

    ;; 2. Process each active quad in SIMD outer-quad / inner-sample order
    (local.set $q (i32.const 0))
    (loop $quadLoop
      (if (i32.lt_s (local.get $q) (local.get $quadCount))
        (then
          (local.set $qOff (i32.shl (local.get $q) (i32.const 4)))
          (local.set $act4 (v128.load (i32.add (i32.const 256) (local.get $qOff))))
          (if (v128.any_true (local.get $act4))
            (then
              (local.set $del4 (v128.load (i32.add (i32.const 512) (local.get $qOff))))
              (local.set $elap4 (v128.load (i32.add (i32.const 768) (local.get $qOff))))
              (local.set $att4 (i32x4.max_s (v128.load (i32.add (i32.const 1024) (local.get $qOff))) (i32x4.splat (i32.const 1))))
              (local.set $ph4 (v128.load (i32.add (i32.const 1280) (local.get $qOff))))
              (local.set $inc4 (v128.load (i32.add (i32.const 1536) (local.get $qOff))))
              (local.set $swp4 (v128.load (i32.add (i32.const 1792) (local.get $qOff))))
              (local.set $env4 (v128.load (i32.add (i32.const 2048) (local.get $qOff))))
              (local.set $dec4 (v128.load (i32.add (i32.const 2304) (local.get $qOff))))
              (local.set $tgt4 (v128.load (i32.add (i32.const 2560) (local.get $qOff))))
              (local.set $panL4 (v128.load (i32.add (i32.const 2816) (local.get $qOff))))
              (local.set $panR4 (v128.load (i32.add (i32.const 3072) (local.get $qOff))))
              (local.set $shPh4 (v128.load (i32.add (i32.const 3328) (local.get $qOff))))
              (local.set $shInc4 (v128.load (i32.add (i32.const 3584) (local.get $qOff))))
              (local.set $shDep4 (v128.load (i32.add (i32.const 3840) (local.get $qOff))))
              (local.set $ovR4 (v128.load (i32.add (i32.const 4096) (local.get $qOff))))
              (local.set $ovA4 (v128.load (i32.add (i32.const 4352) (local.get $qOff))))

              (local.set $hasOv (v128.any_true (f32x4.ne (local.get $ovA4) (local.get $zero4))))
              (local.set $hasShim (v128.any_true (f32x4.ne (local.get $shDep4) (local.get $zero4))))
              (local.set $hasCont (v128.any_true (f32x4.ge (local.get $tgt4) (local.get $zero4))))

              (local.set $i (i32.const 0))
              (loop $sampleLoop
                (if (i32.lt_s (local.get $i) (local.get $frames))
                  (then
                    ;; ready4 = act4 & (del4 <= 0)
                    (local.set $ready4 (v128.and (local.get $act4) (i32x4.le_s (local.get $del4) (i32x4.splat (i32.const 0)))))
                    ;; decrement delays where act4 & (del4 > 0)
                    (local.set $del4
                      (v128.bitselect
                        (i32x4.sub (local.get $del4) (i32x4.splat (i32.const 1)))
                        (local.get $del4)
                        (v128.and (local.get $act4) (i32x4.gt_s (local.get $del4) (i32x4.splat (i32.const 0))))
                      )
                    )
                    (if (v128.any_true (local.get $ready4))
                      (then
                        ;; Attack ramp min(1.0, elap / att)
                        (local.set $attRamp4
                          (f32x4.min
                            (f32x4.splat (f32.const 1.0))
                            (f32x4.div (f32x4.convert_i32x4_s (local.get $elap4)) (f32x4.convert_i32x4_s (local.get $att4)))
                          )
                        )
                        ;; Fundamental sin4(ph4)
                        (local.set $sig4 (call $sin4 (local.get $ph4)))
                        (if (local.get $hasOv)
                          (then
                            (local.set $sig4
                              (f32x4.add
                                (local.get $sig4)
                                (f32x4.mul (local.get $ovA4) (call $sin4 (f32x4.mul (local.get $ph4) (local.get $ovR4))))
                              )
                            )
                          )
                        )
                        (if (local.get $hasShim)
                          (then
                            (local.set $mod4
                              (f32x4.add
                                (f32x4.splat (f32.const 1.0))
                                (f32x4.mul (local.get $shDep4) (call $sin4 (local.get $shPh4)))
                              )
                            )
                            (local.set $sig4 (f32x4.mul (local.get $sig4) (local.get $mod4)))
                            (local.set $shPh4
                              (v128.bitselect
                                (f32x4.add (local.get $shPh4) (local.get $shInc4))
                                (local.get $shPh4)
                                (local.get $ready4)
                              )
                            )
                          )
                        )
                        ;; Amplitude envelope * attack ramp * ready mask
                        (local.set $sound4 (v128.and (local.get $sig4) (local.get $ready4)))
                        (local.set $sound4 (f32x4.mul (local.get $sound4) (f32x4.mul (local.get $env4) (local.get $attRamp4))))

                        (local.set $byteIdx (i32.shl (local.get $i) (i32.const 2)))
                        (f32.store
                          (i32.add (i32.const 8192) (local.get $byteIdx))
                          (f32.add (f32.load (i32.add (i32.const 8192) (local.get $byteIdx))) (call $hsum4 (f32x4.mul (local.get $sound4) (local.get $panL4))))
                        )
                        (f32.store
                          (i32.add (i32.const 24576) (local.get $byteIdx))
                          (f32.add (f32.load (i32.add (i32.const 24576) (local.get $byteIdx))) (call $hsum4 (f32x4.mul (local.get $sound4) (local.get $panR4))))
                        )

                        ;; Advance phase & optional chirp sweep
                        (local.set $ph4
                          (v128.bitselect
                            (f32x4.add (local.get $ph4) (local.get $inc4))
                            (local.get $ph4)
                            (local.get $ready4)
                          )
                        )
                        (local.set $inc4
                          (v128.bitselect
                            (f32x4.mul (local.get $inc4) (local.get $swp4))
                            (local.get $inc4)
                            (local.get $ready4)
                          )
                        )
                        ;; Wrap phase periodically to keep f32 precision tight
                        (local.set $ph4 (f32x4.sub (local.get $ph4) (f32x4.nearest (local.get $ph4))))

                        ;; Advance envelope: continuous targetAmp >= 0 vs one-shot exponential decay
                        (local.set $decEnv4 (f32x4.mul (local.get $env4) (local.get $dec4)))
                        (if (local.get $hasCont)
                          (then
                            (local.set $contEnv4 (f32x4.add (local.get $env4) (f32x4.mul (f32x4.sub (local.get $tgt4) (local.get $env4)) (local.get $dec4))))
                            (local.set $env4
                              (v128.bitselect
                                (v128.bitselect (local.get $contEnv4) (local.get $decEnv4) (f32x4.ge (local.get $tgt4) (local.get $zero4)))
                                (local.get $env4)
                                (local.get $ready4)
                              )
                            )
                          )
                          (else
                            (local.set $env4 (v128.bitselect (local.get $decEnv4) (local.get $env4) (local.get $ready4)))
                          )
                        )
                        (local.set $elap4
                          (v128.bitselect
                            (i32x4.add (local.get $elap4) (i32x4.splat (i32.const 1)))
                            (local.get $elap4)
                            (local.get $ready4)
                          )
                        )
                        ;; Retire one-shot lanes whose env fell below 1e-6 after attack
                        (local.set $oneShotAlive4
                          (v128.or
                            (f32x4.ge (local.get $tgt4) (local.get $zero4))
                            (v128.or
                              (i32x4.gt_s (local.get $del4) (i32x4.splat (i32.const 0)))
                              (v128.or
                                (i32x4.lt_s (local.get $elap4) (local.get $att4))
                                (f32x4.gt (local.get $env4) (f32x4.splat (f32.const 1e-6)))
                              )
                            )
                          )
                        )
                        (local.set $act4 (v128.and (local.get $act4) (local.get $oneShotAlive4)))
                      )
                    )
                    (local.set $i (i32.add (local.get $i) (i32.const 1)))
                    (br $sampleLoop)
                  )
                )
              )

              ;; Persist updated quad state back to static linear memory
              (v128.store (i32.add (i32.const 256) (local.get $qOff)) (local.get $act4))
              (v128.store (i32.add (i32.const 512) (local.get $qOff)) (local.get $del4))
              (v128.store (i32.add (i32.const 768) (local.get $qOff)) (local.get $elap4))
              (v128.store (i32.add (i32.const 1280) (local.get $qOff)) (f32x4.sub (local.get $ph4) (f32x4.nearest (local.get $ph4))))
              (v128.store (i32.add (i32.const 1536) (local.get $qOff)) (local.get $inc4))
              (v128.store (i32.add (i32.const 2048) (local.get $qOff)) (local.get $env4))
              (v128.store (i32.add (i32.const 3328) (local.get $qOff)) (f32x4.sub (local.get $shPh4) (f32x4.nearest (local.get $shPh4))))
            )
          )
          (local.set $q (i32.add (local.get $q) (i32.const 1)))
          (br $quadLoop)
        )
      )
    )

    ;; 3. Optional stereo SVF noise air/breath layer (uses SIMD xorshift32 rng4)
    (if (local.get $svfEn)
      (then
        (local.set $rng4 (v128.load (i32.const 16)))
        (local.set $nGainL (f32.load (i32.const 48)))
        (local.set $nGainR (f32.load (i32.const 52)))
        (local.set $lpW (f32.load (i32.const 56)))
        (local.set $bpW (f32.load (i32.const 60)))
        (local.set $a1 (f32.load (i32.const 64)))
        (local.set $a2 (f32.load (i32.const 68)))
        (local.set $a3 (f32.load (i32.const 72)))
        (local.set $hpW (f32.load (i32.const 76)))
        (local.set $ic1L (f32.load (i32.const 80)))
        (local.set $ic2L (f32.load (i32.const 84)))
        (local.set $ic1R (f32.load (i32.const 88)))
        (local.set $ic2R (f32.load (i32.const 92)))
        (local.set $i (i32.const 0))
        (loop $svfLoop
          (if (i32.lt_s (local.get $i) (local.get $frames))
            (then
              (local.set $rng4 (v128.xor (local.get $rng4) (i32x4.shl (local.get $rng4) (i32.const 13))))
              (local.set $rng4 (v128.xor (local.get $rng4) (i32x4.shr_u (local.get $rng4) (i32.const 17))))
              (local.set $rng4 (v128.xor (local.get $rng4) (i32x4.shl (local.get $rng4) (i32.const 5))))
              (local.set $inL (f32.mul (f32.convert_i32_s (i32x4.extract_lane 0 (local.get $rng4))) (f32.const 4.656613e-10)))
              (local.set $inR (f32.mul (f32.convert_i32_s (i32x4.extract_lane 1 (local.get $rng4))) (f32.const 4.656613e-10)))

              (local.set $v3 (f32.sub (local.get $inL) (local.get $ic2L)))
              (local.set $v1 (f32.add (f32.mul (local.get $a1) (local.get $ic1L)) (f32.mul (local.get $a2) (local.get $v3))))
              (local.set $v2 (f32.add (local.get $ic2L) (f32.add (f32.mul (local.get $a2) (local.get $ic1L)) (f32.mul (local.get $a3) (local.get $v3)))))
              (local.set $ic1L (f32.sub (f32.mul (f32.const 2.0) (local.get $v1)) (local.get $ic1L)))
              (local.set $ic2L (f32.sub (f32.mul (f32.const 2.0) (local.get $v2)) (local.get $ic2L)))
              (local.set $byteIdx (i32.shl (local.get $i) (i32.const 2)))
              (f32.store
                (i32.add (i32.const 8192) (local.get $byteIdx))
                (f32.add
                  (f32.load (i32.add (i32.const 8192) (local.get $byteIdx)))
                  (f32.mul (local.get $nGainL) (f32.add (f32.mul (local.get $lpW) (local.get $v2)) (f32.add (f32.mul (local.get $bpW) (local.get $v1)) (f32.mul (local.get $hpW) (f32.sub (local.get $inL) (f32.add (local.get $v1) (local.get $v2)))))))
                )
              )

              (local.set $v3 (f32.sub (local.get $inR) (local.get $ic2R)))
              (local.set $v1 (f32.add (f32.mul (local.get $a1) (local.get $ic1R)) (f32.mul (local.get $a2) (local.get $v3))))
              (local.set $v2 (f32.add (local.get $ic2R) (f32.add (f32.mul (local.get $a2) (local.get $ic1R)) (f32.mul (local.get $a3) (local.get $v3)))))
              (local.set $ic1R (f32.sub (f32.mul (f32.const 2.0) (local.get $v1)) (local.get $ic1R)))
              (local.set $ic2R (f32.sub (f32.mul (f32.const 2.0) (local.get $v2)) (local.get $ic2R)))
              (f32.store
                (i32.add (i32.const 24576) (local.get $byteIdx))
                (f32.add
                  (f32.load (i32.add (i32.const 24576) (local.get $byteIdx)))
                  (f32.mul (local.get $nGainR) (f32.add (f32.mul (local.get $lpW) (local.get $v2)) (f32.add (f32.mul (local.get $bpW) (local.get $v1)) (f32.mul (local.get $hpW) (f32.sub (local.get $inR) (f32.add (local.get $v1) (local.get $v2)))))))
                )
              )
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (br $svfLoop)
            )
          )
        )
        (v128.store (i32.const 16) (local.get $rng4))
        (f32.store (i32.const 80) (local.get $ic1L))
        (f32.store (i32.const 84) (local.get $ic2L))
        (f32.store (i32.const 88) (local.get $ic1R))
        (f32.store (i32.const 92) (local.get $ic2R))
      )
    )

    ;; 4. Vectorized 4-sample master ramp, mono collapse, soft-knee limiter, denormal flush & peak track
    (local.set $mEnv (f32.load (i32.const 96)))
    (local.set $mTgt (f32.load (i32.const 100)))
    (local.set $mAlpha (f32.load (i32.const 104)))
    (local.set $knee4 (f32x4.splat (f32.load (i32.const 32))))
    (local.set $head4 (f32x4.splat (f32.sub (f32.load (i32.const 36)) (f32.load (i32.const 32)))))
    (local.set $peak4 (local.get $zero4))

    (local.set $i (i32.const 0))
    (loop $finLoop
      (if (i32.le_s (i32.add (local.get $i) (i32.const 4)) (local.get $frames))
        (then
          (local.set $byteIdx (i32.shl (local.get $i) (i32.const 2)))
          (local.set $l4 (v128.load (i32.add (i32.const 8192) (local.get $byteIdx))))
          (local.set $r4 (v128.load (i32.add (i32.const 24576) (local.get $byteIdx))))
          ;; Master envelope per sample for crisp de-zippering
          (local.set $mEnv (f32.add (local.get $mEnv) (f32.mul (f32.sub (local.get $mTgt) (local.get $mEnv)) (local.get $mAlpha))))
          (local.set $gain4 (f32x4.replace_lane 0 (local.get $zero4) (local.get $mEnv)))
          (local.set $mEnv (f32.add (local.get $mEnv) (f32.mul (f32.sub (local.get $mTgt) (local.get $mEnv)) (local.get $mAlpha))))
          (local.set $gain4 (f32x4.replace_lane 1 (local.get $gain4) (local.get $mEnv)))
          (local.set $mEnv (f32.add (local.get $mEnv) (f32.mul (f32.sub (local.get $mTgt) (local.get $mEnv)) (local.get $mAlpha))))
          (local.set $gain4 (f32x4.replace_lane 2 (local.get $gain4) (local.get $mEnv)))
          (local.set $mEnv (f32.add (local.get $mEnv) (f32.mul (f32.sub (local.get $mTgt) (local.get $mEnv)) (local.get $mAlpha))))
          (local.set $gain4 (f32x4.replace_lane 3 (local.get $gain4) (local.get $mEnv)))

          (local.set $l4 (f32x4.mul (local.get $l4) (local.get $gain4)))
          (local.set $r4 (f32x4.mul (local.get $r4) (local.get $gain4)))
          (if (local.get $mono)
            (then
              (local.set $m4 (f32x4.mul (f32x4.add (local.get $l4) (local.get $r4)) (f32x4.splat (f32.const 0.5))))
              (local.set $l4 (local.get $m4))
              (local.set $r4 (local.get $m4))
            )
          )
          (local.set $l4 (call $softLimit4 (local.get $l4) (local.get $knee4) (local.get $head4)))
          (local.set $r4 (call $softLimit4 (local.get $r4) (local.get $knee4) (local.get $head4)))
          (v128.store (i32.add (i32.const 8192) (local.get $byteIdx)) (local.get $l4))
          (v128.store (i32.add (i32.const 24576) (local.get $byteIdx)) (local.get $r4))
          (local.set $peak4 (f32x4.max (local.get $peak4) (f32x4.max (f32x4.abs (local.get $l4)) (f32x4.abs (local.get $r4)))))
          (local.set $i (i32.add (local.get $i) (i32.const 4)))
          (br $finLoop)
        )
      )
    )
    (loop $finTail
      (if (i32.lt_s (local.get $i) (local.get $frames))
        (then
          (local.set $byteIdx (i32.shl (local.get $i) (i32.const 2)))
          (local.set $mEnv (f32.add (local.get $mEnv) (f32.mul (f32.sub (local.get $mTgt) (local.get $mEnv)) (local.get $mAlpha))))
          (local.set $inL (f32.mul (f32.load (i32.add (i32.const 8192) (local.get $byteIdx))) (local.get $mEnv)))
          (local.set $inR (f32.mul (f32.load (i32.add (i32.const 24576) (local.get $byteIdx))) (local.get $mEnv)))
          (if (local.get $mono)
            (then
              (local.set $v1 (f32.mul (f32.add (local.get $inL) (local.get $inR)) (f32.const 0.5)))
              (local.set $inL (local.get $v1))
              (local.set $inR (local.get $v1))
            )
          )
          (local.set $l4 (call $softLimit4 (f32x4.splat (local.get $inL)) (local.get $knee4) (local.get $head4)))
          (local.set $r4 (call $softLimit4 (f32x4.splat (local.get $inR)) (local.get $knee4) (local.get $head4)))
          (local.set $inL (f32x4.extract_lane 0 (local.get $l4)))
          (local.set $inR (f32x4.extract_lane 0 (local.get $r4)))
          (f32.store (i32.add (i32.const 8192) (local.get $byteIdx)) (local.get $inL))
          (f32.store (i32.add (i32.const 24576) (local.get $byteIdx)) (local.get $inR))
          (local.set $peak4 (f32x4.max (local.get $peak4) (f32x4.max (f32x4.abs (local.get $l4)) (f32x4.abs (local.get $r4)))))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $finTail)
        )
      )
    )
    (f32.store (i32.const 96) (local.get $mEnv))
    ;; Store max scalar peak in lim4[2]
    (local.set $peak4 (f32x4.max (local.get $peak4) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $peak4) (local.get $peak4))))
    (local.set $peak4 (f32x4.max (local.get $peak4) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $peak4) (local.get $peak4))))
    (f32.store (i32.const 40) (f32x4.extract_lane 0 (local.get $peak4)))

    ;; Count active lanes cleanly
    (local.set $actCount (i32.const 0))
    (local.set $q (i32.const 0))
    (loop $cntLoop
      (if (i32.lt_s (local.get $q) (local.get $quadCount))
        (then
          (local.set $qOff (i32.shl (local.get $q) (i32.const 4)))
          (local.set $act4 (v128.load (i32.add (i32.const 256) (local.get $qOff))))
          (local.set $actCount
            (i32.add (local.get $actCount) (i32.sub (i32.const 0) (call $hsum4_i32 (local.get $act4))))
          )
          (local.set $q (i32.add (local.get $q) (i32.const 1)))
          (br $cntLoop)
        )
      )
    )
    (i32.store (i32.const 12) (local.get $actCount))
  )

  ;; Helper integer lane sum for active (-1/0) mask count
  (func $hsum4_i32 (param $v v128) (result i32)
    (i32.add
      (i32.add (i32x4.extract_lane 0 (local.get $v)) (i32x4.extract_lane 1 (local.get $v)))
      (i32.add (i32x4.extract_lane 2 (local.get $v)) (i32x4.extract_lane 3 (local.get $v)))
    )
  )
)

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
;;   112..127    postLp4       [f32: lpAlpha (0=off), f32: lpL, f32: lpR, i32: limMode (0=rational, 1=tanh)]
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
    (local $t v128) (local $half v128) (local $u v128) (local $x v128) (local $z v128) (local $p v128)
    (local.set $t (f32x4.sub (local.get $turns) (f32x4.nearest (local.get $turns))))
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
    (f32x4.mul (local.get $x) (f32x4.add (f32x4.splat (f32.const 1.0)) (f32x4.mul (local.get $z) (local.get $p))))
  )

  ;; Pure-f32x4 Pade [7/6] tanh(u) accurate to < 3e-7 over |u| <= 2.5.
  (func $padeTanh4 (param $u v128) (result v128)
    (local $z v128)
    (local.set $z (f32x4.mul (local.get $u) (local.get $u)))
    (f32x4.div
      (f32x4.mul (local.get $u)
        (f32x4.add (f32x4.splat (f32.const 135135.0))
          (f32x4.mul (local.get $z)
            (f32x4.add (f32x4.splat (f32.const 17325.0))
              (f32x4.mul (local.get $z)
                (f32x4.add (f32x4.splat (f32.const 378.0)) (local.get $z)))))))
      (f32x4.add (f32x4.splat (f32.const 135135.0))
        (f32x4.mul (local.get $z)
          (f32x4.add (f32x4.splat (f32.const 62370.0))
            (f32x4.mul (local.get $z)
              (f32x4.add (f32x4.splat (f32.const 3150.0))
                (f32x4.mul (local.get $z) (f32x4.splat (f32.const 28.0)))))))))
  )

  ;; Branchless 4-lane soft-knee limiter (limMode=0: rational; limMode=1: tanh) + denormal flush.
  (func $softLimit4 (param $x v128) (param $knee4 v128) (param $head4 v128) (param $limMode i32) (result v128)
    (local $ax v128) (local $ex v128) (local $t v128) (local $t2 v128) (local $limited v128)
    (local $clean v128) (local $one4 v128) (local $two4 v128) (local $over v128)
    (local.set $one4 (f32x4.splat (f32.const 1.0)))
    (local.set $ax (f32x4.abs (local.get $x)))
    (local.set $clean
      (v128.bitselect
        (local.get $x)
        (f32x4.splat (f32.const 0.0))
        (v128.and (f32x4.gt (local.get $ax) (f32x4.splat (f32.const 1e-20))) (f32x4.lt (local.get $ax) (f32x4.splat (f32.const 1e20))))
      )
    )
    (local.set $ax (f32x4.abs (local.get $clean)))
    (local.set $over (f32x4.gt (local.get $ax) (local.get $knee4)))
    (if (i32.eqz (v128.any_true (local.get $over))) (then (return (local.get $clean))))
    (local.set $ex (f32x4.div (f32x4.sub (local.get $ax) (local.get $knee4)) (local.get $head4)))
    (if (local.get $limMode)
      (then
        ;; Exact tanh knee: clamp ex at 9.0, use direct Pade on <= 2.5 else 2x angle-doubling
        (local.set $t (call $padeTanh4 (f32x4.min (local.get $ex) (f32x4.splat (f32.const 2.5)))))
        (if (v128.any_true (f32x4.gt (local.get $ex) (f32x4.splat (f32.const 2.5))))
          (then
            (local.set $two4 (f32x4.splat (f32.const 2.0)))
            (local.set $t2 (call $padeTanh4 (f32x4.mul (f32x4.min (local.get $ex) (f32x4.splat (f32.const 9.0))) (f32x4.splat (f32.const 0.25)))))
            (local.set $t2 (f32x4.div (f32x4.mul (local.get $two4) (local.get $t2)) (f32x4.add (local.get $one4) (f32x4.mul (local.get $t2) (local.get $t2)))))
            (local.set $t2 (f32x4.div (f32x4.mul (local.get $two4) (local.get $t2)) (f32x4.add (local.get $one4) (f32x4.mul (local.get $t2) (local.get $t2)))))
            (local.set $t2 (v128.bitselect (local.get $one4) (local.get $t2) (f32x4.ge (local.get $ex) (f32x4.splat (f32.const 9.0)))))
            (local.set $t (v128.bitselect (local.get $t2) (local.get $t) (f32x4.gt (local.get $ex) (f32x4.splat (f32.const 2.5)))))
          )
        )
        (local.set $limited (f32x4.add (local.get $knee4) (f32x4.mul (local.get $head4) (local.get $t))))
      )
      (else
        (local.set $limited
          (f32x4.add (local.get $knee4) (f32x4.div (f32x4.mul (local.get $head4) (local.get $ex)) (f32x4.add (local.get $one4) (local.get $ex))))
        )
      )
    )
    (v128.bitselect
      (v128.or (local.get $limited) (v128.and (local.get $clean) (v128.const i32x4 0x80000000 0x80000000 0x80000000 0x80000000)))
      (local.get $clean)
      (local.get $over)
    )
  )

  (func (export "renderBlock") (param $frames i32)
    (local $q i32) (local $quadCount i32) (local $qOff i32)
    (local $i i32) (local $byteIdx i32) (local $endByte i32)
    (local $mono i32) (local $svfEn i32) (local $limMode i32) (local $actCount i32)
    ;; Per-quad SIMD locals
    (local $act4 v128) (local $del4 v128) (local $elap4 v128) (local $att4 v128) (local $invAtt4 v128)
    (local $ph4 v128) (local $inc4 v128) (local $swp4 v128)
    (local $env4 v128) (local $dec4 v128) (local $tgt4 v128)
    (local $panL4 v128) (local $panR4 v128)
    (local $shPh4 v128) (local $shInc4 v128) (local $shDep4 v128)
    (local $ovR4 v128) (local $ovA4 v128)
    (local $hasOv i32) (local $allOv2 i32) (local $allIntOv i32) (local $ovDirty i32) (local $hasShim i32) (local $hasCont i32) (local $steady i32)
    ;; Steady-state coupled-form phasor locals
    (local $s1 v128) (local $c1 v128) (local $ds1 v128) (local $d1m1 v128)
    (local $s2 v128) (local $c2 v128) (local $ds2 v128) (local $d1m2 v128)
    (local $shS v128) (local $shC v128) (local $shDs v128) (local $shD1m v128)
    (local $ns v128) (local $nc v128) (local $phOv v128) (local $ovMask v128) (local $wrap4 v128)
    ;; Inner step temporaries & constants
    (local $ready4 v128) (local $sound4 v128) (local $hs v128)
    (local $attRamp4 v128) (local $sig4 v128) (local $mod4 v128)
    (local $contEnv4 v128) (local $decEnv4 v128) (local $oneShotAlive4 v128)
    (local $zero4 v128) (local $one4 v128) (local $two4 v128) (local $half4 v128) (local $qtr4 v128)
    (local $floor4 v128) (local $i32One4 v128) (local $i32Zero4 v128) (local $isContMask v128)
    ;; Finalize / SVF / post-LP locals
    (local $knee4 v128) (local $head4 v128) (local $peak4 v128)
    (local $mEnv f32) (local $mTgt f32) (local $mAlpha f32) (local $constGain i32)
    (local $postLpA f32) (local $postLpL f32) (local $postLpR f32)
    (local $l4 v128) (local $r4 v128) (local $m4 v128) (local $gain4 v128)
    (local $rng4 v128) (local $nGainL f32) (local $nGainR f32)
    (local $lpW f32) (local $bpW f32) (local $hpW f32)
    (local $a1 f32) (local $a2 f32) (local $a3 f32)
    (local $ic1L f32) (local $ic2L f32) (local $ic1R f32) (local $ic2R f32)
    (local $inL f32) (local $inR f32) (local $v1 f32) (local $v2 f32) (local $v3 f32)

    (if (i32.le_s (local.get $frames) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $frames) (i32.const 4096)) (then (local.set $frames (i32.const 4096))))
    (local.set $endByte (i32.shl (local.get $frames) (i32.const 2)))

    (local.set $zero4 (f32x4.splat (f32.const 0.0)))
    (local.set $one4 (f32x4.splat (f32.const 1.0)))
    (local.set $two4 (f32x4.splat (f32.const 2.0)))
    (local.set $half4 (f32x4.splat (f32.const 0.5)))
    (local.set $qtr4 (f32x4.splat (f32.const 0.25)))
    (local.set $floor4 (f32x4.splat (f32.const 1e-6)))
    (local.set $i32One4 (i32x4.splat (i32.const 1)))
    (local.set $i32Zero4 (i32x4.splat (i32.const 0)))

    (local.set $quadCount (i32.load (i32.const 0)))
    (if (i32.lt_s (local.get $quadCount) (i32.const 0)) (then (local.set $quadCount (i32.const 0))))
    (if (i32.gt_s (local.get $quadCount) (i32.const 16)) (then (local.set $quadCount (i32.const 16))))
    (local.set $mono (i32.load (i32.const 4)))
    (local.set $svfEn (i32.load (i32.const 8)))
    (local.set $limMode (i32.load (i32.const 124)))

    ;; 1. Zero outL and outR cleanly via v128.store + scalar tail
    (local.set $byteIdx (i32.const 0))
    (loop $zeroLoop4
      (if (i32.le_s (i32.add (local.get $byteIdx) (i32.const 16)) (local.get $endByte))
        (then
          (v128.store offset=8192 (local.get $byteIdx) (local.get $zero4))
          (v128.store offset=24576 (local.get $byteIdx) (local.get $zero4))
          (local.set $byteIdx (i32.add (local.get $byteIdx) (i32.const 16)))
          (br $zeroLoop4)
        )
      )
    )
    (loop $zeroLoopTail
      (if (i32.lt_s (local.get $byteIdx) (local.get $endByte))
        (then
          (f32.store offset=8192 (local.get $byteIdx) (f32.const 0.0))
          (f32.store offset=24576 (local.get $byteIdx) (f32.const 0.0))
          (local.set $byteIdx (i32.add (local.get $byteIdx) (i32.const 4)))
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
          (local.set $act4 (v128.load offset=256 (local.get $qOff)))
          (if (v128.any_true (local.get $act4))
            (then
              (local.set $del4 (v128.load offset=512 (local.get $qOff)))
              (local.set $elap4 (v128.load offset=768 (local.get $qOff)))
              (local.set $att4 (i32x4.max_s (v128.load offset=1024 (local.get $qOff)) (local.get $i32One4)))
              (local.set $ph4 (v128.load offset=1280 (local.get $qOff)))
              (local.set $inc4 (v128.load offset=1536 (local.get $qOff)))
              (local.set $swp4 (v128.load offset=1792 (local.get $qOff)))
              (local.set $env4 (v128.load offset=2048 (local.get $qOff)))
              (local.set $dec4 (v128.load offset=2304 (local.get $qOff)))
              (local.set $tgt4 (v128.load offset=2560 (local.get $qOff)))
              (local.set $panL4 (v128.load offset=2816 (local.get $qOff)))
              (local.set $panR4 (v128.load offset=3072 (local.get $qOff)))
              (local.set $shPh4 (v128.load offset=3328 (local.get $qOff)))
              (local.set $shInc4 (v128.load offset=3584 (local.get $qOff)))
              (local.set $shDep4 (v128.load offset=3840 (local.get $qOff)))
              (local.set $ovR4 (v128.load offset=4096 (local.get $qOff)))
              (local.set $ovA4 (v128.load offset=4352 (local.get $qOff)))

              (local.set $hasOv (v128.any_true (f32x4.ne (local.get $ovA4) (local.get $zero4))))
              (local.set $hasShim (v128.any_true (f32x4.ne (local.get $shDep4) (local.get $zero4))))
              (local.set $isContMask (f32x4.ge (local.get $tgt4) (local.get $zero4)))
              (local.set $hasCont (v128.any_true (local.get $isContMask)))

              ;; Fast steady-state path: no pending delay, attack done, fixed frequency (no sweep)
              (local.set $steady
                (i32.and
                  (i32.eqz (v128.any_true (v128.and (local.get $act4) (i32x4.gt_s (local.get $del4) (local.get $i32Zero4)))))
                  (i32.and
                    (i32.eqz (v128.any_true (v128.and (local.get $act4) (i32x4.lt_s (local.get $elap4) (local.get $att4)))))
                    (i32.eqz (v128.any_true (v128.and (local.get $act4) (f32x4.ne (local.get $swp4) (local.get $one4)))))
                  )
                )
              )

              (if (local.get $steady)
                (then
                  ;; Precompute coupled-form rotation factors: d1m = 2 * sin^2(pi * inc)
                  (local.set $ds1 (call $sin4 (local.get $inc4)))
                  (local.set $ns (call $sin4 (f32x4.mul (local.get $inc4) (local.get $half4))))
                  (local.set $d1m1 (f32x4.mul (local.get $two4) (f32x4.mul (local.get $ns) (local.get $ns))))
                  (local.set $ovMask (v128.and (local.get $act4) (f32x4.ne (local.get $ovA4) (local.get $zero4))))
                  (local.set $allOv2
                    (i32.and (local.get $hasOv)
                      (i32.eqz (v128.any_true (v128.and (local.get $ovMask) (f32x4.ne (local.get $ovR4) (local.get $two4))))))
                  )
                  (local.set $allIntOv (i32.const 1))
                  (local.set $ovDirty (i32.const 0))
                  (if (i32.and (local.get $hasOv) (i32.eqz (local.get $allOv2)))
                    (then
                      (local.set $allIntOv
                        (i32.eqz (v128.any_true (v128.and (local.get $ovMask) (f32x4.ne (local.get $ovR4) (f32x4.nearest (local.get $ovR4))))))
                      )
                      (local.set $phOv (f32x4.mul (local.get $inc4) (local.get $ovR4)))
                      (local.set $ds2 (call $sin4 (local.get $phOv)))
                      (local.set $ns (call $sin4 (f32x4.mul (local.get $phOv) (local.get $half4))))
                      (local.set $d1m2 (f32x4.mul (local.get $two4) (f32x4.mul (local.get $ns) (local.get $ns))))
                    )
                  )
                  (if (local.get $hasShim)
                    (then
                      (local.set $shDs (call $sin4 (local.get $shInc4)))
                      (local.set $ns (call $sin4 (f32x4.mul (local.get $shInc4) (local.get $half4))))
                      (local.set $shD1m (f32x4.mul (local.get $two4) (f32x4.mul (local.get $ns) (local.get $ns))))
                    )
                  )

                  (local.set $i (i32.const 0))
                  (local.set $byteIdx (i32.const 0))
                  (block $steadyDone
                    (loop $steadyLoop
                      (br_if $steadyDone (i32.ge_s (local.get $i) (local.get $frames)))
                      ;; Re-anchor phasors every 16 samples from exact ph4 -> 0 cumulative drift, < 3.9e-6 error
                      (if (i32.eqz (i32.and (local.get $i) (i32.const 15)))
                        (then
                          (local.set $s1 (call $sin4 (local.get $ph4)))
                          (local.set $c1 (call $sin4 (f32x4.add (local.get $ph4) (local.get $qtr4))))
                          (if (i32.and (local.get $hasOv) (i32.eqz (local.get $allOv2)))
                            (then (local.set $ovDirty (i32.const 1)))
                          )
                          (if (local.get $hasShim)
                            (then
                              (local.set $shS (call $sin4 (local.get $shPh4)))
                              (local.set $shC (call $sin4 (f32x4.add (local.get $shPh4) (local.get $qtr4))))
                            )
                          )
                        )
                      )
                      ;; Re-anchor non-2nd overtone phasor on 16-sample cadence or immediately after ph4 wrap (non-integer ovR)
                      (if (local.get $ovDirty)
                        (then
                          (local.set $phOv (f32x4.mul (local.get $ph4) (local.get $ovR4)))
                          (local.set $s2 (call $sin4 (local.get $phOv)))
                          (local.set $c2 (call $sin4 (f32x4.add (local.get $phOv) (local.get $qtr4))))
                          (local.set $ovDirty (i32.const 0))
                        )
                      )

                      (local.set $sig4 (local.get $s1))
                      (if (local.get $hasOv)
                        (then
                          (if (local.get $allOv2)
                            (then
                              ;; Exact 2nd harmonic: sin(2*theta) = 2 * sin(theta) * cos(theta)
                              (local.set $sig4 (f32x4.add (local.get $sig4) (f32x4.mul (local.get $ovA4) (f32x4.mul (local.get $two4) (f32x4.mul (local.get $s1) (local.get $c1))))))
                            )
                            (else
                              (local.set $sig4 (f32x4.add (local.get $sig4) (f32x4.mul (local.get $ovA4) (local.get $s2))))
                              (local.set $ns (f32x4.add (local.get $s2) (f32x4.sub (f32x4.mul (local.get $c2) (local.get $ds2)) (f32x4.mul (local.get $s2) (local.get $d1m2)))))
                              (local.set $nc (f32x4.sub (local.get $c2) (f32x4.add (f32x4.mul (local.get $s2) (local.get $ds2)) (f32x4.mul (local.get $c2) (local.get $d1m2)))))
                              (local.set $s2 (local.get $ns))
                              (local.set $c2 (local.get $nc))
                            )
                          )
                        )
                      )
                      (if (local.get $hasShim)
                        (then
                          (local.set $sig4 (f32x4.mul (local.get $sig4) (f32x4.add (local.get $one4) (f32x4.mul (local.get $shDep4) (local.get $shS)))))
                          (local.set $ns (f32x4.add (local.get $shS) (f32x4.sub (f32x4.mul (local.get $shC) (local.get $shDs)) (f32x4.mul (local.get $shS) (local.get $shD1m)))))
                          (local.set $nc (f32x4.sub (local.get $shC) (f32x4.add (f32x4.mul (local.get $shS) (local.get $shDs)) (f32x4.mul (local.get $shC) (local.get $shD1m)))))
                          (local.set $shS (local.get $ns))
                          (local.set $shC (local.get $nc))
                          (local.set $shPh4 (v128.bitselect (f32x4.add (local.get $shPh4) (local.get $shInc4)) (local.get $shPh4) (local.get $act4)))
                        )
                      )

                      (local.set $sound4 (f32x4.mul (v128.and (local.get $sig4) (local.get $act4)) (local.get $env4)))

                      ;; Inlined hsum4 -> outL[i] & outR[i]
                      (local.set $hs (f32x4.mul (local.get $sound4) (local.get $panL4)))
                      (local.set $hs (f32x4.add (local.get $hs) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $hs) (local.get $hs))))
                      (local.set $hs (f32x4.add (local.get $hs) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $hs) (local.get $hs))))
                      (f32.store offset=8192 (local.get $byteIdx) (f32.add (f32.load offset=8192 (local.get $byteIdx)) (f32x4.extract_lane 0 (local.get $hs))))

                      (local.set $hs (f32x4.mul (local.get $sound4) (local.get $panR4)))
                      (local.set $hs (f32x4.add (local.get $hs) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $hs) (local.get $hs))))
                      (local.set $hs (f32x4.add (local.get $hs) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $hs) (local.get $hs))))
                      (f32.store offset=24576 (local.get $byteIdx) (f32.add (f32.load offset=24576 (local.get $byteIdx)) (f32x4.extract_lane 0 (local.get $hs))))

                      ;; Rotate fundamental phasor & advance bit-exact phase
                      (local.set $ns (f32x4.add (local.get $s1) (f32x4.sub (f32x4.mul (local.get $c1) (local.get $ds1)) (f32x4.mul (local.get $s1) (local.get $d1m1)))))
                      (local.set $nc (f32x4.sub (local.get $c1) (f32x4.add (f32x4.mul (local.get $s1) (local.get $ds1)) (f32x4.mul (local.get $c1) (local.get $d1m1)))))
                      (local.set $s1 (local.get $ns))
                      (local.set $c1 (local.get $nc))
                      (local.set $ph4 (v128.bitselect (f32x4.add (local.get $ph4) (local.get $inc4)) (local.get $ph4) (local.get $act4)))
                      (local.set $wrap4 (f32x4.nearest (local.get $ph4)))
                      (local.set $ph4 (f32x4.sub (local.get $ph4) (local.get $wrap4)))
                      (if (i32.eqz (local.get $allIntOv))
                        (then
                          (if (v128.any_true (v128.and (local.get $ovMask) (f32x4.ne (local.get $wrap4) (local.get $zero4))))
                            (then (local.set $ovDirty (i32.const 1)))
                          )
                        )
                      )

                      ;; Advance envelope & elapsed (elap increments before active retirement, matching TS)
                      (local.set $elap4 (v128.bitselect (i32x4.add (local.get $elap4) (local.get $i32One4)) (local.get $elap4) (local.get $act4)))
                      (local.set $decEnv4 (f32x4.mul (local.get $env4) (local.get $dec4)))
                      (if (local.get $hasCont)
                        (then
                          (local.set $contEnv4 (f32x4.add (local.get $env4) (f32x4.mul (f32x4.sub (local.get $tgt4) (local.get $env4)) (local.get $dec4))))
                          (local.set $env4
                            (v128.bitselect
                              (v128.bitselect (local.get $contEnv4) (local.get $decEnv4) (local.get $isContMask))
                              (local.get $env4)
                              (local.get $act4)
                            )
                          )
                          (local.set $act4 (v128.and (local.get $act4) (v128.or (local.get $isContMask) (f32x4.gt (local.get $env4) (local.get $floor4)))))
                        )
                        (else
                          (local.set $env4 (v128.bitselect (local.get $decEnv4) (local.get $env4) (local.get $act4)))
                          (local.set $act4 (v128.and (local.get $act4) (f32x4.gt (local.get $env4) (local.get $floor4))))
                          (br_if $steadyDone (i32.eqz (v128.any_true (local.get $act4))))
                        )
                      )

                      (local.set $i (i32.add (local.get $i) (i32.const 1)))
                      (local.set $byteIdx (i32.add (local.get $byteIdx) (i32.const 4)))
                      (br $steadyLoop)
                    )
                  )
                )
                (else
                  ;; General path: hoisted invAtt4, handles delay, attack ramp, and pitch sweep
                  (local.set $invAtt4 (f32x4.div (local.get $one4) (f32x4.convert_i32x4_s (local.get $att4))))
                  (local.set $byteIdx (i32.const 0))
                  (loop $sampleLoop
                    (if (i32.lt_s (local.get $byteIdx) (local.get $endByte))
                      (then
                        (local.set $ready4 (v128.and (local.get $act4) (i32x4.le_s (local.get $del4) (local.get $i32Zero4))))
                        (local.set $del4
                          (v128.bitselect
                            (i32x4.sub (local.get $del4) (local.get $i32One4))
                            (local.get $del4)
                            (v128.and (local.get $act4) (i32x4.gt_s (local.get $del4) (local.get $i32Zero4)))
                          )
                        )
                        (if (v128.any_true (local.get $ready4))
                          (then
                            (local.set $attRamp4 (f32x4.min (local.get $one4) (f32x4.mul (f32x4.convert_i32x4_s (local.get $elap4)) (local.get $invAtt4))))
                            (local.set $sig4 (call $sin4 (local.get $ph4)))
                            (if (local.get $hasOv)
                              (then
                                (local.set $sig4 (f32x4.add (local.get $sig4) (f32x4.mul (local.get $ovA4) (call $sin4 (f32x4.mul (local.get $ph4) (local.get $ovR4))))))
                              )
                            )
                            (if (local.get $hasShim)
                              (then
                                (local.set $mod4 (f32x4.add (local.get $one4) (f32x4.mul (local.get $shDep4) (call $sin4 (local.get $shPh4)))))
                                (local.set $sig4 (f32x4.mul (local.get $sig4) (local.get $mod4)))
                                (local.set $shPh4 (v128.bitselect (f32x4.add (local.get $shPh4) (local.get $shInc4)) (local.get $shPh4) (local.get $ready4)))
                              )
                            )
                            (local.set $sound4 (f32x4.mul (v128.and (local.get $sig4) (local.get $ready4)) (f32x4.mul (local.get $env4) (local.get $attRamp4))))

                            (local.set $hs (f32x4.mul (local.get $sound4) (local.get $panL4)))
                            (local.set $hs (f32x4.add (local.get $hs) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $hs) (local.get $hs))))
                            (local.set $hs (f32x4.add (local.get $hs) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $hs) (local.get $hs))))
                            (f32.store offset=8192 (local.get $byteIdx) (f32.add (f32.load offset=8192 (local.get $byteIdx)) (f32x4.extract_lane 0 (local.get $hs))))

                            (local.set $hs (f32x4.mul (local.get $sound4) (local.get $panR4)))
                            (local.set $hs (f32x4.add (local.get $hs) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $hs) (local.get $hs))))
                            (local.set $hs (f32x4.add (local.get $hs) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $hs) (local.get $hs))))
                            (f32.store offset=24576 (local.get $byteIdx) (f32.add (f32.load offset=24576 (local.get $byteIdx)) (f32x4.extract_lane 0 (local.get $hs))))

                            (local.set $ph4 (v128.bitselect (f32x4.add (local.get $ph4) (local.get $inc4)) (local.get $ph4) (local.get $ready4)))
                            (local.set $inc4 (v128.bitselect (f32x4.mul (local.get $inc4) (local.get $swp4)) (local.get $inc4) (local.get $ready4)))
                            (local.set $ph4 (f32x4.sub (local.get $ph4) (f32x4.nearest (local.get $ph4))))

                            (local.set $decEnv4 (f32x4.mul (local.get $env4) (local.get $dec4)))
                            (if (local.get $hasCont)
                              (then
                                (local.set $contEnv4 (f32x4.add (local.get $env4) (f32x4.mul (f32x4.sub (local.get $tgt4) (local.get $env4)) (local.get $dec4))))
                                (local.set $env4
                                  (v128.bitselect
                                    (v128.bitselect (local.get $contEnv4) (local.get $decEnv4) (local.get $isContMask))
                                    (local.get $env4)
                                    (local.get $ready4)
                                  )
                                )
                              )
                              (else
                                (local.set $env4 (v128.bitselect (local.get $decEnv4) (local.get $env4) (local.get $ready4)))
                              )
                            )
                            (local.set $elap4 (v128.bitselect (i32x4.add (local.get $elap4) (local.get $i32One4)) (local.get $elap4) (local.get $ready4)))
                            (local.set $oneShotAlive4
                              (v128.or (local.get $isContMask)
                                (v128.or (i32x4.gt_s (local.get $del4) (local.get $i32Zero4))
                                  (v128.or (i32x4.lt_s (local.get $elap4) (local.get $att4)) (f32x4.gt (local.get $env4) (local.get $floor4)))))
                            )
                            (local.set $act4 (v128.and (local.get $act4) (local.get $oneShotAlive4)))
                          )
                        )
                        (local.set $byteIdx (i32.add (local.get $byteIdx) (i32.const 4)))
                        (br $sampleLoop)
                      )
                    )
                  )
                )
              )

              ;; Persist updated quad state back to static linear memory
              (v128.store offset=256 (local.get $qOff) (local.get $act4))
              (v128.store offset=512 (local.get $qOff) (local.get $del4))
              (v128.store offset=768 (local.get $qOff) (local.get $elap4))
              (v128.store offset=1280 (local.get $qOff) (f32x4.sub (local.get $ph4) (f32x4.nearest (local.get $ph4))))
              (v128.store offset=1536 (local.get $qOff) (local.get $inc4))
              (v128.store offset=2048 (local.get $qOff) (local.get $env4))
              (v128.store offset=3328 (local.get $qOff) (f32x4.sub (local.get $shPh4) (f32x4.nearest (local.get $shPh4))))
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
        (local.set $byteIdx (i32.const 0))
        (loop $svfLoop
          (if (i32.lt_s (local.get $byteIdx) (local.get $endByte))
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
              (f32.store offset=8192 (local.get $byteIdx)
                (f32.add (f32.load offset=8192 (local.get $byteIdx))
                  (f32.mul (local.get $nGainL) (f32.add (f32.mul (local.get $lpW) (local.get $v2)) (f32.add (f32.mul (local.get $bpW) (local.get $v1)) (f32.mul (local.get $hpW) (f32.sub (local.get $inL) (f32.add (local.get $v1) (local.get $v2)))))))))

              (local.set $v3 (f32.sub (local.get $inR) (local.get $ic2R)))
              (local.set $v1 (f32.add (f32.mul (local.get $a1) (local.get $ic1R)) (f32.mul (local.get $a2) (local.get $v3))))
              (local.set $v2 (f32.add (local.get $ic2R) (f32.add (f32.mul (local.get $a2) (local.get $ic1R)) (f32.mul (local.get $a3) (local.get $v3)))))
              (local.set $ic1R (f32.sub (f32.mul (f32.const 2.0) (local.get $v1)) (local.get $ic1R)))
              (local.set $ic2R (f32.sub (f32.mul (f32.const 2.0) (local.get $v2)) (local.get $ic2R)))
              (f32.store offset=24576 (local.get $byteIdx)
                (f32.add (f32.load offset=24576 (local.get $byteIdx))
                  (f32.mul (local.get $nGainR) (f32.add (f32.mul (local.get $lpW) (local.get $v2)) (f32.add (f32.mul (local.get $bpW) (local.get $v1)) (f32.mul (local.get $hpW) (f32.sub (local.get $inR) (f32.add (local.get $v1) (local.get $v2)))))))))
              (local.set $byteIdx (i32.add (local.get $byteIdx) (i32.const 4)))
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

    ;; 3b. Optional 1-pole stereo post-LP (enabled when postLp4[0] > 0, e.g. AmbientMusicVoice)
    (local.set $postLpA (f32.load (i32.const 112)))
    (if (f32.gt (local.get $postLpA) (f32.const 0.0))
      (then
        (local.set $postLpL (f32.load (i32.const 116)))
        (local.set $postLpR (f32.load (i32.const 120)))
        (local.set $byteIdx (i32.const 0))
        (loop $postLpLoop
          (if (i32.lt_s (local.get $byteIdx) (local.get $endByte))
            (then
              (local.set $postLpL (f32.add (local.get $postLpL) (f32.mul (f32.sub (f32.load offset=8192 (local.get $byteIdx)) (local.get $postLpL)) (local.get $postLpA))))
              (if (f32.lt (f32.abs (local.get $postLpL)) (f32.const 1e-20)) (then (local.set $postLpL (f32.const 0.0))))
              (f32.store offset=8192 (local.get $byteIdx) (local.get $postLpL))
              (local.set $postLpR (f32.add (local.get $postLpR) (f32.mul (f32.sub (f32.load offset=24576 (local.get $byteIdx)) (local.get $postLpR)) (local.get $postLpA))))
              (if (f32.lt (f32.abs (local.get $postLpR)) (f32.const 1e-20)) (then (local.set $postLpR (f32.const 0.0))))
              (f32.store offset=24576 (local.get $byteIdx) (local.get $postLpR))
              (local.set $byteIdx (i32.add (local.get $byteIdx) (i32.const 4)))
              (br $postLpLoop)
            )
          )
        )
        (f32.store (i32.const 116) (local.get $postLpL))
        (f32.store (i32.const 120) (local.get $postLpR))
      )
    )

    ;; 4. Vectorized 4-sample master ramp, mono collapse, soft-knee limiter, denormal flush & peak track
    (local.set $mEnv (f32.load (i32.const 96)))
    (local.set $mTgt (f32.load (i32.const 100)))
    (local.set $mAlpha (f32.load (i32.const 104)))
    (local.set $constGain (f32.eq (local.get $mEnv) (local.get $mTgt)))
    (local.set $gain4 (f32x4.splat (local.get $mEnv)))
    (local.set $knee4 (f32x4.splat (f32.load (i32.const 32))))
    (local.set $head4 (f32x4.splat (f32.sub (f32.load (i32.const 36)) (f32.load (i32.const 32)))))
    (local.set $peak4 (local.get $zero4))

    (local.set $byteIdx (i32.const 0))
    (loop $finLoop
      (if (i32.le_s (i32.add (local.get $byteIdx) (i32.const 16)) (local.get $endByte))
        (then
          (local.set $l4 (v128.load offset=8192 (local.get $byteIdx)))
          (local.set $r4 (v128.load offset=24576 (local.get $byteIdx)))
          (if (i32.eqz (local.get $constGain))
            (then
              (local.set $mEnv (f32.add (local.get $mEnv) (f32.mul (f32.sub (local.get $mTgt) (local.get $mEnv)) (local.get $mAlpha))))
              (local.set $gain4 (f32x4.splat (local.get $mEnv)))
              (local.set $mEnv (f32.add (local.get $mEnv) (f32.mul (f32.sub (local.get $mTgt) (local.get $mEnv)) (local.get $mAlpha))))
              (local.set $gain4 (f32x4.replace_lane 1 (local.get $gain4) (local.get $mEnv)))
              (local.set $mEnv (f32.add (local.get $mEnv) (f32.mul (f32.sub (local.get $mTgt) (local.get $mEnv)) (local.get $mAlpha))))
              (local.set $gain4 (f32x4.replace_lane 2 (local.get $gain4) (local.get $mEnv)))
              (local.set $mEnv (f32.add (local.get $mEnv) (f32.mul (f32.sub (local.get $mTgt) (local.get $mEnv)) (local.get $mAlpha))))
              (local.set $gain4 (f32x4.replace_lane 3 (local.get $gain4) (local.get $mEnv)))
            )
          )
          (local.set $l4 (f32x4.mul (local.get $l4) (local.get $gain4)))
          (local.set $r4 (f32x4.mul (local.get $r4) (local.get $gain4)))
          (if (local.get $mono)
            (then
              (local.set $m4 (f32x4.mul (f32x4.add (local.get $l4) (local.get $r4)) (local.get $half4)))
              (local.set $l4 (local.get $m4))
              (local.set $r4 (local.get $m4))
            )
          )
          (local.set $l4 (call $softLimit4 (local.get $l4) (local.get $knee4) (local.get $head4) (local.get $limMode)))
          (local.set $r4 (call $softLimit4 (local.get $r4) (local.get $knee4) (local.get $head4) (local.get $limMode)))
          (v128.store offset=8192 (local.get $byteIdx) (local.get $l4))
          (v128.store offset=24576 (local.get $byteIdx) (local.get $r4))
          (local.set $peak4 (f32x4.max (local.get $peak4) (f32x4.max (f32x4.abs (local.get $l4)) (f32x4.abs (local.get $r4)))))
          (local.set $byteIdx (i32.add (local.get $byteIdx) (i32.const 16)))
          (br $finLoop)
        )
      )
    )
    (loop $finTail
      (if (i32.lt_s (local.get $byteIdx) (local.get $endByte))
        (then
          (if (i32.eqz (local.get $constGain))
            (then (local.set $mEnv (f32.add (local.get $mEnv) (f32.mul (f32.sub (local.get $mTgt) (local.get $mEnv)) (local.get $mAlpha)))))
          )
          (local.set $inL (f32.mul (f32.load offset=8192 (local.get $byteIdx)) (local.get $mEnv)))
          (local.set $inR (f32.mul (f32.load offset=24576 (local.get $byteIdx)) (local.get $mEnv)))
          (if (local.get $mono)
            (then
              (local.set $v1 (f32.mul (f32.add (local.get $inL) (local.get $inR)) (f32.const 0.5)))
              (local.set $inL (local.get $v1))
              (local.set $inR (local.get $v1))
            )
          )
          (local.set $l4 (call $softLimit4 (f32x4.splat (local.get $inL)) (local.get $knee4) (local.get $head4) (local.get $limMode)))
          (local.set $r4 (call $softLimit4 (f32x4.splat (local.get $inR)) (local.get $knee4) (local.get $head4) (local.get $limMode)))
          (local.set $inL (f32x4.extract_lane 0 (local.get $l4)))
          (local.set $inR (f32x4.extract_lane 0 (local.get $r4)))
          (f32.store offset=8192 (local.get $byteIdx) (local.get $inL))
          (f32.store offset=24576 (local.get $byteIdx) (local.get $inR))
          (local.set $peak4 (f32x4.max (local.get $peak4) (f32x4.max (f32x4.abs (local.get $l4)) (f32x4.abs (local.get $r4)))))
          (local.set $byteIdx (i32.add (local.get $byteIdx) (i32.const 4)))
          (br $finTail)
        )
      )
    )
    (f32.store (i32.const 96) (local.get $mEnv))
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
          (local.set $act4 (v128.load offset=256 (local.get $qOff)))
          (local.set $actCount
            (i32.sub (local.get $actCount)
              (i32.add
                (i32.add (i32x4.extract_lane 0 (local.get $act4)) (i32x4.extract_lane 1 (local.get $act4)))
                (i32.add (i32x4.extract_lane 2 (local.get $act4)) (i32x4.extract_lane 3 (local.get $act4))))))
          (local.set $q (i32.add (local.get $q) (i32.const 1)))
          (br $cntLoop)
        )
      )
    )
    (i32.store (i32.const 12) (local.get $actCount))
  )
)

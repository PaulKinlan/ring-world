;; Shared Fixed-Width v128 SIMD (f32x4) 4-Band Noise + Dual TPT SVF + LFO + Aux Oscillator Bank Kernel
;; for `@arcward/audio` (`packages/audio/src/dsp-wasm/noise-svf-simd/`).
;; Strictly <= 4,096 B, 0 imports, static 1-page bounded memory (65,536 B), no relaxed SIMD.
;;
;; Memory map (65,536 B, all SIMD fields 16-byte aligned):
;;   0..15     ctrlI32[4]    [0]=mono(0|1), [1]=cascadeSvf2(0|1), [2]=auxQuads(0..4), [3]=auxActiveCount(out)
;;   16..31    rng4          i32x4 xorshift32 noise state (never 0)
;;   32..47    pink4         f32x4 1-pole color/pink filter state
;;   48..63    pinkMul4      f32x4
;;   64..79    pinkGain4     f32x4
;;   80..95    env4          f32x4 smoothed noise/band gains
;;   96..111   tgtEnv4       f32x4 target noise/band gains
;;   112..127  alpha4        f32x4 per-sample smoother alpha
;;   SVF Stage 1 (4 parallel TPT SVF channels in f32x4):
;;     128: svf1Ic1_4, 144: svf1Ic2_4, 160: svf1A1_4, 176: svf1A2_4, 192: svf1A3_4,
;;     208: svf1LpW4,  224: svf1BpW4,  240: svf1HpW4
;;   SVF Stage 2 (4 parallel or cascaded TPT SVF channels in f32x4):
;;     256: svf2Ic1_4, 272: svf2Ic2_4, 288: svf2A1_4, 304: svf2A2_4, 320: svf2A3_4,
;;     336: svf2LpW4,  352: svf2BpW4,  368: svf2HpW4,  384: band2Gain4
;;   Stereo pan & LFO modulation (f32x4):
;;     400: band1PanL4, 416: band1PanR4, 432: band2PanL4, 448: band2PanR4
;;     464: lfoPhase4,  480: lfoInc4,    496: lfoDepth4
;;   Master & soft-limiter:
;;     512: lim4 [knee, ceil, peakAbs(out), 0]
;;     528: master4 [masterEnv, masterTarget, masterAlpha, masterLpAlpha]
;;     544: masterLpState [lpL, lpR, monoConstantPower(0|1), spare]
;;   Aux Oscillator/Chirp Quads (4 quads = 16 slots; 64 B per array = 4 x 16 B):
;;     1024: auxActive[4]   i32x4 (-1 / 0)
;;     1088: auxPhase[4]    f32x4 (turns)
;;     1152: auxPhaseInc[4] f32x4 (cycles/sample)
;;     1216: auxSweepMul[4] f32x4
;;     1280: auxEnv[4]      f32x4
;;     1344: auxDecay[4]    f32x4 (decay mul when target < 0, else ramp alpha)
;;     1408: auxTarget[4]   f32x4 (< 0 one-shot decay; >= 0 continuous target)
;;     1472: auxPanL[4]     f32x4
;;     1536: auxPanR[4]     f32x4
;;   4096..20479  outL[4096] (f32)
;;   20480..36863 outR[4096] (f32)

(module
  (memory (export "mem") 1 1)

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

  (func $hsum4 (param $v v128) (result f32)
    (local $s1 v128)
    (local.set $s1 (f32x4.add (local.get $v) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $v) (local.get $v))))
    (f32x4.extract_lane 0
      (f32x4.add (local.get $s1) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $s1) (local.get $s1)))
    )
  )

  (func $softLimit4 (param $x v128) (param $knee4 v128) (param $head4 v128) (result v128)
    (local $ax v128) (local $excess v128) (local $limited v128) (local $clean v128) (local $zero v128)
    (local.set $zero (f32x4.splat (f32.const 0.0)))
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
    (v128.bitselect
      (v128.or (local.get $limited) (v128.and (local.get $clean) (v128.const i32x4 0x80000000 0x80000000 0x80000000 0x80000000)))
      (local.get $clean)
      (f32x4.gt (local.get $ax) (local.get $knee4))
    )
  )

  (func (export "renderBlock") (param $frames i32)
    (local $i i32) (local $byteIdx i32) (local $mono i32) (local $cascade i32)
    (local $auxQuads i32) (local $q i32) (local $qOff i32)
    (local $zero4 v128) (local $two4 v128) (local $one4 v128) (local $rngScale4 v128)
    ;; Noise + Dual SVF state in SIMD registers
    (local $rng4 v128) (local $pink4 v128) (local $pinkMul4 v128) (local $pinkGain4 v128)
    (local $env4 v128) (local $tgtEnv4 v128) (local $alpha4 v128)
    (local $ic1_1 v128) (local $ic2_1 v128) (local $a1_1 v128) (local $a2_1 v128) (local $a3_1 v128)
    (local $lpW1 v128) (local $bpW1 v128) (local $hpW1 v128)
    (local $ic1_2 v128) (local $ic2_2 v128) (local $a1_2 v128) (local $a2_2 v128) (local $a3_2 v128)
    (local $lpW2 v128) (local $bpW2 v128) (local $hpW2 v128) (local $b2Gain v128)
    (local $p1L v128) (local $p1R v128) (local $p2L v128) (local $p2R v128)
    (local $lfoPh4 v128) (local $lfoInc4 v128) (local $lfoDep4 v128) (local $hasLfo i32) (local $hasSvf2 i32)
    ;; Step temporaries
    (local $white4 v128) (local $in4 v128) (local $v1 v128) (local $v2 v128) (local $v3 v128)
    (local $out1 v128) (local $out2 v128) (local $modGain v128)
    (local $sumL f32) (local $sumR f32)
    ;; Aux osc quad locals
    (local $act4 v128) (local $ph4 v128) (local $inc4 v128) (local $swp4 v128)
    (local $aEnv4 v128) (local $aDec4 v128) (local $aTgt4 v128) (local $apL4 v128) (local $apR4 v128)
    (local $sig4 v128) (local $hasCont i32) (local $contEnv v128) (local $decEnv v128)
    ;; Master & limiter
    (local $knee4 v128) (local $head4 v128) (local $peak4 v128)
    (local $mEnv f32) (local $mTgt f32) (local $mAlpha f32) (local $mLpAlpha f32) (local $lpL f32) (local $lpR f32)
    (local $l4 v128) (local $r4 v128) (local $m4 v128) (local $gain4 v128)
    (local $inL f32) (local $inR f32)

    (if (i32.le_s (local.get $frames) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $frames) (i32.const 4096))
      (then (local.set $frames (i32.const 4096)))
    )

    (local.set $zero4 (f32x4.splat (f32.const 0.0)))
    (local.set $one4 (f32x4.splat (f32.const 1.0)))
    (local.set $two4 (f32x4.splat (f32.const 2.0)))
    (local.set $rngScale4 (f32x4.splat (f32.const 4.656613e-10)))

    (local.set $mono (i32.load (i32.const 0)))
    (local.set $cascade (i32.load (i32.const 4)))
    (local.set $auxQuads (i32.load (i32.const 8)))
    (if (i32.lt_s (local.get $auxQuads) (i32.const 0)) (then (local.set $auxQuads (i32.const 0))))
    (if (i32.gt_s (local.get $auxQuads) (i32.const 4)) (then (local.set $auxQuads (i32.const 4))))

    ;; Load noise & SVF SIMD state into CPU vector registers
    (local.set $rng4 (v128.load (i32.const 16)))
    (local.set $pink4 (v128.load (i32.const 32)))
    (local.set $pinkMul4 (v128.load (i32.const 48)))
    (local.set $pinkGain4 (v128.load (i32.const 64)))
    (local.set $env4 (v128.load (i32.const 80)))
    (local.set $tgtEnv4 (v128.load (i32.const 96)))
    (local.set $alpha4 (v128.load (i32.const 112)))

    (local.set $ic1_1 (v128.load (i32.const 128)))
    (local.set $ic2_1 (v128.load (i32.const 144)))
    (local.set $a1_1 (v128.load (i32.const 160)))
    (local.set $a2_1 (v128.load (i32.const 176)))
    (local.set $a3_1 (v128.load (i32.const 192)))
    (local.set $lpW1 (v128.load (i32.const 208)))
    (local.set $bpW1 (v128.load (i32.const 224)))
    (local.set $hpW1 (v128.load (i32.const 240)))

    (local.set $ic1_2 (v128.load (i32.const 256)))
    (local.set $ic2_2 (v128.load (i32.const 272)))
    (local.set $a1_2 (v128.load (i32.const 288)))
    (local.set $a2_2 (v128.load (i32.const 304)))
    (local.set $a3_2 (v128.load (i32.const 320)))
    (local.set $lpW2 (v128.load (i32.const 336)))
    (local.set $bpW2 (v128.load (i32.const 352)))
    (local.set $hpW2 (v128.load (i32.const 368)))
    (local.set $b2Gain (v128.load (i32.const 384)))

    (local.set $p1L (v128.load (i32.const 400)))
    (local.set $p1R (v128.load (i32.const 416)))
    (local.set $p2L (v128.load (i32.const 432)))
    (local.set $p2R (v128.load (i32.const 448)))
    (local.set $lfoPh4 (v128.load (i32.const 464)))
    (local.set $lfoInc4 (v128.load (i32.const 480)))
    (local.set $lfoDep4 (v128.load (i32.const 496)))

    (local.set $hasLfo (v128.any_true (f32x4.ne (local.get $lfoDep4) (local.get $zero4))))
    (local.set $hasSvf2 (i32.or (local.get $cascade) (v128.any_true (f32x4.ne (local.get $b2Gain) (local.get $zero4)))))

    ;; 1. Vectorized 4-band noise + dual TPT SVF + LFO modulation loop
    (local.set $i (i32.const 0))
    (loop $noiseLoop
      (if (i32.lt_s (local.get $i) (local.get $frames))
        (then
          ;; 4 parallel xorshift32 noise lanes
          (local.set $rng4 (v128.xor (local.get $rng4) (i32x4.shl (local.get $rng4) (i32.const 13))))
          (local.set $rng4 (v128.xor (local.get $rng4) (i32x4.shr_u (local.get $rng4) (i32.const 17))))
          (local.set $rng4 (v128.xor (local.get $rng4) (i32x4.shl (local.get $rng4) (i32.const 5))))
          (local.set $white4 (f32x4.mul (f32x4.convert_i32x4_s (local.get $rng4)) (local.get $rngScale4)))

          ;; 1-pole color/pink filter: pink4 = pink4 * pinkMul4 + white4 * pinkGain4
          (local.set $pink4
            (f32x4.add
              (f32x4.mul (local.get $pink4) (local.get $pinkMul4))
              (f32x4.mul (local.get $white4) (local.get $pinkGain4))
            )
          )
          ;; Smooth 4 band envelopes simultaneously
          (local.set $env4
            (f32x4.add (local.get $env4) (f32x4.mul (f32x4.sub (local.get $tgtEnv4) (local.get $env4)) (local.get $alpha4)))
          )
          (local.set $modGain (local.get $env4))
          (if (local.get $hasLfo)
            (then
              (local.set $modGain
                (f32x4.mul
                  (local.get $env4)
                  (f32x4.add (local.get $one4) (f32x4.mul (local.get $lfoDep4) (call $sin4 (local.get $lfoPh4))))
                )
              )
              (local.set $lfoPh4 (f32x4.add (local.get $lfoPh4) (local.get $lfoInc4)))
              (local.set $lfoPh4 (f32x4.sub (local.get $lfoPh4) (f32x4.nearest (local.get $lfoPh4))))
            )
          )

          ;; Stage 1 TPT SVF (4 channels simultaneously)
          (local.set $v3 (f32x4.sub (local.get $pink4) (local.get $ic2_1)))
          (local.set $v1 (f32x4.add (f32x4.mul (local.get $a1_1) (local.get $ic1_1)) (f32x4.mul (local.get $a2_1) (local.get $v3))))
          (local.set $v2 (f32x4.add (local.get $ic2_1) (f32x4.add (f32x4.mul (local.get $a2_1) (local.get $ic1_1)) (f32x4.mul (local.get $a3_1) (local.get $v3)))))
          (local.set $ic1_1 (f32x4.sub (f32x4.mul (local.get $two4) (local.get $v1)) (local.get $ic1_1)))
          (local.set $ic2_1 (f32x4.sub (f32x4.mul (local.get $two4) (local.get $v2)) (local.get $ic2_1)))
          (local.set $out1
            (f32x4.mul
              (local.get $modGain)
              (f32x4.add
                (f32x4.mul (local.get $lpW1) (local.get $v2))
                (f32x4.add
                  (f32x4.mul (local.get $bpW1) (local.get $v1))
                  (f32x4.mul (local.get $hpW1) (f32x4.sub (local.get $pink4) (f32x4.add (local.get $v1) (local.get $v2))))
                )
              )
            )
          )

          (local.set $sumL (call $hsum4 (f32x4.mul (local.get $out1) (local.get $p1L))))
          (local.set $sumR (call $hsum4 (f32x4.mul (local.get $out1) (local.get $p1R))))

          (if (local.get $hasSvf2)
            (then
              (local.set $in4 (v128.bitselect (local.get $out1) (local.get $pink4) (i32x4.splat (i32.sub (i32.const 0) (local.get $cascade)))))
              (local.set $v3 (f32x4.sub (local.get $in4) (local.get $ic2_2)))
              (local.set $v1 (f32x4.add (f32x4.mul (local.get $a1_2) (local.get $ic1_2)) (f32x4.mul (local.get $a2_2) (local.get $v3))))
              (local.set $v2 (f32x4.add (local.get $ic2_2) (f32x4.add (f32x4.mul (local.get $a2_2) (local.get $ic1_2)) (f32x4.mul (local.get $a3_2) (local.get $v3)))))
              (local.set $ic1_2 (f32x4.sub (f32x4.mul (local.get $two4) (local.get $v1)) (local.get $ic1_2)))
              (local.set $ic2_2 (f32x4.sub (f32x4.mul (local.get $two4) (local.get $v2)) (local.get $ic2_2)))
              (local.set $out2
                (f32x4.mul
                  (local.get $b2Gain)
                  (f32x4.add
                    (f32x4.mul (local.get $lpW2) (local.get $v2))
                    (f32x4.add
                      (f32x4.mul (local.get $bpW2) (local.get $v1))
                      (f32x4.mul (local.get $hpW2) (f32x4.sub (local.get $in4) (f32x4.add (local.get $v1) (local.get $v2))))
                    )
                  )
                )
              )
              (local.set $sumL (f32.add (local.get $sumL) (call $hsum4 (f32x4.mul (local.get $out2) (local.get $p2L)))))
              (local.set $sumR (f32.add (local.get $sumR) (call $hsum4 (f32x4.mul (local.get $out2) (local.get $p2R)))))
            )
          )

          (local.set $byteIdx (i32.shl (local.get $i) (i32.const 2)))
          (f32.store (i32.add (i32.const 4096) (local.get $byteIdx)) (local.get $sumL))
          (f32.store (i32.add (i32.const 20480) (local.get $byteIdx)) (local.get $sumR))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $noiseLoop)
        )
      )
    )

    ;; Flush and persist noise/SVF states (prevent denormal poisoning in IIR feedback loops)
    (v128.store (i32.const 16) (local.get $rng4))
    (v128.store (i32.const 32) (v128.bitselect (local.get $pink4) (local.get $zero4) (f32x4.gt (f32x4.abs (local.get $pink4)) (f32x4.splat (f32.const 1e-20)))))
    (v128.store (i32.const 80) (local.get $env4))
    (v128.store (i32.const 128) (v128.bitselect (local.get $ic1_1) (local.get $zero4) (f32x4.gt (f32x4.abs (local.get $ic1_1)) (f32x4.splat (f32.const 1e-20)))))
    (v128.store (i32.const 144) (v128.bitselect (local.get $ic2_1) (local.get $zero4) (f32x4.gt (f32x4.abs (local.get $ic2_1)) (f32x4.splat (f32.const 1e-20)))))
    (v128.store (i32.const 256) (v128.bitselect (local.get $ic1_2) (local.get $zero4) (f32x4.gt (f32x4.abs (local.get $ic1_2)) (f32x4.splat (f32.const 1e-20)))))
    (v128.store (i32.const 272) (v128.bitselect (local.get $ic2_2) (local.get $zero4) (f32x4.gt (f32x4.abs (local.get $ic2_2)) (f32x4.splat (f32.const 1e-20)))))
    (v128.store (i32.const 464) (local.get $lfoPh4))

    ;; 2. Optional auxiliary SIMD tonal / harmonic / bubble / chirp quads
    (local.set $q (i32.const 0))
    (loop $auxQuadLoop
      (if (i32.lt_s (local.get $q) (local.get $auxQuads))
        (then
          (local.set $qOff (i32.shl (local.get $q) (i32.const 4)))
          (local.set $act4 (v128.load (i32.add (i32.const 1024) (local.get $qOff))))
          (if (v128.any_true (local.get $act4))
            (then
              (local.set $ph4 (v128.load (i32.add (i32.const 1088) (local.get $qOff))))
              (local.set $inc4 (v128.load (i32.add (i32.const 1152) (local.get $qOff))))
              (local.set $swp4 (v128.load (i32.add (i32.const 1216) (local.get $qOff))))
              (local.set $aEnv4 (v128.load (i32.add (i32.const 1280) (local.get $qOff))))
              (local.set $aDec4 (v128.load (i32.add (i32.const 1344) (local.get $qOff))))
              (local.set $aTgt4 (v128.load (i32.add (i32.const 1408) (local.get $qOff))))
              (local.set $apL4 (v128.load (i32.add (i32.const 1472) (local.get $qOff))))
              (local.set $apR4 (v128.load (i32.add (i32.const 1536) (local.get $qOff))))
              (local.set $hasCont (v128.any_true (f32x4.ge (local.get $aTgt4) (local.get $zero4))))

              (local.set $i (i32.const 0))
              (loop $auxSampleLoop
                (if (i32.lt_s (local.get $i) (local.get $frames))
                  (then
                    (local.set $sig4 (f32x4.mul (v128.and (call $sin4 (local.get $ph4)) (local.get $act4)) (local.get $aEnv4)))
                    (local.set $byteIdx (i32.shl (local.get $i) (i32.const 2)))
                    (f32.store (i32.add (i32.const 4096) (local.get $byteIdx))
                      (f32.add (f32.load (i32.add (i32.const 4096) (local.get $byteIdx))) (call $hsum4 (f32x4.mul (local.get $sig4) (local.get $apL4))))
                    )
                    (f32.store (i32.add (i32.const 20480) (local.get $byteIdx))
                      (f32.add (f32.load (i32.add (i32.const 20480) (local.get $byteIdx))) (call $hsum4 (f32x4.mul (local.get $sig4) (local.get $apR4))))
                    )
                    (local.set $ph4
                      (v128.bitselect
                        (f32x4.sub (f32x4.add (local.get $ph4) (local.get $inc4)) (f32x4.nearest (f32x4.add (local.get $ph4) (local.get $inc4))))
                        (local.get $ph4)
                        (local.get $act4)
                      )
                    )
                    (local.set $inc4 (v128.bitselect (f32x4.mul (local.get $inc4) (local.get $swp4)) (local.get $inc4) (local.get $act4)))
                    (local.set $decEnv (f32x4.mul (local.get $aEnv4) (local.get $aDec4)))
                    (if (local.get $hasCont)
                      (then
                        (local.set $contEnv (f32x4.add (local.get $aEnv4) (f32x4.mul (f32x4.sub (local.get $aTgt4) (local.get $aEnv4)) (local.get $aDec4))))
                        (local.set $aEnv4 (v128.bitselect (v128.bitselect (local.get $contEnv) (local.get $decEnv) (f32x4.ge (local.get $aTgt4) (local.get $zero4))) (local.get $aEnv4) (local.get $act4)))
                      )
                      (else
                        (local.set $aEnv4 (v128.bitselect (local.get $decEnv) (local.get $aEnv4) (local.get $act4)))
                      )
                    )
                    (local.set $act4
                      (v128.and
                        (local.get $act4)
                        (v128.or (f32x4.ge (local.get $aTgt4) (local.get $zero4)) (f32x4.gt (local.get $aEnv4) (f32x4.splat (f32.const 1e-6))))
                      )
                    )
                    (local.set $i (i32.add (local.get $i) (i32.const 1)))
                    (br $auxSampleLoop)
                  )
                )
              )
              (v128.store (i32.add (i32.const 1024) (local.get $qOff)) (local.get $act4))
              (v128.store (i32.add (i32.const 1088) (local.get $qOff)) (local.get $ph4))
              (v128.store (i32.add (i32.const 1152) (local.get $qOff)) (local.get $inc4))
              (v128.store (i32.add (i32.const 1280) (local.get $qOff)) (local.get $aEnv4))
            )
          )
          (local.set $q (i32.add (local.get $q) (i32.const 1)))
          (br $auxQuadLoop)
        )
      )
    )

    ;; 3. Optional 1-pole stereo master LP (shelter/submersion muffle) before vectorized limiter
    (local.set $mLpAlpha (f32.load (i32.const 540)))
    (if (i32.and (f32.gt (local.get $mLpAlpha) (f32.const 0.0)) (f32.lt (local.get $mLpAlpha) (f32.const 0.9999)))
      (then
        (local.set $lpL (f32.load (i32.const 544)))
        (local.set $lpR (f32.load (i32.const 548)))
        (local.set $i (i32.const 0))
        (loop $lpLoop
          (if (i32.lt_s (local.get $i) (local.get $frames))
            (then
              (local.set $byteIdx (i32.shl (local.get $i) (i32.const 2)))
              (local.set $lpL (f32.add (local.get $lpL) (f32.mul (local.get $mLpAlpha) (f32.sub (f32.load (i32.add (i32.const 4096) (local.get $byteIdx))) (local.get $lpL)))))
              (local.set $lpR (f32.add (local.get $lpR) (f32.mul (local.get $mLpAlpha) (f32.sub (f32.load (i32.add (i32.const 20480) (local.get $byteIdx))) (local.get $lpR)))))
              (f32.store (i32.add (i32.const 4096) (local.get $byteIdx)) (local.get $lpL))
              (f32.store (i32.add (i32.const 20480) (local.get $byteIdx)) (local.get $lpR))
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (br $lpLoop)
            )
          )
        )
        (f32.store (i32.const 544) (select (local.get $lpL) (f32.const 0.0) (f32.gt (f32.abs (local.get $lpL)) (f32.const 1e-20))))
        (f32.store (i32.const 548) (select (local.get $lpR) (f32.const 0.0) (f32.gt (f32.abs (local.get $lpR)) (f32.const 1e-20))))
      )
    )

    ;; 4. Vectorized 4-sample master ramp, mono collapse, soft-knee limiter & peak tracking
    (local.set $mEnv (f32.load (i32.const 528)))
    (local.set $mTgt (f32.load (i32.const 532)))
    (local.set $mAlpha (f32.load (i32.const 536)))
    (local.set $knee4 (f32x4.splat (f32.load (i32.const 512))))
    (local.set $head4 (f32x4.splat (f32.sub (f32.load (i32.const 516)) (f32.load (i32.const 512)))))
    (local.set $peak4 (local.get $zero4))

    (local.set $i (i32.const 0))
    (loop $finLoop4
      (if (i32.le_s (i32.add (local.get $i) (i32.const 4)) (local.get $frames))
        (then
          (local.set $byteIdx (i32.shl (local.get $i) (i32.const 2)))
          (local.set $l4 (v128.load (i32.add (i32.const 4096) (local.get $byteIdx))))
          (local.set $r4 (v128.load (i32.add (i32.const 20480) (local.get $byteIdx))))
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
          (v128.store (i32.add (i32.const 4096) (local.get $byteIdx)) (local.get $l4))
          (v128.store (i32.add (i32.const 20480) (local.get $byteIdx)) (local.get $r4))
          (local.set $peak4 (f32x4.max (local.get $peak4) (f32x4.max (f32x4.abs (local.get $l4)) (f32x4.abs (local.get $r4)))))
          (local.set $i (i32.add (local.get $i) (i32.const 4)))
          (br $finLoop4)
        )
      )
    )
    (loop $finTail
      (if (i32.lt_s (local.get $i) (local.get $frames))
        (then
          (local.set $byteIdx (i32.shl (local.get $i) (i32.const 2)))
          (local.set $mEnv (f32.add (local.get $mEnv) (f32.mul (f32.sub (local.get $mTgt) (local.get $mEnv)) (local.get $mAlpha))))
          (local.set $inL (f32.mul (f32.load (i32.add (i32.const 4096) (local.get $byteIdx))) (local.get $mEnv)))
          (local.set $inR (f32.mul (f32.load (i32.add (i32.const 20480) (local.get $byteIdx))) (local.get $mEnv)))
          (if (local.get $mono)
            (then
              (local.set $sumL (f32.mul (f32.add (local.get $inL) (local.get $inR)) (f32.const 0.5)))
              (local.set $inL (local.get $sumL))
              (local.set $inR (local.get $sumL))
            )
          )
          (local.set $l4 (call $softLimit4 (f32x4.splat (local.get $inL)) (local.get $knee4) (local.get $head4)))
          (local.set $r4 (call $softLimit4 (f32x4.splat (local.get $inR)) (local.get $knee4) (local.get $head4)))
          (f32.store (i32.add (i32.const 4096) (local.get $byteIdx)) (f32x4.extract_lane 0 (local.get $l4)))
          (f32.store (i32.add (i32.const 20480) (local.get $byteIdx)) (f32x4.extract_lane 0 (local.get $r4)))
          (local.set $peak4 (f32x4.max (local.get $peak4) (f32x4.max (f32x4.abs (local.get $l4)) (f32x4.abs (local.get $r4)))))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $finTail)
        )
      )
    )
    (f32.store (i32.const 528) (local.get $mEnv))
    (local.set $peak4 (f32x4.max (local.get $peak4) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $peak4) (local.get $peak4))))
    (local.set $peak4 (f32x4.max (local.get $peak4) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $peak4) (local.get $peak4))))
    (f32.store (i32.const 520) (f32x4.extract_lane 0 (local.get $peak4)))
  )
)

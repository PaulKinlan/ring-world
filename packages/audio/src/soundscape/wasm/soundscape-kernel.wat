;; Fixed-Width v128 SIMD WAT/WASM DSP kernel for `@arcward/audio` `SoundscapeVoice` (#6089).
;; Compiled to `soundscape-kernel.wasm` (<= 4,096 B) with 0 imports, bounded 1-page memory
;; (65,536 B), and Fixed-Width 128-bit v128 SIMD (no Relaxed SIMD).
;;
;; Memory map (all v128 fields 16-byte aligned):
;;   0..15     ctrlI32[4]: [0]=flags, [1]=activeChorus(out), [2]=activeDrips(out), [3]=spare
;;             flags: 1=mono, 2=hasRight, 4=rimActive, 8=hissActive, 16=foliageActive,
;;                    32=wfActive, 64=craftActive, 128=chorusLoop, 256=dripLoop, 512=reverbActive
;;   16..31    lfo4 (f32x4):    [rimLobe, hissLfo, hissLfoB, wfChurn]
;;   32..47    lfoFol4 (f32x4): [folLfoL, folLfoR, decorrAmt, dayAlpha]
;;   48..63    scalar4 (f32x4): [lpL, lpR, k, twoPiOverSr]
;;   64..79    gain0 (f32x4):   [rimGL, rimGR, hissG, folG]
;;   80..95    tgt0 (f32x4):    [tRimGL, tRimGR, tHissG, tFolG]
;;   96..111   gain1 (f32x4):   [wfGL, wfGR, craftG, dayG]
;;   112..127  tgt1 (f32x4):    [tWfGL, tWfGR, tCraftG, tDayG]
;;   128..143  gain2 (f32x4):   [chG, dripT, rimTot, caveW]
;;   144..159  tgt2 (f32x4):    [tChG, tDripT, tRimTot, tCaveW]
;;   160..175  gain3 (f32x4):   [wfTot, 0, 0, 0]
;;   176..191  tgt3 (f32x4):    [tWfTot, 0, 0, 0]
;;   192..239  rng0..2 (3 x i32x4):
;;               192: [shear, shearW, wfL, wfR]
;;               208: [hissL, hissR, folL, folR]
;;               224: [craftL, craftR, 1, 1]
;;   256..575  4 x TPT-SVF Quads (80 B each: ic1, ic2, a1, a2, a3):
;;               256: Quad0 [shearBandA, shearBandB, shearWidthBand, wfLowBand]
;;               336: Quad1 [hissL, hissR, foliageBandL, foliageBandR]
;;               416: Quad2 [wfHighL, wfHighR, craftBandL, craftBandR]
;;               496: Quad3 [craftSubBand, 0, 0, 0]
;;   640..831  4-slot Chorus Pool (12 x v128):
;;               640 chActive(i32x4), 656 chAge(i32x4), 672 chAtkLen(i32x4),
;;               688 chPhase(f32x4), 704 chModPhase(f32x4), 720 chFreqHz(f32x4),
;;               736 chEndHz(f32x4), 752 chModRatio(f32x4), 768 chEnv(f32x4),
;;               784 chDecay(f32x4), 800 chGainL(f32x4), 816 chGainR(f32x4)
;;   832..959  4-slot Drip Pool (8 x v128):
;;               832 dripActive(i32x4), 848 dripPhase(f32x4), 864 dripFreqHz(f32x4),
;;               880 dripEndHz(f32x4), 896 dripEnv(f32x4), 912 dripDecay(f32x4),
;;               928 dripGainL(f32x4), 944 dripGainR(f32x4)
;;   4096..20479  bufL[4096] (f32)
;;   20480..36863 bufR[4096] (f32)

(module
  (memory (export "mem") 1 1)

  ;; Branchless f32x4 sin(rad) (< 1e-7 error for all finite inputs).
  (func $sin4_rad (param $rad v128) (result v128)
    (local $t v128) (local $half v128) (local $u v128) (local $x v128) (local $z v128) (local $p v128)
    (local.set $t (f32x4.mul (local.get $rad) (f32x4.splat (f32.const 0.15915494))))
    (local.set $t (f32x4.sub (local.get $t) (f32x4.nearest (local.get $t))))
    (local.set $half
      (v128.or
        (f32x4.splat (f32.const 0.5))
        (v128.and (local.get $t) (v128.const i32x4 0x80000000 0x80000000 0x80000000 0x80000000))))
    (local.set $u
      (v128.bitselect
        (f32x4.sub (local.get $half) (local.get $t))
        (local.get $t)
        (f32x4.gt (f32x4.abs (local.get $t)) (f32x4.splat (f32.const 0.25)))))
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
    (local.set $s1
      (f32x4.add
        (local.get $v)
        (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $v) (local.get $v))))
    (f32x4.extract_lane 0
      (f32x4.add
        (local.get $s1)
        (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $s1) (local.get $s1))))
  )

  ;; Step one 4-state xorshift32 RNG vector, returning updated i32x4 state.
  (func $stepRng4 (param $r v128) (result v128)
    (local.set $r (v128.xor (local.get $r) (i32x4.shl (local.get $r) (i32.const 13))))
    (local.set $r (v128.xor (local.get $r) (i32x4.shr_u (local.get $r) (i32.const 17))))
    (v128.xor (local.get $r) (i32x4.shl (local.get $r) (i32.const 5)))
  )

  ;; Convert u32x4 RNG state to signed white noise in [-1, 1).
  (func $rngToSigned4 (param $r v128) (result v128)
    (f32x4.sub
      (f32x4.mul (f32x4.convert_i32x4_u (local.get $r)) (f32x4.splat (f32.const 4.656612873077393e-10)))
      (f32x4.splat (f32.const 1.0)))
  )

  ;; Step one 4-channel TPT-SVF quad purely in registers, returning (v1, newIc1, newIc2).
  (func $stepSvf4v (param $ic1 v128) (param $ic2 v128) (param $a1 v128) (param $a2 v128) (param $a3 v128) (param $x v128) (result v128 v128 v128)
    (local $v3 v128) (local $v1 v128) (local $v2 v128) (local $two v128)
    (local.set $v3 (f32x4.sub (local.get $x) (local.get $ic2)))
    (local.set $v1 (f32x4.add (f32x4.mul (local.get $a1) (local.get $ic1)) (f32x4.mul (local.get $a2) (local.get $v3))))
    (local.set $v2 (f32x4.add (local.get $ic2) (f32x4.add (f32x4.mul (local.get $a2) (local.get $ic1)) (f32x4.mul (local.get $a3) (local.get $v3)))))
    (local.set $two (f32x4.splat (f32.const 2.0)))
    (local.get $v1)
    (f32x4.sub (f32x4.mul (local.get $two) (local.get $v1)) (local.get $ic1))
    (f32x4.sub (f32x4.mul (local.get $two) (local.get $v2)) (local.get $ic2))
  )

  ;; Step one 4-channel TPT-SVF quad at memory offset $off, returning bandpass output v1 (f32x4).
  (func $stepSvf4 (param $off i32) (param $x v128) (result v128)
    (local $v1 v128) (local $nic1 v128) (local $nic2 v128)
    (call $stepSvf4v
      (v128.load offset=0 (local.get $off))
      (v128.load offset=16 (local.get $off))
      (v128.load offset=32 (local.get $off))
      (v128.load offset=48 (local.get $off))
      (v128.load offset=64 (local.get $off))
      (local.get $x))
    (local.set $nic2)
    (local.set $nic1)
    (local.set $v1)
    (v128.store offset=0 (local.get $off) (local.get $nic1))
    (v128.store offset=16 (local.get $off) (local.get $nic2))
    (local.get $v1)
  )

  (func $flushSvfQuad (param $off i32)
    (local $tiny v128) (local $zero v128) (local $ic1 v128) (local $ic2 v128)
    (local.set $tiny (f32x4.splat (f32.const 1e-20)))
    (local.set $zero (f32x4.splat (f32.const 0.0)))
    (local.set $ic1 (v128.load offset=0 (local.get $off)))
    (local.set $ic2 (v128.load offset=16 (local.get $off)))
    (v128.store offset=0 (local.get $off)
      (v128.bitselect (local.get $ic1) (local.get $zero) (f32x4.gt (f32x4.abs (local.get $ic1)) (local.get $tiny))))
    (v128.store offset=16 (local.get $off)
      (v128.bitselect (local.get $ic2) (local.get $zero) (f32x4.gt (f32x4.abs (local.get $ic2)) (local.get $tiny))))
  )

  ;; Fast flush + tanh(x) in f32 via [7/6] Pade on |x| <= 4.5 (error < 2e-6, strictly in [-1, 1]).
  (func $flushTanh (param $x f32) (result f32)
    (local $ax f32) (local $x2 f32) (local $x4 f32) (local $x6 f32) (local $num f32) (local $den f32) (local $r f32)
    (local.set $ax (f32.abs (local.get $x)))
    (if (i32.or (f32.le (local.get $ax) (f32.const 1e-20)) (f32.ne (local.get $x) (local.get $x)))
      (then (return (f32.const 0.0))))
    (if (f32.ge (local.get $ax) (f32.const 4.5))
      (then (return (f32.copysign (f32.const 1.0) (local.get $x)))))
    (local.set $x2 (f32.mul (local.get $x) (local.get $x)))
    (local.set $x4 (f32.mul (local.get $x2) (local.get $x2)))
    (local.set $x6 (f32.mul (local.get $x4) (local.get $x2)))
    (local.set $num
      (f32.mul (local.get $x)
        (f32.add (f32.const 135135.0)
          (f32.add (f32.mul (f32.const 17325.0) (local.get $x2))
            (f32.add (f32.mul (f32.const 378.0) (local.get $x4)) (local.get $x6))))))
    (local.set $den
      (f32.add (f32.const 135135.0)
        (f32.add (f32.mul (f32.const 62370.0) (local.get $x2))
          (f32.add (f32.mul (f32.const 3150.0) (local.get $x4))
            (f32.mul (f32.const 28.0) (local.get $x6))))))
    (local.set $r (f32.div (local.get $num) (local.get $den)))
    (if (f32.le (f32.abs (local.get $r)) (f32.const 1e-20)) (then (return (f32.const 0.0))))
    (local.get $r)
  )

  ;; Wrap radian phase vector in [0, 2*pi).
  (func $wrapRad4 (param $p v128) (result v128)
    (local $tau v128)
    (local.set $tau (f32x4.splat (f32.const 6.2831855)))
    (f32x4.sub
      (local.get $p)
      (f32x4.mul (local.get $tau) (f32x4.floor (f32x4.mul (local.get $p) (f32x4.splat (f32.const 0.15915494))))))
  )

  ;; Step 4-slot FM chorus pool for one sample, returning (sumL, sumR) and updating active count in $activeOut.
  (func $stepChorus4 (param $twoPiOverSr v128) (result f32 f32)
    (local $act4 v128) (local $env4 v128) (local $age4 v128) (local $atkLen4 v128)
    (local $freq4 v128) (local $end4 v128) (local $nextFreq4 v128) (local $phase4 v128) (local $modPh4 v128)
    (local $atkMask v128) (local $atkArg v128) (local $atk4 v128) (local $sig4 v128) (local $alive v128)
    (local.set $act4 (v128.load (i32.const 640)))
    (local.set $env4 (v128.load (i32.const 768)))
    (local.set $act4 (v128.and (local.get $act4) (f32x4.ge (local.get $env4) (f32x4.splat (f32.const 1e-5)))))
    (if (i32.eqz (v128.any_true (local.get $act4)))
      (then
        (v128.store (i32.const 640) (i32x4.splat (i32.const 0)))
        (i32.store (i32.const 4) (i32.const 0))
        (return (f32.const 0.0) (f32.const 0.0))))
    (local.set $age4 (v128.load (i32.const 656)))
    (local.set $atkLen4 (v128.load (i32.const 672)))
    (local.set $atkMask (i32x4.lt_s (local.get $age4) (local.get $atkLen4)))
    (local.set $atk4
      (if (result v128) (v128.any_true (local.get $atkMask))
        (then
          (local.set $atkArg
            (f32x4.add
              (f32x4.div
                (f32x4.mul (f32x4.splat (f32.const 3.1415927)) (f32x4.convert_i32x4_s (local.get $age4)))
                (f32x4.max (f32x4.splat (f32.const 1.0)) (f32x4.convert_i32x4_s (local.get $atkLen4))))
              (f32x4.splat (f32.const 1.5707964))))
          (v128.bitselect
            (f32x4.sub (f32x4.splat (f32.const 0.5)) (f32x4.mul (f32x4.splat (f32.const 0.5)) (call $sin4_rad (local.get $atkArg))))
            (f32x4.splat (f32.const 1.0))
            (local.get $atkMask)))
        (else (f32x4.splat (f32.const 1.0)))))
    (v128.store (i32.const 656) (i32x4.sub (local.get $age4) (local.get $act4))) ;; act4 is -1 for active -> age + 1

    (local.set $freq4 (v128.load (i32.const 720)))
    (local.set $end4 (v128.load (i32.const 736)))
    (local.set $nextFreq4
      (f32x4.add (local.get $freq4) (f32x4.mul (f32x4.sub (local.get $end4) (local.get $freq4)) (f32x4.splat (f32.const 0.0016)))))
    (local.set $phase4
      (call $wrapRad4 (f32x4.add (v128.load (i32.const 688)) (f32x4.mul (local.get $nextFreq4) (local.get $twoPiOverSr)))))
    (local.set $modPh4
      (call $wrapRad4
        (f32x4.add
          (v128.load (i32.const 704))
          (f32x4.mul (f32x4.mul (local.get $nextFreq4) (v128.load (i32.const 752))) (local.get $twoPiOverSr)))))

    (local.set $sig4
      (v128.and
        (local.get $act4)
        (f32x4.mul
          (call $sin4_rad
            (f32x4.add (local.get $phase4) (f32x4.mul (f32x4.splat (f32.const 0.35)) (call $sin4_rad (local.get $modPh4)))))
          (f32x4.mul (local.get $env4) (local.get $atk4)))))

    (v128.store (i32.const 640) (local.get $act4))
    (v128.store (i32.const 688) (local.get $phase4))
    (v128.store (i32.const 704) (local.get $modPh4))
    (v128.store (i32.const 720) (local.get $nextFreq4))
    (v128.store (i32.const 768) (f32x4.mul (local.get $env4) (v128.load (i32.const 784))))

    ;; Count active slots: act4 lanes are -1 or 0 -> negate sum.
    (local.set $alive (i32x4.sub (i32x4.splat (i32.const 0)) (local.get $act4)))
    (i32.store (i32.const 4)
      (i32.add
        (i32.add (i32x4.extract_lane 0 (local.get $alive)) (i32x4.extract_lane 1 (local.get $alive)))
        (i32.add (i32x4.extract_lane 2 (local.get $alive)) (i32x4.extract_lane 3 (local.get $alive)))))

    (call $hsum4 (f32x4.mul (local.get $sig4) (v128.load (i32.const 800))))
    (call $hsum4 (f32x4.mul (local.get $sig4) (v128.load (i32.const 816))))
  )

  ;; Step 4-slot water-drip pool for one sample, returning (sumL, sumR) and updating activeDrips.
  (func $stepDrip4 (param $twoPiOverSr v128) (result f32 f32)
    (local $act4 v128) (local $env4 v128) (local $freq4 v128) (local $nextFreq4 v128) (local $phase4 v128) (local $sig4 v128) (local $alive v128)
    (local.set $act4 (v128.load (i32.const 832)))
    (local.set $env4 (v128.load (i32.const 896)))
    (local.set $act4 (v128.and (local.get $act4) (f32x4.ge (local.get $env4) (f32x4.splat (f32.const 1e-5)))))
    (if (i32.eqz (v128.any_true (local.get $act4)))
      (then
        (v128.store (i32.const 832) (i32x4.splat (i32.const 0)))
        (i32.store (i32.const 8) (i32.const 0))
        (return (f32.const 0.0) (f32.const 0.0))))
    (local.set $freq4 (v128.load (i32.const 864)))
    (local.set $nextFreq4
      (f32x4.add (local.get $freq4) (f32x4.mul (f32x4.sub (v128.load (i32.const 880)) (local.get $freq4)) (f32x4.splat (f32.const 0.0028)))))
    (local.set $phase4
      (call $wrapRad4 (f32x4.add (v128.load (i32.const 848)) (f32x4.mul (local.get $nextFreq4) (local.get $twoPiOverSr)))))
    (local.set $sig4
      (v128.and (local.get $act4) (f32x4.mul (call $sin4_rad (local.get $phase4)) (local.get $env4))))

    (v128.store (i32.const 832) (local.get $act4))
    (v128.store (i32.const 848) (local.get $phase4))
    (v128.store (i32.const 864) (local.get $nextFreq4))
    (v128.store (i32.const 896) (f32x4.mul (local.get $env4) (v128.load (i32.const 912))))

    (local.set $alive (i32x4.sub (i32x4.splat (i32.const 0)) (local.get $act4)))
    (i32.store (i32.const 8)
      (i32.add
        (i32.add (i32x4.extract_lane 0 (local.get $alive)) (i32x4.extract_lane 1 (local.get $alive)))
        (i32.add (i32x4.extract_lane 2 (local.get $alive)) (i32x4.extract_lane 3 (local.get $alive)))))

    (call $hsum4 (f32x4.mul (local.get $sig4) (v128.load (i32.const 928))))
    (call $hsum4 (f32x4.mul (local.get $sig4) (v128.load (i32.const 944))))
  )

  (func (export "renderDryBlock") (param $frames i32) (param $startFrame i32)
    (local $flags i32) (local $mono i32) (local $hasRight i32) (local $reverbActive i32)
    (local $rimActive i32) (local $hissActive i32) (local $folActive i32) (local $wfActive i32)
    (local $craftActive i32) (local $chLoop i32) (local $drLoop i32)
    (local $needRng0 i32) (local $needRng1 i32) (local $needRng2 i32) (local $needQuad2 i32)
    (local $i i32) (local $end i32) (local $off i32)
    (local $ic1_0 v128) (local $ic2_0 v128) (local $a1_0 v128) (local $a2_0 v128) (local $a3_0 v128)
    (local $ic1_1 v128) (local $ic2_1 v128) (local $a1_1 v128) (local $a2_1 v128) (local $a3_1 v128)
    (local $ic1_2 v128) (local $ic2_2 v128) (local $a1_2 v128) (local $a2_2 v128) (local $a3_2 v128)
    (local $k4 v128) (local $twoPi4 v128) (local $sqrtHalf f32)
    (local $gain0 v128) (local $tgt0 v128) (local $gain1 v128) (local $tgt1 v128)
    (local $gain2 v128) (local $tgt2 v128) (local $gain3 v128) (local $tgt3 v128)
    (local $rng0 v128) (local $rng1 v128) (local $rng2 v128)
    (local $lfo4 v128) (local $lfoFol4 v128) (local $lfoMix1 v128) (local $scaled4 v128) (local $sPair v128)
    (local $lpL f32) (local $lpR f32) (local $dayAlpha f32) (local $dayG f32)
    (local $dryL f32) (local $dryR f32) (local $baseL f32) (local $baseR f32)
    (local $n0 v128) (local $n1 v128) (local $n2 v128) (local $in4 v128) (local $out4 v128)
    (local $rimLobe f32) (local $decorrAmt f32) (local $rimGL f32) (local $rimGR f32)
    (local $wfGL f32) (local $wfGR f32) (local $wfChurn f32) (local $craftG f32)
    (local $core f32) (local $w f32) (local $rumble f32) (local $spL f32) (local $spR f32) (local $wm f32)
    (local $cL f32) (local $cR f32) (local $subAir f32) (local $cm f32)
    (local $chL f32) (local $chR f32) (local $drL f32) (local $drR f32) (local $m f32)

    (local.set $i (local.get $startFrame))
    (if (i32.lt_s (local.get $i) (i32.const 0)) (then (local.set $i (i32.const 0))))
    (if (i32.ge_s (local.get $i) (i32.const 4096)) (then (return)))
    (if (i32.le_s (local.get $frames) (i32.const 0)) (then (return)))
    (local.set $end (i32.add (local.get $i) (local.get $frames)))
    (if (i32.gt_s (local.get $end) (i32.const 4096)) (then (local.set $end (i32.const 4096))))

    (local.set $flags (i32.load (i32.const 0)))
    (local.set $mono (i32.and (local.get $flags) (i32.const 1)))
    (local.set $hasRight (i32.and (local.get $flags) (i32.const 2)))
    (local.set $rimActive (i32.and (local.get $flags) (i32.const 4)))
    (local.set $hissActive (i32.and (local.get $flags) (i32.const 8)))
    (local.set $folActive (i32.and (local.get $flags) (i32.const 16)))
    (local.set $wfActive (i32.and (local.get $flags) (i32.const 32)))
    (local.set $craftActive (i32.and (local.get $flags) (i32.const 64)))
    (local.set $chLoop (i32.and (local.get $flags) (i32.const 128)))
    (local.set $drLoop (i32.and (local.get $flags) (i32.const 256)))
    (local.set $reverbActive (i32.and (local.get $flags) (i32.const 512)))

    (local.set $needRng0 (i32.or (local.get $rimActive) (local.get $wfActive)))
    (local.set $needRng1 (i32.or (local.get $hissActive) (local.get $folActive)))
    (local.set $needRng2 (local.get $craftActive))
    (local.set $needQuad2 (i32.or (local.get $wfActive) (local.get $craftActive)))

    (if (local.get $needRng0)
      (then
        (local.set $ic1_0 (v128.load offset=256 (i32.const 0)))
        (local.set $ic2_0 (v128.load offset=272 (i32.const 0)))
        (local.set $a1_0 (v128.load offset=288 (i32.const 0)))
        (local.set $a2_0 (v128.load offset=304 (i32.const 0)))
        (local.set $a3_0 (v128.load offset=320 (i32.const 0)))))
    (if (local.get $needRng1)
      (then
        (local.set $ic1_1 (v128.load offset=336 (i32.const 0)))
        (local.set $ic2_1 (v128.load offset=352 (i32.const 0)))
        (local.set $a1_1 (v128.load offset=368 (i32.const 0)))
        (local.set $a2_1 (v128.load offset=384 (i32.const 0)))
        (local.set $a3_1 (v128.load offset=400 (i32.const 0)))))
    (if (local.get $needQuad2)
      (then
        (local.set $ic1_2 (v128.load offset=416 (i32.const 0)))
        (local.set $ic2_2 (v128.load offset=432 (i32.const 0)))
        (local.set $a1_2 (v128.load offset=448 (i32.const 0)))
        (local.set $a2_2 (v128.load offset=464 (i32.const 0)))
        (local.set $a3_2 (v128.load offset=480 (i32.const 0)))))

    (local.set $lfo4 (v128.load (i32.const 16)))
    (local.set $lfoFol4 (v128.load (i32.const 32)))
    (local.set $rimLobe (f32x4.extract_lane 0 (local.get $lfo4)))
    (local.set $wfChurn (f32x4.extract_lane 3 (local.get $lfo4)))
    (local.set $decorrAmt (f32x4.extract_lane 2 (local.get $lfoFol4)))
    (local.set $dayAlpha (f32x4.extract_lane 3 (local.get $lfoFol4)))

    (local.set $lpL (f32.load (i32.const 48)))
    (local.set $lpR (f32.load (i32.const 52)))
    (local.set $k4 (f32x4.splat (f32.load (i32.const 56))))
    (local.set $twoPi4 (f32x4.splat (f32.load (i32.const 60))))
    (local.set $sqrtHalf (f32.const 0.70710677))

    (local.set $gain0 (v128.load (i32.const 64)))
    (local.set $tgt0 (v128.load (i32.const 80)))
    (local.set $gain1 (v128.load (i32.const 96)))
    (local.set $tgt1 (v128.load (i32.const 112)))
    (local.set $gain2 (v128.load (i32.const 128)))
    (local.set $tgt2 (v128.load (i32.const 144)))
    (local.set $gain3 (v128.load (i32.const 160)))
    (local.set $tgt3 (v128.load (i32.const 176)))

    (local.set $rng0 (v128.load (i32.const 192)))
    (local.set $rng1 (v128.load (i32.const 208)))
    (local.set $rng2 (v128.load (i32.const 224)))

    (local.set $lfoMix1 (f32x4.splat (f32.const 0.0)))
    (if (local.get $hissActive)
      (then
        (local.set $lfoMix1
          (f32x4.replace_lane 0
            (f32x4.replace_lane 1 (local.get $lfoMix1) (f32.mul (f32x4.extract_lane 2 (local.get $lfo4)) (f32.const 2.2)))
            (f32.mul (f32x4.extract_lane 1 (local.get $lfo4)) (f32.const 2.2))))))
    (if (local.get $folActive)
      (then
        (local.set $lfoMix1
          (f32x4.replace_lane 2
            (f32x4.replace_lane 3 (local.get $lfoMix1) (f32.mul (f32x4.extract_lane 1 (local.get $lfoFol4)) (f32.const 1.65)))
            (f32.mul (f32x4.extract_lane 0 (local.get $lfoFol4)) (f32.const 1.65))))))

    (loop $frameLoop
      (if (i32.lt_s (local.get $i) (local.get $end))
        (then
          ;; Smooth all 13 gains in 4 SIMD operations
          (local.set $gain0 (f32x4.add (local.get $gain0) (f32x4.mul (f32x4.sub (local.get $tgt0) (local.get $gain0)) (local.get $k4))))
          (local.set $gain1 (f32x4.add (local.get $gain1) (f32x4.mul (f32x4.sub (local.get $tgt1) (local.get $gain1)) (local.get $k4))))
          (local.set $gain2 (f32x4.add (local.get $gain2) (f32x4.mul (f32x4.sub (local.get $tgt2) (local.get $gain2)) (local.get $k4))))
          (local.set $gain3 (f32x4.add (local.get $gain3) (f32x4.mul (f32x4.sub (local.get $tgt3) (local.get $gain3)) (local.get $k4))))

          (local.set $off (i32.shl (local.get $i) (i32.const 2)))
          (local.set $baseL (f32.load (i32.add (i32.const 4096) (local.get $off))))
          (local.set $baseR
            (if (result f32) (local.get $hasRight)
              (then (f32.load (i32.add (i32.const 20480) (local.get $off))))
              (else (local.get $baseL))))
          (local.set $lpL (f32.add (local.get $lpL) (f32.mul (local.get $dayAlpha) (f32.sub (local.get $baseL) (local.get $lpL)))))
          (local.set $lpR (f32.add (local.get $lpR) (f32.mul (local.get $dayAlpha) (f32.sub (local.get $baseR) (local.get $lpR)))))
          (local.set $dayG (f32x4.extract_lane 3 (local.get $gain1)))
          (local.set $dryL (f32.mul (local.get $lpL) (local.get $dayG)))
          (local.set $dryR (f32.mul (local.get $lpR) (local.get $dayG)))

          ;; Advance needed SIMD noise vectors
          (if (local.get $needRng0)
            (then
              (local.set $rng0 (call $stepRng4 (local.get $rng0)))
              (local.set $n0 (call $rngToSigned4 (local.get $rng0)))))
          (if (local.get $needRng1)
            (then
              (local.set $rng1 (call $stepRng4 (local.get $rng1)))
              (local.set $n1 (call $rngToSigned4 (local.get $rng1)))))
          (if (local.get $needRng2)
            (then
              (local.set $rng2 (call $stepRng4 (local.get $rng2)))
              (local.set $n2 (call $rngToSigned4 (local.get $rng2)))))

          ;; SVF Quad 0: [shearA, shearB, shearWidth, wfLow]
          (if (local.get $needRng0)
            (then
              (local.set $in4
                (f32x4.replace_lane 3
                  (i8x16.shuffle 0 1 2 3 0 1 2 3 4 5 6 7 12 13 14 15 (local.get $n0) (local.get $n0))
                  (f32.mul (f32.const 0.5) (f32.add (f32x4.extract_lane 2 (local.get $n0)) (f32x4.extract_lane 3 (local.get $n0))))))
              (call $stepSvf4v (local.get $ic1_0) (local.get $ic2_0) (local.get $a1_0) (local.get $a2_0) (local.get $a3_0) (local.get $in4))
              (local.set $ic2_0)
              (local.set $ic1_0)
              (local.set $out4)
              (if (local.get $rimActive)
                (then
                  (local.set $core
                    (f32.mul
                      (f32.add
                        (f32.mul (f32x4.extract_lane 0 (local.get $out4)) (f32.const 1.7))
                        (f32.mul (f32x4.extract_lane 1 (local.get $out4)) (f32.const 1.1)))
                      (local.get $rimLobe)))
                  (local.set $w
                    (if (result f32) (f32.gt (local.get $decorrAmt) (f32.const 0.0))
                      (then (f32.mul (f32x4.extract_lane 2 (local.get $out4)) (local.get $decorrAmt)))
                      (else (f32.const 0.0))))
                  (local.set $rimGL (f32.mul (f32x4.extract_lane 0 (local.get $gain0)) (f32.const 1.85)))
                  (local.set $rimGR (f32.mul (f32x4.extract_lane 1 (local.get $gain0)) (f32.const 1.85)))
                  (local.set $dryL (f32.add (local.get $dryL) (f32.mul (f32.add (local.get $core) (local.get $w)) (local.get $rimGL))))
                  (local.set $dryR (f32.add (local.get $dryR) (f32.mul (f32.sub (local.get $core) (local.get $w)) (local.get $rimGR))))))
              (if (local.get $wfActive)
                (then (local.set $rumble (f32.mul (f32x4.extract_lane 3 (local.get $out4)) (f32.const 1.45)))))))

          ;; SVF Quad 2: [wfHighL, wfHighR, craftBandL, craftBandR]
          (if (local.get $needQuad2)
            (then
              (call $stepSvf4v (local.get $ic1_2) (local.get $ic2_2) (local.get $a1_2) (local.get $a2_2) (local.get $a3_2)
                (i8x16.shuffle 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 (local.get $n0) (local.get $n2)))
              (local.set $ic2_2)
              (local.set $ic1_2)
              (local.set $out4)
              (if (local.get $wfActive)
                (then
                  (local.set $spL (f32.mul (f32x4.extract_lane 0 (local.get $out4)) (f32.const 0.95)))
                  (local.set $spR (f32.mul (f32x4.extract_lane 1 (local.get $out4)) (f32.const 0.95)))
                  (local.set $wfGL (f32x4.extract_lane 0 (local.get $gain1)))
                  (local.set $wfGR (f32x4.extract_lane 1 (local.get $gain1)))
                  (if (local.get $mono)
                    (then
                      (local.set $wm
                        (f32.mul
                          (f32.add (local.get $rumble) (f32.mul (f32.add (local.get $spL) (local.get $spR)) (f32.mul (local.get $sqrtHalf) (f32.const 0.5))))
                          (local.get $wfChurn)))
                      (local.set $dryL (f32.add (local.get $dryL) (f32.mul (local.get $wm) (local.get $wfGL))))
                      (local.set $dryR (f32.add (local.get $dryR) (f32.mul (local.get $wm) (local.get $wfGR)))))
                    (else
                      (local.set $dryL (f32.add (local.get $dryL) (f32.mul (f32.mul (f32.add (local.get $rumble) (local.get $spL)) (local.get $wfChurn)) (local.get $wfGL))))
                      (local.set $dryR (f32.add (local.get $dryR) (f32.mul (f32.mul (f32.add (local.get $rumble) (local.get $spR)) (local.get $wfChurn)) (local.get $wfGR))))))))
              (if (local.get $craftActive)
                (then
                  (local.set $cL (f32x4.extract_lane 2 (local.get $out4)))
                  (local.set $cR (f32x4.extract_lane 3 (local.get $out4)))
                  (local.set $subAir
                    (f32.mul
                      (f32x4.extract_lane 0
                        (call $stepSvf4 (i32.const 496)
                          (f32x4.splat (f32.mul (f32.const 0.5) (f32.add (f32x4.extract_lane 0 (local.get $n2)) (f32x4.extract_lane 1 (local.get $n2)))))))
                      (f32.const 0.55)))
                  (local.set $craftG (f32.mul (f32x4.extract_lane 2 (local.get $gain1)) (f32.const 1.7)))
                  (if (local.get $mono)
                    (then
                      (local.set $cm (f32.mul (f32.add (f32.mul (f32.add (local.get $cL) (local.get $cR)) (local.get $sqrtHalf)) (local.get $subAir)) (local.get $craftG)))
                      (local.set $dryL (f32.add (local.get $dryL) (local.get $cm)))
                      (local.set $dryR (f32.add (local.get $dryR) (local.get $cm))))
                    (else
                      (local.set $dryL (f32.add (local.get $dryL) (f32.mul (f32.add (local.get $cL) (local.get $subAir)) (local.get $craftG))))
                      (local.set $dryR (f32.add (local.get $dryR) (f32.mul (f32.add (local.get $cR) (local.get $subAir)) (local.get $craftG))))))))))

          ;; SVF Quad 1: [hissL, hissR, folL, folR]
          (if (local.get $needRng1)
            (then
              (call $stepSvf4v (local.get $ic1_1) (local.get $ic2_1) (local.get $a1_1) (local.get $a2_1) (local.get $a3_1) (local.get $n1))
              (local.set $ic2_1)
              (local.set $ic1_1)
              (local.set $out4)
              (local.set $scaled4
                (f32x4.mul
                  (local.get $out4)
                  (f32x4.mul
                    (local.get $lfoMix1)
                    (i8x16.shuffle 8 9 10 11 8 9 10 11 12 13 14 15 12 13 14 15 (local.get $gain0) (local.get $gain0)))))
              (if (local.get $mono)
                (then
                  (local.set $cm (f32.mul (call $hsum4 (local.get $scaled4)) (local.get $sqrtHalf)))
                  (local.set $dryL (f32.add (local.get $dryL) (local.get $cm)))
                  (local.set $dryR (f32.add (local.get $dryR) (local.get $cm))))
                (else
                  (local.set $sPair
                    (f32x4.add
                      (local.get $scaled4)
                      (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $scaled4) (local.get $scaled4))))
                  (local.set $dryL (f32.add (local.get $dryL) (f32x4.extract_lane 0 (local.get $sPair))))
                  (local.set $dryR (f32.add (local.get $dryR) (f32x4.extract_lane 1 (local.get $sPair))))))))

          ;; Chorus 4-slot SIMD grain pool
          (if (local.get $chLoop)
            (then
              (call $stepChorus4 (local.get $twoPi4))
              (local.set $chR)
              (local.set $chL)
              (local.set $wm (f32x4.extract_lane 0 (local.get $gain2)))
              (if (f32.gt (local.get $wm) (f32.const 1e-7))
                (then
                  (local.set $dryL (f32.add (local.get $dryL) (f32.mul (local.get $chL) (local.get $wm))))
                  (local.set $dryR (f32.add (local.get $dryR) (f32.mul (local.get $chR) (local.get $wm))))))))

          ;; Drip 4-slot SIMD grain pool
          (if (local.get $drLoop)
            (then
              (call $stepDrip4 (local.get $twoPi4))
              (local.set $drR)
              (local.set $drL)
              (local.set $wm (f32x4.extract_lane 1 (local.get $gain2)))
              (if (f32.gt (local.get $wm) (f32.const 1e-7))
                (then
                  (local.set $dryL (f32.add (local.get $dryL) (f32.mul (local.get $drL) (local.get $wm))))
                  (local.set $dryR (f32.add (local.get $dryR) (f32.mul (local.get $drR) (local.get $wm))))))))

          ;; Output: either dry L/R (for block CaveReverb) or tanh soft-limiter + denormal flush
          (if (local.get $reverbActive)
            (then
              (f32.store (i32.add (i32.const 4096) (local.get $off)) (local.get $dryL))
              (if (local.get $hasRight)
                (then (f32.store (i32.add (i32.const 20480) (local.get $off)) (local.get $dryR)))))
            (else
              (if (local.get $mono)
                (then
                  (local.set $m (call $flushTanh (f32.mul (f32.add (local.get $dryL) (local.get $dryR)) (f32.const 0.5))))
                  (f32.store (i32.add (i32.const 4096) (local.get $off)) (local.get $m))
                  (if (local.get $hasRight)
                    (then (f32.store (i32.add (i32.const 20480) (local.get $off)) (local.get $m)))))
                (else
                  (f32.store (i32.add (i32.const 4096) (local.get $off)) (call $flushTanh (local.get $dryL)))
                  (if (local.get $hasRight)
                    (then (f32.store (i32.add (i32.const 20480) (local.get $off)) (call $flushTanh (local.get $dryR)))))))))

          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $frameLoop)
        )
      )
    )

    ;; Persist state & flush SVF denormals
    (f32.store (i32.const 48) (local.get $lpL))
    (f32.store (i32.const 52) (local.get $lpR))
    (v128.store (i32.const 64) (local.get $gain0))
    (v128.store (i32.const 96) (local.get $gain1))
    (v128.store (i32.const 128) (local.get $gain2))
    (v128.store (i32.const 160) (local.get $gain3))
    (v128.store (i32.const 192) (local.get $rng0))
    (v128.store (i32.const 208) (local.get $rng1))
    (v128.store (i32.const 224) (local.get $rng2))

    (if (local.get $needRng0)
      (then
        (v128.store offset=256 (i32.const 0) (local.get $ic1_0))
        (v128.store offset=272 (i32.const 0) (local.get $ic2_0))
        (call $flushSvfQuad (i32.const 256))))
    (if (local.get $needRng1)
      (then
        (v128.store offset=336 (i32.const 0) (local.get $ic1_1))
        (v128.store offset=352 (i32.const 0) (local.get $ic2_1))
        (call $flushSvfQuad (i32.const 336))))
    (if (local.get $needQuad2)
      (then
        (v128.store offset=416 (i32.const 0) (local.get $ic1_2))
        (v128.store offset=432 (i32.const 0) (local.get $ic2_2))
        (call $flushSvfQuad (i32.const 416))))
    (if (local.get $craftActive) (then (call $flushSvfQuad (i32.const 496))))
  )
)

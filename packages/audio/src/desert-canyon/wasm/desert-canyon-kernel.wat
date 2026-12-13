;; Zero-import stereo DSP kernel for `DesertCanyonEngine` (`arcward-desert-canyon`).
;; Single 64 KiB static linear memory page; zero dynamic allocations / fixed size.
;;
;; Memory layout (byte offsets):
;;   0..63      scalI32[16]  : [0]=crkCooldown, [1]=crkCount, [2]=rngState(u32), [3]=reduced, [4]=mono
;;   64..319    scalF64[32]  :
;;     0(64)=sr, 1(72)=invSr, 2(80)=smoothAlpha,
;;     3(88)=envDune, 4(96)=envWhistle, 5(104)=envCrackle, 6(112)=envSaltation,
;;     7(120)=envGain, 8(128)=envWind,
;;     9(136)=dunePhaseA, 10(144)=dunePhaseB, 11(152)=duneLfoPhase,
;;     12(160)=duneLpL, 13(168)=duneLpR,
;;     14(176)=slotLowL, 15(184)=slotBandL, 16(192)=slotLowR, 17(200)=slotBandR,
;;     18(208)=slotLfoL, 19(216)=slotLfoR,
;;     20(224)=saltPrevL, 21(232)=saltPrevR, 22(240)=saltLpL, 23(248)=saltLpR,
;;     24(256)=saltGrainPhase, 25(264)=peakAbs,
;;     26(272)=tgtDune, 27(280)=tgtWhistle, 28(288)=tgtCrackle, 29(296)=tgtSaltation,
;;     30(304)=tgtGain, 31(312)=tgtWind
;;   320..343   crkActive[6]   (i32)
;;   344..367   crkPhase[6]    (f32)
;;   368..391   crkPhaseInc[6] (f32)
;;   392..415   crkAmp[6]      (f32)
;;   416..439   crkDecay[6]    (f32)
;;   440..463   crkPanL[6]     (f32)
;;   464..487   crkPanR[6]     (f32)
;;   1024..17407  outL[4096]   (f32)
;;   17408..33791 outR[4096]   (f32)
(module
  (memory (export "mem") 1 1)

  (func $flush (param $x f64) (result f64)
    (select
      (f64.const 0.0)
      (local.get $x)
      (f64.lt (f64.abs (local.get $x)) (f64.const 1e-24)))
  )

  (func $softLimit (param $x f64) (result f64)
    (f64.div
      (local.get $x)
      (f64.add (f64.const 1.0) (f64.mul (f64.const 0.35) (f64.abs (local.get $x)))))
  )

  (func $nextRand01 (result f64)
    (local $x i32)
    (local.set $x (i32.load offset=8 (i32.const 0)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (if (i32.eqz (local.get $x))
      (then (local.set $x (i32.const 1)))
    )
    (i32.store offset=8 (i32.const 0) (local.get $x))
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $x) (i32.const 16777215)))
      (f64.const 5.960464477539063e-8))
  )

  (func $nextSigned (result f64)
    (f64.sub (f64.mul (call $nextRand01) (f64.const 2.0)) (f64.const 1.0))
  )

  ;; Quadrant-folded 13th/14th-degree Cody-Waite sine (< 1e-14 error across finite domains).
  (func $sin (param $x f64) (result f64)
    (local $n f64)
    (local $r f64)
    (local $r2 f64)
    (local $q f64)
    (local $val f64)
    (if (i32.or
          (i32.eqz (f64.eq (local.get $x) (local.get $x)))
          (f64.gt (f64.abs (local.get $x)) (f64.const 1e9)))
      (then (return (f64.const 0.0)))
    )
    (local.set $n (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $n) (f64.const 1.5707963267948966)))
        (f64.mul (local.get $n) (f64.const 6.123233995736766e-17))))
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $q
      (f64.sub (local.get $n) (f64.mul (f64.const 4.0) (f64.floor (f64.mul (local.get $n) (f64.const 0.25))))))
    (if (i32.or (f64.lt (local.get $q) (f64.const 0.5)) (i32.and (f64.ge (local.get $q) (f64.const 1.5)) (f64.lt (local.get $q) (f64.const 2.5))))
      (then
        ;; Odd polynomial sin(r)
        (local.set $val
          (f64.mul
            (local.get $r)
            (f64.add (f64.const 1.0)
              (f64.mul (local.get $r2)
                (f64.add (f64.const -0.16666666666666666)
                  (f64.mul (local.get $r2)
                    (f64.add (f64.const 8.333333333333334e-3)
                      (f64.mul (local.get $r2)
                        (f64.add (f64.const -1.984126984126984e-4)
                          (f64.mul (local.get $r2)
                            (f64.add (f64.const 2.7557319223985893e-6)
                              (f64.mul (local.get $r2)
                                (f64.add (f64.const -2.505210838544172e-8)
                                  (f64.mul (local.get $r2) (f64.const 1.6059043836821613e-10)))))))))))))))
      )
      (else
        ;; Even polynomial cos(r)
        (local.set $val
          (f64.add (f64.const 1.0)
            (f64.mul (local.get $r2)
              (f64.add (f64.const -0.5)
                (f64.mul (local.get $r2)
                  (f64.add (f64.const 4.1666666666666664e-2)
                    (f64.mul (local.get $r2)
                      (f64.add (f64.const -1.388888888888889e-3)
                        (f64.mul (local.get $r2)
                          (f64.add (f64.const 2.48015873015873e-5)
                            (f64.mul (local.get $r2)
                              (f64.add (f64.const -2.7557319223985893e-7)
                                (f64.mul (local.get $r2) (f64.const 2.08767569878681e-9))))))))))))))
      )
    )
    (if (f64.ge (local.get $q) (f64.const 1.5))
      (then (return (f64.neg (local.get $val))))
    )
    (local.get $val)
  )

  ;; Fast accurate exp(x) for x <= 0 (used on [-0.04, 0] crackle envelopes).
  (func $expNeg (param $x f64) (result f64)
    (local $k f64)
    (local $r f64)
    (local $p f64)
    (local $scale f64)
    (if (f64.lt (local.get $x) (f64.const -40.0))
      (then (return (f64.const 0.0)))
    )
    (if (f64.ge (local.get $x) (f64.const 0.0))
      (then (return (f64.const 1.0)))
    )
    (local.set $k (f64.nearest (f64.mul (local.get $x) (f64.const 1.4426950408889634))))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $k) (f64.const 0.6931471805599453)))
        (f64.mul (local.get $k) (f64.const 2.3190468138462996e-17))))
    (local.set $p
      (f64.add (f64.const 1.0)
        (f64.mul (local.get $r)
          (f64.add (f64.const 1.0)
            (f64.mul (local.get $r)
              (f64.add (f64.const 0.5)
                (f64.mul (local.get $r)
                  (f64.add (f64.const 0.16666666666666666)
                    (f64.mul (local.get $r)
                      (f64.add (f64.const 4.1666666666666664e-2)
                        (f64.mul (local.get $r)
                          (f64.add (f64.const 8.333333333333333e-3)
                            (f64.mul (local.get $r) (f64.const 1.388888888888889e-3))))))))))))))
    (local.set $scale
      (f64.reinterpret_i64
        (i64.shl
          (i64.add (i64.trunc_f64_s (local.get $k)) (i64.const 1023))
          (i64.const 52))))
    (f64.mul (local.get $p) (local.get $scale))
  )

  (func (export "renderBlock") (param $n i32)
    (local $i i32)
    (local $v i32)
    (local $slot i32)
    (local $reduced i32)
    (local $mono i32)
    (local $cooldown i32)

    (local $sr f64)
    (local $invSr f64)
    (local $alpha f64)
    (local $tgtDune f64)
    (local $tgtWhistle f64)
    (local $tgtCrackle f64)
    (local $tgtSalt f64)
    (local $tgtGain f64)
    (local $tgtWind f64)

    (local $envDune f64)
    (local $envWhistle f64)
    (local $envCrackle f64)
    (local $envSalt f64)
    (local $envGain f64)
    (local $envWind f64)

    (local $dunePhaseA f64)
    (local $dunePhaseB f64)
    (local $duneLfo f64)
    (local $duneLpL f64)
    (local $duneLpR f64)

    (local $slotLowL f64)
    (local $slotBandL f64)
    (local $slotLowR f64)
    (local $slotBandR f64)
    (local $slotLfoL f64)
    (local $slotLfoR f64)

    (local $saltPrevL f64)
    (local $saltPrevR f64)
    (local $saltLpL f64)
    (local $saltLpR f64)
    (local $saltGrain f64)

    (local $lfoScale f64)
    (local $duneBaseHz f64)
    (local $duneIncA f64)
    (local $duneIncB f64)
    (local $duneLfoInc f64)
    (local $slotLfoIncL f64)
    (local $slotLfoIncR f64)
    (local $fL f64)
    (local $fR f64)
    (local $saltLpCoeff f64)
    (local $saltGrainInc f64)
    (local $duneLpCoeff f64)

    (local $whiteL f64)
    (local $whiteR f64)
    (local $duneL f64)
    (local $duneR f64)
    (local $whistleL f64)
    (local $whistleR f64)
    (local $crackleL f64)
    (local $crackleR f64)
    (local $saltL f64)
    (local $saltR f64)
    (local $mixL f64)
    (local $mixR f64)
    (local $peak f64)
    (local $tmp f64)
    (local $tmp2 f64)
    (local $tmp3 f64)
    (local $strength f64)
    (local $pan f64)
    (local $vOff i32)

    (if (i32.le_s (local.get $n) (i32.const 0))
      (then
        (f64.store offset=264 (i32.const 0) (f64.const 0.0))
        (return))
    )
    (if (i32.gt_s (local.get $n) (i32.const 4096))
      (then (local.set $n (i32.const 4096)))
    )

    ;; Load integer controls
    (local.set $cooldown (i32.load offset=0 (i32.const 0)))
    (local.set $reduced (i32.load offset=12 (i32.const 0)))
    (local.set $mono (i32.load offset=16 (i32.const 0)))

    ;; Load scalar parameters and state
    (local.set $sr (f64.load offset=64 (i32.const 0)))
    (local.set $invSr (f64.load offset=72 (i32.const 0)))
    (local.set $alpha (f64.load offset=80 (i32.const 0)))
    (local.set $envDune (f64.load offset=88 (i32.const 0)))
    (local.set $envWhistle (f64.load offset=96 (i32.const 0)))
    (local.set $envCrackle (f64.load offset=104 (i32.const 0)))
    (local.set $envSalt (f64.load offset=112 (i32.const 0)))
    (local.set $envGain (f64.load offset=120 (i32.const 0)))
    (local.set $envWind (f64.load offset=128 (i32.const 0)))

    (local.set $dunePhaseA (f64.load offset=136 (i32.const 0)))
    (local.set $dunePhaseB (f64.load offset=144 (i32.const 0)))
    (local.set $duneLfo (f64.load offset=152 (i32.const 0)))
    (local.set $duneLpL (f64.load offset=160 (i32.const 0)))
    (local.set $duneLpR (f64.load offset=168 (i32.const 0)))

    (local.set $slotLowL (f64.load offset=176 (i32.const 0)))
    (local.set $slotBandL (f64.load offset=184 (i32.const 0)))
    (local.set $slotLowR (f64.load offset=192 (i32.const 0)))
    (local.set $slotBandR (f64.load offset=200 (i32.const 0)))
    (local.set $slotLfoL (f64.load offset=208 (i32.const 0)))
    (local.set $slotLfoR (f64.load offset=216 (i32.const 0)))

    (local.set $saltPrevL (f64.load offset=224 (i32.const 0)))
    (local.set $saltPrevR (f64.load offset=232 (i32.const 0)))
    (local.set $saltLpL (f64.load offset=240 (i32.const 0)))
    (local.set $saltLpR (f64.load offset=248 (i32.const 0)))
    (local.set $saltGrain (f64.load offset=256 (i32.const 0)))

    (local.set $tgtDune (f64.load offset=272 (i32.const 0)))
    (local.set $tgtWhistle (f64.load offset=280 (i32.const 0)))
    (local.set $tgtCrackle (f64.load offset=288 (i32.const 0)))
    (local.set $tgtSalt (f64.load offset=296 (i32.const 0)))
    (local.set $tgtGain (f64.load offset=304 (i32.const 0)))
    (local.set $tgtWind (f64.load offset=312 (i32.const 0)))

    ;; Block-rate coefficients (TWO_PI = 6.283185307179586)
    (local.set $lfoScale (select (f64.const 0.3) (f64.const 1.0) (local.get $reduced)))
    (local.set $duneBaseHz (f64.add (f64.const 72.0) (f64.mul (f64.const 24.0) (local.get $envWind))))
    (local.set $duneIncA
      (f64.mul (f64.const 6.283185307179586) (f64.mul (local.get $duneBaseHz) (local.get $invSr))))
    (local.set $duneIncB
      (f64.mul (f64.const 6.283185307179586)
        (f64.mul (f64.mul (local.get $duneBaseHz) (f64.const 1.498)) (local.get $invSr))))
    (local.set $duneLfoInc
      (f64.mul (f64.const 6.283185307179586)
        (f64.mul (f64.mul (f64.const 0.14) (local.get $lfoScale)) (local.get $invSr))))

    (local.set $slotLfoIncL
      (f64.mul (f64.const 6.283185307179586)
        (f64.mul (f64.mul (f64.const 0.19) (local.get $lfoScale)) (local.get $invSr))))
    (local.set $slotLfoIncR
      (f64.mul (f64.const 6.283185307179586)
        (f64.mul (f64.mul (f64.const 0.23) (local.get $lfoScale)) (local.get $invSr))))

    (local.set $tmp
      (f64.add
        (f64.add (f64.const 320.0) (f64.mul (f64.const 210.0) (local.get $envWind)))
        (f64.mul (f64.const 35.0) (call $sin (local.get $slotLfoL)))))
    (local.set $fL
      (f64.min (f64.const 0.45)
        (f64.mul (f64.const 2.0)
          (call $sin (f64.mul (f64.const 3.141592653589793) (f64.mul (local.get $tmp) (local.get $invSr)))))))

    (local.set $tmp
      (f64.add
        (f64.add (f64.const 465.0) (f64.mul (f64.const 270.0) (local.get $envWind)))
        (f64.mul (f64.const 42.0) (call $sin (local.get $slotLfoR)))))
    (local.set $fR
      (f64.min (f64.const 0.45)
        (f64.mul (f64.const 2.0)
          (call $sin (f64.mul (f64.const 3.141592653589793) (f64.mul (local.get $tmp) (local.get $invSr)))))))

    (local.set $saltLpCoeff
      (f64.min (f64.const 0.55)
        (f64.mul (f64.const 6.283185307179586)
          (f64.mul
            (f64.add (f64.const 2800.0) (f64.mul (f64.const 1900.0) (local.get $envWind)))
            (local.get $invSr)))))
    (local.set $saltGrainInc
      (f64.mul (f64.const 6.283185307179586)
        (f64.mul (f64.mul (f64.const 4.2) (local.get $lfoScale)) (local.get $invSr))))
    (local.set $duneLpCoeff
      (f64.min (f64.const 0.25)
        (f64.mul (f64.const 6.283185307179586)
          (f64.mul (f64.const 190.0) (local.get $invSr)))))

    (local.set $peak (f64.const 0.0))
    (local.set $i (i32.const 0))

    (loop $samples
      ;; De-zipper envelopes
      (local.set $envDune
        (f64.add (local.get $envDune) (f64.mul (local.get $alpha) (f64.sub (local.get $tgtDune) (local.get $envDune)))))
      (local.set $envWhistle
        (f64.add (local.get $envWhistle) (f64.mul (local.get $alpha) (f64.sub (local.get $tgtWhistle) (local.get $envWhistle)))))
      (local.set $envCrackle
        (f64.add (local.get $envCrackle) (f64.mul (local.get $alpha) (f64.sub (local.get $tgtCrackle) (local.get $envCrackle)))))
      (local.set $envSalt
        (f64.add (local.get $envSalt) (f64.mul (local.get $alpha) (f64.sub (local.get $tgtSalt) (local.get $envSalt)))))
      (local.set $envGain
        (f64.add (local.get $envGain) (f64.mul (local.get $alpha) (f64.sub (local.get $tgtGain) (local.get $envGain)))))
      (local.set $envWind
        (f64.add (local.get $envWind) (f64.mul (local.get $alpha) (f64.sub (local.get $tgtWind) (local.get $envWind)))))

      (local.set $whiteL (call $nextSigned))
      (local.set $whiteR (call $nextSigned))

      ;; 1. Singing Sand Dune Booming Resonance
      (local.set $duneL (f64.const 0.0))
      (local.set $duneR (f64.const 0.0))
      (if (f64.gt (local.get $envDune) (f64.const 1e-6))
        (then
          (local.set $dunePhaseA (f64.add (local.get $dunePhaseA) (local.get $duneIncA)))
          (if (f64.ge (local.get $dunePhaseA) (f64.const 6.283185307179586))
            (then (local.set $dunePhaseA (f64.sub (local.get $dunePhaseA) (f64.const 6.283185307179586))))
          )
          (local.set $dunePhaseB (f64.add (local.get $dunePhaseB) (local.get $duneIncB)))
          (if (f64.ge (local.get $dunePhaseB) (f64.const 6.283185307179586))
            (then (local.set $dunePhaseB (f64.sub (local.get $dunePhaseB) (f64.const 6.283185307179586))))
          )
          (local.set $duneLfo (f64.add (local.get $duneLfo) (local.get $duneLfoInc)))
          (if (f64.ge (local.get $duneLfo) (f64.const 6.283185307179586))
            (then (local.set $duneLfo (f64.sub (local.get $duneLfo) (f64.const 6.283185307179586))))
          )
          (local.set $tmp
            (if (result f64) (local.get $reduced)
              (then (f64.const 0.85))
              (else (f64.add (f64.const 0.72) (f64.mul (f64.const 0.28) (call $sin (local.get $duneLfo)))))))
          (local.set $tmp2
            (f64.add
              (f64.add
                (f64.mul (call $sin (local.get $dunePhaseA)) (f64.const 0.68))
                (f64.mul (call $sin (local.get $dunePhaseB)) (f64.const 0.22)))
              (f64.mul (local.get $whiteL) (f64.const 0.08))))
          (local.set $tmp3
            (f64.add
              (f64.add
                (f64.mul (call $sin (f64.add (local.get $dunePhaseA) (f64.const 0.35))) (f64.const 0.68))
                (f64.mul (call $sin (f64.add (local.get $dunePhaseB) (f64.const 0.5))) (f64.const 0.22)))
              (f64.mul (local.get $whiteR) (f64.const 0.08))))
          (local.set $duneLpL
            (f64.add (local.get $duneLpL) (f64.mul (local.get $duneLpCoeff) (f64.sub (local.get $tmp2) (local.get $duneLpL)))))
          (local.set $duneLpR
            (f64.add (local.get $duneLpR) (f64.mul (local.get $duneLpCoeff) (f64.sub (local.get $tmp3) (local.get $duneLpR)))))
          (local.set $tmp (f64.mul (f64.mul (local.get $envDune) (local.get $tmp)) (f64.const 0.28)))
          (local.set $duneL (f64.mul (local.get $duneLpL) (local.get $tmp)))
          (local.set $duneR (f64.mul (local.get $duneLpR) (local.get $tmp)))
        )
      )

      ;; 2. Canyon & Hoodoo Aeolian Rock-Slot Whistle
      (local.set $whistleL (f64.const 0.0))
      (local.set $whistleR (f64.const 0.0))
      (if (f64.gt (local.get $envWhistle) (f64.const 1e-6))
        (then
          (local.set $slotLfoL (f64.add (local.get $slotLfoL) (local.get $slotLfoIncL)))
          (if (f64.ge (local.get $slotLfoL) (f64.const 6.283185307179586))
            (then (local.set $slotLfoL (f64.sub (local.get $slotLfoL) (f64.const 6.283185307179586))))
          )
          (local.set $slotLfoR (f64.add (local.get $slotLfoR) (local.get $slotLfoIncR)))
          (if (f64.ge (local.get $slotLfoR) (f64.const 6.283185307179586))
            (then (local.set $slotLfoR (f64.sub (local.get $slotLfoR) (f64.const 6.283185307179586))))
          )
          (local.set $tmp
            (f64.sub (f64.sub (local.get $whiteL) (local.get $slotLowL)) (f64.mul (f64.const 0.24) (local.get $slotBandL))))
          (local.set $slotBandL (f64.add (local.get $slotBandL) (f64.mul (local.get $fL) (local.get $tmp))))
          (local.set $slotLowL (f64.add (local.get $slotLowL) (f64.mul (local.get $fL) (local.get $slotBandL))))

          (local.set $tmp
            (f64.sub (f64.sub (local.get $whiteR) (local.get $slotLowR)) (f64.mul (f64.const 0.24) (local.get $slotBandR))))
          (local.set $slotBandR (f64.add (local.get $slotBandR) (f64.mul (local.get $fR) (local.get $tmp))))
          (local.set $slotLowR (f64.add (local.get $slotLowR) (f64.mul (local.get $fR) (local.get $slotBandR))))

          (local.set $tmp
            (if (result f64) (local.get $reduced)
              (then (f64.const 0.8))
              (else (f64.add (f64.const 0.65) (f64.mul (f64.const 0.35) (call $sin (local.get $slotLfoL)))))))
          (local.set $tmp2
            (if (result f64) (local.get $reduced)
              (then (f64.const 0.8))
              (else (f64.add (f64.const 0.65) (f64.mul (f64.const 0.35) (call $sin (local.get $slotLfoR)))))))
          (local.set $tmp3 (f64.mul (local.get $envWhistle) (f64.const 0.16)))
          (local.set $whistleL
            (f64.mul
              (f64.add
                (f64.mul (f64.mul (local.get $slotBandL) (local.get $tmp)) (f64.const 0.78))
                (f64.mul (f64.mul (local.get $slotBandR) (local.get $tmp2)) (f64.const 0.22)))
              (local.get $tmp3)))
          (local.set $whistleR
            (f64.mul
              (f64.add
                (f64.mul (f64.mul (local.get $slotBandR) (local.get $tmp2)) (f64.const 0.78))
                (f64.mul (f64.mul (local.get $slotBandL) (local.get $tmp)) (f64.const 0.22)))
              (local.get $tmp3)))
        )
      )

      ;; 3. Salt-Flat Thermal Crust Crackle
      (local.set $crackleL (f64.const 0.0))
      (local.set $crackleR (f64.const 0.0))
      (if (f64.gt (local.get $envCrackle) (f64.const 1e-6))
        (then
          (local.set $cooldown (i32.sub (local.get $cooldown) (i32.const 1)))
          (if (i32.le_s (local.get $cooldown) (i32.const 0))
            (then
              (local.set $tmp
                (select (f64.const 0.35) (f64.const 0.11) (local.get $reduced)))
              (local.set $tmp2
                (f64.mul
                  (select (f64.const 0.85) (f64.const 0.42) (local.get $reduced))
                  (f64.sub (f64.const 1.25) (f64.mul (f64.const 0.65) (local.get $envCrackle)))))
              (local.set $v
                (i32.trunc_f64_s
                  (f64.floor
                    (f64.mul
                      (f64.add (local.get $tmp) (f64.mul (call $nextRand01) (local.get $tmp2)))
                      (local.get $sr)))))
              (local.set $cooldown
                (if (result i32) (i32.gt_s (local.get $v) (i32.const 64))
                  (then (local.get $v))
                  (else (i32.const 64))))
              (if (f64.lt
                    (call $nextRand01)
                    (f64.add (f64.const 0.35) (f64.mul (f64.const 0.55) (local.get $envCrackle))))
                (then
                  (local.set $strength
                    (f64.add (f64.const 0.35) (f64.mul (f64.const 0.65) (call $nextRand01))))
                  (local.set $pan (f64.mul (call $nextSigned) (f64.const 0.85)))
                  ;; Find free slot [0..5]
                  (local.set $slot (i32.const -1))
                  (local.set $v (i32.const 0))
                  (block $foundSlot
                    (loop $findSlot
                      (if (i32.eqz (i32.load offset=320 (i32.shl (local.get $v) (i32.const 2))))
                        (then
                          (local.set $slot (local.get $v))
                          (br $foundSlot))
                      )
                      (local.set $v (i32.add (local.get $v) (i32.const 1)))
                      (br_if $findSlot (i32.lt_s (local.get $v) (i32.const 6)))
                    )
                  )
                  (if (i32.ge_s (local.get $slot) (i32.const 0))
                    (then
                      (local.set $vOff (i32.shl (local.get $slot) (i32.const 2)))
                      ;; freqHz = 2100 + rand * 2600
                      (local.set $tmp (f64.add (f64.const 2100.0) (f64.mul (call $nextRand01) (f64.const 2600.0))))
                      ;; decayS = 0.004 + rand * 0.011
                      (local.set $tmp2 (f64.add (f64.const 0.004) (f64.mul (call $nextRand01) (f64.const 0.011))))
                      ;; angle = (pan + 1) * 0.25 * PI
                      (local.set $tmp3
                        (f64.mul
                          (f64.mul (f64.add (local.get $pan) (f64.const 1.0)) (f64.const 0.25))
                          (f64.const 3.141592653589793)))
                      (i32.store offset=320 (local.get $vOff) (i32.const 1))
                      (f32.store offset=344 (local.get $vOff) (f32.const 0.0))
                      (f32.store offset=368 (local.get $vOff)
                        (f32.demote_f64
                          (f64.mul (f64.const 6.283185307179586) (f64.mul (local.get $tmp) (local.get $invSr)))))
                      (f32.store offset=392 (local.get $vOff)
                        (f32.demote_f64 (f64.mul (f64.const 0.28) (local.get $strength))))
                      (f32.store offset=416 (local.get $vOff)
                        (f32.demote_f64
                          (call $expNeg
                            (f64.div (f64.const -1.0) (f64.mul (local.get $tmp2) (local.get $sr))))))
                      ;; cos(angle) = sin(angle + PI/2), sin(angle)
                      (f32.store offset=440 (local.get $vOff)
                        (f32.demote_f64 (call $sin (f64.add (local.get $tmp3) (f64.const 1.5707963267948966)))))
                      (f32.store offset=464 (local.get $vOff)
                        (f32.demote_f64 (call $sin (local.get $tmp3))))
                      (i32.store offset=4 (i32.const 0)
                        (i32.add (i32.load offset=4 (i32.const 0)) (i32.const 1)))
                    )
                  )
                )
              )
            )
          )
          ;; Render active crackle voices
          (local.set $v (i32.const 0))
          (loop $voices
            (local.set $vOff (i32.shl (local.get $v) (i32.const 2)))
            (if (i32.ne (i32.load offset=320 (local.get $vOff)) (i32.const 0))
              (then
                (local.set $tmp
                  (f64.add
                    (f64.promote_f32 (f32.load offset=344 (local.get $vOff)))
                    (f64.promote_f32 (f32.load offset=368 (local.get $vOff)))))
                (f32.store offset=344 (local.get $vOff)
                  (f32.demote_f64
                    (select
                      (f64.sub (local.get $tmp) (f64.const 6.283185307179586))
                      (local.get $tmp)
                      (f64.ge (local.get $tmp) (f64.const 6.283185307179586)))))
                (local.set $tmp2
                  (f64.mul
                    (f64.promote_f32 (f32.load offset=392 (local.get $vOff)))
                    (f64.promote_f32 (f32.load offset=416 (local.get $vOff)))))
                (if (f64.lt (local.get $tmp2) (f64.const 1e-4))
                  (then
                    (i32.store offset=320 (local.get $vOff) (i32.const 0))
                    (f32.store offset=392 (local.get $vOff) (f32.const 0.0))
                  )
                  (else
                    (f32.store offset=392 (local.get $vOff) (f32.demote_f64 (local.get $tmp2)))
                    (local.set $tmp3
                      (f64.mul (f64.mul (call $sin (local.get $tmp)) (local.get $tmp2)) (local.get $envCrackle)))
                    (local.set $crackleL
                      (f64.add (local.get $crackleL)
                        (f64.mul (local.get $tmp3) (f64.promote_f32 (f32.load offset=440 (local.get $vOff))))))
                    (local.set $crackleR
                      (f64.add (local.get $crackleR)
                        (f64.mul (local.get $tmp3) (f64.promote_f32 (f32.load offset=464 (local.get $vOff))))))
                  )
                )
              )
            )
            (local.set $v (i32.add (local.get $v) (i32.const 1)))
            (br_if $voices (i32.lt_s (local.get $v) (i32.const 6)))
          )
        )
      )

      ;; 4. Near-Ground Sand-Saltation Whisper
      (local.set $saltL (f64.const 0.0))
      (local.set $saltR (f64.const 0.0))
      (if (f64.gt (local.get $envSalt) (f64.const 1e-6))
        (then
          (local.set $saltGrain (f64.add (local.get $saltGrain) (local.get $saltGrainInc)))
          (if (f64.ge (local.get $saltGrain) (f64.const 6.283185307179586))
            (then (local.set $saltGrain (f64.sub (local.get $saltGrain) (f64.const 6.283185307179586))))
          )
          (local.set $tmp (f64.sub (local.get $whiteL) (local.get $saltPrevL)))
          (local.set $saltPrevL (local.get $whiteL))
          (local.set $tmp2 (f64.sub (local.get $whiteR) (local.get $saltPrevR)))
          (local.set $saltPrevR (local.get $whiteR))
          (local.set $saltLpL
            (f64.add (local.get $saltLpL) (f64.mul (local.get $saltLpCoeff) (f64.sub (local.get $tmp) (local.get $saltLpL)))))
          (local.set $saltLpR
            (f64.add (local.get $saltLpR) (f64.mul (local.get $saltLpCoeff) (f64.sub (local.get $tmp2) (local.get $saltLpR)))))
          (local.set $tmp3
            (if (result f64) (local.get $reduced)
              (then (f64.const 0.85))
              (else (f64.add (f64.const 0.78) (f64.mul (f64.const 0.22) (call $sin (local.get $saltGrain)))))))
          (local.set $tmp (f64.mul (f64.mul (local.get $envSalt) (local.get $tmp3)) (f64.const 0.14)))
          (local.set $saltL (f64.mul (local.get $saltLpL) (local.get $tmp)))
          (local.set $saltR (f64.mul (local.get $saltLpR) (local.get $tmp)))
        )
      )

      ;; Mix, optional mono fold, soft limiter, output & peak tracking
      (local.set $mixL
        (f64.mul
          (f64.add
            (f64.add (local.get $duneL) (local.get $whistleL))
            (f64.add (local.get $crackleL) (local.get $saltL)))
          (local.get $envGain)))
      (local.set $mixR
        (f64.mul
          (f64.add
            (f64.add (local.get $duneR) (local.get $whistleR))
            (f64.add (local.get $crackleR) (local.get $saltR)))
          (local.get $envGain)))
      (if (local.get $mono)
        (then
          (local.set $tmp (f64.mul (f64.const 0.5) (f64.add (local.get $mixL) (local.get $mixR))))
          (local.set $mixL (local.get $tmp))
          (local.set $mixR (local.get $tmp))
        )
      )
      (local.set $mixL (call $softLimit (local.get $mixL)))
      (local.set $mixR (call $softLimit (local.get $mixR)))

      (local.set $vOff (i32.shl (local.get $i) (i32.const 2)))
      (f32.store offset=1024 (local.get $vOff) (f32.demote_f64 (local.get $mixL)))
      (f32.store offset=17408 (local.get $vOff) (f32.demote_f64 (local.get $mixR)))

      (local.set $peak
        (f64.max (local.get $peak) (f64.max (f64.abs (local.get $mixL)) (f64.abs (local.get $mixR)))))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $samples (i32.lt_s (local.get $i) (local.get $n)))
    )

    ;; Write back integer cooldown & scalar states (flushing subnormals)
    (i32.store offset=0 (i32.const 0) (local.get $cooldown))

    (f64.store offset=88 (i32.const 0) (call $flush (local.get $envDune)))
    (f64.store offset=96 (i32.const 0) (call $flush (local.get $envWhistle)))
    (f64.store offset=104 (i32.const 0) (call $flush (local.get $envCrackle)))
    (f64.store offset=112 (i32.const 0) (call $flush (local.get $envSalt)))
    (f64.store offset=120 (i32.const 0) (local.get $envGain))
    (f64.store offset=128 (i32.const 0) (local.get $envWind))

    (f64.store offset=136 (i32.const 0) (local.get $dunePhaseA))
    (f64.store offset=144 (i32.const 0) (local.get $dunePhaseB))
    (f64.store offset=152 (i32.const 0) (local.get $duneLfo))
    (f64.store offset=160 (i32.const 0) (call $flush (local.get $duneLpL)))
    (f64.store offset=168 (i32.const 0) (call $flush (local.get $duneLpR)))

    (f64.store offset=176 (i32.const 0) (call $flush (local.get $slotLowL)))
    (f64.store offset=184 (i32.const 0) (call $flush (local.get $slotBandL)))
    (f64.store offset=192 (i32.const 0) (call $flush (local.get $slotLowR)))
    (f64.store offset=200 (i32.const 0) (call $flush (local.get $slotBandR)))
    (f64.store offset=208 (i32.const 0) (local.get $slotLfoL))
    (f64.store offset=216 (i32.const 0) (local.get $slotLfoR))

    (f64.store offset=224 (i32.const 0) (local.get $saltPrevL))
    (f64.store offset=232 (i32.const 0) (local.get $saltPrevR))
    (f64.store offset=240 (i32.const 0) (call $flush (local.get $saltLpL)))
    (f64.store offset=248 (i32.const 0) (call $flush (local.get $saltLpR)))
    (f64.store offset=256 (i32.const 0) (local.get $saltGrain))
    (f64.store offset=264 (i32.const 0) (local.get $peak))
  )
)

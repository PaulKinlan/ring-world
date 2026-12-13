;; Zero-import deterministic stereo DSP kernel for `@arcward/audio` `CylinderResonanceEngine`
;; (`packages/audio/src/cylinder-resonance/engine.ts`).
;;
;; Strictly <= 4,096 bytes with static single-page linear memory (zero `memory.grow` and zero
;; imports) so `new WebAssembly.Module(bytes)` compiles synchronously across AudioWorkletGlobalScope,
;; Web Workers, browsers, and Node.
;;
;; Linear Memory (1 page = 65,536 B):
;;   0..63       scalI32 / rngU32 (16 x i32):
;;                 +0 rng (u32), +4 mono (0|1), +8 calm (0|1)
;;   64..431     scalF64 (46 x f64):
;;                 +64  invSr, +72 smoothAlpha, +80 corLpCoeff, +88 landF, +96 glassF, +104 axialF,
;;                 +112 tgtCor, +120 tgtCorHz, +128 tgtLand, +136 tgtWin, +144 tgtAx, +152 tgtGain,
;;                 +160 corEnv, +168 corHz, +176 landEnv, +184 winEnv, +192 axEnv, +200 masterGain,
;;                 +208 hullPhL, +216 hullPhR, +224 hullFifthPh, +232 corLfoPh,
;;                 +240 glPh1, +248 glPh2, +256 glPh3, +264 glLfoPh,
;;                 +272 axPhL, +280 axPhR, +288 axLfoPh,
;;                 +296 corLp1L, +304 corLp2L, +312 corLp1R, +320 corLp2R,
;;                 +328 landLowL, +336 landBandL, +344 landLowR, +352 landBandR,
;;                 +360 glLowL, +368 glBandL, +376 glLowR, +384 glBandR,
;;                 +392 axLowL, +400 axBandL, +408 axLowR, +416 axBandR,
;;                 +424 peakAbs
;;   1024..17407 outL[4096] (f32)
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

  (func $wrapUnit (param $p f64) (result f64)
    (if (result f64) (f64.ge (local.get $p) (f64.const 1.0))
      (then (f64.sub (local.get $p) (f64.const 1.0)))
      (else (local.get $p))
    )
  )

  (func $softLimit (param $x f64) (result f64)
    (local $ax f64)
    (local $span f64)
    (local $excess f64)
    (local $shaped f64)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.le (local.get $ax) (f64.const 0.68))
      (then (return (local.get $x)))
    )
    (local.set $excess (f64.sub (local.get $ax) (f64.const 0.68)))
    (local.set $span (f64.sub (f64.const 0.9) (f64.const 0.68)))
    (local.set $shaped
      (f64.add
        (f64.const 0.68)
        (f64.div
          (f64.mul (local.get $span) (local.get $excess))
          (f64.add (local.get $span) (local.get $excess))
        )
      )
    )
    (if (result f64) (f64.lt (local.get $x) (f64.const 0.0))
      (then (f64.neg (local.get $shaped)))
      (else (local.get $shaped))
    )
  )

  (func $nextWhite (result f64)
    (local $x i32)
    (local.set $x (i32.load (i32.const 0)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (if (i32.eqz (local.get $x))
      (then (local.set $x (i32.const 1)))
    )
    (i32.store (i32.const 0) (local.get $x))
    (f64.sub (f64.div (f64.convert_i32_u (local.get $x)) (f64.const 2147483648.0)) (f64.const 1.0))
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

  ;; Renders up to 4,096 stereo samples into f32 outL (1024) and outR (17408).
  (func (export "renderBlock") (param $count i32)
    (local $i i32) (local $mono i32) (local $calm i32) (local $off4 i32)

    ;; Constants & targets
    (local $invSr f64) (local $a f64)
    (local $corLpC f64) (local $landF f64) (local $glassF f64) (local $axialF f64)
    (local $tCor f64) (local $tCorHz f64) (local $tLand f64) (local $tWin f64) (local $tAx f64) (local $tGain f64)

    ;; Persistent envelopes & phases
    (local $corEnv f64) (local $corHz f64) (local $landEnv f64) (local $winEnv f64) (local $axEnv f64) (local $gain f64)
    (local $hullPhL f64) (local $hullPhR f64) (local $hullFifthPh f64) (local $corLfoPh f64)
    (local $glPh1 f64) (local $glPh2 f64) (local $glPh3 f64) (local $glLfoPh f64)
    (local $axPhL f64) (local $axPhR f64) (local $axLfoPh f64)

    ;; Persistent filter states
    (local $corLp1L f64) (local $corLp2L f64) (local $corLp1R f64) (local $corLp2R f64)
    (local $landLowL f64) (local $landBandL f64) (local $landLowR f64) (local $landBandR f64)
    (local $glLowL f64) (local $glBandL f64) (local $glLowR f64) (local $glBandR f64)
    (local $axLowL f64) (local $axBandL f64) (local $axLowR f64) (local $axBandR f64)
    (local $peak f64)

    ;; Loop temporaries
    (local $wL f64) (local $wR f64) (local $sL f64) (local $sR f64)
    (local $breath f64) (local $detuneHz f64) (local $fifth f64) (local $lvl f64)
    (local $hp f64) (local $shimmerMod f64) (local $toneL f64) (local $toneR f64)
    (local $drift f64) (local $padL f64) (local $padR f64)
    (local $aL f64) (local $aR f64) (local $m f64)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $count) (i32.const 4096))
      (then (local.set $count (i32.const 4096)))
    )

    (local.set $mono (i32.load offset=4 (i32.const 0)))
    (local.set $calm (i32.load offset=8 (i32.const 0)))

    (local.set $invSr (f64.load offset=64 (i32.const 0)))
    (local.set $a (f64.load offset=72 (i32.const 0)))
    (local.set $corLpC (f64.load offset=80 (i32.const 0)))
    (local.set $landF (f64.load offset=88 (i32.const 0)))
    (local.set $glassF (f64.load offset=96 (i32.const 0)))
    (local.set $axialF (f64.load offset=104 (i32.const 0)))

    (local.set $tCor (f64.load offset=112 (i32.const 0)))
    (local.set $tCorHz (f64.load offset=120 (i32.const 0)))
    (local.set $tLand (f64.load offset=128 (i32.const 0)))
    (local.set $tWin (f64.load offset=136 (i32.const 0)))
    (local.set $tAx (f64.load offset=144 (i32.const 0)))
    (local.set $tGain (f64.load offset=152 (i32.const 0)))

    (local.set $corEnv (f64.load offset=160 (i32.const 0)))
    (local.set $corHz (f64.load offset=168 (i32.const 0)))
    (local.set $landEnv (f64.load offset=176 (i32.const 0)))
    (local.set $winEnv (f64.load offset=184 (i32.const 0)))
    (local.set $axEnv (f64.load offset=192 (i32.const 0)))
    (local.set $gain (f64.load offset=200 (i32.const 0)))

    (local.set $hullPhL (f64.load offset=208 (i32.const 0)))
    (local.set $hullPhR (f64.load offset=216 (i32.const 0)))
    (local.set $hullFifthPh (f64.load offset=224 (i32.const 0)))
    (local.set $corLfoPh (f64.load offset=232 (i32.const 0)))
    (local.set $glPh1 (f64.load offset=240 (i32.const 0)))
    (local.set $glPh2 (f64.load offset=248 (i32.const 0)))
    (local.set $glPh3 (f64.load offset=256 (i32.const 0)))
    (local.set $glLfoPh (f64.load offset=264 (i32.const 0)))
    (local.set $axPhL (f64.load offset=272 (i32.const 0)))
    (local.set $axPhR (f64.load offset=280 (i32.const 0)))
    (local.set $axLfoPh (f64.load offset=288 (i32.const 0)))

    (local.set $corLp1L (f64.load offset=296 (i32.const 0)))
    (local.set $corLp2L (f64.load offset=304 (i32.const 0)))
    (local.set $corLp1R (f64.load offset=312 (i32.const 0)))
    (local.set $corLp2R (f64.load offset=320 (i32.const 0)))
    (local.set $landLowL (f64.load offset=328 (i32.const 0)))
    (local.set $landBandL (f64.load offset=336 (i32.const 0)))
    (local.set $landLowR (f64.load offset=344 (i32.const 0)))
    (local.set $landBandR (f64.load offset=352 (i32.const 0)))
    (local.set $glLowL (f64.load offset=360 (i32.const 0)))
    (local.set $glBandL (f64.load offset=368 (i32.const 0)))
    (local.set $glLowR (f64.load offset=376 (i32.const 0)))
    (local.set $glBandR (f64.load offset=384 (i32.const 0)))
    (local.set $axLowL (f64.load offset=392 (i32.const 0)))
    (local.set $axBandL (f64.load offset=400 (i32.const 0)))
    (local.set $axLowR (f64.load offset=408 (i32.const 0)))
    (local.set $axBandR (f64.load offset=416 (i32.const 0)))
    (local.set $peak (f64.load offset=424 (i32.const 0)))

    (local.set $i (i32.const 0))
    (block $loop_end
      (loop $sample_loop
        (br_if $loop_end (i32.ge_s (local.get $i) (local.get $count)))

        (local.set $corEnv (f64.add (local.get $corEnv) (f64.mul (f64.sub (local.get $tCor) (local.get $corEnv)) (local.get $a))))
        (local.set $corHz (f64.add (local.get $corHz) (f64.mul (f64.sub (local.get $tCorHz) (local.get $corHz)) (local.get $a))))
        (local.set $landEnv (f64.add (local.get $landEnv) (f64.mul (f64.sub (local.get $tLand) (local.get $landEnv)) (local.get $a))))
        (local.set $winEnv (f64.add (local.get $winEnv) (f64.mul (f64.sub (local.get $tWin) (local.get $winEnv)) (local.get $a))))
        (local.set $axEnv (f64.add (local.get $axEnv) (f64.mul (f64.sub (local.get $tAx) (local.get $axEnv)) (local.get $a))))
        (local.set $gain (f64.add (local.get $gain) (f64.mul (f64.sub (local.get $tGain) (local.get $gain)) (local.get $a))))

        (local.set $wL (call $nextWhite))
        (local.set $wR (call $nextWhite))
        (local.set $sL (f64.const 0.0))
        (local.set $sR (f64.const 0.0))

        ;; 1. Coriolis Air-Circulation & Structural Sub-Bed
        (if (f64.gt (local.get $corEnv) (f64.const 1e-6))
          (then
            (if (i32.eqz (local.get $calm))
              (then
                (local.set $corLfoPh
                  (call $wrapUnit (f64.add (local.get $corLfoPh) (f64.mul (f64.const 0.09) (local.get $invSr))))
                )
              )
            )
            (if (local.get $calm)
              (then
                (local.set $breath (f64.const 1.0))
                (local.set $detuneHz (f64.const 0.0))
              )
              (else
                (local.set $breath
                  (f64.add
                    (f64.const 0.88)
                    (f64.mul (f64.const 0.12) (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $corLfoPh))))
                  )
                )
                (local.set $detuneHz (f64.const 0.35))
              )
            )
            (local.set $hullPhL
              (call $wrapUnit (f64.add (local.get $hullPhL) (f64.mul (f64.add (local.get $corHz) (local.get $detuneHz)) (local.get $invSr))))
            )
            (local.set $hullPhR
              (call $wrapUnit (f64.add (local.get $hullPhR) (f64.mul (f64.sub (local.get $corHz) (local.get $detuneHz)) (local.get $invSr))))
            )
            (local.set $hullFifthPh
              (call $wrapUnit (f64.add (local.get $hullFifthPh) (f64.mul (f64.mul (local.get $corHz) (f64.const 1.5)) (local.get $invSr))))
            )

            (local.set $corLp1L (f64.add (local.get $corLp1L) (f64.mul (f64.sub (local.get $wL) (local.get $corLp1L)) (local.get $corLpC))))
            (local.set $corLp2L (f64.add (local.get $corLp2L) (f64.mul (f64.sub (local.get $corLp1L) (local.get $corLp2L)) (local.get $corLpC))))
            (local.set $corLp1R (f64.add (local.get $corLp1R) (f64.mul (f64.sub (local.get $wR) (local.get $corLp1R)) (local.get $corLpC))))
            (local.set $corLp2R (f64.add (local.get $corLp2R) (f64.mul (f64.sub (local.get $corLp1R) (local.get $corLp2R)) (local.get $corLpC))))

            (local.set $fifth
              (f64.mul (f64.const 0.22) (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $hullFifthPh))))
            )
            (local.set $lvl (f64.mul (f64.const 0.24) (f64.mul (local.get $corEnv) (local.get $breath))))
            (local.set $sL
              (f64.add (local.get $sL)
                (f64.mul
                  (f64.add
                    (f64.add
                      (f64.mul (f64.const 0.55) (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $hullPhL))))
                      (local.get $fifth)
                    )
                    (f64.mul (f64.const 0.42) (local.get $corLp2L))
                  )
                  (local.get $lvl)
                )
              )
            )
            (local.set $sR
              (f64.add (local.get $sR)
                (f64.mul
                  (f64.add
                    (f64.add
                      (f64.mul (f64.const 0.55) (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $hullPhR))))
                      (local.get $fifth)
                    )
                    (f64.mul (f64.const 0.42) (local.get $corLp2R))
                  )
                  (local.get $lvl)
                )
              )
            )
          )
        )

        ;; 2a. Earth-damped Land-Strip acoustic warmth
        (if (f64.gt (local.get $landEnv) (f64.const 1e-6))
          (then
            (local.set $hp (f64.sub (f64.sub (local.get $wL) (local.get $landLowL)) (f64.mul (f64.const 0.55) (local.get $landBandL))))
            (local.set $landBandL (f64.add (local.get $landBandL) (f64.mul (local.get $landF) (local.get $hp))))
            (local.set $landLowL (f64.add (local.get $landLowL) (f64.mul (local.get $landF) (local.get $landBandL))))

            (local.set $hp (f64.sub (f64.sub (local.get $wR) (local.get $landLowR)) (f64.mul (f64.const 0.55) (local.get $landBandR))))
            (local.set $landBandR (f64.add (local.get $landBandR) (f64.mul (local.get $landF) (local.get $hp))))
            (local.set $landLowR (f64.add (local.get $landLowR) (f64.mul (local.get $landF) (local.get $landBandR))))

            (local.set $lvl (f64.mul (f64.const 0.16) (local.get $landEnv)))
            (local.set $sL
              (f64.add (local.get $sL)
                (f64.mul
                  (f64.add (f64.mul (f64.const 0.7) (local.get $landBandL)) (f64.mul (f64.const 0.3) (local.get $landLowL)))
                  (local.get $lvl)
                )
              )
            )
            (local.set $sR
              (f64.add (local.get $sR)
                (f64.mul
                  (f64.add (f64.mul (f64.const 0.7) (local.get $landBandR)) (f64.mul (f64.const 0.3) (local.get $landLowR)))
                  (local.get $lvl)
                )
              )
            )
          )
        )

        ;; 2b. Option B Window-Strip crystalline shimmer
        (if (f64.gt (local.get $winEnv) (f64.const 1e-6))
          (then
            (if (i32.eqz (local.get $calm))
              (then
                (local.set $glLfoPh
                  (call $wrapUnit (f64.add (local.get $glLfoPh) (f64.mul (f64.const 0.24) (local.get $invSr))))
                )
              )
            )
            (if (local.get $calm)
              (then (local.set $shimmerMod (f64.const 1.0)))
              (else
                (local.set $shimmerMod
                  (f64.add
                    (f64.const 0.8)
                    (f64.mul (f64.const 0.2) (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $glLfoPh))))
                  )
                )
              )
            )
            (local.set $glPh1 (call $wrapUnit (f64.add (local.get $glPh1) (f64.mul (f64.const 660.0) (local.get $invSr)))))
            (local.set $glPh2 (call $wrapUnit (f64.add (local.get $glPh2) (f64.mul (f64.const 990.0) (local.get $invSr)))))
            (local.set $glPh3 (call $wrapUnit (f64.add (local.get $glPh3) (f64.mul (f64.const 1821.6) (local.get $invSr)))))

            (local.set $hp (f64.sub (f64.sub (local.get $wL) (local.get $glLowL)) (f64.mul (f64.const 0.32) (local.get $glBandL))))
            (local.set $glBandL (f64.add (local.get $glBandL) (f64.mul (local.get $glassF) (local.get $hp))))
            (local.set $glLowL (f64.add (local.get $glLowL) (f64.mul (local.get $glassF) (local.get $glBandL))))

            (local.set $hp (f64.sub (f64.sub (local.get $wR) (local.get $glLowR)) (f64.mul (f64.const 0.32) (local.get $glBandR))))
            (local.set $glBandR (f64.add (local.get $glBandR) (f64.mul (local.get $glassF) (local.get $hp))))
            (local.set $glLowR (f64.add (local.get $glLowR) (f64.mul (local.get $glassF) (local.get $glBandR))))

            (local.set $toneL
              (f64.add
                (f64.add
                  (f64.mul (f64.const 0.42) (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $glPh1))))
                  (f64.mul (f64.const 0.26) (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $glPh2))))
                )
                (f64.mul (f64.const 0.14) (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $glPh3))))
              )
            )
            (local.set $toneR
              (f64.add
                (f64.add
                  (f64.mul (f64.const 0.42) (call $sin (f64.add (f64.mul (f64.const 6.283185307179586) (local.get $glPh1)) (f64.const 0.45))))
                  (f64.mul (f64.const 0.26) (call $sin (f64.sub (f64.mul (f64.const 6.283185307179586) (local.get $glPh2)) (f64.const 0.35))))
                )
                (f64.mul (f64.const 0.14) (call $sin (f64.add (f64.mul (f64.const 6.283185307179586) (local.get $glPh3)) (f64.const 0.6))))
              )
            )
            (local.set $lvl (f64.mul (f64.const 0.18) (f64.mul (local.get $winEnv) (local.get $shimmerMod))))
            (local.set $sL
              (f64.add (local.get $sL)
                (f64.mul
                  (f64.add (f64.mul (f64.const 0.55) (local.get $toneL)) (f64.mul (f64.const 0.72) (local.get $glBandL)))
                  (local.get $lvl)
                )
              )
            )
            (local.set $sR
              (f64.add (local.get $sR)
                (f64.mul
                  (f64.add (f64.mul (f64.const 0.55) (local.get $toneR)) (f64.mul (f64.const 0.72) (local.get $glBandR)))
                  (local.get $lvl)
                )
              )
            )
          )
        )

        ;; 3. Zero-G Axial-Hub Cavern Air
        (if (f64.gt (local.get $axEnv) (f64.const 1e-6))
          (then
            (if (i32.eqz (local.get $calm))
              (then
                (local.set $axLfoPh
                  (call $wrapUnit (f64.add (local.get $axLfoPh) (f64.mul (f64.const 0.13) (local.get $invSr))))
                )
              )
            )
            (if (local.get $calm)
              (then (local.set $drift (f64.const 0.0)))
              (else
                (local.set $drift
                  (f64.mul (f64.const 0.6) (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $axLfoPh))))
                )
              )
            )
            (local.set $axPhL
              (call $wrapUnit (f64.add (local.get $axPhL) (f64.mul (f64.add (f64.const 220.0) (local.get $drift)) (local.get $invSr))))
            )
            (local.set $axPhR
              (call $wrapUnit (f64.add (local.get $axPhR) (f64.mul (f64.sub (f64.const 330.0) (local.get $drift)) (local.get $invSr))))
            )

            (local.set $hp (f64.sub (f64.sub (local.get $wL) (local.get $axLowL)) (f64.mul (f64.const 0.38) (local.get $axBandL))))
            (local.set $axBandL (f64.add (local.get $axBandL) (f64.mul (local.get $axialF) (local.get $hp))))
            (local.set $axLowL (f64.add (local.get $axLowL) (f64.mul (local.get $axialF) (local.get $axBandL))))

            (local.set $hp (f64.sub (f64.sub (local.get $wR) (local.get $axLowR)) (f64.mul (f64.const 0.38) (local.get $axBandR))))
            (local.set $axBandR (f64.add (local.get $axBandR) (f64.mul (local.get $axialF) (local.get $hp))))
            (local.set $axLowR (f64.add (local.get $axLowR) (f64.mul (local.get $axialF) (local.get $axBandR))))

            (local.set $padL
              (f64.add
                (f64.add
                  (f64.mul (f64.const 0.38) (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $axPhL))))
                  (f64.mul (f64.const 0.22) (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $axPhR))))
                )
                (f64.mul (f64.const 0.58) (local.get $axBandL))
              )
            )
            (local.set $padR
              (f64.add
                (f64.add
                  (f64.mul (f64.const 0.22) (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $axPhL))))
                  (f64.mul (f64.const 0.38) (call $sin (f64.mul (f64.const 6.283185307179586) (local.get $axPhR))))
                )
                (f64.mul (f64.const 0.58) (local.get $axBandR))
              )
            )
            (local.set $lvl (f64.mul (f64.const 0.2) (local.get $axEnv)))
            (local.set $sL (f64.add (local.get $sL) (f64.mul (local.get $padL) (local.get $lvl))))
            (local.set $sR (f64.add (local.get $sR) (f64.mul (local.get $padR) (local.get $lvl))))
          )
        )

        (local.set $sL (call $softLimit (f64.mul (local.get $sL) (local.get $gain))))
        (local.set $sR (call $softLimit (f64.mul (local.get $sR) (local.get $gain))))
        (if (local.get $mono)
          (then
            (local.set $m (f64.mul (f64.const 0.5) (f64.add (local.get $sL) (local.get $sR))))
            (local.set $sL (local.get $m))
            (local.set $sR (local.get $m))
          )
        )

        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (f32.store (i32.add (i32.const 1024) (local.get $off4)) (f32.demote_f64 (local.get $sL)))
        (f32.store (i32.add (i32.const 17408) (local.get $off4)) (f32.demote_f64 (local.get $sR)))

        (local.set $aL (f64.abs (local.get $sL)))
        (local.set $aR (f64.abs (local.get $sR)))
        (if (f64.gt (local.get $aL) (local.get $peak)) (then (local.set $peak (local.get $aL))))
        (if (f64.gt (local.get $aR) (local.get $peak)) (then (local.set $peak (local.get $aR))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sample_loop)
      )
    )

    ;; Flush denormals and save state
    (f64.store offset=160 (i32.const 0) (call $flush (local.get $corEnv)))
    (f64.store offset=168 (i32.const 0) (local.get $corHz))
    (f64.store offset=176 (i32.const 0) (call $flush (local.get $landEnv)))
    (f64.store offset=184 (i32.const 0) (call $flush (local.get $winEnv)))
    (f64.store offset=192 (i32.const 0) (call $flush (local.get $axEnv)))
    (f64.store offset=200 (i32.const 0) (call $flush (local.get $gain)))

    (f64.store offset=208 (i32.const 0) (local.get $hullPhL))
    (f64.store offset=216 (i32.const 0) (local.get $hullPhR))
    (f64.store offset=224 (i32.const 0) (local.get $hullFifthPh))
    (f64.store offset=232 (i32.const 0) (local.get $corLfoPh))
    (f64.store offset=240 (i32.const 0) (local.get $glPh1))
    (f64.store offset=248 (i32.const 0) (local.get $glPh2))
    (f64.store offset=256 (i32.const 0) (local.get $glPh3))
    (f64.store offset=264 (i32.const 0) (local.get $glLfoPh))
    (f64.store offset=272 (i32.const 0) (local.get $axPhL))
    (f64.store offset=280 (i32.const 0) (local.get $axPhR))
    (f64.store offset=288 (i32.const 0) (local.get $axLfoPh))

    (f64.store offset=296 (i32.const 0) (call $flush (local.get $corLp1L)))
    (f64.store offset=304 (i32.const 0) (call $flush (local.get $corLp2L)))
    (f64.store offset=312 (i32.const 0) (call $flush (local.get $corLp1R)))
    (f64.store offset=320 (i32.const 0) (call $flush (local.get $corLp2R)))
    (f64.store offset=328 (i32.const 0) (call $flush (local.get $landLowL)))
    (f64.store offset=336 (i32.const 0) (call $flush (local.get $landBandL)))
    (f64.store offset=344 (i32.const 0) (call $flush (local.get $landLowR)))
    (f64.store offset=352 (i32.const 0) (call $flush (local.get $landBandR)))
    (f64.store offset=360 (i32.const 0) (call $flush (local.get $glLowL)))
    (f64.store offset=368 (i32.const 0) (call $flush (local.get $glBandL)))
    (f64.store offset=376 (i32.const 0) (call $flush (local.get $glLowR)))
    (f64.store offset=384 (i32.const 0) (call $flush (local.get $glBandR)))
    (f64.store offset=392 (i32.const 0) (call $flush (local.get $axLowL)))
    (f64.store offset=400 (i32.const 0) (call $flush (local.get $axBandL)))
    (f64.store offset=408 (i32.const 0) (call $flush (local.get $axLowR)))
    (f64.store offset=416 (i32.const 0) (call $flush (local.get $axBandR)))
    (f64.store offset=424 (i32.const 0) (local.get $peak))
  )
)

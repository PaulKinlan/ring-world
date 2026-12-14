;; Zero-import 48 kHz AudioWorklet DSP kernel for Procedural Resonance Echo-Stones
;; (`packages/audio/src/echo-stones/voice.ts`, Refs #736, #193).
;; Strictly <= 4,096 bytes for synchronous compilation across browsers, AudioWorklets, Workers, and Node.
;;
;; Linear memory (1 page = 65,536 B):
;;   0..591     f64 S[0..73]  (noteFreq[0..3], noteFilterCoeffs[0..23], lpCoeffs[0..2],
;;                             filterState[6], oscPhases[6], hum[5], blockParams[17], timbre[9])
;;   640..703   i32 I[0..15]  (noteStart[0..3], noteEnd[0..3], rng, playing, stopping,
;;                             playSample, totalPlaySamples, stopFadeTotal, stopFadeRem, cfgNoteIdx)
;;   1024..17407  f32 outL[0..4095]
;;   17408..33791 f32 outR[0..4095]
(module
  (memory (export "mem") 1 1)

  (func $flush (param $x f64) (result f64)
    (if (result f64)
      (i32.or
        (f64.gt (local.get $x) (f64.const 1e-20))
        (f64.lt (local.get $x) (f64.const -1e-20))
      )
      (then (local.get $x))
      (else (f64.const 0))
    )
  )

  (func $softLimit (param $x f64) (result f64)
    (local $ax f64)
    (if (i32.or
          (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0))
          (f64.eq (local.get $x) (f64.const 0))
        )
      (then (return (f64.const 0)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (call $flush
      (f64.div
        (f64.mul (f64.const 0.85) (local.get $x))
        (f64.add (f64.const 0.85) (local.get $ax))
      )
    )
  )

  (func $wrapPhase (param $p f64) (result f64)
    (if (result f64) (f64.ge (local.get $p) (f64.const 6.283185307179586))
      (then (f64.sub (local.get $p) (f64.const 6.283185307179586)))
      (else (local.get $p))
    )
  )

  ;; Quadrant-folded 13th-degree Taylor sine on f64 (cos(x) = sin(x + PI/2)).
  (func $sin (param $x f64) (result f64)
    (local $k f64)
    (local $r f64)
    (local $r2 f64)
    (local $poly f64)
    (local $q i32)
    (if (i32.or
          (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0))
          (f64.ge (f64.abs (local.get $x)) (f64.const 1e9))
        )
      (then (return (f64.const 0)))
    )
    (local.set $k (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $k) (f64.const 1.5707963267948966))))
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $q (i32.and (i32.trunc_sat_f64_s (local.get $k)) (i32.const 3)))
    (if (i32.and (local.get $q) (i32.const 1))
      (then
        ;; cos(r) = 1 - r^2/2 + r^4/24 - r^6/720 + r^8/40320 - r^10/3628800 + r^12/479001600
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
                              (f64.add (f64.const -2.755731922398589e-7)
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
        ;; sin(r) = r * (1 - r^2/6 + r^4/120 - r^6/5040 + r^8/362880 - r^10/39916800 + r^12/6227020800)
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

  (func $cos (param $x f64) (result f64)
    (call $sin (f64.add (local.get $x) (f64.const 1.5707963267948966)))
  )

  ;; renders `count` samples (`<= 4096`) into f32 outL/outR buffers.
  ;; `flags`: bit 0 = hasRight, bit 1 = mono.
  (func (export "renderBlock") (param $count i32) (param $flags i32)
    (local $i i32)
    (local $hasRight i32)
    (local $mono i32)

    ;; Cached integer state
    (local $rng i32)
    (local $playing i32)
    (local $stopping i32)
    (local $playSample i32)
    (local $totalPlay i32)
    (local $stopFadeTot i32)
    (local $stopFadeRem i32)
    (local $cfgNote i32)
    (local $noteEnd0 i32)
    (local $noteEnd1 i32)
    (local $noteEnd2 i32)
    (local $noteIdx i32)
    (local $nStart i32)
    (local $nEnd i32)
    (local $nBase i32)

    ;; Filter states & coeffs
    (local $f1_ic1 f64) (local $f1_ic2 f64) (local $f1_a1 f64) (local $f1_a2 f64) (local $f1_a3 f64)
    (local $f2_ic1 f64) (local $f2_ic2 f64) (local $f2_a1 f64) (local $f2_a2 f64) (local $f2_a3 f64)
    (local $lp_ic1 f64) (local $lp_ic2 f64) (local $lp_a1 f64) (local $lp_a2 f64) (local $lp_a3 f64)

    ;; Oscillator phases & hum
    (local $p0 f64) (local $p1 f64) (local $p2 f64) (local $p3 f64)
    (local $pShim f64) (local $wPhase f64)
    (local $humP1 f64) (local $humP2 f64) (local $humLfo f64)
    (local $humG f64) (local $maxHum f64)

    ;; Block constants
    (local $humTarget f64) (local $humAlpha f64)
    (local $humInc1 f64) (local $humInc2 f64) (local $humLfoInc f64)
    (local $panL f64) (local $panR f64)
    (local $nyqSafe f64) (local $twoPiOverSr f64)
    (local $cadSpatial f64) (local $upperSoften f64)
    (local $breathGain f64) (local $shimmerGain f64)
    (local $atkS f64) (local $relS f64) (local $wInc f64) (local $wDepth f64)
    (local $r1 f64) (local $r2 f64) (local $r3 f64)
    (local $w0 f64) (local $w1 f64) (local $w2 f64) (local $w3 f64)
    (local $bodyMix f64) (local $formantMix f64)

    ;; Loop temporaries
    (local $effHum f64) (local $humSample f64) (local $absHum f64)
    (local $cadSample f64) (local $env f64) (local $localPos f64) (local $remPos f64) (local $span f64)
    (local $baseF f64) (local $shimHz f64)
    (local $body f64) (local $h1 f64) (local $h2 f64) (local $h3 f64)
    (local $breath f64) (local $shim f64) (local $exc f64)
    (local $v3 f64) (local $v1 f64) (local $v2 f64) (local $svf1 f64) (local $svf2 f64) (local $warm f64)
    (local $stopGain f64) (local $mix f64) (local $outL f32)
    (local $off4 i32) (local $vX v128) (local $vLim v128) (local $vEps v128) (local $vZero v128)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $count) (i32.const 4096))
      (then (local.set $count (i32.const 4096)))
    )

    (local.set $hasRight (i32.and (local.get $flags) (i32.const 1)))
    (local.set $mono (i32.and (local.get $flags) (i32.const 2)))

    ;; Load integer schedule/state
    (local.set $noteEnd0 (i32.load (i32.const 656)))
    (local.set $noteEnd1 (i32.load (i32.const 660)))
    (local.set $noteEnd2 (i32.load (i32.const 664)))
    (local.set $rng (i32.load (i32.const 672)))
    (local.set $playing (i32.load (i32.const 676)))
    (local.set $stopping (i32.load (i32.const 680)))
    (local.set $playSample (i32.load (i32.const 684)))
    (local.set $totalPlay (i32.load (i32.const 688)))
    (local.set $stopFadeTot (i32.load (i32.const 692)))
    (local.set $stopFadeRem (i32.load (i32.const 696)))
    (local.set $cfgNote (i32.load (i32.const 700)))

    ;; Load patina LP coeffs & all filter states
    (local.set $lp_a1 (f64.load (i32.const 224)))
    (local.set $lp_a2 (f64.load (i32.const 232)))
    (local.set $lp_a3 (f64.load (i32.const 240)))
    (local.set $f1_ic1 (f64.load (i32.const 248)))
    (local.set $f1_ic2 (f64.load (i32.const 256)))
    (local.set $f2_ic1 (f64.load (i32.const 264)))
    (local.set $f2_ic2 (f64.load (i32.const 272)))
    (local.set $lp_ic1 (f64.load (i32.const 280)))
    (local.set $lp_ic2 (f64.load (i32.const 288)))

    ;; Load active note filter coeffs if cfgNote in 0..3
    (if (i32.and (i32.ge_s (local.get $cfgNote) (i32.const 0)) (i32.lt_s (local.get $cfgNote) (i32.const 4)))
      (then
        (local.set $nBase (i32.add (i32.const 32) (i32.mul (local.get $cfgNote) (i32.const 48))))
        (local.set $f1_a1 (f64.load (local.get $nBase)))
        (local.set $f1_a2 (f64.load (i32.add (local.get $nBase) (i32.const 8))))
        (local.set $f1_a3 (f64.load (i32.add (local.get $nBase) (i32.const 16))))
        (local.set $f2_a1 (f64.load (i32.add (local.get $nBase) (i32.const 24))))
        (local.set $f2_a2 (f64.load (i32.add (local.get $nBase) (i32.const 32))))
        (local.set $f2_a3 (f64.load (i32.add (local.get $nBase) (i32.const 40))))
      )
    )

    ;; Load phases & hum
    (local.set $p0 (f64.load (i32.const 296)))
    (local.set $p1 (f64.load (i32.const 304)))
    (local.set $p2 (f64.load (i32.const 312)))
    (local.set $p3 (f64.load (i32.const 320)))
    (local.set $pShim (f64.load (i32.const 328)))
    (local.set $wPhase (f64.load (i32.const 336)))
    (local.set $humP1 (f64.load (i32.const 344)))
    (local.set $humP2 (f64.load (i32.const 352)))
    (local.set $humLfo (f64.load (i32.const 360)))
    (local.set $humG (f64.load (i32.const 368)))
    (local.set $maxHum (f64.const 0))

    ;; Load block params
    (local.set $humTarget (f64.load (i32.const 384)))
    (local.set $humAlpha (f64.load (i32.const 392)))
    (local.set $humInc1 (f64.load (i32.const 400)))
    (local.set $humInc2 (f64.load (i32.const 408)))
    (local.set $humLfoInc (f64.load (i32.const 416)))
    (local.set $panL (f64.load (i32.const 424)))
    (local.set $panR (f64.load (i32.const 432)))
    (local.set $nyqSafe (f64.load (i32.const 440)))
    (local.set $twoPiOverSr (f64.load (i32.const 448)))
    (local.set $cadSpatial (f64.load (i32.const 456)))
    (local.set $upperSoften (f64.load (i32.const 464)))
    (local.set $breathGain (f64.load (i32.const 472)))
    (local.set $shimmerGain (f64.load (i32.const 480)))
    (local.set $atkS (f64.load (i32.const 488)))
    (local.set $relS (f64.load (i32.const 496)))
    (local.set $wInc (f64.load (i32.const 504)))
    (local.set $wDepth (f64.load (i32.const 512)))

    ;; Load timbre scalars
    (local.set $r1 (f64.load (i32.const 520)))
    (local.set $r2 (f64.load (i32.const 528)))
    (local.set $r3 (f64.load (i32.const 536)))
    (local.set $w0 (f64.load (i32.const 544)))
    (local.set $w1 (f64.load (i32.const 552)))
    (local.set $w2 (f64.load (i32.const 560)))
    (local.set $w3 (f64.load (i32.const 568)))
    (local.set $bodyMix (f64.load (i32.const 576)))
    (local.set $formantMix (f64.load (i32.const 584)))

    (local.set $i (i32.const 0))
    (loop $sampleLoop
      (if (i32.lt_s (local.get $i) (local.get $count))
        (then
          ;; 1. Proximity hum
          (local.set $effHum
            (select
              (f64.mul (local.get $humTarget) (f64.const 0.35))
              (local.get $humTarget)
              (local.get $playing)
            )
          )
          (local.set $humG
            (f64.add (local.get $humG)
              (f64.mul (f64.sub (local.get $effHum) (local.get $humG)) (local.get $humAlpha))
            )
          )
          (local.set $humSample (f64.const 0))
          (if (f64.gt (local.get $humG) (f64.const 1e-7))
            (then
              (local.set $humP1 (call $wrapPhase (f64.add (local.get $humP1) (local.get $humInc1))))
              (local.set $humP2 (call $wrapPhase (f64.add (local.get $humP2) (local.get $humInc2))))
              (local.set $humLfo (call $wrapPhase (f64.add (local.get $humLfo) (local.get $humLfoInc))))
              (local.set $humSample
                (f64.mul
                  (f64.mul
                    (f64.add
                      (f64.mul (f64.const 0.72) (call $sin (local.get $humP1)))
                      (f64.mul (f64.const 0.28) (call $sin (local.get $humP2)))
                    )
                    (f64.add (f64.const 0.68) (f64.mul (f64.const 0.32) (call $sin (local.get $humLfo))))
                  )
                  (local.get $humG)
                )
              )
              (local.set $absHum (f64.abs (local.get $humSample)))
              (if (f64.gt (local.get $absHum) (local.get $maxHum))
                (then (local.set $maxHum (local.get $absHum)))
              )
            )
          )

          ;; 2. Active 4-note resonant cadence
          (local.set $cadSample (f64.const 0))
          (if (local.get $playing)
            (then
              (if (i32.or
                    (i32.ge_s (local.get $playSample) (local.get $totalPlay))
                    (i32.and (local.get $stopping) (i32.le_s (local.get $stopFadeRem) (i32.const 0)))
                  )
                (then
                  (local.set $playing (i32.const 0))
                  (local.set $stopping (i32.const 0))
                  (local.set $playSample (i32.const 0))
                  (local.set $stopFadeRem (i32.const 0))
                  (local.set $f1_ic1 (f64.const 0)) (local.set $f1_ic2 (f64.const 0))
                  (local.set $f2_ic1 (f64.const 0)) (local.set $f2_ic2 (f64.const 0))
                  (local.set $lp_ic1 (f64.const 0)) (local.set $lp_ic2 (f64.const 0))
                )
                (else
                  (if (i32.ge_s (local.get $playSample) (local.get $noteEnd2))
                    (then (local.set $noteIdx (i32.const 3)))
                    (else
                      (if (i32.ge_s (local.get $playSample) (local.get $noteEnd1))
                        (then (local.set $noteIdx (i32.const 2)))
                        (else
                          (local.set $noteIdx
                            (select (i32.const 1) (i32.const 0)
                              (i32.ge_s (local.get $playSample) (local.get $noteEnd0))
                            )
                          )
                        )
                      )
                    )
                  )

                  ;; Reload precomputed formant filter coeffs on note transitions
                  (if (i32.ne (local.get $noteIdx) (local.get $cfgNote))
                    (then
                      (local.set $nBase (i32.add (i32.const 32) (i32.mul (local.get $noteIdx) (i32.const 48))))
                      (local.set $f1_a1 (f64.load (local.get $nBase)))
                      (local.set $f1_a2 (f64.load (i32.add (local.get $nBase) (i32.const 8))))
                      (local.set $f1_a3 (f64.load (i32.add (local.get $nBase) (i32.const 16))))
                      (local.set $f2_a1 (f64.load (i32.add (local.get $nBase) (i32.const 24))))
                      (local.set $f2_a2 (f64.load (i32.add (local.get $nBase) (i32.const 32))))
                      (local.set $f2_a3 (f64.load (i32.add (local.get $nBase) (i32.const 40))))
                      (local.set $cfgNote (local.get $noteIdx))
                    )
                  )

                  (local.set $nStart (i32.load (i32.add (i32.const 640) (i32.mul (local.get $noteIdx) (i32.const 4)))))
                  (local.set $nEnd (i32.load (i32.add (i32.const 656) (i32.mul (local.get $noteIdx) (i32.const 4)))))
                  (local.set $localPos (f64.convert_i32_s (i32.sub (local.get $playSample) (local.get $nStart))))
                  (local.set $remPos (f64.convert_i32_s (i32.sub (local.get $nEnd) (local.get $playSample))))

                  (if (f64.lt (local.get $localPos) (local.get $atkS))
                    (then
                      (local.set $env
                        (f64.sub (f64.const 0.5)
                          (f64.mul (f64.const 0.5)
                            (call $cos (f64.mul (f64.const 3.141592653589793) (f64.div (local.get $localPos) (local.get $atkS))))
                          )
                        )
                      )
                    )
                    (else
                      (if (f64.lt (local.get $remPos) (local.get $relS))
                        (then
                          (local.set $env
                            (f64.sub (f64.const 0.5)
                              (f64.mul (f64.const 0.5)
                                (call $cos (f64.mul (f64.const 3.141592653589793) (f64.div (local.get $remPos) (local.get $relS))))
                              )
                            )
                          )
                        )
                        (else
                          (local.set $span (f64.max (f64.const 1.0) (f64.convert_i32_s (i32.sub (local.get $nEnd) (local.get $nStart)))))
                          (local.set $env
                            (f64.add (f64.const 0.78)
                              (f64.mul (f64.const 0.22)
                                (call $cos (f64.mul (f64.const 2.0420352248333655) (f64.div (local.get $localPos) (local.get $span))))
                              )
                            )
                          )
                        )
                      )
                    )
                  )

                  ;; Patina pitch warmth LFO & frequencies
                  (local.set $wPhase (call $wrapPhase (f64.add (local.get $wPhase) (local.get $wInc))))
                  (local.set $baseF (f64.load (i32.mul (local.get $noteIdx) (i32.const 8))))
                  (if (f64.gt (local.get $wDepth) (f64.const 0))
                    (then
                      (local.set $baseF
                        (f64.mul (local.get $baseF)
                          (f64.add (f64.const 1.0) (f64.mul (local.get $wDepth) (call $sin (local.get $wPhase))))
                        )
                      )
                    )
                  )
                  (local.set $shimHz
                    (f64.min (local.get $nyqSafe)
                      (f64.add (f64.const 2750.0)
                        (f64.sub (local.get $baseF)
                          (f64.mul (f64.floor (f64.div (local.get $baseF) (f64.const 950.0))) (f64.const 950.0))
                        )
                      )
                    )
                  )

                  (local.set $p0 (call $wrapPhase (f64.add (local.get $p0) (f64.mul (f64.min (local.get $nyqSafe) (local.get $baseF)) (local.get $twoPiOverSr)))))
                  (local.set $p1 (call $wrapPhase (f64.add (local.get $p1) (f64.mul (f64.min (local.get $nyqSafe) (f64.mul (local.get $baseF) (local.get $r1))) (local.get $twoPiOverSr)))))
                  (local.set $p2 (call $wrapPhase (f64.add (local.get $p2) (f64.mul (f64.min (local.get $nyqSafe) (f64.mul (local.get $baseF) (local.get $r2))) (local.get $twoPiOverSr)))))
                  (local.set $p3 (call $wrapPhase (f64.add (local.get $p3) (f64.mul (f64.min (local.get $nyqSafe) (f64.mul (local.get $baseF) (local.get $r3))) (local.get $twoPiOverSr)))))
                  (local.set $pShim (call $wrapPhase (f64.add (local.get $pShim) (f64.mul (local.get $shimHz) (local.get $twoPiOverSr)))))

                  (local.set $body (call $sin (local.get $p0)))
                  (local.set $h1 (call $sin (local.get $p1)))
                  (local.set $h2 (call $sin (local.get $p2)))
                  (local.set $h3 (call $sin (local.get $p3)))

                  ;; XorShift32
                  (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 13))))
                  (local.set $rng (i32.xor (local.get $rng) (i32.shr_u (local.get $rng) (i32.const 17))))
                  (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 5))))
                  (local.set $breath
                    (f64.mul
                      (f64.sub (f64.div (f64.convert_i32_u (local.get $rng)) (f64.const 2147483648.0)) (f64.const 1.0))
                      (local.get $breathGain)
                    )
                  )
                  (local.set $shim (f64.mul (call $sin (local.get $pShim)) (local.get $shimmerGain)))

                  (local.set $exc
                    (f64.add
                      (f64.add
                        (f64.mul (local.get $w0) (local.get $body))
                        (f64.mul (local.get $w1) (local.get $h1))
                      )
                      (f64.add
                        (f64.add
                          (f64.mul (f64.mul (local.get $w2) (local.get $upperSoften)) (local.get $h2))
                          (f64.mul (f64.mul (local.get $w3) (local.get $upperSoften)) (local.get $h3))
                        )
                        (f64.add (local.get $breath) (local.get $shim))
                      )
                    )
                  )

                  ;; f1 stepBand
                  (local.set $v3 (f64.sub (local.get $exc) (local.get $f1_ic2)))
                  (local.set $v1 (f64.add (f64.mul (local.get $f1_a1) (local.get $f1_ic1)) (f64.mul (local.get $f1_a2) (local.get $v3))))
                  (local.set $v2 (f64.add (local.get $f1_ic2) (f64.add (f64.mul (local.get $f1_a2) (local.get $f1_ic1)) (f64.mul (local.get $f1_a3) (local.get $v3)))))
                  (local.set $f1_ic1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $f1_ic1)))
                  (local.set $f1_ic2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $f1_ic2)))
                  (local.set $svf1 (local.get $v1))

                  ;; f2 stepBand
                  (local.set $v3 (f64.sub (local.get $exc) (local.get $f2_ic2)))
                  (local.set $v1 (f64.add (f64.mul (local.get $f2_a1) (local.get $f2_ic1)) (f64.mul (local.get $f2_a2) (local.get $v3))))
                  (local.set $v2 (f64.add (local.get $f2_ic2) (f64.add (f64.mul (local.get $f2_a2) (local.get $f2_ic1)) (f64.mul (local.get $f2_a3) (local.get $v3)))))
                  (local.set $f2_ic1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $f2_ic1)))
                  (local.set $f2_ic2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $f2_ic2)))
                  (local.set $svf2 (local.get $v1))

                  ;; voiced -> lp stepLow
                  (local.set $exc
                    (f64.add
                      (f64.mul (local.get $bodyMix) (local.get $body))
                      (f64.add
                        (f64.mul (local.get $formantMix)
                          (f64.add (f64.mul (f64.const 0.58) (local.get $svf1)) (f64.mul (f64.const 0.48) (local.get $svf2)))
                        )
                        (f64.mul (local.get $shim) (f64.const 0.65))
                      )
                    )
                  )
                  (local.set $v3 (f64.sub (local.get $exc) (local.get $lp_ic2)))
                  (local.set $v1 (f64.add (f64.mul (local.get $lp_a1) (local.get $lp_ic1)) (f64.mul (local.get $lp_a2) (local.get $v3))))
                  (local.set $v2 (f64.add (local.get $lp_ic2) (f64.add (f64.mul (local.get $lp_a2) (local.get $lp_ic1)) (f64.mul (local.get $lp_a3) (local.get $v3)))))
                  (local.set $lp_ic1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $lp_ic1)))
                  (local.set $lp_ic2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $lp_ic2)))
                  (local.set $warm (local.get $v2))

                  (local.set $stopGain (f64.const 1.0))
                  (if (local.get $stopping)
                    (then
                      (local.set $stopGain
                        (f64.sub (f64.const 0.5)
                          (f64.mul (f64.const 0.5)
                            (call $cos
                              (f64.mul (f64.const 3.141592653589793)
                                (f64.div (f64.convert_i32_s (local.get $stopFadeRem)) (f64.convert_i32_s (local.get $stopFadeTot)))
                              )
                            )
                          )
                        )
                      )
                      (local.set $stopFadeRem (i32.sub (local.get $stopFadeRem) (i32.const 1)))
                    )
                  )

                  (local.set $cadSample
                    (f64.mul (f64.mul (local.get $warm) (local.get $env))
                      (f64.mul (local.get $stopGain) (local.get $cadSpatial))
                    )
                  )
                  (local.set $playSample (i32.add (local.get $playSample) (i32.const 1)))

                  (if (i32.or
                        (i32.ge_s (local.get $playSample) (local.get $totalPlay))
                        (i32.and (local.get $stopping) (i32.le_s (local.get $stopFadeRem) (i32.const 0)))
                      )
                    (then
                      (local.set $playing (i32.const 0))
                      (local.set $stopping (i32.const 0))
                      (local.set $playSample (i32.const 0))
                      (local.set $stopFadeRem (i32.const 0))
                      (local.set $f1_ic1 (f64.const 0)) (local.set $f1_ic2 (f64.const 0))
                      (local.set $f2_ic1 (f64.const 0)) (local.set $f2_ic2 (f64.const 0))
                      (local.set $lp_ic1 (f64.const 0)) (local.set $lp_ic2 (f64.const 0))
                    )
                  )
                )
              )
            )
          )

          ;; 3. Mix, pan, store raw f32 for vectorized v128 softLimit + flush + mono copy
          (local.set $mix (f64.add (local.get $humSample) (local.get $cadSample)))
          (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
          (f32.store (i32.add (i32.const 1024) (local.get $off4)) (f32.demote_f64 (f64.mul (local.get $mix) (local.get $panL))))
          (if (local.get $hasRight)
            (then
              (if (i32.eqz (local.get $mono))
                (then
                  (f32.store (i32.add (i32.const 17408) (local.get $off4)) (f32.demote_f64 (f64.mul (local.get $mix) (local.get $panR))))
                )
              )
            )
          )

          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $sampleLoop)
        )
      )
    )

    ;; Vectorized v128 f32x4 softLimit, NaN guard, denormal flush, and mono copy post-pass
    (local.set $vLim (f32x4.splat (f32.const 0.85)))
    (local.set $vEps (f32x4.splat (f32.const 1e-20)))
    (local.set $vZero (f32x4.splat (f32.const 0.0)))
    (local.set $i (i32.const 0))
    (block $simdDone
      (loop $simdLoop
        (br_if $simdDone (i32.gt_s (i32.add (local.get $i) (i32.const 4)) (local.get $count)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $vX (v128.load (i32.add (i32.const 1024) (local.get $off4))))
        (local.set $vX
          (v128.and
            (f32x4.div
              (f32x4.mul (local.get $vLim) (local.get $vX))
              (f32x4.add (local.get $vLim) (f32x4.abs (local.get $vX)))
            )
            (f32x4.eq (f32x4.sub (local.get $vX) (local.get $vX)) (local.get $vZero))
          )
        )
        (local.set $vX (v128.and (local.get $vX) (f32x4.gt (f32x4.abs (local.get $vX)) (local.get $vEps))))
        (v128.store (i32.add (i32.const 1024) (local.get $off4)) (local.get $vX))
        (if (local.get $hasRight)
          (then
            (if (local.get $mono)
              (then (v128.store (i32.add (i32.const 17408) (local.get $off4)) (local.get $vX)))
              (else
                (local.set $vX (v128.load (i32.add (i32.const 17408) (local.get $off4))))
                (local.set $vX
                  (v128.and
                    (f32x4.div
                      (f32x4.mul (local.get $vLim) (local.get $vX))
                      (f32x4.add (local.get $vLim) (f32x4.abs (local.get $vX)))
                    )
                    (f32x4.eq (f32x4.sub (local.get $vX) (local.get $vX)) (local.get $vZero))
                  )
                )
                (local.set $vX (v128.and (local.get $vX) (f32x4.gt (f32x4.abs (local.get $vX)) (local.get $vEps))))
                (v128.store (i32.add (i32.const 17408) (local.get $off4)) (local.get $vX))
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $simdLoop)
      )
    )
    (block $tailDone
      (loop $tailLoop
        (br_if $tailDone (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $outL (f32.demote_f64 (call $softLimit (f64.promote_f32 (f32.load (i32.add (i32.const 1024) (local.get $off4)))))))
        (f32.store (i32.add (i32.const 1024) (local.get $off4)) (local.get $outL))
        (if (local.get $hasRight)
          (then
            (f32.store
              (i32.add (i32.const 17408) (local.get $off4))
              (select
                (local.get $outL)
                (f32.demote_f64 (call $softLimit (f64.promote_f32 (f32.load (i32.add (i32.const 17408) (local.get $off4))))))
                (local.get $mono)
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tailLoop)
      )
    )

    ;; Flush denormals & persist mutable state
    (f64.store (i32.const 248) (call $flush (local.get $f1_ic1)))
    (f64.store (i32.const 256) (call $flush (local.get $f1_ic2)))
    (f64.store (i32.const 264) (call $flush (local.get $f2_ic1)))
    (f64.store (i32.const 272) (call $flush (local.get $f2_ic2)))
    (f64.store (i32.const 280) (call $flush (local.get $lp_ic1)))
    (f64.store (i32.const 288) (call $flush (local.get $lp_ic2)))
    (f64.store (i32.const 296) (local.get $p0))
    (f64.store (i32.const 304) (local.get $p1))
    (f64.store (i32.const 312) (local.get $p2))
    (f64.store (i32.const 320) (local.get $p3))
    (f64.store (i32.const 328) (local.get $pShim))
    (f64.store (i32.const 336) (local.get $wPhase))
    (f64.store (i32.const 344) (local.get $humP1))
    (f64.store (i32.const 352) (local.get $humP2))
    (f64.store (i32.const 360) (local.get $humLfo))
    (f64.store (i32.const 368)
      (if (result f64)
        (i32.and (f64.le (local.get $humG) (f64.const 1e-7)) (f64.eq (local.get $humTarget) (f64.const 0)))
        (then (f64.const 0))
        (else (call $flush (local.get $humG)))
      )
    )
    (f64.store (i32.const 376) (local.get $maxHum))

    (i32.store (i32.const 672) (local.get $rng))
    (i32.store (i32.const 676) (local.get $playing))
    (i32.store (i32.const 680) (local.get $stopping))
    (i32.store (i32.const 684) (local.get $playSample))
    (i32.store (i32.const 696) (local.get $stopFadeRem))
    (i32.store (i32.const 700) (local.get $cfgNote))
  )
)

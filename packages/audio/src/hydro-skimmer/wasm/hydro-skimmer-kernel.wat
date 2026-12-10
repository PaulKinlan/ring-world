;; Zero-import 48 kHz AudioWorklet DSP kernel for `HydroSkimmerSynth`
;; (`packages/audio/src/hydro-skimmer/synth.ts`, Refs #173 Mechanic #5).
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously across
;; AudioWorkletGlobalScope, browsers, Web Workers, and Node with static 1-page memory (0 memory.grow).
;;
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1):
;;   0..343       f64 S[0..42]:
;;                  [0..8]   targets (hullWash, foilHum, foilHarmonicMix, cavitationFlutter,
;;                                    cascadeSpray, windRush, targetMaster, panL, panR)
;;                  [9..19]  coeffs  (rampAlpha, hullLpCoeff, hullLfoIncL, hullLfoIncR,
;;                                    foilPhaseInc, foilSubInc, cavLfoInc, sprayF,
;;                                    sprayBodyCoeff, windLpCoeff, invSampleRate)
;;                  [20]     blockPeakOut
;;                  [21..25] env     (hullEnv, foilEnv, sprayEnv, windEnv, masterEnv)
;;                  [26..31] hull    (lpL1, lpL2, lpR1, lpR2, lfoL, lfoR)
;;                  [32..34] foil    (foilPhase, foilSubPhase, cavPhase)
;;                  [35..38] spray   (lowL, bandL, lowR, bandR)
;;                  [39..42] body/w  (sprayBodyL, sprayBodyR, windLpL, windLpR)
;;   512..527     i32 I[0..3]:
;;                  [0] rngState (u32 xorshift32), [1] mono, [2] reducedMotion, [3] reserved
;;   1024..17407  f32 outL[0..4095]
;;   17408..33791 f32 outR[0..4095]

(module
  (memory (export "mem") 1 1)

  ;; C1 soft-knee limiter (knee = 0.68, ceil = 0.92, headroom = 0.24) with NaN/Inf -> 0 guard.
  (func $softLimit (param $x f64) (result f64)
    (local $ax f64)
    (local $ex f64)
    (local $lim f64)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.le (local.get $ax) (f64.const 0.68))
      (then (return (local.get $x)))
    )
    (local.set $ex (f64.div (f64.sub (local.get $ax) (f64.const 0.68)) (f64.const 0.24)))
    (local.set $lim
      (f64.add
        (f64.const 0.68)
        (f64.div (f64.mul (f64.const 0.24) (local.get $ex)) (f64.add (f64.const 1.0) (local.get $ex)))
      )
    )
    (if (result f64) (f64.lt (local.get $x) (f64.const 0.0))
      (then (f64.neg (local.get $lim)))
      (else (local.get $lim))
    )
  )

  ;; Flush denormal/subnormal magnitudes (< 1e-24) and non-finite values to exact 0.0.
  (func $flushDenormal (param $x f64) (result f64)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (result f64) (f64.lt (f64.abs (local.get $x)) (f64.const 1e-24))
      (then (f64.const 0.0))
      (else (local.get $x))
    )
  )

  ;; Deterministic xorshift32 noise in [-1, 1) advancing I[0] at byte offset 512.
  (func $nextNoise (result f64)
    (local $x i32)
    (local.set $x (i32.load (i32.const 512)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (if (i32.eqz (local.get $x)) (then (local.set $x (i32.const 1))))
    (i32.store (i32.const 512) (local.get $x))
    (f64.sub (f64.mul (f64.convert_i32_u (local.get $x)) (f64.const 0x1p-31)) (f64.const 1.0))
  )

  ;; High-accuracy sin(2*pi*u) for phase u in turns (|err| < 7e-10 vs IEEE Math.sin).
  (func $sinTurns (param $u f64) (result f64)
    (local $f f64)
    (local $t f64)
    (local $x f64)
    (local $z f64)
    ;; Wrap into [0, 1).
    (local.set $f (f64.sub (local.get $u) (f64.floor (local.get $u))))
    ;; Quarter-wave triangle fold into [-1, 1] representing [-pi/2, pi/2].
    (if (f64.lt (local.get $f) (f64.const 0.25))
      (then (local.set $t (f64.mul (f64.const 4.0) (local.get $f))))
      (else
        (if (f64.lt (local.get $f) (f64.const 0.75))
          (then (local.set $t (f64.sub (f64.const 2.0) (f64.mul (f64.const 4.0) (local.get $f)))))
          (else (local.set $t (f64.sub (f64.mul (f64.const 4.0) (local.get $f)) (f64.const 4.0))))
        )
      )
    )
    (local.set $x (f64.mul (f64.const 1.5707963267948966) (local.get $t)))
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    ;; Degree-13 odd Taylor polynomial in Horner form (max err < 7e-10 on [-pi/2, pi/2]).
    (f64.mul
      (local.get $x)
      (f64.add
        (f64.const 1.0)
        (f64.mul
          (local.get $z)
          (f64.add
            (f64.const -0.16666666666666666)
            (f64.mul
              (local.get $z)
              (f64.add
                (f64.const 0.008333333333333333)
                (f64.mul
                  (local.get $z)
                  (f64.add
                    (f64.const -0.0001984126984126984)
                    (f64.mul
                      (local.get $z)
                      (f64.add
                        (f64.const 2.7557319223985893e-6)
                        (f64.mul
                          (local.get $z)
                          (f64.add
                            (f64.const -2.505210838544172e-8)
                            (f64.mul (local.get $z) (f64.const 1.6059043836821613e-10))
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

  ;; Render `frames` stereo samples (clamped to [0, 4096]) into outL[1024..] and outR[17408..].
  (func (export "renderBlock") (param $frames i32) (param $flushEnd i32)
    (local $i i32)
    (local $mono i32)
    (local $reducedMotion i32)
    ;; Targets & coeffs loaded once into registers.
    (local $tHull f64)
    (local $tFoil f64)
    (local $tHarm f64)
    (local $tCav f64)
    (local $tSpray f64)
    (local $tWind f64)
    (local $tMaster f64)
    (local $panL f64)
    (local $panR f64)
    (local $rampAlpha f64)
    (local $hullLpCoeff f64)
    (local $hullLfoIncL f64)
    (local $hullLfoIncR f64)
    (local $foilPhaseInc f64)
    (local $foilSubInc f64)
    (local $cavLfoInc f64)
    (local $sprayF f64)
    (local $sprayBodyCoeff f64)
    (local $windLpCoeff f64)
    ;; Persistent envelopes & DSP states in locals.
    (local $hullEnv f64)
    (local $foilEnv f64)
    (local $sprayEnv f64)
    (local $windEnv f64)
    (local $masterEnv f64)
    (local $hullLpL1 f64)
    (local $hullLpL2 f64)
    (local $hullLpR1 f64)
    (local $hullLpR2 f64)
    (local $hullLfoL f64)
    (local $hullLfoR f64)
    (local $foilPhase f64)
    (local $foilSubPhase f64)
    (local $cavPhase f64)
    (local $sprayLowL f64)
    (local $sprayBandL f64)
    (local $sprayLowR f64)
    (local $sprayBandR f64)
    (local $sprayBodyL f64)
    (local $sprayBodyR f64)
    (local $windLpL f64)
    (local $windLpR f64)
    ;; Per-sample scratch locals.
    (local $nL f64)
    (local $nR f64)
    (local $sigL f64)
    (local $sigR f64)
    (local $surgeL f64)
    (local $surgeR f64)
    (local $foilTone f64)
    (local $cavMod f64)
    (local $hpL f64)
    (local $hpR f64)
    (local $outValL f64)
    (local $outValR f64)
    (local $mid f64)
    (local $peak f64)
    (local $absMax f64)
    (local $off i32)

    ;; Guard out-of-range frame counts cleanly.
    (if (i32.le_s (local.get $frames) (i32.const 0))
      (then (return))
    )
    (if (i32.gt_s (local.get $frames) (i32.const 4096))
      (then (local.set $frames (i32.const 4096)))
    )

    ;; Ensure non-zero RNG seed.
    (if (i32.eqz (i32.load (i32.const 512)))
      (then (i32.store (i32.const 512) (i32.const 1)))
    )
    (local.set $mono (i32.load (i32.const 516)))
    (local.set $reducedMotion (i32.load (i32.const 520)))

    ;; Load targets & block coefficients.
    (local.set $tHull (f64.load (i32.const 0)))
    (local.set $tFoil (f64.load (i32.const 8)))
    (local.set $tHarm (f64.load (i32.const 16)))
    (local.set $tCav (f64.load (i32.const 24)))
    (local.set $tSpray (f64.load (i32.const 32)))
    (local.set $tWind (f64.load (i32.const 40)))
    (local.set $tMaster (f64.load (i32.const 48)))
    (local.set $panL (f64.load (i32.const 56)))
    (local.set $panR (f64.load (i32.const 64)))
    (local.set $rampAlpha (f64.load (i32.const 72)))
    (local.set $hullLpCoeff (f64.load (i32.const 80)))
    (local.set $hullLfoIncL (f64.load (i32.const 88)))
    (local.set $hullLfoIncR (f64.load (i32.const 96)))
    (local.set $foilPhaseInc (f64.load (i32.const 104)))
    (local.set $foilSubInc (f64.load (i32.const 112)))
    (local.set $cavLfoInc (f64.load (i32.const 120)))
    (local.set $sprayF (f64.load (i32.const 128)))
    (local.set $sprayBodyCoeff (f64.load (i32.const 136)))
    (local.set $windLpCoeff (f64.load (i32.const 144)))

    ;; Load persistent envelopes & states.
    (local.set $hullEnv (f64.load (i32.const 168)))
    (local.set $foilEnv (f64.load (i32.const 176)))
    (local.set $sprayEnv (f64.load (i32.const 184)))
    (local.set $windEnv (f64.load (i32.const 192)))
    (local.set $masterEnv (f64.load (i32.const 200)))
    (local.set $hullLpL1 (f64.load (i32.const 208)))
    (local.set $hullLpL2 (f64.load (i32.const 216)))
    (local.set $hullLpR1 (f64.load (i32.const 224)))
    (local.set $hullLpR2 (f64.load (i32.const 232)))
    (local.set $hullLfoL (f64.load (i32.const 240)))
    (local.set $hullLfoR (f64.load (i32.const 248)))
    (local.set $foilPhase (f64.load (i32.const 256)))
    (local.set $foilSubPhase (f64.load (i32.const 264)))
    (local.set $cavPhase (f64.load (i32.const 272)))
    (local.set $sprayLowL (f64.load (i32.const 280)))
    (local.set $sprayBandL (f64.load (i32.const 288)))
    (local.set $sprayLowR (f64.load (i32.const 296)))
    (local.set $sprayBandR (f64.load (i32.const 304)))
    (local.set $sprayBodyL (f64.load (i32.const 312)))
    (local.set $sprayBodyR (f64.load (i32.const 320)))
    (local.set $windLpL (f64.load (i32.const 328)))
    (local.set $windLpR (f64.load (i32.const 336)))

    (local.set $peak (f64.const 0.0))
    (local.set $i (i32.const 0))

    (block $done
      (loop $sampleLoop
        (br_if $done (i32.ge_s (local.get $i) (local.get $frames)))

        ;; Smooth 45 ms per-sample exponential envelopes.
        (local.set $hullEnv (f64.add (local.get $hullEnv) (f64.mul (f64.sub (local.get $tHull) (local.get $hullEnv)) (local.get $rampAlpha))))
        (local.set $foilEnv (f64.add (local.get $foilEnv) (f64.mul (f64.sub (local.get $tFoil) (local.get $foilEnv)) (local.get $rampAlpha))))
        (local.set $sprayEnv (f64.add (local.get $sprayEnv) (f64.mul (f64.sub (local.get $tSpray) (local.get $sprayEnv)) (local.get $rampAlpha))))
        (local.set $windEnv (f64.add (local.get $windEnv) (f64.mul (f64.sub (local.get $tWind) (local.get $windEnv)) (local.get $rampAlpha))))
        (local.set $masterEnv (f64.add (local.get $masterEnv) (f64.mul (f64.sub (local.get $tMaster) (local.get $masterEnv)) (local.get $rampAlpha))))

        ;; Stereo uncorrelated deterministic white noise.
        (local.set $nL (call $nextNoise))
        (local.set $nR (call $nextNoise))
        (local.set $sigL (f64.const 0.0))
        (local.set $sigR (f64.const 0.0))

        ;; Layer 1: Low-speed hull displacement wash.
        (if (f64.gt (local.get $hullEnv) (f64.const 1e-6))
          (then
            (local.set $hullLpL1 (f64.add (local.get $hullLpL1) (f64.mul (f64.sub (local.get $nL) (local.get $hullLpL1)) (local.get $hullLpCoeff))))
            (local.set $hullLpL2 (f64.add (local.get $hullLpL2) (f64.mul (f64.sub (local.get $hullLpL1) (local.get $hullLpL2)) (local.get $hullLpCoeff))))
            (local.set $hullLpR1 (f64.add (local.get $hullLpR1) (f64.mul (f64.sub (local.get $nR) (local.get $hullLpR1)) (local.get $hullLpCoeff))))
            (local.set $hullLpR2 (f64.add (local.get $hullLpR2) (f64.mul (f64.sub (local.get $hullLpR1) (local.get $hullLpR2)) (local.get $hullLpCoeff))))

            (local.set $hullLfoL (f64.add (local.get $hullLfoL) (local.get $hullLfoIncL)))
            (if (f64.ge (local.get $hullLfoL) (f64.const 1.0))
              (then (local.set $hullLfoL (f64.sub (local.get $hullLfoL) (f64.const 1.0))))
            )
            (local.set $hullLfoR (f64.add (local.get $hullLfoR) (local.get $hullLfoIncR)))
            (if (f64.ge (local.get $hullLfoR) (f64.const 1.0))
              (then (local.set $hullLfoR (f64.sub (local.get $hullLfoR) (f64.const 1.0))))
            )

            (if (local.get $reducedMotion)
              (then
                (local.set $surgeL (f64.const 0.62))
                (local.set $surgeR (f64.const 0.62))
              )
              (else
                (local.set $surgeL (f64.add (f64.const 0.42) (f64.mul (f64.const 0.58) (f64.add (f64.const 0.5) (f64.mul (f64.const 0.5) (call $sinTurns (local.get $hullLfoL)))))))
                (local.set $surgeR (f64.add (f64.const 0.42) (f64.mul (f64.const 0.58) (f64.add (f64.const 0.5) (f64.mul (f64.const 0.5) (call $sinTurns (local.get $hullLfoR)))))))
              )
            )

            (local.set $sigL
              (f64.add
                (local.get $sigL)
                (f64.mul
                  (f64.add
                    (f64.mul (local.get $hullLpL2) (f64.const 0.88))
                    (f64.mul (f64.sub (local.get $nL) (local.get $hullLpL1)) (f64.const 0.14))
                  )
                  (f64.mul (local.get $surgeL) (local.get $hullEnv))
                )
              )
            )
            (local.set $sigR
              (f64.add
                (local.get $sigR)
                (f64.mul
                  (f64.add
                    (f64.mul (local.get $hullLpR2) (f64.const 0.88))
                    (f64.mul (f64.sub (local.get $nR) (local.get $hullLpR1)) (f64.const 0.14))
                  )
                  (f64.mul (local.get $surgeR) (local.get $hullEnv))
                )
              )
            )
          )
        )

        ;; Layer 2: Clean laminar hydrofoil singing hum + cavitation flutter.
        (if (f64.gt (local.get $foilEnv) (f64.const 1e-6))
          (then
            (local.set $foilPhase (f64.add (local.get $foilPhase) (local.get $foilPhaseInc)))
            (if (f64.ge (local.get $foilPhase) (f64.const 1.0))
              (then (local.set $foilPhase (f64.sub (local.get $foilPhase) (f64.const 1.0))))
            )
            (local.set $foilSubPhase (f64.add (local.get $foilSubPhase) (local.get $foilSubInc)))
            (if (f64.ge (local.get $foilSubPhase) (f64.const 1.0))
              (then (local.set $foilSubPhase (f64.sub (local.get $foilSubPhase) (f64.const 1.0))))
            )

            ;; Fundamental + pure harmonic overtones (2nd & 3rd) + warm sub-body resonance.
            (local.set $foilTone
              (f64.add
                (call $sinTurns (local.get $foilPhase))
                (f64.add
                  (f64.mul
                    (local.get $tHarm)
                    (f64.add
                      (f64.mul (f64.const 0.42) (call $sinTurns (f64.mul (local.get $foilPhase) (f64.const 2.0))))
                      (f64.mul (f64.const 0.18) (call $sinTurns (f64.mul (local.get $foilPhase) (f64.const 3.0))))
                    )
                  )
                  (f64.mul (f64.const 0.22) (call $sinTurns (local.get $foilSubPhase)))
                )
              )
            )

            ;; Optional cavitation flutter modulation & aerated chop grit.
            (local.set $cavMod (f64.const 1.0))
            (if (f64.gt (local.get $tCav) (f64.const 1e-4))
              (then
                (local.set $cavPhase (f64.add (local.get $cavPhase) (local.get $cavLfoInc)))
                (if (f64.ge (local.get $cavPhase) (f64.const 1.0))
                  (then (local.set $cavPhase (f64.sub (local.get $cavPhase) (f64.const 1.0))))
                )
                (local.set $cavMod
                  (f64.sub
                    (f64.const 1.0)
                    (f64.mul
                      (local.get $tCav)
                      (f64.add (f64.const 0.28) (f64.mul (f64.const 0.26) (call $sinTurns (local.get $cavPhase))))
                    )
                  )
                )
                (local.set $foilTone
                  (f64.add
                    (f64.mul (local.get $foilTone) (local.get $cavMod))
                    (f64.mul (f64.mul (f64.const 0.24) (local.get $tCav)) (f64.mul (f64.add (local.get $nL) (local.get $nR)) (f64.const 0.5)))
                  )
                )
              )
            )

            (local.set $foilTone (f64.mul (f64.mul (local.get $foilTone) (f64.const 0.36)) (local.get $foilEnv)))
            (local.set $sigL (f64.add (local.get $sigL) (f64.mul (local.get $foilTone) (local.get $panL))))
            (local.set $sigR (f64.add (local.get $sigR) (f64.mul (local.get $foilTone) (local.get $panR))))
          )
        )

        ;; Layer 3a: Rim-cascade mist spray & skim rooster-tail SVF bandpass + low-mid body.
        (if (f64.gt (local.get $sprayEnv) (f64.const 1e-6))
          (then
            (local.set $hpL (f64.sub (f64.sub (local.get $nL) (local.get $sprayLowL)) (f64.mul (f64.const 0.58) (local.get $sprayBandL))))
            (local.set $sprayBandL (f64.add (local.get $sprayBandL) (f64.mul (local.get $sprayF) (local.get $hpL))))
            (local.set $sprayLowL (f64.add (local.get $sprayLowL) (f64.mul (local.get $sprayF) (local.get $sprayBandL))))

            (local.set $hpR (f64.sub (f64.sub (local.get $nR) (local.get $sprayLowR)) (f64.mul (f64.const 0.58) (local.get $sprayBandR))))
            (local.set $sprayBandR (f64.add (local.get $sprayBandR) (f64.mul (local.get $sprayF) (local.get $hpR))))
            (local.set $sprayLowR (f64.add (local.get $sprayLowR) (f64.mul (local.get $sprayF) (local.get $sprayBandR))))

            (local.set $sprayBodyL (f64.add (local.get $sprayBodyL) (f64.mul (f64.sub (local.get $nL) (local.get $sprayBodyL)) (local.get $sprayBodyCoeff))))
            (local.set $sprayBodyR (f64.add (local.get $sprayBodyR) (f64.mul (f64.sub (local.get $nR) (local.get $sprayBodyR)) (local.get $sprayBodyCoeff))))

            (local.set $sigL
              (f64.add
                (local.get $sigL)
                (f64.mul
                  (f64.add (f64.mul (local.get $sprayBandL) (f64.const 0.44)) (f64.mul (local.get $sprayBodyL) (f64.const 0.52)))
                  (local.get $sprayEnv)
                )
              )
            )
            (local.set $sigR
              (f64.add
                (local.get $sigR)
                (f64.mul
                  (f64.add (f64.mul (local.get $sprayBandR) (f64.const 0.44)) (f64.mul (local.get $sprayBodyR) (f64.const 0.52)))
                  (local.get $sprayEnv)
                )
              )
            )
          )
        )

        ;; Layer 3b: Slipstream air wind rush.
        (if (f64.gt (local.get $windEnv) (f64.const 1e-6))
          (then
            (local.set $windLpL (f64.add (local.get $windLpL) (f64.mul (f64.sub (local.get $nL) (local.get $windLpL)) (local.get $windLpCoeff))))
            (local.set $windLpR (f64.add (local.get $windLpR) (f64.mul (f64.sub (local.get $nR) (local.get $windLpR)) (local.get $windLpCoeff))))
            (local.set $sigL (f64.add (local.get $sigL) (f64.mul (f64.mul (local.get $windLpL) (f64.const 0.34)) (local.get $windEnv))))
            (local.set $sigR (f64.add (local.get $sigR) (f64.mul (f64.mul (local.get $windLpR) (f64.const 0.34)) (local.get $windEnv))))
          )
        )

        ;; Master gain, optional mono fold-down, C1 soft-knee limiter, and f32 output write.
        (local.set $outValL (f64.mul (local.get $sigL) (local.get $masterEnv)))
        (local.set $outValR (f64.mul (local.get $sigR) (local.get $masterEnv)))
        (if (local.get $mono)
          (then
            (local.set $mid (f64.mul (f64.const 0.5) (f64.add (local.get $outValL) (local.get $outValR))))
            (local.set $outValL (local.get $mid))
            (local.set $outValR (local.get $mid))
          )
        )
        (local.set $outValL (call $softLimit (local.get $outValL)))
        (local.set $outValR (call $softLimit (local.get $outValR)))

        (local.set $off (i32.shl (local.get $i) (i32.const 2)))
        (f32.store (i32.add (i32.const 1024) (local.get $off)) (f32.demote_f64 (local.get $outValL)))
        (f32.store (i32.add (i32.const 17408) (local.get $off)) (f32.demote_f64 (local.get $outValR)))

        (local.set $absMax (f64.max (f64.abs (local.get $outValL)) (f64.abs (local.get $outValR))))
        (if (f64.gt (local.get $absMax) (local.get $peak))
          (then (local.set $peak (local.get $absMax)))
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sampleLoop)
      )
    )

    ;; Flush denormals and snap settled zero-target envelopes at block end.
    (if (local.get $flushEnd)
      (then
        (if (i32.and (f64.lt (local.get $hullEnv) (f64.const 1e-6)) (f64.eq (local.get $tHull) (f64.const 0.0)))
          (then (local.set $hullEnv (f64.const 0.0)))
        )
        (if (i32.and (f64.lt (local.get $foilEnv) (f64.const 1e-6)) (f64.eq (local.get $tFoil) (f64.const 0.0)))
          (then (local.set $foilEnv (f64.const 0.0)))
        )
        (if (i32.and (f64.lt (local.get $sprayEnv) (f64.const 1e-6)) (f64.eq (local.get $tSpray) (f64.const 0.0)))
          (then (local.set $sprayEnv (f64.const 0.0)))
        )
        (if (i32.and (f64.lt (local.get $windEnv) (f64.const 1e-6)) (f64.eq (local.get $tWind) (f64.const 0.0)))
          (then (local.set $windEnv (f64.const 0.0)))
        )
        (if (i32.and (f64.lt (local.get $masterEnv) (f64.const 1e-6)) (f64.eq (local.get $tMaster) (f64.const 0.0)))
          (then (local.set $masterEnv (f64.const 0.0)))
        )
        (local.set $hullEnv (call $flushDenormal (local.get $hullEnv)))
        (local.set $foilEnv (call $flushDenormal (local.get $foilEnv)))
        (local.set $sprayEnv (call $flushDenormal (local.get $sprayEnv)))
        (local.set $windEnv (call $flushDenormal (local.get $windEnv)))
        (local.set $masterEnv (call $flushDenormal (local.get $masterEnv)))
        (local.set $hullLpL1 (call $flushDenormal (local.get $hullLpL1)))
        (local.set $hullLpL2 (call $flushDenormal (local.get $hullLpL2)))
        (local.set $hullLpR1 (call $flushDenormal (local.get $hullLpR1)))
        (local.set $hullLpR2 (call $flushDenormal (local.get $hullLpR2)))
        (local.set $sprayLowL (call $flushDenormal (local.get $sprayLowL)))
        (local.set $sprayBandL (call $flushDenormal (local.get $sprayBandL)))
        (local.set $sprayLowR (call $flushDenormal (local.get $sprayLowR)))
        (local.set $sprayBandR (call $flushDenormal (local.get $sprayBandR)))
        (local.set $sprayBodyL (call $flushDenormal (local.get $sprayBodyL)))
        (local.set $sprayBodyR (call $flushDenormal (local.get $sprayBodyR)))
        (local.set $windLpL (call $flushDenormal (local.get $windLpL)))
        (local.set $windLpR (call $flushDenormal (local.get $windLpR)))
      )
    )

    ;; Persist telemetry & DSP states back to static linear memory.
    (f64.store (i32.const 160) (local.get $peak))
    (f64.store (i32.const 168) (local.get $hullEnv))
    (f64.store (i32.const 176) (local.get $foilEnv))
    (f64.store (i32.const 184) (local.get $sprayEnv))
    (f64.store (i32.const 192) (local.get $windEnv))
    (f64.store (i32.const 200) (local.get $masterEnv))
    (f64.store (i32.const 208) (local.get $hullLpL1))
    (f64.store (i32.const 216) (local.get $hullLpL2))
    (f64.store (i32.const 224) (local.get $hullLpR1))
    (f64.store (i32.const 232) (local.get $hullLpR2))
    (f64.store (i32.const 240) (local.get $hullLfoL))
    (f64.store (i32.const 248) (local.get $hullLfoR))
    (f64.store (i32.const 256) (local.get $foilPhase))
    (f64.store (i32.const 264) (local.get $foilSubPhase))
    (f64.store (i32.const 272) (local.get $cavPhase))
    (f64.store (i32.const 280) (local.get $sprayLowL))
    (f64.store (i32.const 288) (local.get $sprayBandL))
    (f64.store (i32.const 296) (local.get $sprayLowR))
    (f64.store (i32.const 304) (local.get $sprayBandR))
    (f64.store (i32.const 312) (local.get $sprayBodyL))
    (f64.store (i32.const 320) (local.get $sprayBodyR))
    (f64.store (i32.const 328) (local.get $windLpL))
    (f64.store (i32.const 336) (local.get $windLpR))
  )
)

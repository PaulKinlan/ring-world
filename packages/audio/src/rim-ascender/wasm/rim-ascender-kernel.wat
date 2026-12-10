;; Zero-import 48 kHz AudioWorklet DSP kernel for `RimAscenderSynth`
;; (`packages/audio/src/rim-ascender/synth.ts`, Refs #173 Mechanic #3).
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously across
;; AudioWorkletGlobalScope, browsers, Web Workers, and Node with static 1-page memory (0 memory.grow).
;;
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1):
;;   0..375       f64 S[0..46]:
;;                  [0..10]  targets & ramp (tRail, tHarm, tSleeper, tCabin, tAir, tReentry,
;;                                           tTurb, tMaster, panL, panR, rampAlpha)
;;                  [11..21] coeffs         (railPhaseInc, railSubInc, sleeperInc, cabinInc,
;;                                           airF, airLfoIncL, airLfoIncR, reentryLpCoeff,
;;                                           reentryShockF, buffetIncL, buffetIncR)
;;                  [22]     blockPeakOut
;;                  [23..26] env            (railEnv, airEnv, reentryEnv, masterEnv)
;;                  [27..30] rail phases    (railPhase, railSubPhase, sleeperPhase, cabinPhase)
;;                  [31..36] thin-air SVF   (airLowL, airBandL, airLowR, airBandR, airLfoL, airLfoR)
;;                  [37..40] reentry LP     (reentryLpL1, reentryLpL2, reentryLpR1, reentryLpR2)
;;                  [41..46] shock & buffet (shockLowL, shockBandL, shockLowR, shockBandR, buffetL, buffetR)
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
    (local.set $f (f64.sub (local.get $u) (f64.floor (local.get $u))))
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
    ;; Targets & block coeffs loaded once into registers.
    (local $tRail f64)
    (local $tHarm f64)
    (local $tSleeper f64)
    (local $tCabin f64)
    (local $tAir f64)
    (local $tReentry f64)
    (local $tTurb f64)
    (local $tMaster f64)
    (local $panL f64)
    (local $panR f64)
    (local $rampAlpha f64)
    (local $railPhaseInc f64)
    (local $railSubInc f64)
    (local $sleeperInc f64)
    (local $cabinInc f64)
    (local $airF f64)
    (local $airLfoIncL f64)
    (local $airLfoIncR f64)
    (local $reentryLpCoeff f64)
    (local $reentryShockF f64)
    (local $buffetIncL f64)
    (local $buffetIncR f64)
    ;; Persistent envelopes & DSP state.
    (local $railEnv f64)
    (local $airEnv f64)
    (local $reentryEnv f64)
    (local $masterEnv f64)
    (local $railPhase f64)
    (local $railSubPhase f64)
    (local $sleeperPhase f64)
    (local $cabinPhase f64)
    (local $airLowL f64)
    (local $airBandL f64)
    (local $airLowR f64)
    (local $airBandR f64)
    (local $airLfoL f64)
    (local $airLfoR f64)
    (local $reentryLpL1 f64)
    (local $reentryLpL2 f64)
    (local $reentryLpR1 f64)
    (local $reentryLpR2 f64)
    (local $shockLowL f64)
    (local $shockBandL f64)
    (local $shockLowR f64)
    (local $shockBandR f64)
    (local $buffetL f64)
    (local $buffetR f64)
    ;; Per-sample scratch locals.
    (local $nL f64)
    (local $nR f64)
    (local $sigL f64)
    (local $sigR f64)
    (local $railTone f64)
    (local $sleeperMod f64)
    (local $cabinTone f64)
    (local $hpL f64)
    (local $hpR f64)
    (local $modL f64)
    (local $modR f64)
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
    (local.set $tRail (f64.load (i32.const 0)))
    (local.set $tHarm (f64.load (i32.const 8)))
    (local.set $tSleeper (f64.load (i32.const 16)))
    (local.set $tCabin (f64.load (i32.const 24)))
    (local.set $tAir (f64.load (i32.const 32)))
    (local.set $tReentry (f64.load (i32.const 40)))
    (local.set $tTurb (f64.load (i32.const 48)))
    (local.set $tMaster (f64.load (i32.const 56)))
    (local.set $panL (f64.load (i32.const 64)))
    (local.set $panR (f64.load (i32.const 72)))
    (local.set $rampAlpha (f64.load (i32.const 80)))
    (local.set $railPhaseInc (f64.load (i32.const 88)))
    (local.set $railSubInc (f64.load (i32.const 96)))
    (local.set $sleeperInc (f64.load (i32.const 104)))
    (local.set $cabinInc (f64.load (i32.const 112)))
    (local.set $airF (f64.load (i32.const 120)))
    (local.set $airLfoIncL (f64.load (i32.const 128)))
    (local.set $airLfoIncR (f64.load (i32.const 136)))
    (local.set $reentryLpCoeff (f64.load (i32.const 144)))
    (local.set $reentryShockF (f64.load (i32.const 152)))
    (local.set $buffetIncL (f64.load (i32.const 160)))
    (local.set $buffetIncR (f64.load (i32.const 168)))

    ;; Load persistent envelopes & states.
    (local.set $railEnv (f64.load (i32.const 184)))
    (local.set $airEnv (f64.load (i32.const 192)))
    (local.set $reentryEnv (f64.load (i32.const 200)))
    (local.set $masterEnv (f64.load (i32.const 208)))
    (local.set $railPhase (f64.load (i32.const 216)))
    (local.set $railSubPhase (f64.load (i32.const 224)))
    (local.set $sleeperPhase (f64.load (i32.const 232)))
    (local.set $cabinPhase (f64.load (i32.const 240)))
    (local.set $airLowL (f64.load (i32.const 248)))
    (local.set $airBandL (f64.load (i32.const 256)))
    (local.set $airLowR (f64.load (i32.const 264)))
    (local.set $airBandR (f64.load (i32.const 272)))
    (local.set $airLfoL (f64.load (i32.const 280)))
    (local.set $airLfoR (f64.load (i32.const 288)))
    (local.set $reentryLpL1 (f64.load (i32.const 296)))
    (local.set $reentryLpL2 (f64.load (i32.const 304)))
    (local.set $reentryLpR1 (f64.load (i32.const 312)))
    (local.set $reentryLpR2 (f64.load (i32.const 320)))
    (local.set $shockLowL (f64.load (i32.const 328)))
    (local.set $shockBandL (f64.load (i32.const 336)))
    (local.set $shockLowR (f64.load (i32.const 344)))
    (local.set $shockBandR (f64.load (i32.const 352)))
    (local.set $buffetL (f64.load (i32.const 360)))
    (local.set $buffetR (f64.load (i32.const 368)))

    (local.set $peak (f64.const 0.0))
    (local.set $i (i32.const 0))

    (block $done
      (loop $sampleLoop
        (br_if $done (i32.ge_s (local.get $i) (local.get $frames)))

        ;; Smooth 45 ms per-sample exponential envelopes.
        (local.set $railEnv (f64.add (local.get $railEnv) (f64.mul (f64.sub (local.get $tRail) (local.get $railEnv)) (local.get $rampAlpha))))
        (local.set $airEnv (f64.add (local.get $airEnv) (f64.mul (f64.sub (local.get $tAir) (local.get $airEnv)) (local.get $rampAlpha))))
        (local.set $reentryEnv (f64.add (local.get $reentryEnv) (f64.mul (f64.sub (local.get $tReentry) (local.get $reentryEnv)) (local.get $rampAlpha))))
        (local.set $masterEnv (f64.add (local.get $masterEnv) (f64.mul (f64.sub (local.get $tMaster) (local.get $masterEnv)) (local.get $rampAlpha))))

        ;; Stereo uncorrelated deterministic white noise.
        (local.set $nL (call $nextNoise))
        (local.set $nR (call $nextNoise))
        (local.set $sigL (f64.const 0.0))
        (local.set $sigR (f64.const 0.0))

        ;; Layer 1: Maglev rail harmonic hum + stator sleeper pulse cadence + pressurized cabin bed.
        (if (f64.gt (local.get $railEnv) (f64.const 1e-6))
          (then
            (local.set $railPhase (f64.add (local.get $railPhase) (local.get $railPhaseInc)))
            (if (f64.ge (local.get $railPhase) (f64.const 1.0))
              (then (local.set $railPhase (f64.sub (local.get $railPhase) (f64.const 1.0))))
            )
            (local.set $railSubPhase (f64.add (local.get $railSubPhase) (local.get $railSubInc)))
            (if (f64.ge (local.get $railSubPhase) (f64.const 1.0))
              (then (local.set $railSubPhase (f64.sub (local.get $railSubPhase) (f64.const 1.0))))
            )
            (local.set $sleeperPhase (f64.add (local.get $sleeperPhase) (local.get $sleeperInc)))
            (if (f64.ge (local.get $sleeperPhase) (f64.const 1.0))
              (then (local.set $sleeperPhase (f64.sub (local.get $sleeperPhase) (f64.const 1.0))))
            )
            (local.set $cabinPhase (f64.add (local.get $cabinPhase) (local.get $cabinInc)))
            (if (f64.ge (local.get $cabinPhase) (f64.const 1.0))
              (then (local.set $cabinPhase (f64.sub (local.get $cabinPhase) (f64.const 1.0))))
            )

            ;; Fundamental + 2nd & 3rd electromagnetic drive harmonics + warm sub-body.
            (local.set $railTone
              (f64.add
                (call $sinTurns (local.get $railPhase))
                (f64.add
                  (f64.mul
                    (local.get $tHarm)
                    (f64.add
                      (f64.mul (f64.const 0.38) (call $sinTurns (f64.mul (local.get $railPhase) (f64.const 2.0))))
                      (f64.mul (f64.const 0.16) (call $sinTurns (f64.mul (local.get $railPhase) (f64.const 3.0))))
                    )
                  )
                  (f64.mul (f64.const 0.24) (call $sinTurns (local.get $railSubPhase)))
                )
              )
            )

            ;; Periodic track stator/sleeper pulse cadence modulation.
            (local.set $sleeperMod
              (f64.add
                (f64.const 1.0)
                (f64.mul
                  (local.get $tSleeper)
                  (f64.mul
                    (f64.const 0.32)
                    (f64.add (f64.const 0.5) (f64.mul (f64.const 0.5) (call $sinTurns (local.get $sleeperPhase))))
                  )
                )
              )
            )

            ;; Pressurized cabin hull resonance (112 Hz + 168 Hz fifth) persisting in vacuum.
            (local.set $cabinTone
              (f64.mul
                (local.get $tCabin)
                (f64.mul
                  (f64.const 0.22)
                  (f64.add
                    (call $sinTurns (local.get $cabinPhase))
                    (f64.mul (f64.const 0.35) (call $sinTurns (f64.mul (local.get $cabinPhase) (f64.const 1.5))))
                  )
                )
              )
            )

            (local.set $railTone
              (f64.mul
                (f64.add
                  (f64.mul (f64.mul (local.get $railTone) (local.get $sleeperMod)) (f64.const 0.34))
                  (local.get $cabinTone)
                )
                (local.get $railEnv)
              )
            )
            (local.set $sigL (f64.add (local.get $sigL) (f64.mul (local.get $railTone) (local.get $panL))))
            (local.set $sigR (f64.add (local.get $sigR) (f64.mul (local.get $railTone) (local.get $panR))))
          )
        )

        ;; Layer 2: Barometric thinning-air & vacuum transition SVF bandpass whisper.
        (if (f64.gt (local.get $airEnv) (f64.const 1e-6))
          (then
            (local.set $hpL (f64.sub (f64.sub (local.get $nL) (local.get $airLowL)) (f64.mul (f64.const 0.68) (local.get $airBandL))))
            (local.set $airBandL (f64.add (local.get $airBandL) (f64.mul (local.get $airF) (local.get $hpL))))
            (local.set $airLowL (f64.add (local.get $airLowL) (f64.mul (local.get $airF) (local.get $airBandL))))

            (local.set $hpR (f64.sub (f64.sub (local.get $nR) (local.get $airLowR)) (f64.mul (f64.const 0.68) (local.get $airBandR))))
            (local.set $airBandR (f64.add (local.get $airBandR) (f64.mul (local.get $airF) (local.get $hpR))))
            (local.set $airLowR (f64.add (local.get $airLowR) (f64.mul (local.get $airF) (local.get $airBandR))))

            (local.set $airLfoL (f64.add (local.get $airLfoL) (local.get $airLfoIncL)))
            (if (f64.ge (local.get $airLfoL) (f64.const 1.0))
              (then (local.set $airLfoL (f64.sub (local.get $airLfoL) (f64.const 1.0))))
            )
            (local.set $airLfoR (f64.add (local.get $airLfoR) (local.get $airLfoIncR)))
            (if (f64.ge (local.get $airLfoR) (f64.const 1.0))
              (then (local.set $airLfoR (f64.sub (local.get $airLfoR) (f64.const 1.0))))
            )

            (if (local.get $reducedMotion)
              (then
                (local.set $modL (f64.const 0.65))
                (local.set $modR (f64.const 0.65))
              )
              (else
                (local.set $modL (f64.add (f64.const 0.56) (f64.mul (f64.const 0.24) (call $sinTurns (local.get $airLfoL)))))
                (local.set $modR (f64.add (f64.const 0.56) (f64.mul (f64.const 0.24) (call $sinTurns (local.get $airLfoR)))))
              )
            )

            (local.set $sigL
              (f64.add
                (local.get $sigL)
                (f64.mul (f64.mul (local.get $airBandL) (f64.const 0.52)) (f64.mul (local.get $modL) (local.get $airEnv)))
              )
            )
            (local.set $sigR
              (f64.add
                (local.get $sigR)
                (f64.mul (f64.mul (local.get $airBandR) (f64.const 0.52)) (f64.mul (local.get $modR) (local.get $airEnv)))
              )
            )
          )
        )

        ;; Layer 3: Spill-mountain reentry aero-brake rush & high-Mach thermal turbulence.
        (if (f64.gt (local.get $reentryEnv) (f64.const 1e-6))
          (then
            ;; 2-stage dynamic-pressure rumble lowpass.
            (local.set $reentryLpL1 (f64.add (local.get $reentryLpL1) (f64.mul (f64.sub (local.get $nL) (local.get $reentryLpL1)) (local.get $reentryLpCoeff))))
            (local.set $reentryLpL2 (f64.add (local.get $reentryLpL2) (f64.mul (f64.sub (local.get $reentryLpL1) (local.get $reentryLpL2)) (local.get $reentryLpCoeff))))
            (local.set $reentryLpR1 (f64.add (local.get $reentryLpR1) (f64.mul (f64.sub (local.get $nR) (local.get $reentryLpR1)) (local.get $reentryLpCoeff))))
            (local.set $reentryLpR2 (f64.add (local.get $reentryLpR2) (f64.mul (f64.sub (local.get $reentryLpR1) (local.get $reentryLpR2)) (local.get $reentryLpCoeff))))

            ;; High-Mach thermal shock SVF bandpass.
            (local.set $hpL (f64.sub (f64.sub (local.get $nL) (local.get $shockLowL)) (f64.mul (f64.const 0.55) (local.get $shockBandL))))
            (local.set $shockBandL (f64.add (local.get $shockBandL) (f64.mul (local.get $reentryShockF) (local.get $hpL))))
            (local.set $shockLowL (f64.add (local.get $shockLowL) (f64.mul (local.get $reentryShockF) (local.get $shockBandL))))

            (local.set $hpR (f64.sub (f64.sub (local.get $nR) (local.get $shockLowR)) (f64.mul (f64.const 0.55) (local.get $shockBandR))))
            (local.set $shockBandR (f64.add (local.get $shockBandR) (f64.mul (local.get $reentryShockF) (local.get $hpR))))
            (local.set $shockLowR (f64.add (local.get $shockLowR) (f64.mul (local.get $reentryShockF) (local.get $shockBandR))))

            ;; Thermal buffeting envelope.
            (local.set $buffetL (f64.add (local.get $buffetL) (local.get $buffetIncL)))
            (if (f64.ge (local.get $buffetL) (f64.const 1.0))
              (then (local.set $buffetL (f64.sub (local.get $buffetL) (f64.const 1.0))))
            )
            (local.set $buffetR (f64.add (local.get $buffetR) (local.get $buffetIncR)))
            (if (f64.ge (local.get $buffetR) (f64.const 1.0))
              (then (local.set $buffetR (f64.sub (local.get $buffetR) (f64.const 1.0))))
            )

            (if (local.get $reducedMotion)
              (then
                (local.set $modL (f64.const 0.72))
                (local.set $modR (f64.const 0.72))
              )
              (else
                (local.set $modL (f64.add (f64.const 0.62) (f64.mul (f64.mul (f64.const 0.34) (local.get $tTurb)) (call $sinTurns (local.get $buffetL)))))
                (local.set $modR (f64.add (f64.const 0.62) (f64.mul (f64.mul (f64.const 0.34) (local.get $tTurb)) (call $sinTurns (local.get $buffetR)))))
              )
            )

            (local.set $sigL
              (f64.add
                (local.get $sigL)
                (f64.mul
                  (f64.add
                    (f64.mul (local.get $reentryLpL2) (f64.const 0.78))
                    (f64.mul (f64.mul (local.get $shockBandL) (f64.const 0.42)) (local.get $tTurb))
                  )
                  (f64.mul (local.get $modL) (local.get $reentryEnv))
                )
              )
            )
            (local.set $sigR
              (f64.add
                (local.get $sigR)
                (f64.mul
                  (f64.add
                    (f64.mul (local.get $reentryLpR2) (f64.const 0.78))
                    (f64.mul (f64.mul (local.get $shockBandR) (f64.const 0.42)) (local.get $tTurb))
                  )
                  (f64.mul (local.get $modR) (local.get $reentryEnv))
                )
              )
            )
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
        (if (i32.and (f64.lt (local.get $railEnv) (f64.const 1e-6)) (f64.eq (local.get $tRail) (f64.const 0.0)))
          (then (local.set $railEnv (f64.const 0.0)))
        )
        (if (i32.and (f64.lt (local.get $airEnv) (f64.const 1e-6)) (f64.eq (local.get $tAir) (f64.const 0.0)))
          (then (local.set $airEnv (f64.const 0.0)))
        )
        (if (i32.and (f64.lt (local.get $reentryEnv) (f64.const 1e-6)) (f64.eq (local.get $tReentry) (f64.const 0.0)))
          (then (local.set $reentryEnv (f64.const 0.0)))
        )
        (if (i32.and (f64.lt (local.get $masterEnv) (f64.const 1e-6)) (f64.eq (local.get $tMaster) (f64.const 0.0)))
          (then (local.set $masterEnv (f64.const 0.0)))
        )
        (local.set $railEnv (call $flushDenormal (local.get $railEnv)))
        (local.set $airEnv (call $flushDenormal (local.get $airEnv)))
        (local.set $reentryEnv (call $flushDenormal (local.get $reentryEnv)))
        (local.set $masterEnv (call $flushDenormal (local.get $masterEnv)))
        (local.set $airLowL (call $flushDenormal (local.get $airLowL)))
        (local.set $airBandL (call $flushDenormal (local.get $airBandL)))
        (local.set $airLowR (call $flushDenormal (local.get $airLowR)))
        (local.set $airBandR (call $flushDenormal (local.get $airBandR)))
        (local.set $reentryLpL1 (call $flushDenormal (local.get $reentryLpL1)))
        (local.set $reentryLpL2 (call $flushDenormal (local.get $reentryLpL2)))
        (local.set $reentryLpR1 (call $flushDenormal (local.get $reentryLpR1)))
        (local.set $reentryLpR2 (call $flushDenormal (local.get $reentryLpR2)))
        (local.set $shockLowL (call $flushDenormal (local.get $shockLowL)))
        (local.set $shockBandL (call $flushDenormal (local.get $shockBandL)))
        (local.set $shockLowR (call $flushDenormal (local.get $shockLowR)))
        (local.set $shockBandR (call $flushDenormal (local.get $shockBandR)))
      )
    )

    ;; Persist telemetry & DSP states back to static linear memory.
    (f64.store (i32.const 176) (local.get $peak))
    (f64.store (i32.const 184) (local.get $railEnv))
    (f64.store (i32.const 192) (local.get $airEnv))
    (f64.store (i32.const 200) (local.get $reentryEnv))
    (f64.store (i32.const 208) (local.get $masterEnv))
    (f64.store (i32.const 216) (local.get $railPhase))
    (f64.store (i32.const 224) (local.get $railSubPhase))
    (f64.store (i32.const 232) (local.get $sleeperPhase))
    (f64.store (i32.const 240) (local.get $cabinPhase))
    (f64.store (i32.const 248) (local.get $airLowL))
    (f64.store (i32.const 256) (local.get $airBandL))
    (f64.store (i32.const 264) (local.get $airLowR))
    (f64.store (i32.const 272) (local.get $airBandR))
    (f64.store (i32.const 280) (local.get $airLfoL))
    (f64.store (i32.const 288) (local.get $airLfoR))
    (f64.store (i32.const 296) (local.get $reentryLpL1))
    (f64.store (i32.const 304) (local.get $reentryLpL2))
    (f64.store (i32.const 312) (local.get $reentryLpR1))
    (f64.store (i32.const 320) (local.get $reentryLpR2))
    (f64.store (i32.const 328) (local.get $shockLowL))
    (f64.store (i32.const 336) (local.get $shockBandL))
    (f64.store (i32.const 344) (local.get $shockLowR))
    (f64.store (i32.const 352) (local.get $shockBandR))
    (f64.store (i32.const 360) (local.get $buffetL))
    (f64.store (i32.const 368) (local.get $buffetR))
  )
)

;; Zero-import 48 kHz AudioWorklet DSP kernel for `ExcavationBedEngine`
;; (`packages/audio/src/excavation-bed/engine.ts`).
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously across
;; AudioWorkletGlobalScope, browsers, Web Workers, and Node with static 1-page memory (0 memory.grow).
;;
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1):
;;   0..479       f64 S[0..59]:
;;                  [0..4]   targets (surfaceCrunch, airborneDust, solidConduct, alloyShimmer, masterGain)
;;                  [5]      smoothAlpha
;;                  [6..8]   crunch TPT SVF coeffs (a1Cr, a2Cr, a3Cr)
;;                  [9..11]  dust TPT SVF coeffs   (a1Du, a2Du, a3Du)
;;                  [12..13] stereo pan gains      (panL, panR)
;;                  [14..16] oscillator increments (solidInc, alloyInc1, alloyInc2)
;;                  [17..21] smoothed envelopes    (crEnv, duEnv, soEnv, alEnv, gEnv)
;;                  [22..25] crunch SVF state      (crL1, crL2, crR1, crR2)
;;                  [26..29] dust SVF state        (duL1, duL2, duR1, duR2)
;;                  [30..32] oscillator phases     (solidPhase, alPhase1, alPhase2)
;;                  [33]     peakAbs
;;                  [34..35] bed granular envelopes (gritL, gritR)
;;                  [36..39] voice attackEnv[0..3]
;;                  [40..43] voice attackAlpha[0..3]
;;                  [44..47] voice bodyEnv[0..3]
;;                  [48..51] voice bodyDecay[0..3]
;;                  [52..55] voice minInc[0..3]
;;                  [56..59] voice gritEnv[0..3]
;;   512..527     i32 I[0..3]:
;;                  [0] rngL (u32 xorshift32), [1] rngR (u32 xorshift32), [2] mono, [3] anyVoice
;;   544..575     i32 VI[0..7] (4 voices * 2 i32 = 8 B/voice):
;;                  [v*2+0] active, [v*2+1] isGlassPing
;;   576..1023    f64 VF[0..55] (4 voices * 14 f64 = 112 B/voice):
;;                  +0 env, +8 decayPerSample, +16 phase1, +24 phase2, +32 inc1, +40 inc2,
;;                  +48 toneMix, +56 panL, +64 panR, +72 ic1, +80 ic2, +88 a1, +96 a2, +104 a3
;;   1024..17407  f32 outL[0..4095]
;;   17408..33791 f32 outR[0..4095]

(module
  (memory (export "mem") 1 1)

  ;; C1 soft-clipper matching engine.ts `softClipSample` (knee=0.85, headroom=0.14) with NaN/Inf -> 0.
  (func $softClip (param $x f64) (result f64)
    (local $a f64)
    (local $ex f64)
    (local $lim f64)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $a (f64.abs (local.get $x)))
    (if (f64.le (local.get $a) (f64.const 0.85))
      (then (return (local.get $x)))
    )
    (local.set $ex (f64.sub (local.get $a) (f64.const 0.85)))
    (local.set $lim
      (f64.add
        (f64.const 0.85)
        (f64.div
          (f64.mul (f64.const 0.14) (local.get $ex))
          (f64.add (f64.const 0.14) (local.get $ex))
        )
      )
    )
    (if (result f64) (f64.lt (local.get $x) (f64.const 0.0))
      (then (f64.neg (local.get $lim)))
      (else (local.get $lim))
    )
  )

  ;; Flush denormal/subnormal magnitudes (<= 1e-20) and non-finite values to exact 0.0.
  (func $flushDenormal (param $x f64) (result f64)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (result f64) (f64.le (f64.abs (local.get $x)) (f64.const 1e-20))
      (then (f64.const 0.0))
      (else (local.get $x))
    )
  )

  ;; High-accuracy sin(rad) for rad in radians (|err| < 7e-10 vs IEEE Math.sin).
  (func $sinRad (param $rad f64) (result f64)
    (local $x f64)
    (local $z f64)
    (local.set $x (local.get $rad))
    ;; Fast path for phases already in [0, 2*pi); fallback modulo wrap if outside.
    (if
      (i32.or
        (f64.lt (local.get $x) (f64.const 0.0))
        (f64.ge (local.get $x) (f64.const 6.283185307179586))
      )
      (then
        (local.set $x
          (f64.sub
            (local.get $x)
            (f64.mul
              (f64.floor (f64.mul (local.get $x) (f64.const 0.15915494309189535)))
              (f64.const 6.283185307179586)
            )
          )
        )
      )
    )
    ;; Fold [0, 2*pi) into [-pi/2, pi/2].
    (if (f64.gt (local.get $x) (f64.const 4.71238898038469))
      (then (local.set $x (f64.sub (local.get $x) (f64.const 6.283185307179586))))
      (else
        (if (f64.gt (local.get $x) (f64.const 1.5707963267948966))
          (then (local.set $x (f64.sub (f64.const 3.141592653589793) (local.get $x))))
        )
      )
    )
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
    (local $outOff i32)
    (local $rngL i32)
    (local $rngR i32)
    (local $mono i32)
    (local $anyVoice i32)
    ;; Targets & block coefficients.
    (local $tCr f64)
    (local $tDu f64)
    (local $tSo f64)
    (local $tAl f64)
    (local $tGain f64)
    (local $alpha f64)
    (local $a1Cr f64)
    (local $a2Cr f64)
    (local $a3Cr f64)
    (local $a1Du f64)
    (local $a2Du f64)
    (local $a3Du f64)
    (local $panL f64)
    (local $panR f64)
    (local $solidInc f64)
    (local $alloyInc1 f64)
    (local $alloyInc2 f64)
    ;; Persistent envelopes, SVF states, phases, granular state, peak.
    (local $crEnv f64)
    (local $duEnv f64)
    (local $soEnv f64)
    (local $alEnv f64)
    (local $gEnv f64)
    (local $gritL f64)
    (local $gritR f64)
    (local $crL1 f64)
    (local $crL2 f64)
    (local $crR1 f64)
    (local $crR2 f64)
    (local $duL1 f64)
    (local $duL2 f64)
    (local $duR1 f64)
    (local $duR2 f64)
    (local $solidPhase f64)
    (local $alPhase1 f64)
    (local $alPhase2 f64)
    (local $peak f64)
    ;; Per-sample scratch locals.
    (local $nL f64)
    (local $nR f64)
    (local $sigL f64)
    (local $sigR f64)
    (local $v1 f64)
    (local $v2 f64)
    (local $v3 f64)
    (local $tmp f64)
    (local $oL f64)
    (local $oR f64)
    (local $vL v128)
    (local $vR v128)
    (local $vKnee v128)
    (local $vHead v128)
    (local $vSign v128)
    (local $vAbs v128)
    (local $vEx v128)
    (local $vPeak v128)
    (local $p f32)
    ;; Voice loop locals.
    (local $vIdx i32)
    (local $viOff i32)
    (local $vfOff i32)
    (local $vSOff i32)
    (local $vPhase1 f64)
    (local $vPhase2 f64)
    (local $vInc1 f64)
    (local $vMinInc f64)
    (local $vAttack f64)
    (local $vBodyEnv f64)
    (local $vGrit f64)
    (local $vThud f64)
    (local $vScrape f64)
    (local $vTone f64)
    (local $vToneMix f64)
    (local $vIc1 f64)
    (local $vIc2 f64)
    (local $vEnv f64)

    (if (i32.le_s (local.get $frames) (i32.const 0))
      (then (return))
    )
    (if (i32.gt_s (local.get $frames) (i32.const 4096))
      (then (local.set $frames (i32.const 4096)))
    )

    ;; Load control & PRNG integers.
    (local.set $rngL (i32.load (i32.const 512)))
    (local.set $rngR (i32.load (i32.const 516)))
    (local.set $mono (i32.load (i32.const 520)))
    (local.set $anyVoice (i32.load (i32.const 524)))

    ;; Load targets & per-block coefficients.
    (local.set $tCr (f64.load (i32.const 0)))
    (local.set $tDu (f64.load (i32.const 8)))
    (local.set $tSo (f64.load (i32.const 16)))
    (local.set $tAl (f64.load (i32.const 24)))
    (local.set $tGain (f64.load (i32.const 32)))
    (local.set $alpha (f64.load (i32.const 40)))
    (local.set $a1Cr (f64.load (i32.const 48)))
    (local.set $a2Cr (f64.load (i32.const 56)))
    (local.set $a3Cr (f64.load (i32.const 64)))
    (local.set $a1Du (f64.load (i32.const 72)))
    (local.set $a2Du (f64.load (i32.const 80)))
    (local.set $a3Du (f64.load (i32.const 88)))
    (local.set $panL (f64.load (i32.const 96)))
    (local.set $panR (f64.load (i32.const 104)))
    (local.set $solidInc (f64.load (i32.const 112)))
    (local.set $alloyInc1 (f64.load (i32.const 120)))
    (local.set $alloyInc2 (f64.load (i32.const 128)))

    ;; Load persistent state.
    (local.set $crEnv (f64.load (i32.const 136)))
    (local.set $duEnv (f64.load (i32.const 144)))
    (local.set $soEnv (f64.load (i32.const 152)))
    (local.set $alEnv (f64.load (i32.const 160)))
    (local.set $gEnv (f64.load (i32.const 168)))
    (local.set $crL1 (f64.load (i32.const 176)))
    (local.set $crL2 (f64.load (i32.const 184)))
    (local.set $crR1 (f64.load (i32.const 192)))
    (local.set $crR2 (f64.load (i32.const 200)))
    (local.set $duL1 (f64.load (i32.const 208)))
    (local.set $duL2 (f64.load (i32.const 216)))
    (local.set $duR1 (f64.load (i32.const 224)))
    (local.set $duR2 (f64.load (i32.const 232)))
    (local.set $solidPhase (f64.load (i32.const 240)))
    (local.set $alPhase1 (f64.load (i32.const 248)))
    (local.set $alPhase2 (f64.load (i32.const 256)))
    (local.set $peak (f64.load (i32.const 264)))
    (local.set $gritL (f64.load (i32.const 272)))
    (local.set $gritR (f64.load (i32.const 280)))

    (local.set $i (i32.const 0))
    (loop $sample_loop
      ;; Smooth envelopes.
      (local.set $crEnv (f64.add (local.get $crEnv) (f64.mul (f64.sub (local.get $tCr) (local.get $crEnv)) (local.get $alpha))))
      (local.set $duEnv (f64.add (local.get $duEnv) (f64.mul (f64.sub (local.get $tDu) (local.get $duEnv)) (local.get $alpha))))
      (local.set $soEnv (f64.add (local.get $soEnv) (f64.mul (f64.sub (local.get $tSo) (local.get $soEnv)) (local.get $alpha))))
      (local.set $alEnv (f64.add (local.get $alEnv) (f64.mul (f64.sub (local.get $tAl) (local.get $alEnv)) (local.get $alpha))))
      (local.set $gEnv (f64.add (local.get $gEnv) (f64.mul (f64.sub (local.get $tGain) (local.get $gEnv)) (local.get $alpha))))

      ;; Bit-exact xorshift32 noise L.
      (local.set $rngL (i32.xor (local.get $rngL) (i32.shl (local.get $rngL) (i32.const 13))))
      (local.set $rngL (i32.xor (local.get $rngL) (i32.shr_u (local.get $rngL) (i32.const 17))))
      (local.set $rngL (i32.xor (local.get $rngL) (i32.shl (local.get $rngL) (i32.const 5))))
      (if (i32.eqz (local.get $rngL)) (then (local.set $rngL (i32.const 1))))
      (local.set $nL
        (f64.sub
          (f64.mul
            (f64.mul (f64.convert_i32_u (local.get $rngL)) (f64.const 4.656612875245797e-10))
            (f64.const 2.0)
          )
          (f64.const 1.0)
        )
      )

      ;; Bit-exact xorshift32 noise R (skipped when mono != 0).
      (if (local.get $mono)
        (then (local.set $nR (local.get $nL)))
        (else
          (local.set $rngR (i32.xor (local.get $rngR) (i32.shl (local.get $rngR) (i32.const 13))))
          (local.set $rngR (i32.xor (local.get $rngR) (i32.shr_u (local.get $rngR) (i32.const 17))))
          (local.set $rngR (i32.xor (local.get $rngR) (i32.shl (local.get $rngR) (i32.const 5))))
          (if (i32.eqz (local.get $rngR)) (then (local.set $rngR (i32.const 3))))
          (local.set $nR
            (f64.sub
              (f64.mul
                (f64.mul (f64.convert_i32_u (local.get $rngR)) (f64.const 4.656612875245797e-10))
                (f64.const 2.0)
              )
              (f64.const 1.0)
            )
          )
        )
      )

      ;; Granular soil/gravel micro-texture envelope.
      (local.set $gritL
        (f64.add
          (local.get $gritL)
          (f64.mul (f64.sub (f64.mul (local.get $nL) (local.get $nL)) (local.get $gritL)) (f64.const 0.006))
        )
      )
      (if (local.get $mono)
        (then (local.set $gritR (local.get $gritL)))
        (else
          (local.set $gritR
            (f64.add
              (local.get $gritR)
              (f64.mul (f64.sub (f64.mul (local.get $nR) (local.get $nR)) (local.get $gritR)) (f64.const 0.006))
            )
          )
        )
      )

      (local.set $sigL (f64.const 0.0))
      (local.set $sigR (f64.const 0.0))

      ;; 1. Warm damped granular soil/rock surface crunch.
      (if (f64.gt (local.get $crEnv) (f64.const 1e-5))
        (then
          (local.set $v3 (f64.sub (local.get $nL) (local.get $crL2)))
          (local.set $v1 (f64.add (f64.mul (local.get $a1Cr) (local.get $crL1)) (f64.mul (local.get $a2Cr) (local.get $v3))))
          (local.set $v2 (f64.add (f64.add (local.get $crL2) (f64.mul (local.get $a2Cr) (local.get $crL1))) (f64.mul (local.get $a3Cr) (local.get $v3))))
          (local.set $crL1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $crL1)))
          (local.set $crL2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $crL2)))
          (local.set $tmp
            (f64.mul
              (f64.add (f64.mul (local.get $v1) (f64.const 0.55)) (f64.mul (local.get $v2) (f64.const 0.45)))
              (f64.add (f64.const 0.45) (f64.mul (f64.const 1.35) (local.get $gritL)))
            )
          )
          (local.set $sigL (f64.add (local.get $sigL) (f64.mul (f64.mul (f64.mul (local.get $tmp) (local.get $crEnv)) (local.get $panL)) (f64.const 0.17))))

          (local.set $v3 (f64.sub (local.get $nR) (local.get $crR2)))
          (local.set $v1 (f64.add (f64.mul (local.get $a1Cr) (local.get $crR1)) (f64.mul (local.get $a2Cr) (local.get $v3))))
          (local.set $v2 (f64.add (f64.add (local.get $crR2) (f64.mul (local.get $a2Cr) (local.get $crR1))) (f64.mul (local.get $a3Cr) (local.get $v3))))
          (local.set $crR1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $crR1)))
          (local.set $crR2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $crR2)))
          (local.set $tmp
            (f64.mul
              (f64.add (f64.mul (local.get $v1) (f64.const 0.55)) (f64.mul (local.get $v2) (f64.const 0.45)))
              (f64.add (f64.const 0.45) (f64.mul (f64.const 1.35) (local.get $gritR)))
            )
          )
          (local.set $sigR (f64.add (local.get $sigR) (f64.mul (f64.mul (f64.mul (local.get $tmp) (local.get $crEnv)) (local.get $panR)) (f64.const 0.17))))
        )
      )

      ;; 2. Subtle settling grit / airborne dust scatter (strictly 0 in vacuum).
      (if (f64.gt (local.get $duEnv) (f64.const 1e-5))
        (then
          (local.set $v3 (f64.sub (local.get $nL) (local.get $duL2)))
          (local.set $v1 (f64.add (f64.mul (local.get $a1Du) (local.get $duL1)) (f64.mul (local.get $a2Du) (local.get $v3))))
          (local.set $v2 (f64.add (f64.add (local.get $duL2) (f64.mul (local.get $a2Du) (local.get $duL1))) (f64.mul (local.get $a3Du) (local.get $v3))))
          (local.set $duL1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $duL1)))
          (local.set $duL2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $duL2)))
          (local.set $sigL
            (f64.add
              (local.get $sigL)
              (f64.mul
                (f64.mul
                  (f64.mul (local.get $v1) (f64.add (f64.const 0.35) (f64.mul (f64.const 1.65) (local.get $gritL))))
                  (local.get $duEnv)
                )
                (f64.const 0.09)
              )
            )
          )

          (local.set $v3 (f64.sub (local.get $nR) (local.get $duR2)))
          (local.set $v1 (f64.add (f64.mul (local.get $a1Du) (local.get $duR1)) (f64.mul (local.get $a2Du) (local.get $v3))))
          (local.set $v2 (f64.add (f64.add (local.get $duR2) (f64.mul (local.get $a2Du) (local.get $duR1))) (f64.mul (local.get $a3Du) (local.get $v3))))
          (local.set $duR1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $duR1)))
          (local.set $duR2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $duR2)))
          (local.set $sigR
            (f64.add
              (local.get $sigR)
              (f64.mul
                (f64.mul
                  (f64.mul (local.get $v1) (f64.add (f64.const 0.35) (f64.mul (f64.const 1.65) (local.get $gritR))))
                  (local.get $duEnv)
                )
                (f64.const 0.09)
              )
            )
          )
        )
      )

      ;; 3. Subtle solid-conducted low tool body.
      (if (f64.gt (local.get $soEnv) (f64.const 1e-5))
        (then
          (local.set $solidPhase (f64.add (local.get $solidPhase) (local.get $solidInc)))
          (if (f64.ge (local.get $solidPhase) (f64.const 6.283185307179586))
            (then (local.set $solidPhase (f64.sub (local.get $solidPhase) (f64.const 6.283185307179586))))
          )
          (local.set $tmp (f64.mul (f64.mul (call $sinRad (local.get $solidPhase)) (local.get $soEnv)) (f64.const 0.06)))
          (local.set $sigL (f64.add (local.get $sigL) (f64.mul (local.get $tmp) (local.get $panL))))
          (local.set $sigR (f64.add (local.get $sigR) (f64.mul (local.get $tmp) (local.get $panR))))
        )
      )

      ;; 4. Delicate builder-alloy harmonic shimmer (perfect fifth overtone).
      (if (f64.gt (local.get $alEnv) (f64.const 1e-5))
        (then
          (local.set $alPhase1 (f64.add (local.get $alPhase1) (local.get $alloyInc1)))
          (if (f64.ge (local.get $alPhase1) (f64.const 6.283185307179586))
            (then (local.set $alPhase1 (f64.sub (local.get $alPhase1) (f64.const 6.283185307179586))))
          )
          (local.set $alPhase2 (f64.add (local.get $alPhase2) (local.get $alloyInc2)))
          (if (f64.ge (local.get $alPhase2) (f64.const 6.283185307179586))
            (then (local.set $alPhase2 (f64.sub (local.get $alPhase2) (f64.const 6.283185307179586))))
          )
          (local.set $tmp
            (f64.mul
              (f64.mul
                (f64.add
                  (f64.mul (f64.const 0.68) (call $sinRad (local.get $alPhase1)))
                  (f64.mul (f64.const 0.32) (call $sinRad (local.get $alPhase2)))
                )
                (local.get $alEnv)
              )
              (f64.const 0.085)
            )
          )
          (local.set $sigL (f64.add (local.get $sigL) (f64.mul (local.get $tmp) (local.get $panL))))
          (local.set $sigR (f64.add (local.get $sigR) (f64.mul (local.get $tmp) (local.get $panR))))
        )
      )

      ;; 5. Fixed 4-voice organic dig burst & Option B glass-bay guard ping pool.
      (if (local.get $anyVoice)
        (then
          (local.set $vIdx (i32.const 0))
          (local.set $viOff (i32.const 544))
          (local.set $vfOff (i32.const 576))
          (local.set $vSOff (i32.const 0))
          (loop $voice_loop
            (if (i32.load (local.get $viOff))
              (then
                ;; Smooth click-free attack ramp: S[36+v] += (1 - S[36+v]) * S[40+v].
                (local.set $vAttack (f64.load offset=288 (local.get $vSOff)))
                (local.set $vAttack
                  (f64.add
                    (local.get $vAttack)
                    (f64.mul (f64.sub (f64.const 1.0) (local.get $vAttack)) (f64.load offset=320 (local.get $vSOff)))
                  )
                )
                (f64.store offset=288 (local.get $vSOff) (local.get $vAttack))

                (if (i32.load offset=4 (local.get $viOff))
                  (then
                    ;; Option B glass-bay guard crystalline ping.
                    (local.set $vPhase1 (f64.add (f64.load offset=16 (local.get $vfOff)) (f64.load offset=32 (local.get $vfOff))))
                    (if (f64.ge (local.get $vPhase1) (f64.const 6.283185307179586))
                      (then (local.set $vPhase1 (f64.sub (local.get $vPhase1) (f64.const 6.283185307179586))))
                    )
                    (f64.store offset=16 (local.get $vfOff) (local.get $vPhase1))

                    (local.set $vPhase2 (f64.add (f64.load offset=24 (local.get $vfOff)) (f64.load offset=40 (local.get $vfOff))))
                    (if (f64.ge (local.get $vPhase2) (f64.const 6.283185307179586))
                      (then (local.set $vPhase2 (f64.sub (local.get $vPhase2) (f64.const 6.283185307179586))))
                    )
                    (f64.store offset=24 (local.get $vfOff) (local.get $vPhase2))

                    (local.set $vEnv (f64.load (local.get $vfOff)))
                    (local.set $tmp
                      (f64.mul
                        (f64.mul
                          (f64.add
                            (f64.mul (f64.const 0.68) (call $sinRad (local.get $vPhase1)))
                            (f64.mul (f64.const 0.32) (call $sinRad (local.get $vPhase2)))
                          )
                          (local.get $vEnv)
                        )
                        (local.get $vAttack)
                      )
                    )

                    (local.set $vEnv (f64.mul (local.get $vEnv) (f64.load offset=8 (local.get $vfOff))))
                    (if (f64.lt (local.get $vEnv) (f64.const 1e-5))
                      (then
                        (i32.store (local.get $viOff) (i32.const 0))
                        (f64.store (local.get $vfOff) (f64.const 0.0))
                        (f64.store offset=288 (local.get $vSOff) (f64.const 0.0))
                        (f64.store offset=72 (local.get $vfOff) (f64.const 0.0))
                        (f64.store offset=80 (local.get $vfOff) (f64.const 0.0))
                      )
                      (else
                        (f64.store (local.get $vfOff) (local.get $vEnv))
                      )
                    )
                  )
                  (else
                    ;; Soft damped pitch-dropping earth thud.
                    (local.set $vInc1 (f64.load offset=32 (local.get $vfOff)))
                    (local.set $vPhase1 (f64.add (f64.load offset=16 (local.get $vfOff)) (local.get $vInc1)))
                    (if (f64.ge (local.get $vPhase1) (f64.const 6.283185307179586))
                      (then (local.set $vPhase1 (f64.sub (local.get $vPhase1) (f64.const 6.283185307179586))))
                    )
                    (f64.store offset=16 (local.get $vfOff) (local.get $vPhase1))
                    (local.set $vMinInc (f64.load offset=416 (local.get $vSOff)))
                    (local.set $vInc1 (f64.mul (local.get $vInc1) (f64.const 0.99925)))
                    (if (f64.lt (local.get $vInc1) (local.get $vMinInc))
                      (then (local.set $vInc1 (local.get $vMinInc)))
                    )
                    (f64.store offset=32 (local.get $vfOff) (local.get $vInc1))

                    (local.set $vBodyEnv (f64.load offset=352 (local.get $vSOff)))
                    (local.set $vThud (f64.mul (f64.mul (call $sinRad (local.get $vPhase1)) (local.get $vBodyEnv)) (f64.const 0.48)))
                    (local.set $vBodyEnv (f64.mul (local.get $vBodyEnv) (f64.load offset=384 (local.get $vSOff))))

                    ;; Band-limited granular soil/gravel/rock scrape + settling grit tail.
                    (local.set $vIc1 (f64.load offset=72 (local.get $vfOff)))
                    (local.set $vIc2 (f64.load offset=80 (local.get $vfOff)))
                    (local.set $v3 (f64.sub (local.get $nL) (local.get $vIc2)))
                    (local.set $v1
                      (f64.add
                        (f64.mul (f64.load offset=88 (local.get $vfOff)) (local.get $vIc1))
                        (f64.mul (f64.load offset=96 (local.get $vfOff)) (local.get $v3))
                      )
                    )
                    (local.set $v2
                      (f64.add
                        (f64.add
                          (local.get $vIc2)
                          (f64.mul (f64.load offset=96 (local.get $vfOff)) (local.get $vIc1))
                        )
                        (f64.mul (f64.load offset=104 (local.get $vfOff)) (local.get $v3))
                      )
                    )
                    (f64.store offset=72 (local.get $vfOff) (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $vIc1)))
                    (f64.store offset=80 (local.get $vfOff) (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $vIc2)))

                    (local.set $vGrit (f64.load offset=448 (local.get $vSOff)))
                    (local.set $vGrit
                      (f64.add
                        (local.get $vGrit)
                        (f64.mul (f64.sub (f64.mul (local.get $nR) (local.get $nR)) (local.get $vGrit)) (f64.const 0.008))
                      )
                    )
                    (f64.store offset=448 (local.get $vSOff) (local.get $vGrit))
                    (local.set $vScrape
                      (f64.mul
                        (f64.add (f64.mul (local.get $v1) (f64.const 0.56)) (f64.mul (local.get $v2) (f64.const 0.44)))
                        (f64.add (f64.const 0.5) (f64.mul (f64.const 1.35) (local.get $vGrit)))
                      )
                    )

                    (local.set $vTone (f64.const 0.0))
                    (local.set $vToneMix (f64.load offset=48 (local.get $vfOff)))
                    (if (f64.gt (local.get $vToneMix) (f64.const 0.001))
                      (then
                        (local.set $vPhase2 (f64.add (f64.load offset=24 (local.get $vfOff)) (f64.load offset=40 (local.get $vfOff))))
                        (if (f64.ge (local.get $vPhase2) (f64.const 6.283185307179586))
                          (then (local.set $vPhase2 (f64.sub (local.get $vPhase2) (f64.const 6.283185307179586))))
                        )
                        (f64.store offset=24 (local.get $vfOff) (local.get $vPhase2))
                        (local.set $vTone (f64.mul (f64.mul (call $sinRad (local.get $vPhase2)) (local.get $vToneMix)) (f64.const 0.3)))
                      )
                    )

                    (local.set $vEnv (f64.load (local.get $vfOff)))
                    (local.set $tmp
                      (f64.mul
                        (f64.add
                          (local.get $vThud)
                          (f64.mul
                            (f64.add (f64.mul (local.get $vScrape) (f64.const 0.85)) (local.get $vTone))
                            (local.get $vEnv)
                          )
                        )
                        (local.get $vAttack)
                      )
                    )

                    (local.set $vEnv (f64.mul (local.get $vEnv) (f64.load offset=8 (local.get $vfOff))))
                    (if
                      (i32.and
                        (f64.lt (local.get $vEnv) (f64.const 1e-5))
                        (f64.lt (local.get $vBodyEnv) (f64.const 1e-5))
                      )
                      (then
                        (i32.store (local.get $viOff) (i32.const 0))
                        (f64.store (local.get $vfOff) (f64.const 0.0))
                        (f64.store offset=352 (local.get $vSOff) (f64.const 0.0))
                        (f64.store offset=288 (local.get $vSOff) (f64.const 0.0))
                        (f64.store offset=448 (local.get $vSOff) (f64.const 0.0))
                        (f64.store offset=72 (local.get $vfOff) (f64.const 0.0))
                        (f64.store offset=80 (local.get $vfOff) (f64.const 0.0))
                      )
                      (else
                        (f64.store (local.get $vfOff) (local.get $vEnv))
                        (f64.store offset=352 (local.get $vSOff) (local.get $vBodyEnv))
                      )
                    )
                  )
                )

                (local.set $sigL (f64.add (local.get $sigL) (f64.mul (local.get $tmp) (f64.load offset=56 (local.get $vfOff)))))
                (local.set $sigR (f64.add (local.get $sigR) (f64.mul (local.get $tmp) (f64.load offset=64 (local.get $vfOff)))))
              )
            )
            (local.set $vIdx (i32.add (local.get $vIdx) (i32.const 1)))
            (local.set $viOff (i32.add (local.get $viOff) (i32.const 8)))
            (local.set $vfOff (i32.add (local.get $vfOff) (i32.const 112)))
            (local.set $vSOff (i32.add (local.get $vSOff) (i32.const 8)))
            (br_if $voice_loop (i32.lt_s (local.get $vIdx) (i32.const 4)))
          )
        )
      )

      ;; Store gain-scaled stereo mix for vectorized v128 soft-clip + mono + peak reduction.
      (local.set $outOff (i32.shl (local.get $i) (i32.const 2)))
      (f32.store offset=1024 (local.get $outOff) (f32.demote_f64 (f64.mul (local.get $sigL) (local.get $gEnv))))
      (f32.store offset=17408 (local.get $outOff) (f32.demote_f64 (f64.mul (local.get $sigR) (local.get $gEnv))))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $sample_loop (i32.lt_s (local.get $i) (local.get $frames)))
    )

    ;; Vectorized v128 f32x4 C1 soft-clipper (knee=0.85, headroom=0.14), mono fold, and peak reduction.
    (local.set $vKnee (f32x4.splat (f32.const 0.85)))
    (local.set $vHead (f32x4.splat (f32.const 0.14)))
    (local.set $vSign (i32x4.splat (i32.const -2147483648)))
    (local.set $vPeak (f32x4.splat (f32.demote_f64 (local.get $peak))))
    (local.set $i (i32.const 0))
    (block $simd_done
      (loop $simd_loop
        (br_if $simd_done (i32.gt_s (i32.add (local.get $i) (i32.const 4)) (local.get $frames)))
        (local.set $outOff (i32.shl (local.get $i) (i32.const 2)))

        (local.set $vL (v128.load offset=1024 (local.get $outOff)))
        (local.set $vAbs (f32x4.abs (local.get $vL)))
        (local.set $vEx (f32x4.sub (local.get $vAbs) (local.get $vKnee)))
        (local.set $vEx
          (f32x4.add
            (local.get $vKnee)
            (f32x4.div (f32x4.mul (local.get $vHead) (local.get $vEx)) (f32x4.add (local.get $vHead) (local.get $vEx)))
          )
        )
        (local.set $vL
          (v128.and
            (v128.or
              (v128.and (local.get $vL) (local.get $vSign))
              (v128.bitselect (local.get $vAbs) (local.get $vEx) (f32x4.le (local.get $vAbs) (local.get $vKnee)))
            )
            (f32x4.eq (f32x4.sub (local.get $vL) (local.get $vL)) (f32x4.splat (f32.const 0.0)))
          )
        )

        (local.set $vR (v128.load offset=17408 (local.get $outOff)))
        (local.set $vAbs (f32x4.abs (local.get $vR)))
        (local.set $vEx (f32x4.sub (local.get $vAbs) (local.get $vKnee)))
        (local.set $vEx
          (f32x4.add
            (local.get $vKnee)
            (f32x4.div (f32x4.mul (local.get $vHead) (local.get $vEx)) (f32x4.add (local.get $vHead) (local.get $vEx)))
          )
        )
        (local.set $vR
          (v128.and
            (v128.or
              (v128.and (local.get $vR) (local.get $vSign))
              (v128.bitselect (local.get $vAbs) (local.get $vEx) (f32x4.le (local.get $vAbs) (local.get $vKnee)))
            )
            (f32x4.eq (f32x4.sub (local.get $vR) (local.get $vR)) (f32x4.splat (f32.const 0.0)))
          )
        )

        (if (local.get $mono)
          (then
            (local.set $vL (f32x4.mul (f32x4.add (local.get $vL) (local.get $vR)) (f32x4.splat (f32.const 0.5))))
            (local.set $vR (local.get $vL))
          )
        )

        (v128.store offset=1024 (local.get $outOff) (local.get $vL))
        (v128.store offset=17408 (local.get $outOff) (local.get $vR))
        (local.set $vPeak (f32x4.max (local.get $vPeak) (f32x4.max (f32x4.abs (local.get $vL)) (f32x4.abs (local.get $vR)))))

        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $simd_loop)
      )
    )
    (local.set $p (f32x4.extract_lane 0 (local.get $vPeak)))
    (local.set $p (f32.max (local.get $p) (f32x4.extract_lane 1 (local.get $vPeak))))
    (local.set $p (f32.max (local.get $p) (f32x4.extract_lane 2 (local.get $vPeak))))
    (local.set $p (f32.max (local.get $p) (f32x4.extract_lane 3 (local.get $vPeak))))
    (local.set $peak (f64.max (local.get $peak) (f64.promote_f32 (local.get $p))))
    (block $tail_done
      (loop $tail_loop
        (br_if $tail_done (i32.ge_s (local.get $i) (local.get $frames)))
        (local.set $outOff (i32.shl (local.get $i) (i32.const 2)))
        (local.set $oL (call $softClip (f64.promote_f32 (f32.load offset=1024 (local.get $outOff)))))
        (local.set $oR (call $softClip (f64.promote_f32 (f32.load offset=17408 (local.get $outOff)))))
        (if (local.get $mono)
          (then
            (local.set $tmp (f64.mul (f64.const 0.5) (f64.add (local.get $oL) (local.get $oR))))
            (local.set $oL (local.get $tmp))
            (local.set $oR (local.get $tmp))
          )
        )
        (f32.store offset=1024 (local.get $outOff) (f32.demote_f64 (local.get $oL)))
        (f32.store offset=17408 (local.get $outOff) (f32.demote_f64 (local.get $oR)))
        (local.set $tmp (f64.abs (local.get $oL)))
        (if (f64.gt (local.get $tmp) (local.get $peak)) (then (local.set $peak (local.get $tmp))))
        (local.set $tmp (f64.abs (local.get $oR)))
        (if (f64.gt (local.get $tmp) (local.get $peak)) (then (local.set $peak (local.get $tmp))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tail_loop)
      )
    )

    ;; Flush denormals on final chunk (exact parity with engine.ts end-of-block flush).
    (if (local.get $flushEnd)
      (then
        (local.set $crEnv (call $flushDenormal (local.get $crEnv)))
        (local.set $duEnv (call $flushDenormal (local.get $duEnv)))
        (local.set $soEnv (call $flushDenormal (local.get $soEnv)))
        (local.set $alEnv (call $flushDenormal (local.get $alEnv)))
        (local.set $gEnv (call $flushDenormal (local.get $gEnv)))
        (local.set $gritL (call $flushDenormal (local.get $gritL)))
        (local.set $gritR (call $flushDenormal (local.get $gritR)))
        (local.set $crL1 (call $flushDenormal (local.get $crL1)))
        (local.set $crL2 (call $flushDenormal (local.get $crL2)))
        (local.set $crR1 (call $flushDenormal (local.get $crR1)))
        (local.set $crR2 (call $flushDenormal (local.get $crR2)))
        (local.set $duL1 (call $flushDenormal (local.get $duL1)))
        (local.set $duL2 (call $flushDenormal (local.get $duL2)))
        (local.set $duR1 (call $flushDenormal (local.get $duR1)))
        (local.set $duR2 (call $flushDenormal (local.get $duR2)))
      )
    )

    ;; Store updated persistent state & PRNG back to linear memory.
    (f64.store (i32.const 136) (local.get $crEnv))
    (f64.store (i32.const 144) (local.get $duEnv))
    (f64.store (i32.const 152) (local.get $soEnv))
    (f64.store (i32.const 160) (local.get $alEnv))
    (f64.store (i32.const 168) (local.get $gEnv))
    (f64.store (i32.const 176) (local.get $crL1))
    (f64.store (i32.const 184) (local.get $crL2))
    (f64.store (i32.const 192) (local.get $crR1))
    (f64.store (i32.const 200) (local.get $crR2))
    (f64.store (i32.const 208) (local.get $duL1))
    (f64.store (i32.const 216) (local.get $duL2))
    (f64.store (i32.const 224) (local.get $duR1))
    (f64.store (i32.const 232) (local.get $duR2))
    (f64.store (i32.const 240) (local.get $solidPhase))
    (f64.store (i32.const 248) (local.get $alPhase1))
    (f64.store (i32.const 256) (local.get $alPhase2))
    (f64.store (i32.const 264) (local.get $peak))
    (f64.store (i32.const 272) (local.get $gritL))
    (f64.store (i32.const 280) (local.get $gritR))
    (i32.store (i32.const 512) (local.get $rngL))
    (i32.store (i32.const 516) (local.get $rngR))
  )
)

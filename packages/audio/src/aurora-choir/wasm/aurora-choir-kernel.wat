;; Zero-import 48 kHz AudioWorklet DSP kernel for `AuroraChoirEngine`
;; (`packages/audio/src/aurora-choir/engine.ts`).
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously across
;; AudioWorkletGlobalScope, browsers, Web Workers, and Node with static 1-page memory (0 memory.grow).
;;
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1):
;;   0..271       f64 S[0..33]:
;;                  [0..9]   targets/coeffs (tChoirLevel, tWhisperLevel, tMasterGain,
;;                                           tRootHz, tSecondHz, tThirdHz,
;;                                           alpha, invSr, lfoInc, shimmerDepth)
;;                  [10..15] SVF coeffs     (svfL_a1, svfL_a2, svfL_a3,
;;                                           svfR_a1, svfR_a2, svfR_a3)
;;                  [16..21] smoothed       (smoothChoir, smoothWhisper, smoothMaster,
;;                                           smoothRootHz, smoothSecondHz, smoothThirdHz)
;;                  [22..26] osc phases     (phaseRoot, phaseSecond, phaseThird,
;;                                           phaseDetune, phaseLfo)
;;                  [27..30] SVF state      (svfL_ic1, svfL_ic2, svfR_ic1, svfR_ic2)
;;                  [31..33] block outputs  (blockChoirAccOut, blockWhisperAccOut, blockPeakOut)
;;   320..367     f64 vPhase[0..5]
;;   368..415     f64 vPhase2[0..5]
;;   416..439     f32 vFreq[0..5]
;;   440..463     f32 vEnv[0..5]
;;   464..487     f32 vDecay[0..5]
;;   488..511     f32 vGainL[0..5]
;;   512..535     f32 vGainR[0..5]
;;   544..607     i32 I[0..15]:
;;                  [0] rngL (u32 xorshift32), [1] rngR (u32 xorshift32),
;;                  [2] mono (0|1), [3] hasVoices (0|1),
;;                  [4..9] vActive[0..5] (0|1), [10..15] vKind[0..5] (0|1)
;;   1024..17407  f32 outL[0..4095]
;;   17408..33791 f32 outR[0..4095]

(module
  (memory (export "mem") 1 1)

  ;; Flush denormal/subnormal magnitudes (<= 1e-20) and non-finite values to exact 0.0.
  ;; Matches `flushDenormal` in `packages/audio/src/soundscape/dsp.ts`.
  (func $flushDenormal (param $x f64) (result f64)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (result f64) (f64.gt (f64.abs (local.get $x)) (f64.const 1e-20))
      (then (local.get $x))
      (else (f64.const 0.0))
    )
  )

  ;; C1 soft-knee limiter (knee = 0.72, headroom = 0.26) with NaN/Inf -> 0 guard.
  ;; Matches `softClip` in `packages/audio/src/aurora-choir/engine.ts`.
  (func $softClip (param $x f64) (result f64)
    (local $ax f64)
    (local $excess f64)
    (local $shaped f64)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.le (local.get $ax) (f64.const 0.72))
      (then (return (local.get $x)))
    )
    (local.set $excess (f64.sub (local.get $ax) (f64.const 0.72)))
    (local.set $shaped
      (f64.add
        (f64.const 0.72)
        (f64.div
          (f64.mul (f64.const 0.26) (local.get $excess))
          (f64.add (f64.const 0.26) (local.get $excess))
        )
      )
    )
    (if (result f64) (f64.lt (local.get $x) (f64.const 0.0))
      (then (f64.neg (local.get $shaped)))
      (else (local.get $shaped))
    )
  )

  ;; Deterministic xorshift32 PRNG in [-1, 1) advancing u32 state at `addr`.
  ;; Matches `XorShift32.next()` in `packages/audio/src/soundscape/dsp.ts`.
  (func $nextRng (param $addr i32) (result f64)
    (local $x i32)
    (local.set $x (i32.load (local.get $addr)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (i32.store (local.get $addr) (local.get $x))
    (f64.sub (f64.mul (f64.convert_i32_u (local.get $x)) (f64.const 0x1p-31)) (f64.const 1.0))
  )

  ;; High-accuracy sin(rad) via quarter-wave fold + degree-13 odd Horner polynomial
  ;; (|err| < 7e-10 vs IEEE Math.sin across [0, 2*pi)).
  (func $sinRad (param $rad f64) (result f64)
    (local $u f64)
    (local $f f64)
    (local $t f64)
    (local $x f64)
    (local $z f64)
    (if (f64.ne (f64.sub (local.get $rad) (local.get $rad)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $u (f64.mul (local.get $rad) (f64.const 0.15915494309189535)))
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
    (local $v i32)
    (local $v4 i32)
    (local $v8 i32)
    (local $off i32)
    (local $mono i32)
    (local $hasVoices i32)
    ;; Targets & block coeffs.
    (local $tChoir f64)
    (local $tWhisper f64)
    (local $tMaster f64)
    (local $tRootHz f64)
    (local $tSecondHz f64)
    (local $tThirdHz f64)
    (local $alpha f64)
    (local $invSr f64)
    (local $lfoInc f64)
    (local $shimmerDepth f64)
    (local $a1L f64)
    (local $a2L f64)
    (local $a3L f64)
    (local $a1R f64)
    (local $a2R f64)
    (local $a3R f64)
    ;; Persistent scalar DSP state.
    (local $smoothChoir f64)
    (local $smoothWhisper f64)
    (local $smoothMaster f64)
    (local $smoothRootHz f64)
    (local $smoothSecondHz f64)
    (local $smoothThirdHz f64)
    (local $phaseRoot f64)
    (local $phaseSecond f64)
    (local $phaseThird f64)
    (local $phaseDetune f64)
    (local $phaseLfo f64)
    (local $ic1L f64)
    (local $ic2L f64)
    (local $ic1R f64)
    (local $ic2R f64)
    ;; Per-block accumulators.
    (local $choirAcc f64)
    (local $whisperAcc f64)
    (local $blockPeak f64)
    ;; Per-sample scratch locals.
    (local $lfoMod f64)
    (local $scale f64)
    (local $sRoot f64)
    (local $sSec f64)
    (local $sThd f64)
    (local $sDet f64)
    (local $choirL f64)
    (local $choirR f64)
    (local $whispL f64)
    (local $whispR f64)
    (local $v3 f64)
    (local $v1 f64)
    (local $v2 f64)
    (local $voiceL f64)
    (local $voiceR f64)
    (local $env f64)
    (local $freq f64)
    (local $ph f64)
    (local $ph2 f64)
    (local $sig f64)
    (local $vout f64)
    (local $l f64)
    (local $r f64)
    (local $m f64)
    (local $absVal f64)

    ;; Guard out-of-range frame counts cleanly.
    (if (i32.le_s (local.get $frames) (i32.const 0))
      (then
        (f64.store (i32.const 248) (f64.const 0.0))
        (f64.store (i32.const 256) (f64.const 0.0))
        (f64.store (i32.const 264) (f64.const 0.0))
        (return)
      )
    )
    (if (i32.gt_s (local.get $frames) (i32.const 4096))
      (then (local.set $frames (i32.const 4096)))
    )

    ;; Guard non-zero RNG states.
    (if (i32.eqz (i32.load (i32.const 544)))
      (then (i32.store (i32.const 544) (i32.const 1)))
    )
    (if (i32.eqz (i32.load (i32.const 548)))
      (then (i32.store (i32.const 548) (i32.const 1)))
    )
    (local.set $mono (i32.load (i32.const 552)))
    (local.set $hasVoices (i32.load (i32.const 556)))

    ;; Load targets & block coefficients.
    (local.set $tChoir (f64.load (i32.const 0)))
    (local.set $tWhisper (f64.load (i32.const 8)))
    (local.set $tMaster (f64.load (i32.const 16)))
    (local.set $tRootHz (f64.load (i32.const 24)))
    (local.set $tSecondHz (f64.load (i32.const 32)))
    (local.set $tThirdHz (f64.load (i32.const 40)))
    (local.set $alpha (f64.load (i32.const 48)))
    (local.set $invSr (f64.load (i32.const 56)))
    (local.set $lfoInc (f64.load (i32.const 64)))
    (local.set $shimmerDepth (f64.load (i32.const 72)))
    (local.set $a1L (f64.load (i32.const 80)))
    (local.set $a2L (f64.load (i32.const 88)))
    (local.set $a3L (f64.load (i32.const 96)))
    (local.set $a1R (f64.load (i32.const 104)))
    (local.set $a2R (f64.load (i32.const 112)))
    (local.set $a3R (f64.load (i32.const 120)))

    ;; Load persistent scalar DSP state.
    (local.set $smoothChoir (f64.load (i32.const 128)))
    (local.set $smoothWhisper (f64.load (i32.const 136)))
    (local.set $smoothMaster (f64.load (i32.const 144)))
    (local.set $smoothRootHz (f64.load (i32.const 152)))
    (local.set $smoothSecondHz (f64.load (i32.const 160)))
    (local.set $smoothThirdHz (f64.load (i32.const 168)))
    (local.set $phaseRoot (f64.load (i32.const 176)))
    (local.set $phaseSecond (f64.load (i32.const 184)))
    (local.set $phaseThird (f64.load (i32.const 192)))
    (local.set $phaseDetune (f64.load (i32.const 200)))
    (local.set $phaseLfo (f64.load (i32.const 208)))
    (local.set $ic1L (f64.load (i32.const 216)))
    (local.set $ic2L (f64.load (i32.const 224)))
    (local.set $ic1R (f64.load (i32.const 232)))
    (local.set $ic2R (f64.load (i32.const 240)))

    (local.set $choirAcc (f64.const 0.0))
    (local.set $whisperAcc (f64.const 0.0))
    (local.set $blockPeak (f64.const 0.0))
    (local.set $i (i32.const 0))

    (block $done
      (loop $sampleLoop
        (br_if $done (i32.ge_s (local.get $i) (local.get $frames)))

        ;; 45 ms per-sample exponential parameter smoothing.
        (local.set $smoothChoir
          (f64.add (local.get $smoothChoir) (f64.mul (f64.sub (local.get $tChoir) (local.get $smoothChoir)) (local.get $alpha)))
        )
        (local.set $smoothWhisper
          (f64.add (local.get $smoothWhisper) (f64.mul (f64.sub (local.get $tWhisper) (local.get $smoothWhisper)) (local.get $alpha)))
        )
        (local.set $smoothMaster
          (f64.add (local.get $smoothMaster) (f64.mul (f64.sub (local.get $tMaster) (local.get $smoothMaster)) (local.get $alpha)))
        )
        (local.set $smoothRootHz
          (f64.add (local.get $smoothRootHz) (f64.mul (f64.sub (local.get $tRootHz) (local.get $smoothRootHz)) (local.get $alpha)))
        )
        (local.set $smoothSecondHz
          (f64.add (local.get $smoothSecondHz) (f64.mul (f64.sub (local.get $tSecondHz) (local.get $smoothSecondHz)) (local.get $alpha)))
        )
        (local.set $smoothThirdHz
          (f64.add (local.get $smoothThirdHz) (f64.mul (f64.sub (local.get $tThirdHz) (local.get $smoothThirdHz)) (local.get $alpha)))
        )

        ;; 1. Harmonic Glass-Ribbon Choir (3 consonant partials + subtle stereo detune).
        (local.set $choirL (f64.const 0.0))
        (local.set $choirR (f64.const 0.0))
        (if (f64.gt (local.get $smoothChoir) (f64.const 1e-6))
          (then
            (if (f64.gt (local.get $shimmerDepth) (f64.const 0.0))
              (then
                (local.set $lfoMod
                  (f64.add (f64.const 1.0) (f64.mul (local.get $shimmerDepth) (call $sinRad (local.get $phaseLfo))))
                )
              )
              (else (local.set $lfoMod (f64.const 1.0)))
            )
            (local.set $phaseLfo (f64.add (local.get $phaseLfo) (local.get $lfoInc)))
            (if (f64.ge (local.get $phaseLfo) (f64.const 6.283185307179586))
              (then (local.set $phaseLfo (f64.sub (local.get $phaseLfo) (f64.const 6.283185307179586))))
            )

            (local.set $sRoot (call $sinRad (local.get $phaseRoot)))
            (local.set $sSec (call $sinRad (local.get $phaseSecond)))
            (local.set $sThd (call $sinRad (local.get $phaseThird)))
            (local.set $sDet (call $sinRad (local.get $phaseDetune)))

            (local.set $phaseRoot
              (f64.add (local.get $phaseRoot) (f64.mul (f64.mul (f64.const 6.283185307179586) (local.get $smoothRootHz)) (local.get $invSr)))
            )
            (if (f64.ge (local.get $phaseRoot) (f64.const 6.283185307179586))
              (then (local.set $phaseRoot (f64.sub (local.get $phaseRoot) (f64.const 6.283185307179586))))
            )
            (local.set $phaseSecond
              (f64.add (local.get $phaseSecond) (f64.mul (f64.mul (f64.const 6.283185307179586) (local.get $smoothSecondHz)) (local.get $invSr)))
            )
            (if (f64.ge (local.get $phaseSecond) (f64.const 6.283185307179586))
              (then (local.set $phaseSecond (f64.sub (local.get $phaseSecond) (f64.const 6.283185307179586))))
            )
            (local.set $phaseThird
              (f64.add (local.get $phaseThird) (f64.mul (f64.mul (f64.const 6.283185307179586) (local.get $smoothThirdHz)) (local.get $invSr)))
            )
            (if (f64.ge (local.get $phaseThird) (f64.const 6.283185307179586))
              (then (local.set $phaseThird (f64.sub (local.get $phaseThird) (f64.const 6.283185307179586))))
            )
            (local.set $phaseDetune
              (f64.add
                (local.get $phaseDetune)
                (f64.mul (f64.mul (f64.const 6.283185307179586) (f64.mul (local.get $smoothSecondHz) (f64.const 1.0028))) (local.get $invSr))
              )
            )
            (if (f64.ge (local.get $phaseDetune) (f64.const 6.283185307179586))
              (then (local.set $phaseDetune (f64.sub (local.get $phaseDetune) (f64.const 6.283185307179586))))
            )

            (local.set $scale (f64.mul (local.get $smoothChoir) (local.get $lfoMod)))
            (local.set $choirL
              (f64.mul
                (f64.add
                  (f64.add (f64.mul (local.get $sRoot) (f64.const 0.48)) (f64.mul (local.get $sSec) (f64.const 0.34)))
                  (f64.mul (local.get $sThd) (f64.const 0.18))
                )
                (local.get $scale)
              )
            )
            (local.set $choirR
              (f64.mul
                (f64.add
                  (f64.add (f64.mul (local.get $sRoot) (f64.const 0.48)) (f64.mul (local.get $sDet) (f64.const 0.34)))
                  (f64.mul (local.get $sThd) (f64.const 0.18))
                )
                (local.get $scale)
              )
            )
            (local.set $choirAcc
              (f64.add (local.get $choirAcc) (f64.add (f64.abs (local.get $choirL)) (f64.abs (local.get $choirR))))
            )
          )
        )

        ;; 2. Magnetospheric Whisper (stereo TPT SVF bandpass).
        (local.set $whispL (f64.const 0.0))
        (local.set $whispR (f64.const 0.0))
        (if (f64.gt (local.get $smoothWhisper) (f64.const 1e-6))
          (then
            ;; Left SVF bandpass
            (local.set $v3 (f64.sub (call $nextRng (i32.const 544)) (local.get $ic2L)))
            (local.set $v1 (f64.add (f64.mul (local.get $a1L) (local.get $ic1L)) (f64.mul (local.get $a2L) (local.get $v3))))
            (local.set $v2
              (f64.add
                (f64.add (local.get $ic2L) (f64.mul (local.get $a2L) (local.get $ic1L)))
                (f64.mul (local.get $a3L) (local.get $v3))
              )
            )
            (if
              (i32.or
                (f64.ne (f64.sub (local.get $v1) (local.get $v1)) (f64.const 0.0))
                (f64.ne (f64.sub (local.get $v2) (local.get $v2)) (f64.const 0.0))
              )
              (then
                (local.set $ic1L (f64.const 0.0))
                (local.set $ic2L (f64.const 0.0))
              )
              (else
                (local.set $ic1L (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1L)))
                (local.set $ic2L (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2L)))
                (local.set $whispL (f64.mul (f64.mul (local.get $v1) (local.get $smoothWhisper)) (f64.const 0.45)))
              )
            )

            ;; Right SVF bandpass
            (local.set $v3 (f64.sub (call $nextRng (i32.const 548)) (local.get $ic2R)))
            (local.set $v1 (f64.add (f64.mul (local.get $a1R) (local.get $ic1R)) (f64.mul (local.get $a2R) (local.get $v3))))
            (local.set $v2
              (f64.add
                (f64.add (local.get $ic2R) (f64.mul (local.get $a2R) (local.get $ic1R)))
                (f64.mul (local.get $a3R) (local.get $v3))
              )
            )
            (if
              (i32.or
                (f64.ne (f64.sub (local.get $v1) (local.get $v1)) (f64.const 0.0))
                (f64.ne (f64.sub (local.get $v2) (local.get $v2)) (f64.const 0.0))
              )
              (then
                (local.set $ic1R (f64.const 0.0))
                (local.set $ic2R (f64.const 0.0))
              )
              (else
                (local.set $ic1R (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1R)))
                (local.set $ic2R (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2R)))
                (local.set $whispR (f64.mul (f64.mul (local.get $v1) (local.get $smoothWhisper)) (f64.const 0.45)))
              )
            )

            (local.set $whisperAcc
              (f64.add (local.get $whisperAcc) (f64.add (f64.abs (local.get $whispL)) (f64.abs (local.get $whispR))))
            )
          )
        )

        ;; 3. Fixed 6-voice electrophonic glint & eclipse chime SoA pool.
        (local.set $voiceL (f64.const 0.0))
        (local.set $voiceR (f64.const 0.0))
        (if (local.get $hasVoices)
          (then
            (local.set $v (i32.const 0))
            (block $voicesDone
              (loop $voiceLoop
                (br_if $voicesDone (i32.ge_s (local.get $v) (i32.const 6)))
                (local.set $v4 (i32.shl (local.get $v) (i32.const 2)))
                (if (i32.ne (i32.load (i32.add (i32.const 560) (local.get $v4))) (i32.const 0))
                  (then
                    (local.set $env (f64.promote_f32 (f32.load (i32.add (i32.const 440) (local.get $v4)))))
                    (if (f64.le (local.get $env) (f64.const 1e-6))
                      (then
                        (i32.store (i32.add (i32.const 560) (local.get $v4)) (i32.const 0))
                        (f32.store (i32.add (i32.const 440) (local.get $v4)) (f32.const 0.0))
                      )
                      (else
                        (local.set $v8 (i32.shl (local.get $v) (i32.const 3)))
                        (local.set $freq (f64.promote_f32 (f32.load (i32.add (i32.const 416) (local.get $v4)))))
                        (local.set $ph (f64.load (i32.add (i32.const 320) (local.get $v8))))
                        (local.set $sig (call $sinRad (local.get $ph)))
                        (if (i32.eq (i32.load (i32.add (i32.const 584) (local.get $v4))) (i32.const 1))
                          (then
                            (local.set $ph2 (f64.load (i32.add (i32.const 368) (local.get $v8))))
                            (local.set $sig
                              (f64.add
                                (f64.mul (local.get $sig) (f64.const 0.65))
                                (f64.mul (call $sinRad (local.get $ph2)) (f64.const 0.35))
                              )
                            )
                            (local.set $ph2
                              (f64.add
                                (local.get $ph2)
                                (f64.mul (f64.mul (f64.const 6.283185307179586) (f64.mul (local.get $freq) (f64.const 1.5))) (local.get $invSr))
                              )
                            )
                            (if (f64.ge (local.get $ph2) (f64.const 6.283185307179586))
                              (then (local.set $ph2 (f64.sub (local.get $ph2) (f64.const 6.283185307179586))))
                            )
                            (f64.store (i32.add (i32.const 368) (local.get $v8)) (local.get $ph2))
                          )
                        )
                        (local.set $ph
                          (f64.add
                            (local.get $ph)
                            (f64.mul (f64.mul (f64.const 6.283185307179586) (local.get $freq)) (local.get $invSr))
                          )
                        )
                        (if (f64.ge (local.get $ph) (f64.const 6.283185307179586))
                          (then (local.set $ph (f64.sub (local.get $ph) (f64.const 6.283185307179586))))
                        )
                        (f64.store (i32.add (i32.const 320) (local.get $v8)) (local.get $ph))

                        (local.set $vout (f64.mul (local.get $sig) (local.get $env)))
                        (local.set $voiceL
                          (f64.add
                            (local.get $voiceL)
                            (f64.mul (local.get $vout) (f64.promote_f32 (f32.load (i32.add (i32.const 488) (local.get $v4)))))
                          )
                        )
                        (local.set $voiceR
                          (f64.add
                            (local.get $voiceR)
                            (f64.mul (local.get $vout) (f64.promote_f32 (f32.load (i32.add (i32.const 512) (local.get $v4)))))
                          )
                        )
                        (f32.store
                          (i32.add (i32.const 440) (local.get $v4))
                          (f32.demote_f64
                            (call $flushDenormal
                              (f64.mul (local.get $env) (f64.promote_f32 (f32.load (i32.add (i32.const 464) (local.get $v4)))))
                            )
                          )
                        )
                      )
                    )
                  )
                )
                (local.set $v (i32.add (local.get $v) (i32.const 1)))
                (br $voiceLoop)
              )
            )
          )
        )

        ;; Mix, optional mono fold-down, denormal flush, C1 soft-clip, peak track, store f32.
        (local.set $l (f64.mul (f64.add (f64.add (local.get $choirL) (local.get $whispL)) (local.get $voiceL)) (local.get $smoothMaster)))
        (local.set $r (f64.mul (f64.add (f64.add (local.get $choirR) (local.get $whispR)) (local.get $voiceR)) (local.get $smoothMaster)))
        (if (local.get $mono)
          (then
            (local.set $m (f64.mul (f64.add (local.get $l) (local.get $r)) (f64.const 0.5)))
            (local.set $l (local.get $m))
            (local.set $r (local.get $m))
          )
        )
        (local.set $l (call $softClip (call $flushDenormal (local.get $l))))
        (local.set $r (call $softClip (call $flushDenormal (local.get $r))))

        (local.set $off (i32.shl (local.get $i) (i32.const 2)))
        (f32.store (i32.add (i32.const 1024) (local.get $off)) (f32.demote_f64 (local.get $l)))
        (f32.store (i32.add (i32.const 17408) (local.get $off)) (f32.demote_f64 (local.get $r)))

        (local.set $absVal (f64.abs (local.get $l)))
        (if (f64.gt (local.get $absVal) (local.get $blockPeak))
          (then (local.set $blockPeak (local.get $absVal)))
        )
        (local.set $absVal (f64.abs (local.get $r)))
        (if (f64.gt (local.get $absVal) (local.get $blockPeak))
          (then (local.set $blockPeak (local.get $absVal)))
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sampleLoop)
      )
    )

    ;; Flush end-of-block smoothed envelopes when finalizing the full caller block.
    (if (local.get $flushEnd)
      (then
        (local.set $smoothChoir (call $flushDenormal (local.get $smoothChoir)))
        (local.set $smoothWhisper (call $flushDenormal (local.get $smoothWhisper)))
        (local.set $smoothMaster (call $flushDenormal (local.get $smoothMaster)))
      )
    )

    ;; Store persistent scalar DSP state + chunk telemetry outputs.
    (f64.store (i32.const 128) (local.get $smoothChoir))
    (f64.store (i32.const 136) (local.get $smoothWhisper))
    (f64.store (i32.const 144) (local.get $smoothMaster))
    (f64.store (i32.const 152) (local.get $smoothRootHz))
    (f64.store (i32.const 160) (local.get $smoothSecondHz))
    (f64.store (i32.const 168) (local.get $smoothThirdHz))
    (f64.store (i32.const 176) (local.get $phaseRoot))
    (f64.store (i32.const 184) (local.get $phaseSecond))
    (f64.store (i32.const 192) (local.get $phaseThird))
    (f64.store (i32.const 200) (local.get $phaseDetune))
    (f64.store (i32.const 208) (local.get $phaseLfo))
    (f64.store (i32.const 216) (local.get $ic1L))
    (f64.store (i32.const 224) (local.get $ic2L))
    (f64.store (i32.const 232) (local.get $ic1R))
    (f64.store (i32.const 240) (local.get $ic2R))
    (f64.store (i32.const 248) (local.get $choirAcc))
    (f64.store (i32.const 256) (local.get $whisperAcc))
    (f64.store (i32.const 264) (local.get $blockPeak))
  )
)

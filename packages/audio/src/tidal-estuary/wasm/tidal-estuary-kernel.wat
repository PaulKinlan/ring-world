;; Zero-import 48 kHz AudioWorklet DSP kernel for `TidalEstuaryEngine`
;; (`packages/audio/src/tidal-estuary/engine.ts`, 30th procedural AudioWorklet, M3).
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously across
;; AudioWorkletGlobalScope, browsers, Web Workers, and Node with static 1-page memory (0 memory.grow).
;;
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1):
;;   0..327       f64 S[0..40]:
;;                  [0..15]  targets & rates (tReedLevel, tTideLevel, tMasterGain, smooth,
;;                                            lfoInc, lfoDepth, invSr, sr, bubbleRateHz,
;;                                            callRateHz, bubbleBaseHz, callBaseHz,
;;                                            bubbleSweep, bubbleDecay, callSweep, callDecay)
;;                  [16..27] TPT SVF coeffs  (reedL.a1..a3, reedR.a1..a3, tideL.a1..a3, tideR.a1..a3)
;;                  [28..39] continuous state (reedEnv, tideEnv, masterGain, tideLfoPhase,
;;                                             reedL.ic1..2, reedR.ic1..2, tideL.ic1..2, tideR.ic1..2)
;;                  [40]     peakAbs (running max in/out)
;;   512..559     i32 I[0..11]:
;;                  [0] rngState, [1] mono, [2] reducedMotion, [3] targetActive,
;;                  [4] canTrigger, [5] samplesUntilBubble, [6] samplesUntilCall,
;;                  [7] nextVoice, [8] bubbleCount, [9] callCount, [10] sampleMonoAudio, [11] reserved
;;   576..839     6-voice SoA pool (TIDAL_ESTUARY_MAX_VOICES = 6):
;;                  576..599  i32 vActive[6]
;;                  600..623  i32 vKind[6]
;;                  624..647  f32 vPhase[6]
;;                  648..671  f32 vFreq[6]
;;                  672..695  f32 vSweep[6]
;;                  696..719  f32 vEnv[6]
;;                  720..743  f32 vDecay[6]
;;                  744..767  f32 vGainL[6]
;;                  768..791  f32 vGainR[6]
;;                  792..815  f32 vModPhase[6]
;;                  816..839  f32 vModRate[6]
;;   1024..17407  f32 outL[0..4095]
;;   17408..33791 f32 outR[0..4095]

(module
  (memory (export "mem") 1 1)

  ;; Flush denormal/subnormal magnitudes (<= 1e-20) and non-finite values to exact 0.0.
  (func $flushDenormal (param $x f64) (result f64)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (result f64) (f64.gt (f64.abs (local.get $x)) (f64.const 1e-20))
      (then (local.get $x))
      (else (f64.const 0.0))
    )
  )

  ;; Soft saturation clipper matching `engine.ts` (`knee = 0.75`, `slope = 0.35`).
  (func $softClip (param $x f64) (result f64)
    (local $a f64)
    (local.set $a (f64.abs (local.get $x)))
    (if (f64.le (local.get $a) (f64.const 0.75))
      (then (return (local.get $x)))
    )
    (f64.div
      (local.get $x)
      (f64.add (f64.const 1.0) (f64.mul (f64.const 0.35) (f64.sub (local.get $a) (f64.const 0.75))))
    )
  )

  ;; Deterministic xorshift32 noise in [-1, 1) advancing I[0] at byte offset 512.
  (func $nextNoise (result f64)
    (local $x i32)
    (local.set $x (i32.load (i32.const 512)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (i32.store (i32.const 512) (local.get $x))
    (f64.sub (f64.mul (f64.convert_i32_u (local.get $x)) (f64.const 0x1p-31)) (f64.const 1.0))
  )

  ;; High-accuracy sin(rad) via quarter-wave fold + degree-13 Horner Taylor (|err| < 7e-10).
  (func $sinRad (param $rad f64) (result f64)
    (local $u f64)
    (local $f f64)
    (local $t f64)
    (local $x f64)
    (local $z f64)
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

  ;; Allocate next free voice slot in [0..5] or round-robin steal via I[7].
  (func $allocVoice (result i32)
    (local $i i32)
    (local $idx i32)
    (local.set $i (i32.const 0))
    (block $found
      (loop $scan
        (br_if $found (i32.ge_s (local.get $i) (i32.const 6)))
        (if (i32.eqz (i32.load (i32.add (i32.const 576) (i32.shl (local.get $i) (i32.const 2)))))
          (then (return (local.get $i)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $scan)
      )
    )
    (local.set $idx (i32.load (i32.const 540)))
    (i32.store (i32.const 540) (i32.rem_u (i32.add (local.get $idx) (i32.const 1)) (i32.const 6)))
    (local.get $idx)
  )

  ;; Trigger an autonomous mudflat bubble (`kind=0`) or marsh call (`kind=1`).
  (func $spawnVoice (param $kind i32) (param $strength f64) (param $pan f64) (param $pitchScale f64)
    (local $slot i32)
    (local $off i32)
    (local $amp f64)
    (local $freq f64)
    (local $p f64)
    (local $angle f64)
    (if (i32.eqz (i32.load (i32.const 528)))
      (then (return))
    )
    (if (i32.eqz (local.get $kind))
      (then
        ;; Mudflat bubble pop
        (local.set $amp (f64.mul (f64.min (f64.max (local.get $strength) (f64.const 0.0)) (f64.const 1.0)) (f64.const 0.24)))
        (if (f64.le (local.get $amp) (f64.const 1e-4)) (then (return)))
        (local.set $freq
          (f64.min
            (f64.const 2800.0)
            (f64.max
              (f64.const 180.0)
              (f64.mul (f64.load (i32.const 80)) (f64.min (f64.max (local.get $pitchScale) (f64.const 0.5)) (f64.const 2.2)))
            )
          )
        )
        (local.set $slot (call $allocVoice))
        (local.set $off (i32.shl (local.get $slot) (i32.const 2)))
        (i32.store (i32.add (i32.const 576) (local.get $off)) (i32.const 1))
        (i32.store (i32.add (i32.const 600) (local.get $off)) (i32.const 0))
        (f32.store (i32.add (i32.const 624) (local.get $off)) (f32.const 0.0))
        (f32.store (i32.add (i32.const 648) (local.get $off)) (f32.demote_f64 (local.get $freq)))
        (f32.store (i32.add (i32.const 672) (local.get $off)) (f32.demote_f64 (f64.load (i32.const 96))))
        (f32.store (i32.add (i32.const 696) (local.get $off)) (f32.demote_f64 (local.get $amp)))
        (f32.store (i32.add (i32.const 720) (local.get $off)) (f32.demote_f64 (f64.load (i32.const 104))))
        (f32.store (i32.add (i32.const 792) (local.get $off)) (f32.const 0.0))
        (f32.store (i32.add (i32.const 816) (local.get $off)) (f32.const 0.0))
        (i32.store (i32.const 544) (i32.add (i32.load (i32.const 544)) (i32.const 1)))
      )
      (else
        ;; Marsh / shorebird call
        (local.set $amp (f64.mul (f64.min (f64.max (local.get $strength) (f64.const 0.0)) (f64.const 1.0)) (f64.const 0.16)))
        (if (f64.le (local.get $amp) (f64.const 1e-4)) (then (return)))
        (local.set $freq
          (f64.min
            (f64.const 3600.0)
            (f64.max
              (f64.const 320.0)
              (f64.mul (f64.load (i32.const 88)) (f64.min (f64.max (local.get $pitchScale) (f64.const 0.5)) (f64.const 2.0)))
            )
          )
        )
        (local.set $slot (call $allocVoice))
        (local.set $off (i32.shl (local.get $slot) (i32.const 2)))
        (i32.store (i32.add (i32.const 576) (local.get $off)) (i32.const 1))
        (i32.store (i32.add (i32.const 600) (local.get $off)) (i32.const 1))
        (f32.store (i32.add (i32.const 624) (local.get $off)) (f32.const 0.0))
        (f32.store (i32.add (i32.const 648) (local.get $off)) (f32.demote_f64 (local.get $freq)))
        (f32.store (i32.add (i32.const 672) (local.get $off)) (f32.demote_f64 (f64.load (i32.const 112))))
        (f32.store (i32.add (i32.const 696) (local.get $off)) (f32.demote_f64 (local.get $amp)))
        (f32.store (i32.add (i32.const 720) (local.get $off)) (f32.demote_f64 (f64.load (i32.const 120))))
        (f32.store (i32.add (i32.const 792) (local.get $off)) (f32.const 0.0))
        (f32.store
          (i32.add (i32.const 816) (local.get $off))
          (if (result f32) (i32.load (i32.const 520)) (then (f32.const 0.0)) (else (f32.const 18.0)))
        )
        (i32.store (i32.const 548) (i32.add (i32.load (i32.const 548)) (i32.const 1)))
      )
    )
    ;; Constant-power stereo pan (centered strictly when sample.monoAudio I[10] is set, matching `#setVoicePan`).
    (if (i32.load (i32.const 552))
      (then (local.set $p (f64.const 0.0)))
      (else (local.set $p (f64.min (f64.max (local.get $pan) (f64.const -1.0)) (f64.const 1.0))))
    )
    (local.set $angle (f64.mul (f64.add (local.get $p) (f64.const 1.0)) (f64.const 0.7853981633974483)))
    (f32.store (i32.add (i32.const 744) (local.get $off)) (f32.demote_f64 (call $sinRad (f64.sub (f64.const 1.5707963267948966) (local.get $angle)))))
    (f32.store (i32.add (i32.const 768) (local.get $off)) (f32.demote_f64 (call $sinRad (local.get $angle))))
  )

  ;; Render `frames` stereo samples (clamped to [0, 4096]) into outL[1024..] and outR[17408..].
  (func (export "renderBlock") (param $frames i32) (param $flushEnd i32)
    (local $n i32)
    (local $v i32)
    (local $vOff i32)
    (local $mono i32)
    (local $targetActive i32)
    (local $samplesUntilBubble i32)
    (local $samplesUntilCall i32)
    ;; Block targets & coefficients.
    (local $tReed f64)
    (local $tTide f64)
    (local $tMaster f64)
    (local $smooth f64)
    (local $lfoInc f64)
    (local $lfoDepth f64)
    (local $invSr f64)
    (local $sr f64)
    (local $bubbleRate f64)
    (local $callRate f64)
    (local $rLa1 f64) (local $rLa2 f64) (local $rLa3 f64)
    (local $rRa1 f64) (local $rRa2 f64) (local $rRa3 f64)
    (local $tLa1 f64) (local $tLa2 f64) (local $tLa3 f64)
    (local $tRa1 f64) (local $tRa2 f64) (local $tRa3 f64)
    ;; Persistent states.
    (local $reedEnv f64)
    (local $tideEnv f64)
    (local $masterGain f64)
    (local $tideLfoPhase f64)
    (local $rLic1 f64) (local $rLic2 f64)
    (local $rRic1 f64) (local $rRic2 f64)
    (local $tLic1 f64) (local $tLic2 f64)
    (local $tRic1 f64) (local $tRic2 f64)
    (local $peak f64)
    ;; Scratch locals.
    (local $u0 f64) (local $u1 f64) (local $u2 f64)
    (local $tideMod f64)
    (local $wL f64) (local $wR f64)
    (local $x f64) (local $v3 f64) (local $v1 f64) (local $v2 f64)
    (local $reedL f64) (local $reedR f64)
    (local $tideL f64) (local $tideR f64)
    (local $vSumL f64) (local $vSumR f64)
    (local $env f64) (local $freq f64) (local $ph f64) (local $sig f64)
    (local $modRate f64) (local $mph f64) (local $s f64)
    (local $outL f64) (local $outR f64) (local $m f64) (local $absMax f64)
    (local $off i32)

    ;; Guard out-of-range frame counts cleanly.
    (if (i32.le_s (local.get $frames) (i32.const 0))
      (then (return))
    )
    (if (i32.gt_s (local.get $frames) (i32.const 4096))
      (then (local.set $frames (i32.const 4096)))
    )
    (if (i32.eqz (i32.load (i32.const 512)))
      (then (i32.store (i32.const 512) (i32.const 1)))
    )

    ;; Load integer flags & counters.
    (local.set $mono (i32.load (i32.const 516)))
    (local.set $targetActive (i32.load (i32.const 524)))
    (local.set $samplesUntilBubble (i32.load (i32.const 532)))
    (local.set $samplesUntilCall (i32.load (i32.const 536)))

    ;; Load targets, coeffs, and SVF params.
    (local.set $tReed (f64.load (i32.const 0)))
    (local.set $tTide (f64.load (i32.const 8)))
    (local.set $tMaster (f64.load (i32.const 16)))
    (local.set $smooth (f64.load (i32.const 24)))
    (local.set $lfoInc (f64.load (i32.const 32)))
    (local.set $lfoDepth (f64.load (i32.const 40)))
    (local.set $invSr (f64.load (i32.const 48)))
    (local.set $sr (f64.load (i32.const 56)))
    (local.set $bubbleRate (f64.load (i32.const 64)))
    (local.set $callRate (f64.load (i32.const 72)))
    (local.set $rLa1 (f64.load (i32.const 128)))
    (local.set $rLa2 (f64.load (i32.const 136)))
    (local.set $rLa3 (f64.load (i32.const 144)))
    (local.set $rRa1 (f64.load (i32.const 152)))
    (local.set $rRa2 (f64.load (i32.const 160)))
    (local.set $rRa3 (f64.load (i32.const 168)))
    (local.set $tLa1 (f64.load (i32.const 176)))
    (local.set $tLa2 (f64.load (i32.const 184)))
    (local.set $tLa3 (f64.load (i32.const 192)))
    (local.set $tRa1 (f64.load (i32.const 200)))
    (local.set $tRa2 (f64.load (i32.const 208)))
    (local.set $tRa3 (f64.load (i32.const 216)))

    ;; Load persistent envelopes, SVF states & running peak.
    (local.set $reedEnv (f64.load (i32.const 224)))
    (local.set $tideEnv (f64.load (i32.const 232)))
    (local.set $masterGain (f64.load (i32.const 240)))
    (local.set $tideLfoPhase (f64.load (i32.const 248)))
    (local.set $rLic1 (f64.load (i32.const 256)))
    (local.set $rLic2 (f64.load (i32.const 264)))
    (local.set $rRic1 (f64.load (i32.const 272)))
    (local.set $rRic2 (f64.load (i32.const 280)))
    (local.set $tLic1 (f64.load (i32.const 288)))
    (local.set $tLic2 (f64.load (i32.const 296)))
    (local.set $tRic1 (f64.load (i32.const 304)))
    (local.set $tRic2 (f64.load (i32.const 312)))
    (local.set $peak (f64.load (i32.const 320)))

    (local.set $n (i32.const 0))
    (block $done
      (loop $sampleLoop
        (br_if $done (i32.ge_s (local.get $n) (local.get $frames)))

        ;; Autonomous mudflat bubbles & dusk marsh calls when active.
        (if (local.get $targetActive)
          (then
            (if (f64.gt (local.get $bubbleRate) (f64.const 0.0))
              (then
                (local.set $samplesUntilBubble (i32.sub (local.get $samplesUntilBubble) (i32.const 1)))
                (if (i32.le_s (local.get $samplesUntilBubble) (i32.const 0))
                  (then
                    (local.set $u0 (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5)))
                    (local.set $u1 (call $nextNoise))
                    (local.set $u2 (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5)))
                    (call $spawnVoice
                      (i32.const 0)
                      (f64.add (f64.const 0.45) (f64.mul (f64.const 0.45) (local.get $u0)))
                      (f64.mul (local.get $u1) (f64.const 0.85))
                      (f64.add (f64.const 0.72) (f64.mul (f64.const 0.65) (local.get $u2)))
                    )
                    (local.set $u0 (f64.max (f64.const 0.15) (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5))))
                    (local.set $samplesUntilBubble
                      (i32.trunc_f64_s
                        (f64.max
                          (f64.const 64.0)
                          (f64.floor
                            (f64.add
                              (f64.mul (f64.div (local.get $sr) (local.get $bubbleRate)) (f64.add (f64.const 0.45) (f64.mul (f64.const 1.1) (local.get $u0))))
                              (f64.const 0.5)
                            )
                          )
                        )
                      )
                    )
                  )
                )
              )
            )
            (if (f64.gt (local.get $callRate) (f64.const 0.0))
              (then
                (local.set $samplesUntilCall (i32.sub (local.get $samplesUntilCall) (i32.const 1)))
                (if (i32.le_s (local.get $samplesUntilCall) (i32.const 0))
                  (then
                    (local.set $u0 (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5)))
                    (local.set $u1 (call $nextNoise))
                    (local.set $u2 (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5)))
                    (call $spawnVoice
                      (i32.const 1)
                      (f64.add (f64.const 0.4) (f64.mul (f64.const 0.45) (local.get $u0)))
                      (f64.mul (local.get $u1) (f64.const 0.9))
                      (f64.add (f64.const 0.85) (f64.mul (f64.const 0.35) (local.get $u2)))
                    )
                    (local.set $u0 (f64.max (f64.const 0.15) (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5))))
                    (local.set $samplesUntilCall
                      (i32.trunc_f64_s
                        (f64.max
                          (f64.const 256.0)
                          (f64.floor
                            (f64.add
                              (f64.mul (f64.div (local.get $sr) (local.get $callRate)) (f64.add (f64.const 0.5) (f64.mul (f64.const 1.2) (local.get $u0))))
                              (f64.const 0.5)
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

        ;; Smooth bed envelopes.
        (local.set $reedEnv (f64.add (local.get $reedEnv) (f64.mul (f64.sub (local.get $tReed) (local.get $reedEnv)) (local.get $smooth))))
        (local.set $tideEnv (f64.add (local.get $tideEnv) (f64.mul (f64.sub (local.get $tTide) (local.get $tideEnv)) (local.get $smooth))))
        (local.set $masterGain (f64.add (local.get $masterGain) (f64.mul (f64.sub (local.get $tMaster) (local.get $masterGain)) (local.get $smooth))))

        ;; Slow brackish tidal swell LFO (frozen when lfoDepth === 0 / reducedMotion).
        (local.set $tideMod (f64.const 1.0))
        (if (f64.gt (local.get $lfoDepth) (f64.const 0.0))
          (then
            (local.set $tideLfoPhase (f64.add (local.get $tideLfoPhase) (local.get $lfoInc)))
            (if (f64.ge (local.get $tideLfoPhase) (f64.const 6.283185307179586))
              (then (local.set $tideLfoPhase (f64.sub (local.get $tideLfoPhase) (f64.const 6.283185307179586))))
            )
            (local.set $tideMod (f64.add (f64.const 1.0) (f64.mul (local.get $lfoDepth) (call $sinRad (local.get $tideLfoPhase)))))
          )
        )

        ;; Stereo noise & 4 Zavalishin TPT SVF bandpass taps (reedL, reedR, tideL, tideR).
        (local.set $wL (call $nextNoise))
        (local.set $wR (call $nextNoise))

        ;; reedSvfL.stepBand(wL)
        (local.set $v3 (f64.sub (local.get $wL) (local.get $rLic2)))
        (local.set $v1 (f64.add (f64.mul (local.get $rLa1) (local.get $rLic1)) (f64.mul (local.get $rLa2) (local.get $v3))))
        (local.set $v2 (f64.add (f64.add (local.get $rLic2) (f64.mul (local.get $rLa2) (local.get $rLic1))) (f64.mul (local.get $rLa3) (local.get $v3))))
        (local.set $rLic1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $rLic1)))
        (local.set $rLic2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $rLic2)))
        (local.set $reedL (f64.mul (local.get $v1) (local.get $reedEnv)))

        ;; reedSvfR.stepBand(wR)
        (local.set $v3 (f64.sub (local.get $wR) (local.get $rRic2)))
        (local.set $v1 (f64.add (f64.mul (local.get $rRa1) (local.get $rRic1)) (f64.mul (local.get $rRa2) (local.get $v3))))
        (local.set $v2 (f64.add (f64.add (local.get $rRic2) (f64.mul (local.get $rRa2) (local.get $rRic1))) (f64.mul (local.get $rRa3) (local.get $v3))))
        (local.set $rRic1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $rRic1)))
        (local.set $rRic2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $rRic2)))
        (local.set $reedR (f64.mul (local.get $v1) (local.get $reedEnv)))

        ;; tideSvfL.stepBand(wL * 0.85 + wR * 0.15)
        (local.set $x (f64.add (f64.mul (local.get $wL) (f64.const 0.85)) (f64.mul (local.get $wR) (f64.const 0.15))))
        (local.set $v3 (f64.sub (local.get $x) (local.get $tLic2)))
        (local.set $v1 (f64.add (f64.mul (local.get $tLa1) (local.get $tLic1)) (f64.mul (local.get $tLa2) (local.get $v3))))
        (local.set $v2 (f64.add (f64.add (local.get $tLic2) (f64.mul (local.get $tLa2) (local.get $tLic1))) (f64.mul (local.get $tLa3) (local.get $v3))))
        (local.set $tLic1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $tLic1)))
        (local.set $tLic2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $tLic2)))
        (local.set $tideL (f64.mul (f64.mul (local.get $v1) (local.get $tideEnv)) (local.get $tideMod)))

        ;; tideSvfR.stepBand(wR * 0.85 + wL * 0.15)
        (local.set $x (f64.add (f64.mul (local.get $wR) (f64.const 0.85)) (f64.mul (local.get $wL) (f64.const 0.15))))
        (local.set $v3 (f64.sub (local.get $x) (local.get $tRic2)))
        (local.set $v1 (f64.add (f64.mul (local.get $tRa1) (local.get $tRic1)) (f64.mul (local.get $tRa2) (local.get $v3))))
        (local.set $v2 (f64.add (f64.add (local.get $tRic2) (f64.mul (local.get $tRa2) (local.get $tRic1))) (f64.mul (local.get $tRa3) (local.get $v3))))
        (local.set $tRic1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $tRic1)))
        (local.set $tRic2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $tRic2)))
        (local.set $tideR (f64.mul (f64.mul (local.get $v1) (local.get $tideEnv)) (local.get $tideMod)))

        ;; 6-voice SoA transient pool (mudflat bubble pops + marsh calls).
        (local.set $vSumL (f64.const 0.0))
        (local.set $vSumR (f64.const 0.0))
        (local.set $v (i32.const 0))
        (block $voicesDone
          (loop $voiceLoop
            (br_if $voicesDone (i32.ge_s (local.get $v) (i32.const 6)))
            (local.set $vOff (i32.shl (local.get $v) (i32.const 2)))
            (if (i32.load (i32.add (i32.const 576) (local.get $vOff)))
              (then
                (local.set $env
                  (f64.mul
                    (f64.promote_f32 (f32.load (i32.add (i32.const 696) (local.get $vOff))))
                    (f64.promote_f32 (f32.load (i32.add (i32.const 720) (local.get $vOff))))
                  )
                )
                (if (f64.lt (local.get $env) (f64.const 1e-5))
                  (then
                    (i32.store (i32.add (i32.const 576) (local.get $vOff)) (i32.const 0))
                    (f32.store (i32.add (i32.const 696) (local.get $vOff)) (f32.const 0.0))
                  )
                  (else
                    (f32.store (i32.add (i32.const 696) (local.get $vOff)) (f32.demote_f64 (local.get $env)))
                    (local.set $freq
                      (f64.min
                        (f64.const 4800.0)
                        (f64.max
                          (f64.const 120.0)
                          (f64.mul
                            (f64.promote_f32 (f32.load (i32.add (i32.const 648) (local.get $vOff))))
                            (f64.promote_f32 (f32.load (i32.add (i32.const 672) (local.get $vOff))))
                          )
                        )
                      )
                    )
                    (f32.store (i32.add (i32.const 648) (local.get $vOff)) (f32.demote_f64 (local.get $freq)))
                    (local.set $ph
                      (f64.add
                        (f64.promote_f32 (f32.load (i32.add (i32.const 624) (local.get $vOff))))
                        (f64.mul (f64.mul (f64.const 6.283185307179586) (local.get $freq)) (local.get $invSr))
                      )
                    )
                    (if (f64.ge (local.get $ph) (f64.const 6.283185307179586))
                      (then (local.set $ph (f64.sub (local.get $ph) (f64.const 6.283185307179586))))
                    )
                    (f32.store (i32.add (i32.const 624) (local.get $vOff)) (f32.demote_f64 (local.get $ph)))

                    (local.set $sig (call $sinRad (local.get $ph)))
                    (if (i32.eq (i32.load (i32.add (i32.const 600) (local.get $vOff))) (i32.const 1))
                      (then
                        (local.set $modRate (f64.promote_f32 (f32.load (i32.add (i32.const 816) (local.get $vOff)))))
                        (if (f64.gt (local.get $modRate) (f64.const 0.0))
                          (then
                            (local.set $mph
                              (f64.add
                                (f64.promote_f32 (f32.load (i32.add (i32.const 792) (local.get $vOff))))
                                (f64.mul (f64.mul (f64.const 6.283185307179586) (local.get $modRate)) (local.get $invSr))
                              )
                            )
                            (if (f64.ge (local.get $mph) (f64.const 6.283185307179586))
                              (then (local.set $mph (f64.sub (local.get $mph) (f64.const 6.283185307179586))))
                            )
                            (f32.store (i32.add (i32.const 792) (local.get $vOff)) (f32.demote_f64 (local.get $mph)))
                            (local.set $sig
                              (f64.mul
                                (local.get $sig)
                                (f64.add (f64.const 0.65) (f64.mul (f64.const 0.35) (call $sinRad (local.get $mph))))
                              )
                            )
                          )
                        )
                        (local.set $sig
                          (f64.add
                            (f64.mul (local.get $sig) (f64.const 0.78))
                            (f64.mul (call $sinRad (f64.mul (local.get $ph) (f64.const 2.0))) (f64.const 0.22))
                          )
                        )
                      )
                    )
                    (local.set $s (f64.mul (local.get $sig) (local.get $env)))
                    (local.set $vSumL (f64.add (local.get $vSumL) (f64.mul (local.get $s) (f64.promote_f32 (f32.load (i32.add (i32.const 744) (local.get $vOff)))))))
                    (local.set $vSumR (f64.add (local.get $vSumR) (f64.mul (local.get $s) (f64.promote_f32 (f32.load (i32.add (i32.const 768) (local.get $vOff)))))))
                  )
                )
              )
            )
            (local.set $v (i32.add (local.get $v) (i32.const 1)))
            (br $voiceLoop)
          )
        )

        ;; Master gain, denormal flush, soft-clip, optional mono fold-down, and f32 store.
        (local.set $outL (call $softClip (call $flushDenormal (f64.mul (f64.add (f64.add (local.get $reedL) (local.get $tideL)) (local.get $vSumL)) (local.get $masterGain)))))
        (local.set $outR (call $softClip (call $flushDenormal (f64.mul (f64.add (f64.add (local.get $reedR) (local.get $tideR)) (local.get $vSumR)) (local.get $masterGain)))))
        (if (local.get $mono)
          (then
            (local.set $m (f64.mul (f64.const 0.5) (f64.add (local.get $outL) (local.get $outR))))
            (local.set $outL (local.get $m))
            (local.set $outR (local.get $m))
          )
        )

        (local.set $off (i32.shl (local.get $n) (i32.const 2)))
        (f32.store (i32.add (i32.const 1024) (local.get $off)) (f32.demote_f64 (local.get $outL)))
        (f32.store (i32.add (i32.const 17408) (local.get $off)) (f32.demote_f64 (local.get $outR)))

        (local.set $absMax (f64.max (f64.abs (local.get $outL)) (f64.abs (local.get $outR))))
        (if (f64.gt (local.get $absMax) (local.get $peak))
          (then (local.set $peak (local.get $absMax)))
        )

        (local.set $n (i32.add (local.get $n) (i32.const 1)))
        (br $sampleLoop)
      )
    )

    ;; Flush denormals at block end.
    (if (local.get $flushEnd)
      (then
        (local.set $reedEnv (call $flushDenormal (local.get $reedEnv)))
        (local.set $tideEnv (call $flushDenormal (local.get $tideEnv)))
        (local.set $masterGain (call $flushDenormal (local.get $masterGain)))
        (local.set $rLic1 (call $flushDenormal (local.get $rLic1)))
        (local.set $rLic2 (call $flushDenormal (local.get $rLic2)))
        (local.set $rRic1 (call $flushDenormal (local.get $rRic1)))
        (local.set $rRic2 (call $flushDenormal (local.get $rRic2)))
        (local.set $tLic1 (call $flushDenormal (local.get $tLic1)))
        (local.set $tLic2 (call $flushDenormal (local.get $tLic2)))
        (local.set $tRic1 (call $flushDenormal (local.get $tRic1)))
        (local.set $tRic2 (call $flushDenormal (local.get $tRic2)))
      )
    )

    ;; Persist state & telemetry back to static linear memory.
    (i32.store (i32.const 532) (local.get $samplesUntilBubble))
    (i32.store (i32.const 536) (local.get $samplesUntilCall))
    (f64.store (i32.const 224) (local.get $reedEnv))
    (f64.store (i32.const 232) (local.get $tideEnv))
    (f64.store (i32.const 240) (local.get $masterGain))
    (f64.store (i32.const 248) (local.get $tideLfoPhase))
    (f64.store (i32.const 256) (local.get $rLic1))
    (f64.store (i32.const 264) (local.get $rLic2))
    (f64.store (i32.const 272) (local.get $rRic1))
    (f64.store (i32.const 280) (local.get $rRic2))
    (f64.store (i32.const 288) (local.get $tLic1))
    (f64.store (i32.const 296) (local.get $tLic2))
    (f64.store (i32.const 304) (local.get $tRic1))
    (f64.store (i32.const 312) (local.get $tRic2))
    (f64.store (i32.const 320) (local.get $peak))
  )
)

;; Zero-import 48 kHz AudioWorklet DSP kernel for `RedwoodCanopyEngine`
;; (`packages/audio/src/redwood-canopy/engine.ts`, 31st procedural AudioWorklet, M3).
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously across
;; AudioWorkletGlobalScope, browsers, Web Workers, and Node with static 1-page memory.
;;
;; Static 1-page (65,536 B) linear memory layout (initial=1, max=1):
;;   0..335       f64 S[0..41]:
;;                  [0..7]   targets & block coeffs:
;;                             tNeedleLevel, tTrunkLevel, tMasterGain, tDripRateHz,
;;                             tCallRateHz, tSwayLfoDepth, smooth, lfoInc
;;                  [8..16]  engine & profile constants:
;;                             sr, invSr, dripBaseHz, dripSweep, dripDecay,
;;                             callBaseDuskHz, callSweep, callDecay, callModRate
;;                  [17..21] persistent continuous state:
;;                             needleEnv, trunkEnv, masterGain, swayLfoPhase, peakAbs
;;                  [22..26] needleSvfL (ic1, ic2, a1, a2, a3)
;;                  [27..31] needleSvfR (ic1, ic2, a1, a2, a3)
;;                  [32..36] trunkSvfL  (ic1, ic2, a1, a2, a3)
;;                  [37..41] trunkSvfR  (ic1, ic2, a1, a2, a3)
;;   512..547     i32 I[0..8]:
;;                  [0] rngState (u32), [1] active, [2] monoOutput, [3] sampleMonoAudio,
;;                  [4] samplesUntilDrip, [5] samplesUntilCall, [6] nextVoice,
;;                  [7] dripCount, [8] callCount
;;   640..903     6-voice SoA pool (matches TS Float32Array rounding bit-for-bit):
;;                  640..663 i32 vActive[6]     760..783 f32 vEnv[6]
;;                  664..687 i32 vKind[6]       784..807 f32 vDecay[6]
;;                  688..711 f32 vPhase[6]      808..831 f32 vGainL[6]
;;                  712..735 f32 vFreq[6]       832..855 f32 vGainR[6]
;;                  736..759 f32 vSweep[6]      856..879 f32 vModPhase[6]
;;                                              880..903 f32 vModRate[6]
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

  ;; Soft clipper matching `softClip` in `engine.ts`.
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
  ;; Matches `XorShift32.next()` in `dsp.ts` bit-for-bit.
  (func $nextNoise (result f64)
    (local $x i32)
    (local.set $x (i32.load (i32.const 512)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (i32.store (i32.const 512) (local.get $x))
    (f64.sub (f64.mul (f64.convert_i32_u (local.get $x)) (f64.const 0x1p-31)) (f64.const 1.0))
  )

  ;; High-accuracy sin(rad) via quarter-wave fold + degree-13 odd Taylor Horner polynomial
  ;; (|err| < 7e-10 vs IEEE Math.sin across all finite angles).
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

  ;; Allocates a free voice slot [0..5] or steals round-robin via I[6] (nextVoice).
  (func $allocVoice (result i32)
    (local $i i32)
    (local $idx i32)
    (local.set $i (i32.const 0))
    (block $found
      (loop $scan
        (br_if $found (i32.ge_s (local.get $i) (i32.const 6)))
        (if (i32.eqz (i32.load offset=640 (i32.shl (local.get $i) (i32.const 2))))
          (then (return (local.get $i)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $scan)
      )
    )
    (local.set $idx (i32.load (i32.const 536)))
    (i32.store (i32.const 536) (i32.rem_u (i32.add (local.get $idx) (i32.const 1)) (i32.const 6)))
    (local.get $idx)
  )

  ;; Sets constant-power stereo pan gains into vGainL/vGainR for `$slot`.
  (func $setVoicePan (param $slot i32) (param $pan f64)
    (local $p f64)
    (local $angle f64)
    (local $off i32)
    (if (i32.load (i32.const 524))
      (then (local.set $p (f64.const 0.0)))
      (else
        (local.set $p (f64.min (f64.const 1.0) (f64.max (f64.const -1.0) (local.get $pan))))
      )
    )
    (local.set $angle (f64.mul (f64.add (local.get $p) (f64.const 1.0)) (f64.const 0.7853981633974483)))
    (local.set $off (i32.shl (local.get $slot) (i32.const 2)))
    (f32.store offset=808 (local.get $off) (f32.demote_f64 (call $sinRad (f64.add (local.get $angle) (f64.const 1.5707963267948966)))))
    (f32.store offset=832 (local.get $off) (f32.demote_f64 (call $sinRad (local.get $angle))))
  )

  ;; Auto-triggers a needle condensate drip voice matching `triggerNeedleDrip` + `#scheduleNextDrip`.
  (func $triggerAutoDrip
    (local $u0 f64)
    (local $u1 f64)
    (local $u2 f64)
    (local $amp f64)
    (local $freq f64)
    (local $slot i32)
    (local $off i32)
    (local $u f64)
    (local $nextSamples i32)

    (local.set $u0 (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5)))
    (local.set $u1 (call $nextNoise))
    (local.set $u2 (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5)))

    (local.set $amp
      (f64.mul
        (f64.min (f64.const 1.0) (f64.max (f64.const 0.0) (f64.add (f64.const 0.4) (f64.mul (f64.const 0.45) (local.get $u0)))))
        (f64.const 0.22)
      )
    )
    (local.set $freq
      (f64.min
        (f64.const 3600.0)
        (f64.max
          (f64.const 360.0)
          (f64.mul
            (f64.load offset=80 (i32.const 0))
            (f64.min (f64.const 2.2) (f64.max (f64.const 0.5) (f64.add (f64.const 0.78) (f64.mul (f64.const 0.55) (local.get $u2)))))
          )
        )
      )
    )
    (local.set $slot (call $allocVoice))
    (local.set $off (i32.shl (local.get $slot) (i32.const 2)))
    (i32.store offset=640 (local.get $off) (i32.const 1))
    (i32.store offset=664 (local.get $off) (i32.const 0))
    (f32.store offset=688 (local.get $off) (f32.const 0.0))
    (f32.store offset=712 (local.get $off) (f32.demote_f64 (local.get $freq)))
    (f32.store offset=736 (local.get $off) (f32.demote_f64 (f64.load offset=88 (i32.const 0))))
    (f32.store offset=760 (local.get $off) (f32.demote_f64 (local.get $amp)))
    (f32.store offset=784 (local.get $off) (f32.demote_f64 (f64.load offset=96 (i32.const 0))))
    (f32.store offset=856 (local.get $off) (f32.const 0.0))
    (f32.store offset=880 (local.get $off) (f32.const 0.0))
    (call $setVoicePan (local.get $slot) (f64.mul (local.get $u1) (f64.const 0.85)))
    (i32.store (i32.const 540) (i32.add (i32.load (i32.const 540)) (i32.const 1)))

    ;; Schedule next drip (`#scheduleNextDrip`)
    (local.set $u (f64.max (f64.const 0.15) (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5))))
    (local.set $nextSamples
      (i32.trunc_f64_s
        (f64.floor
          (f64.add
            (f64.mul
              (f64.div (f64.load offset=64 (i32.const 0)) (f64.load offset=24 (i32.const 0)))
              (f64.add (f64.const 0.45) (f64.mul (f64.const 1.1) (local.get $u)))
            )
            (f64.const 0.5)
          )
        )
      )
    )
    (if (i32.lt_s (local.get $nextSamples) (i32.const 64))
      (then (local.set $nextSamples (i32.const 64)))
    )
    (i32.store (i32.const 528) (local.get $nextSamples))
  )

  ;; Auto-triggers a canopy call voice matching `triggerCanopyCall` + `#scheduleNextCall`.
  (func $triggerAutoCall
    (local $u0 f64)
    (local $u1 f64)
    (local $u2 f64)
    (local $amp f64)
    (local $freq f64)
    (local $slot i32)
    (local $off i32)
    (local $u f64)
    (local $nextSamples i32)

    (local.set $u0 (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5)))
    (local.set $u1 (call $nextNoise))
    (local.set $u2 (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5)))

    (local.set $amp
      (f64.mul
        (f64.min (f64.const 1.0) (f64.max (f64.const 0.0) (f64.add (f64.const 0.38) (f64.mul (f64.const 0.42) (local.get $u0)))))
        (f64.const 0.16)
      )
    )
    (local.set $freq
      (f64.min
        (f64.const 3200.0)
        (f64.max
          (f64.const 260.0)
          (f64.mul
            (f64.load offset=104 (i32.const 0))
            (f64.min (f64.const 2.0) (f64.max (f64.const 0.5) (f64.add (f64.const 0.85) (f64.mul (f64.const 0.32) (local.get $u2)))))
          )
        )
      )
    )
    (local.set $slot (call $allocVoice))
    (local.set $off (i32.shl (local.get $slot) (i32.const 2)))
    (i32.store offset=640 (local.get $off) (i32.const 1))
    (i32.store offset=664 (local.get $off) (i32.const 1))
    (f32.store offset=688 (local.get $off) (f32.const 0.0))
    (f32.store offset=712 (local.get $off) (f32.demote_f64 (local.get $freq)))
    (f32.store offset=736 (local.get $off) (f32.demote_f64 (f64.load offset=112 (i32.const 0))))
    (f32.store offset=760 (local.get $off) (f32.demote_f64 (local.get $amp)))
    (f32.store offset=784 (local.get $off) (f32.demote_f64 (f64.load offset=120 (i32.const 0))))
    (f32.store offset=856 (local.get $off) (f32.const 0.0))
    (f32.store offset=880 (local.get $off) (f32.demote_f64 (f64.load offset=128 (i32.const 0))))
    (call $setVoicePan (local.get $slot) (f64.mul (local.get $u1) (f64.const 0.9)))
    (i32.store (i32.const 544) (i32.add (i32.load (i32.const 544)) (i32.const 1)))

    ;; Schedule next call (`#scheduleNextCall`)
    (local.set $u (f64.max (f64.const 0.15) (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5))))
    (local.set $nextSamples
      (i32.trunc_f64_s
        (f64.floor
          (f64.add
            (f64.mul
              (f64.div (f64.load offset=64 (i32.const 0)) (f64.load offset=32 (i32.const 0)))
              (f64.add (f64.const 0.5) (f64.mul (f64.const 1.25) (local.get $u)))
            )
            (f64.const 0.5)
          )
        )
      )
    )
    (if (i32.lt_s (local.get $nextSamples) (i32.const 256))
      (then (local.set $nextSamples (i32.const 256)))
    )
    (i32.store (i32.const 532) (local.get $nextSamples))
  )

  ;; Evaluates Zavalishin TPT SVF bandpass tap in place at `S` byte base `$svfPtr`.
  ;; S layout: +0 ic1, +8 ic2, +16 a1, +24 a2, +32 a3.
  (func $svfStepBand (param $svfPtr i32) (param $in f64) (result f64)
    (local $ic1 f64)
    (local $ic2 f64)
    (local $a1 f64)
    (local $a2 f64)
    (local $a3 f64)
    (local $v3 f64)
    (local $v1 f64)
    (local $v2 f64)

    (local.set $ic1 (f64.load offset=0 (local.get $svfPtr)))
    (local.set $ic2 (f64.load offset=8 (local.get $svfPtr)))
    (local.set $a1 (f64.load offset=16 (local.get $svfPtr)))
    (local.set $a2 (f64.load offset=24 (local.get $svfPtr)))
    (local.set $a3 (f64.load offset=32 (local.get $svfPtr)))

    (local.set $v3 (f64.sub (local.get $in) (local.get $ic2)))
    (local.set $v1 (f64.add (f64.mul (local.get $a1) (local.get $ic1)) (f64.mul (local.get $a2) (local.get $v3))))
    (local.set $v2
      (f64.add
        (f64.add (local.get $ic2) (f64.mul (local.get $a2) (local.get $ic1)))
        (f64.mul (local.get $a3) (local.get $v3))
      )
    )
    (if
      (i32.or
        (f64.ne (f64.sub (local.get $v1) (local.get $v1)) (f64.const 0.0))
        (f64.ne (f64.sub (local.get $v2) (local.get $v2)) (f64.const 0.0))
      )
      (then
        (f64.store offset=0 (local.get $svfPtr) (f64.const 0.0))
        (f64.store offset=8 (local.get $svfPtr) (f64.const 0.0))
        (return (f64.const 0.0))
      )
    )
    (f64.store offset=0 (local.get $svfPtr) (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1)))
    (f64.store offset=8 (local.get $svfPtr) (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2)))
    (local.get $v1)
  )

  ;; Render `frames` stereo samples (clamped to [0, 4096]) into outL[1024..] and outR[17408..].
  (func (export "renderBlock") (param $frames i32) (param $flushEnd i32)
    (local $n i32)
    (local $active i32)
    (local $mono i32)
    (local $hasDrip i32)
    (local $hasCall i32)
    (local $tNeedle f64)
    (local $tTrunk f64)
    (local $tMaster f64)
    (local $lfoDepth f64)
    (local $smooth f64)
    (local $lfoInc f64)
    (local $invSr f64)

    ;; Persistent continuous state in registers
    (local $needleEnv f64)
    (local $trunkEnv f64)
    (local $masterGain f64)
    (local $swayPhase f64)
    (local $peak f64)

    ;; Per-sample scratch
    (local $swayMod f64)
    (local $wL f64)
    (local $wR f64)
    (local $needleL f64)
    (local $needleR f64)
    (local $trunkL f64)
    (local $trunkR f64)
    (local $vSumL f64)
    (local $vSumR f64)
    (local $v i32)
    (local $vOff i32)
    (local $vEnv f64)
    (local $vFreq f64)
    (local $vPh f64)
    (local $vSig f64)
    (local $vModRate f64)
    (local $vModPh f64)
    (local $vOut f64)
    (local $outSampleL f64)
    (local $outSampleR f64)
    (local $m f64)
    (local $aL f64)
    (local $aR f64)
    (local $sampleByte i32)

    ;; Guard frame bounds strictly within [0, 4096]
    (if (i32.le_s (local.get $frames) (i32.const 0))
      (then (return))
    )
    (if (i32.gt_s (local.get $frames) (i32.const 4096))
      (then (local.set $frames (i32.const 4096)))
    )

    ;; Load block constants into registers
    (local.set $tNeedle (f64.load offset=0 (i32.const 0)))
    (local.set $tTrunk (f64.load offset=8 (i32.const 0)))
    (local.set $tMaster (f64.load offset=16 (i32.const 0)))
    (local.set $hasDrip (f64.gt (f64.load offset=24 (i32.const 0)) (f64.const 0.0)))
    (local.set $hasCall (f64.gt (f64.load offset=32 (i32.const 0)) (f64.const 0.0)))
    (local.set $lfoDepth (f64.load offset=40 (i32.const 0)))
    (local.set $smooth (f64.load offset=48 (i32.const 0)))
    (local.set $lfoInc (f64.load offset=56 (i32.const 0)))
    (local.set $invSr (f64.load offset=72 (i32.const 0)))

    (local.set $needleEnv (f64.load offset=136 (i32.const 0)))
    (local.set $trunkEnv (f64.load offset=144 (i32.const 0)))
    (local.set $masterGain (f64.load offset=152 (i32.const 0)))
    (local.set $swayPhase (f64.load offset=160 (i32.const 0)))
    (local.set $peak (f64.load offset=168 (i32.const 0)))

    (local.set $active (i32.load (i32.const 516)))
    (local.set $mono (i32.load (i32.const 520)))

    (local.set $n (i32.const 0))
    (block $done
      (loop $frame_loop
        (br_if $done (i32.ge_s (local.get $n) (local.get $frames)))

        ;; Deterministic inter-arrival drip & canopy call triggers
        (if (local.get $active)
          (then
            (if (local.get $hasDrip)
              (then
                (i32.store (i32.const 528) (i32.sub (i32.load (i32.const 528)) (i32.const 1)))
                (if (i32.le_s (i32.load (i32.const 528)) (i32.const 0))
                  (then (call $triggerAutoDrip))
                )
              )
            )
            (if (local.get $hasCall)
              (then
                (i32.store (i32.const 532) (i32.sub (i32.load (i32.const 532)) (i32.const 1)))
                (if (i32.le_s (i32.load (i32.const 532)) (i32.const 0))
                  (then (call $triggerAutoCall))
                )
              )
            )
          )
        )

        ;; Smooth bed envelopes & master gain
        (local.set $needleEnv
          (f64.add (local.get $needleEnv) (f64.mul (f64.sub (local.get $tNeedle) (local.get $needleEnv)) (local.get $smooth)))
        )
        (local.set $trunkEnv
          (f64.add (local.get $trunkEnv) (f64.mul (f64.sub (local.get $tTrunk) (local.get $trunkEnv)) (local.get $smooth)))
        )
        (local.set $masterGain
          (f64.add (local.get $masterGain) (f64.mul (f64.sub (local.get $tMaster) (local.get $masterGain)) (local.get $smooth)))
        )

        ;; Sway LFO modulation (frozen at 1.0 under reducedMotion / lfoDepth == 0)
        (local.set $swayMod (f64.const 1.0))
        (if (f64.gt (local.get $lfoDepth) (f64.const 0.0))
          (then
            (local.set $swayPhase (f64.add (local.get $swayPhase) (local.get $lfoInc)))
            (if (f64.ge (local.get $swayPhase) (f64.const 6.283185307179586))
              (then (local.set $swayPhase (f64.sub (local.get $swayPhase) (f64.const 6.283185307179586))))
            )
            (local.set $swayMod (f64.add (f64.const 1.0) (f64.mul (local.get $lfoDepth) (call $sinRad (local.get $swayPhase)))))
          )
        )

        ;; Cathedral needle wind & resonant timber trunk SVF beds
        (local.set $wL (call $nextNoise))
        (local.set $wR (call $nextNoise))
        (local.set $needleL
          (f64.mul (f64.mul (call $svfStepBand (i32.const 176) (local.get $wL)) (local.get $needleEnv)) (local.get $swayMod))
        )
        (local.set $needleR
          (f64.mul (f64.mul (call $svfStepBand (i32.const 216) (local.get $wR)) (local.get $needleEnv)) (local.get $swayMod))
        )
        (local.set $trunkL
          (f64.mul
            (call $svfStepBand (i32.const 256) (f64.add (f64.mul (local.get $wL) (f64.const 0.75)) (f64.mul (local.get $wR) (f64.const 0.25))))
            (local.get $trunkEnv)
          )
        )
        (local.set $trunkR
          (f64.mul
            (call $svfStepBand (i32.const 296) (f64.add (f64.mul (local.get $wR) (f64.const 0.75)) (f64.mul (local.get $wL) (f64.const 0.25))))
            (local.get $trunkEnv)
          )
        )

        ;; 6-voice SoA transient pool (needle condensate drips & forest canopy calls)
        (local.set $vSumL (f64.const 0.0))
        (local.set $vSumR (f64.const 0.0))
        (local.set $v (i32.const 0))
        (block $voices_done
          (loop $voice_loop
            (br_if $voices_done (i32.ge_s (local.get $v) (i32.const 6)))
            (local.set $vOff (i32.shl (local.get $v) (i32.const 2)))
            (if (i32.load offset=640 (local.get $vOff))
              (then
                (local.set $vEnv
                  (f64.mul
                    (f64.promote_f32 (f32.load offset=760 (local.get $vOff)))
                    (f64.promote_f32 (f32.load offset=784 (local.get $vOff)))
                  )
                )
                (if (f64.lt (local.get $vEnv) (f64.const 1e-5))
                  (then
                    (i32.store offset=640 (local.get $vOff) (i32.const 0))
                    (f32.store offset=760 (local.get $vOff) (f32.const 0.0))
                  )
                  (else
                    (f32.store offset=760 (local.get $vOff) (f32.demote_f64 (local.get $vEnv)))
                    (local.set $vFreq
                      (f64.min
                        (f64.const 4800.0)
                        (f64.max
                          (f64.const 120.0)
                          (f64.mul
                            (f64.promote_f32 (f32.load offset=712 (local.get $vOff)))
                            (f64.promote_f32 (f32.load offset=736 (local.get $vOff)))
                          )
                        )
                      )
                    )
                    (f32.store offset=712 (local.get $vOff) (f32.demote_f64 (local.get $vFreq)))
                    (local.set $vPh
                      (f64.add
                        (f64.promote_f32 (f32.load offset=688 (local.get $vOff)))
                        (f64.mul (f64.mul (f64.const 6.283185307179586) (local.get $vFreq)) (local.get $invSr))
                      )
                    )
                    (if (f64.ge (local.get $vPh) (f64.const 6.283185307179586))
                      (then (local.set $vPh (f64.sub (local.get $vPh) (f64.const 6.283185307179586))))
                    )
                    (f32.store offset=688 (local.get $vOff) (f32.demote_f64 (local.get $vPh)))

                    (local.set $vSig (call $sinRad (local.get $vPh)))
                    (if (i32.eq (i32.load offset=664 (local.get $vOff)) (i32.const 1))
                      (then
                        (local.set $vModRate (f64.promote_f32 (f32.load offset=880 (local.get $vOff))))
                        (if (f64.gt (local.get $vModRate) (f64.const 0.0))
                          (then
                            (local.set $vModPh
                              (f64.add
                                (f64.promote_f32 (f32.load offset=856 (local.get $vOff)))
                                (f64.mul (f64.mul (f64.const 6.283185307179586) (local.get $vModRate)) (local.get $invSr))
                              )
                            )
                            (if (f64.ge (local.get $vModPh) (f64.const 6.283185307179586))
                              (then (local.set $vModPh (f64.sub (local.get $vModPh) (f64.const 6.283185307179586))))
                            )
                            (f32.store offset=856 (local.get $vOff) (f32.demote_f64 (local.get $vModPh)))
                            (local.set $vSig
                              (f64.mul
                                (local.get $vSig)
                                (f64.add (f64.const 0.78) (f64.mul (f64.const 0.22) (call $sinRad (local.get $vModPh))))
                              )
                            )
                          )
                        )
                        (local.set $vSig
                          (f64.add
                            (f64.mul (local.get $vSig) (f64.const 0.85))
                            (f64.mul (call $sinRad (f64.mul (local.get $vPh) (f64.const 1.5))) (f64.const 0.15))
                          )
                        )
                      )
                    )
                    (local.set $vOut (f64.mul (local.get $vSig) (local.get $vEnv)))
                    (local.set $vSumL
                      (f64.add (local.get $vSumL) (f64.mul (local.get $vOut) (f64.promote_f32 (f32.load offset=808 (local.get $vOff)))))
                    )
                    (local.set $vSumR
                      (f64.add (local.get $vSumR) (f64.mul (local.get $vOut) (f64.promote_f32 (f32.load offset=832 (local.get $vOff)))))
                    )
                  )
                )
              )
            )
            (local.set $v (i32.add (local.get $v) (i32.const 1)))
            (br $voice_loop)
          )
        )

        ;; Mix, denormal flush, soft clip, optional mono fold-down, output store, peak tracking
        (local.set $outSampleL
          (call $softClip
            (call $flushDenormal
              (f64.mul (f64.add (f64.add (local.get $needleL) (local.get $trunkL)) (local.get $vSumL)) (local.get $masterGain))
            )
          )
        )
        (local.set $outSampleR
          (call $softClip
            (call $flushDenormal
              (f64.mul (f64.add (f64.add (local.get $needleR) (local.get $trunkR)) (local.get $vSumR)) (local.get $masterGain))
            )
          )
        )
        (if (local.get $mono)
          (then
            (local.set $m (f64.mul (f64.const 0.5) (f64.add (local.get $outSampleL) (local.get $outSampleR))))
            (local.set $outSampleL (local.get $m))
            (local.set $outSampleR (local.get $m))
          )
        )

        (local.set $sampleByte (i32.shl (local.get $n) (i32.const 2)))
        (f32.store offset=1024 (local.get $sampleByte) (f32.demote_f64 (local.get $outSampleL)))
        (f32.store offset=17408 (local.get $sampleByte) (f32.demote_f64 (local.get $outSampleR)))

        (local.set $aL (f64.abs (local.get $outSampleL)))
        (local.set $aR (f64.abs (local.get $outSampleR)))
        (if (f64.gt (local.get $aL) (local.get $peak))
          (then (local.set $peak (local.get $aL)))
        )
        (if (f64.gt (local.get $aR) (local.get $peak))
          (then (local.set $peak (local.get $aR)))
        )

        (local.set $n (i32.add (local.get $n) (i32.const 1)))
        (br $frame_loop)
      )
    )

    ;; Flush persistent envelopes on final chunk of block
    (if (local.get $flushEnd)
      (then
        (local.set $needleEnv (call $flushDenormal (local.get $needleEnv)))
        (local.set $trunkEnv (call $flushDenormal (local.get $trunkEnv)))
        (local.set $masterGain (call $flushDenormal (local.get $masterGain)))
      )
    )

    (f64.store offset=136 (i32.const 0) (local.get $needleEnv))
    (f64.store offset=144 (i32.const 0) (local.get $trunkEnv))
    (f64.store offset=152 (i32.const 0) (local.get $masterGain))
    (f64.store offset=160 (i32.const 0) (local.get $swayPhase))
    (f64.store offset=168 (i32.const 0) (local.get $peak))
  )
)

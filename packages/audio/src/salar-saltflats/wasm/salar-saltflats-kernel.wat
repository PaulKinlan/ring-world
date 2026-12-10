;; Zero-import AudioWorklet DSP kernel for `SalarSaltflatsEngine`
;; (`packages/audio/src/salar-saltflats/engine.ts`).
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously across
;; AudioWorkletGlobalScope, browsers, Web Workers, and Node with static 1-page memory (0 memory.grow).
;;
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1):
;;   0..327       f64 S[0..40]:
;;                  [0..15]  block params:
;;                             0=sr, 1=invSr, 2=smooth, 3=lfoInc, 4=lfoDepth,
;;                             5=tShimmerLevel, 6=tHumLevel, 7=tMasterGain,
;;                             8=tCrackleRateHz, 9=tChimeRateHz,
;;                             10=crackleBaseHz, 11=chimeBaseHz,
;;                             12=crackleSweep, 13=crackleDecay, 14=chimeDecay, 15=sampleGain
;;                  [16..20] live state:
;;                             16=shimmerEnv, 17=humEnv, 18=masterGain, 19=mirageLfoPhase, 20=peakAbs
;;                  [21..25] shimmerSvfL (ic1, ic2, a1, a2, a3) — base byte 168
;;                  [26..30] shimmerSvfR (ic1, ic2, a1, a2, a3) — base byte 208
;;                  [31..35] humSvfL     (ic1, ic2, a1, a2, a3) — base byte 248
;;                  [36..40] humSvfR     (ic1, ic2, a1, a2, a3) — base byte 288
;;   512..551     i32 I[0..9]:
;;                  [0]=rngState (u32), [1]=active, [2]=monoOut, [3]=sampleMonoAudio,
;;                  [4]=nextVoice, [5]=samplesUntilCrackle, [6]=samplesUntilChime,
;;                  [7]=crackleCount, [8]=chimeCount, [9]=canTrigger
;;   640..847     6-voice SoA pool:
;;                  640..645 u8  vActive[6]
;;                  648..653 u8  vKind[6]
;;                  656..679 f32 vPhase[6]
;;                  680..703 f32 vFreq[6]
;;                  704..727 f32 vSweep[6]
;;                  728..751 f32 vEnv[6]
;;                  752..775 f32 vDecay[6]
;;                  776..799 f32 vGainL[6]
;;                  800..823 f32 vGainR[6]
;;                  824..847 f32 vOvertoneRatio[6]
;;   1024..17407  f32 outL[0..4095]
;;   17408..33791 f32 outR[0..4095]

(module
  (memory (export "mem") 1 1)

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

  ;; Soft saturation knee (knee = 0.75, slope = 0.35), matching engine.ts `softClip`.
  (func $softClip (param $x f64) (result f64)
    (local $a f64)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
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

  ;; High-accuracy sin(rad) (|err| < 7e-10 vs IEEE Math.sin) with NaN/Inf -> 0 guard.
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

  ;; Zavalishin TPT SVF bandpass step at base byte offset (ic1, ic2, a1, a2, a3).
  (func $svfStepBand (param $base i32) (param $input f64) (result f64)
    (local $x f64)
    (local $ic1 f64)
    (local $ic2 f64)
    (local $a1 f64)
    (local $a2 f64)
    (local $a3 f64)
    (local $v3 f64)
    (local $v1 f64)
    (local $v2 f64)
    (local.set $x
      (if (result f64) (f64.ne (f64.sub (local.get $input) (local.get $input)) (f64.const 0.0))
        (then (f64.const 0.0))
        (else (local.get $input))
      )
    )
    (local.set $ic1 (f64.load (local.get $base)))
    (local.set $ic2 (f64.load offset=8 (local.get $base)))
    (local.set $a1 (f64.load offset=16 (local.get $base)))
    (local.set $a2 (f64.load offset=24 (local.get $base)))
    (local.set $a3 (f64.load offset=32 (local.get $base)))
    (local.set $v3 (f64.sub (local.get $x) (local.get $ic2)))
    (local.set $v1 (f64.add (f64.mul (local.get $a1) (local.get $ic1)) (f64.mul (local.get $a2) (local.get $v3))))
    (local.set $v2
      (f64.add
        (local.get $ic2)
        (f64.add (f64.mul (local.get $a2) (local.get $ic1)) (f64.mul (local.get $a3) (local.get $v3)))
      )
    )
    (if
      (i32.or
        (f64.ne (f64.sub (local.get $v1) (local.get $v1)) (f64.const 0.0))
        (f64.ne (f64.sub (local.get $v2) (local.get $v2)) (f64.const 0.0))
      )
      (then
        (f64.store (local.get $base) (f64.const 0.0))
        (f64.store offset=8 (local.get $base) (f64.const 0.0))
        (return (f64.const 0.0))
      )
    )
    (f64.store (local.get $base) (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1)))
    (f64.store offset=8 (local.get $base) (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2)))
    (local.get $v1)
  )

  ;; Allocates an inactive voice slot in [0..5] or steals round-robin via I[4].
  (func $allocVoice (result i32)
    (local $i i32)
    (local $idx i32)
    (local.set $i (i32.const 0))
    (block $break
      (loop $loop
        (br_if $break (i32.ge_u (local.get $i) (i32.const 6)))
        (if (i32.eqz (i32.load8_u (i32.add (i32.const 640) (local.get $i))))
          (then (return (local.get $i)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
    (local.set $idx (i32.load (i32.const 528)))
    (i32.store (i32.const 528) (i32.rem_u (i32.add (local.get $idx) (i32.const 1)) (i32.const 6)))
    (local.get $idx)
  )

  ;; Constant-power stereo pan write to vGainL/vGainR honoring `sampleMonoAudio` (I[3] at 524).
  (func $setVoicePan (param $slot i32) (param $pan f64)
    (local $p f64)
    (local $angle f64)
    (local $off i32)
    (if (i32.load (i32.const 524))
      (then (local.set $p (f64.const 0.0)))
      (else
        (if (f64.ne (f64.sub (local.get $pan) (local.get $pan)) (f64.const 0.0))
          (then (local.set $p (f64.const 0.0)))
          (else
            (local.set $p (f64.min (f64.const 1.0) (f64.max (f64.const -1.0) (local.get $pan))))
          )
        )
      )
    )
    (local.set $angle (f64.mul (f64.add (local.get $p) (f64.const 1.0)) (f64.const 0.7853981633974483)))
    (local.set $off (i32.shl (local.get $slot) (i32.const 2)))
    (f32.store
      (i32.add (i32.const 776) (local.get $off))
      (f32.demote_f64 (call $sinRad (f64.add (local.get $angle) (f64.const 1.5707963267948966))))
    )
    (f32.store
      (i32.add (i32.const 800) (local.get $off))
      (f32.demote_f64 (call $sinRad (local.get $angle)))
    )
  )

  ;; Schedules next thermal halite crust crackle arrival in I[5] (532).
  (func $scheduleNextCrackle
    (local $rate f64)
    (local $u f64)
    (local $samples f64)
    (local.set $rate (f64.load (i32.const 64)))
    (if (f64.le (local.get $rate) (f64.const 0.0))
      (then
        (i32.store
          (i32.const 532)
          (i32.trunc_f64_s (f64.floor (f64.add (f64.mul (f64.load (i32.const 0)) (f64.const 0.5)) (f64.const 0.5))))
        )
        (return)
      )
    )
    (local.set $u (f64.max (f64.const 0.15) (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5))))
    (local.set $samples
      (f64.floor
        (f64.add
          (f64.mul
            (f64.div (f64.load (i32.const 0)) (local.get $rate))
            (f64.add (f64.const 0.45) (f64.mul (f64.const 1.1) (local.get $u)))
          )
          (f64.const 0.5)
        )
      )
    )
    (i32.store
      (i32.const 532)
      (i32.trunc_f64_s (f64.max (f64.const 64.0) (local.get $samples)))
    )
  )

  ;; Schedules next crystalline brine chime arrival in I[6] (536).
  (func $scheduleNextChime
    (local $rate f64)
    (local $u f64)
    (local $samples f64)
    (local.set $rate (f64.load (i32.const 72)))
    (if (f64.le (local.get $rate) (f64.const 0.0))
      (then
        (i32.store
          (i32.const 536)
          (i32.trunc_f64_s (f64.floor (f64.add (f64.load (i32.const 0)) (f64.const 0.5))))
        )
        (return)
      )
    )
    (local.set $u (f64.max (f64.const 0.15) (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5))))
    (local.set $samples
      (f64.floor
        (f64.add
          (f64.mul
            (f64.div (f64.load (i32.const 0)) (local.get $rate))
            (f64.add (f64.const 0.5) (f64.mul (f64.const 1.2) (local.get $u)))
          )
          (f64.const 0.5)
        )
      )
    )
    (i32.store
      (i32.const 536)
      (i32.trunc_f64_s (f64.max (f64.const 256.0) (local.get $samples)))
    )
  )

  ;; Triggers a thermal crust crackle voice (kind 0), matching engine.ts `triggerCrustCrackle`.
  (func $triggerCrustCrackle (param $strength f64) (param $pan f64) (param $pitchScale f64)
    (local $amp f64)
    (local $pScale f64)
    (local $freq f64)
    (local $slot i32)
    (local $off i32)
    (if (i32.eqz (i32.load (i32.const 548))) (then (return)))
    (local.set $amp
      (f64.mul
        (if (result f64) (f64.gt (local.get $strength) (f64.const 0.0))
          (then (f64.min (local.get $strength) (f64.const 1.0)))
          (else (f64.const 0.0))
        )
        (f64.const 0.24)
      )
    )
    (if (f64.le (local.get $amp) (f64.const 1e-4)) (then (return)))
    (local.set $pScale (f64.min (f64.const 2.2) (f64.max (f64.const 0.5) (local.get $pitchScale))))
    (local.set $freq
      (f64.min
        (f64.const 7200.0)
        (f64.max (f64.const 800.0) (f64.mul (f64.load (i32.const 80)) (local.get $pScale)))
      )
    )
    (local.set $slot (call $allocVoice))
    (local.set $off (i32.shl (local.get $slot) (i32.const 2)))
    (i32.store8 (i32.add (i32.const 640) (local.get $slot)) (i32.const 1))
    (i32.store8 (i32.add (i32.const 648) (local.get $slot)) (i32.const 0))
    (f32.store (i32.add (i32.const 656) (local.get $off)) (f32.const 0.0))
    (f32.store (i32.add (i32.const 680) (local.get $off)) (f32.demote_f64 (local.get $freq)))
    (f32.store (i32.add (i32.const 704) (local.get $off)) (f32.demote_f64 (f64.load (i32.const 96))))
    (f32.store (i32.add (i32.const 728) (local.get $off)) (f32.demote_f64 (local.get $amp)))
    (f32.store (i32.add (i32.const 752) (local.get $off)) (f32.demote_f64 (f64.load (i32.const 104))))
    (f32.store (i32.add (i32.const 824) (local.get $off)) (f32.const 2.41))
    (call $setVoicePan (local.get $slot) (local.get $pan))
    (i32.store (i32.const 540) (i32.add (i32.load (i32.const 540)) (i32.const 1)))
  )

  ;; Triggers an ethereal brine chime voice (kind 1), matching engine.ts `triggerBrineChime`.
  (func $triggerBrineChime (param $strength f64) (param $pan f64) (param $pitchScale f64)
    (local $amp f64)
    (local $pScale f64)
    (local $freq f64)
    (local $slot i32)
    (local $off i32)
    (if (i32.eqz (i32.load (i32.const 548))) (then (return)))
    (local.set $amp
      (f64.mul
        (if (result f64) (f64.gt (local.get $strength) (f64.const 0.0))
          (then (f64.min (local.get $strength) (f64.const 1.0)))
          (else (f64.const 0.0))
        )
        (f64.const 0.19)
      )
    )
    (if (f64.le (local.get $amp) (f64.const 1e-4)) (then (return)))
    (local.set $pScale (f64.min (f64.const 2.2) (f64.max (f64.const 0.5) (local.get $pitchScale))))
    (local.set $freq
      (f64.min
        (f64.const 3600.0)
        (f64.max (f64.const 220.0) (f64.mul (f64.load (i32.const 88)) (local.get $pScale)))
      )
    )
    (local.set $slot (call $allocVoice))
    (local.set $off (i32.shl (local.get $slot) (i32.const 2)))
    (i32.store8 (i32.add (i32.const 640) (local.get $slot)) (i32.const 1))
    (i32.store8 (i32.add (i32.const 648) (local.get $slot)) (i32.const 1))
    (f32.store (i32.add (i32.const 656) (local.get $off)) (f32.const 0.0))
    (f32.store (i32.add (i32.const 680) (local.get $off)) (f32.demote_f64 (local.get $freq)))
    (f32.store (i32.add (i32.const 704) (local.get $off)) (f32.const 1.0))
    (f32.store (i32.add (i32.const 728) (local.get $off)) (f32.demote_f64 (local.get $amp)))
    (f32.store (i32.add (i32.const 752) (local.get $off)) (f32.demote_f64 (f64.load (i32.const 112))))
    (f32.store (i32.add (i32.const 824) (local.get $off)) (f32.const 1.5))
    (call $setVoicePan (local.get $slot) (local.get $pan))
    (i32.store (i32.const 544) (i32.add (i32.load (i32.const 544)) (i32.const 1)))
  )

  ;; Renders `frames` stereo samples (clamped to <= 4096) into outL (1024) & outR (17408).
  (func (export "renderBlock") (param $frames i32) (param $flushEnd i32)
    (local $n i32)
    (local $v i32)
    (local $off i32)
    (local $outOff i32)
    (local $active i32)
    (local $monoOut i32)
    (local $invSr f64)
    (local $smooth f64)
    (local $lfoInc f64)
    (local $lfoDepth f64)
    (local $tShimmer f64)
    (local $tHum f64)
    (local $tMaster f64)
    (local $tCrackleRate f64)
    (local $tChimeRate f64)
    (local $shimmerEnv f64)
    (local $humEnv f64)
    (local $masterGain f64)
    (local $lfoPhase f64)
    (local $peak f64)
    (local $mirageMod f64)
    (local $wL f64)
    (local $wR f64)
    (local $shimmerL f64)
    (local $shimmerR f64)
    (local $humL f64)
    (local $humR f64)
    (local $vSumL f64)
    (local $vSumR f64)
    (local $env f64)
    (local $freq f64)
    (local $ph f64)
    (local $ratio f64)
    (local $sig f64)
    (local $s f64)
    (local $outL f64)
    (local $outR f64)
    (local $mid f64)
    (local $aL f64)
    (local $aR f64)
    (local $u0 f64)
    (local $u1 f64)
    (local $u2 f64)
    (local $rem i32)

    (if (i32.le_s (local.get $frames) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $frames) (i32.const 4096))
      (then (local.set $frames (i32.const 4096)))
    )

    (local.set $invSr (f64.load (i32.const 8)))
    (local.set $smooth (f64.load (i32.const 16)))
    (local.set $lfoInc (f64.load (i32.const 24)))
    (local.set $lfoDepth (f64.load (i32.const 32)))
    (local.set $tShimmer (f64.load (i32.const 40)))
    (local.set $tHum (f64.load (i32.const 48)))
    (local.set $tMaster (f64.load (i32.const 56)))
    (local.set $tCrackleRate (f64.load (i32.const 64)))
    (local.set $tChimeRate (f64.load (i32.const 72)))

    (local.set $shimmerEnv (f64.load (i32.const 128)))
    (local.set $humEnv (f64.load (i32.const 136)))
    (local.set $masterGain (f64.load (i32.const 144)))
    (local.set $lfoPhase (f64.load (i32.const 152)))
    (local.set $peak (f64.load (i32.const 160)))

    (local.set $active (i32.load (i32.const 516)))
    (local.set $monoOut (i32.load (i32.const 520)))

    (local.set $n (i32.const 0))
    (block $done
      (loop $sampleLoop
        (br_if $done (i32.ge_s (local.get $n) (local.get $frames)))

        (if (local.get $active)
          (then
            (if (f64.gt (local.get $tCrackleRate) (f64.const 0.0))
              (then
                (local.set $rem (i32.sub (i32.load (i32.const 532)) (i32.const 1)))
                (i32.store (i32.const 532) (local.get $rem))
                (if (i32.le_s (local.get $rem) (i32.const 0))
                  (then
                    (local.set $u0 (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5)))
                    (local.set $u1 (call $nextNoise))
                    (local.set $u2 (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5)))
                    (call $triggerCrustCrackle
                      (f64.add (f64.const 0.35) (f64.mul (f64.const 0.5) (local.get $u0)))
                      (f64.mul (local.get $u1) (f64.const 0.88))
                      (f64.add (f64.const 0.78) (f64.mul (f64.const 0.55) (local.get $u2)))
                    )
                    (call $scheduleNextCrackle)
                  )
                )
              )
            )
            (if (f64.gt (local.get $tChimeRate) (f64.const 0.0))
              (then
                (local.set $rem (i32.sub (i32.load (i32.const 536)) (i32.const 1)))
                (i32.store (i32.const 536) (local.get $rem))
                (if (i32.le_s (local.get $rem) (i32.const 0))
                  (then
                    (local.set $u0 (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5)))
                    (local.set $u1 (call $nextNoise))
                    (local.set $u2 (f64.add (f64.mul (call $nextNoise) (f64.const 0.5)) (f64.const 0.5)))
                    (call $triggerBrineChime
                      (f64.add (f64.const 0.38) (f64.mul (f64.const 0.45) (local.get $u0)))
                      (f64.mul (local.get $u1) (f64.const 0.82))
                      (f64.add (f64.const 0.8) (f64.mul (f64.const 0.45) (local.get $u2)))
                    )
                    (call $scheduleNextChime)
                  )
                )
              )
            )
          )
        )

        (local.set $shimmerEnv
          (f64.add (local.get $shimmerEnv) (f64.mul (f64.sub (local.get $tShimmer) (local.get $shimmerEnv)) (local.get $smooth)))
        )
        (local.set $humEnv
          (f64.add (local.get $humEnv) (f64.mul (f64.sub (local.get $tHum) (local.get $humEnv)) (local.get $smooth)))
        )
        (local.set $masterGain
          (f64.add (local.get $masterGain) (f64.mul (f64.sub (local.get $tMaster) (local.get $masterGain)) (local.get $smooth)))
        )

        (local.set $mirageMod (f64.const 1.0))
        (if (f64.gt (local.get $lfoDepth) (f64.const 0.0))
          (then
            (local.set $lfoPhase (f64.add (local.get $lfoPhase) (local.get $lfoInc)))
            (if (f64.ge (local.get $lfoPhase) (f64.const 6.283185307179586))
              (then (local.set $lfoPhase (f64.sub (local.get $lfoPhase) (f64.const 6.283185307179586))))
            )
            (local.set $mirageMod
              (f64.add (f64.const 1.0) (f64.mul (local.get $lfoDepth) (call $sinRad (local.get $lfoPhase))))
            )
          )
        )

        (local.set $wL (call $nextNoise))
        (local.set $wR (call $nextNoise))
        (local.set $shimmerL
          (f64.mul
            (f64.mul (call $svfStepBand (i32.const 168) (local.get $wL)) (local.get $shimmerEnv))
            (local.get $mirageMod)
          )
        )
        (local.set $shimmerR
          (f64.mul
            (f64.mul (call $svfStepBand (i32.const 208) (local.get $wR)) (local.get $shimmerEnv))
            (local.get $mirageMod)
          )
        )
        (local.set $humL
          (f64.mul
            (call $svfStepBand
              (i32.const 248)
              (f64.add (f64.mul (local.get $wL) (f64.const 0.7)) (f64.mul (local.get $wR) (f64.const 0.3)))
            )
            (local.get $humEnv)
          )
        )
        (local.set $humR
          (f64.mul
            (call $svfStepBand
              (i32.const 288)
              (f64.add (f64.mul (local.get $wR) (f64.const 0.7)) (f64.mul (local.get $wL) (f64.const 0.3)))
            )
            (local.get $humEnv)
          )
        )

        (local.set $vSumL (f64.const 0.0))
        (local.set $vSumR (f64.const 0.0))
        (local.set $v (i32.const 0))
        (block $vDone
          (loop $vLoop
            (br_if $vDone (i32.ge_u (local.get $v) (i32.const 6)))
            (if (i32.load8_u (i32.add (i32.const 640) (local.get $v)))
              (then
                (local.set $off (i32.shl (local.get $v) (i32.const 2)))
                (local.set $env
                  (f64.mul
                    (f64.promote_f32 (f32.load (i32.add (i32.const 728) (local.get $off))))
                    (f64.promote_f32 (f32.load (i32.add (i32.const 752) (local.get $off))))
                  )
                )
                (if (f64.lt (local.get $env) (f64.const 1e-5))
                  (then
                    (i32.store8 (i32.add (i32.const 640) (local.get $v)) (i32.const 0))
                    (f32.store (i32.add (i32.const 728) (local.get $off)) (f32.const 0.0))
                  )
                  (else
                    (f32.store (i32.add (i32.const 728) (local.get $off)) (f32.demote_f64 (local.get $env)))
                    (local.set $freq
                      (f64.min
                        (f64.const 7400.0)
                        (f64.max
                          (f64.const 160.0)
                          (f64.mul
                            (f64.promote_f32 (f32.load (i32.add (i32.const 680) (local.get $off))))
                            (f64.promote_f32 (f32.load (i32.add (i32.const 704) (local.get $off))))
                          )
                        )
                      )
                    )
                    (f32.store (i32.add (i32.const 680) (local.get $off)) (f32.demote_f64 (local.get $freq)))
                    (local.set $ph
                      (f64.add
                        (f64.promote_f32 (f32.load (i32.add (i32.const 656) (local.get $off))))
                        (f64.mul (f64.mul (f64.const 6.283185307179586) (local.get $freq)) (local.get $invSr))
                      )
                    )
                    (if (f64.ge (local.get $ph) (f64.const 6.283185307179586))
                      (then (local.set $ph (f64.sub (local.get $ph) (f64.const 6.283185307179586))))
                    )
                    (f32.store (i32.add (i32.const 656) (local.get $off)) (f32.demote_f64 (local.get $ph)))
                    (local.set $ratio (f64.promote_f32 (f32.load (i32.add (i32.const 824) (local.get $off)))))
                    (if (i32.eqz (i32.load8_u (i32.add (i32.const 648) (local.get $v))))
                      (then
                        (local.set $sig
                          (f64.add
                            (f64.mul (call $sinRad (local.get $ph)) (f64.const 0.65))
                            (f64.mul (call $sinRad (f64.mul (local.get $ph) (local.get $ratio))) (f64.const 0.35))
                          )
                        )
                      )
                      (else
                        (local.set $sig
                          (f64.add
                            (f64.mul (call $sinRad (local.get $ph)) (f64.const 0.72))
                            (f64.mul (call $sinRad (f64.mul (local.get $ph) (local.get $ratio))) (f64.const 0.28))
                          )
                        )
                      )
                    )
                    (local.set $s (f64.mul (local.get $sig) (local.get $env)))
                    (local.set $vSumL
                      (f64.add
                        (local.get $vSumL)
                        (f64.mul (local.get $s) (f64.promote_f32 (f32.load (i32.add (i32.const 776) (local.get $off)))))
                      )
                    )
                    (local.set $vSumR
                      (f64.add
                        (local.get $vSumR)
                        (f64.mul (local.get $s) (f64.promote_f32 (f32.load (i32.add (i32.const 800) (local.get $off)))))
                      )
                    )
                  )
                )
              )
            )
            (local.set $v (i32.add (local.get $v) (i32.const 1)))
            (br $vLoop)
          )
        )

        (local.set $outL
          (call $softClip
            (call $flushDenormal
              (f64.mul (f64.add (f64.add (local.get $shimmerL) (local.get $humL)) (local.get $vSumL)) (local.get $masterGain))
            )
          )
        )
        (local.set $outR
          (call $softClip
            (call $flushDenormal
              (f64.mul (f64.add (f64.add (local.get $shimmerR) (local.get $humR)) (local.get $vSumR)) (local.get $masterGain))
            )
          )
        )

        (if (local.get $monoOut)
          (then
            (local.set $mid (f64.mul (f64.const 0.5) (f64.add (local.get $outL) (local.get $outR))))
            (local.set $outL (local.get $mid))
            (local.set $outR (local.get $mid))
          )
        )

        (local.set $outOff (i32.shl (local.get $n) (i32.const 2)))
        (f32.store (i32.add (i32.const 1024) (local.get $outOff)) (f32.demote_f64 (local.get $outL)))
        (f32.store (i32.add (i32.const 17408) (local.get $outOff)) (f32.demote_f64 (local.get $outR)))

        (local.set $aL (f64.abs (local.get $outL)))
        (local.set $aR (f64.abs (local.get $outR)))
        (if (f64.gt (local.get $aL) (local.get $peak)) (then (local.set $peak (local.get $aL))))
        (if (f64.gt (local.get $aR) (local.get $peak)) (then (local.set $peak (local.get $aR))))

        (local.set $n (i32.add (local.get $n) (i32.const 1)))
        (br $sampleLoop)
      )
    )

    (if (local.get $flushEnd)
      (then
        (local.set $shimmerEnv (call $flushDenormal (local.get $shimmerEnv)))
        (local.set $humEnv (call $flushDenormal (local.get $humEnv)))
        (local.set $masterGain (call $flushDenormal (local.get $masterGain)))
      )
    )

    (f64.store (i32.const 128) (local.get $shimmerEnv))
    (f64.store (i32.const 136) (local.get $humEnv))
    (f64.store (i32.const 144) (local.get $masterGain))
    (f64.store (i32.const 152) (local.get $lfoPhase))
    (f64.store (i32.const 160) (local.get $peak))
  )
)

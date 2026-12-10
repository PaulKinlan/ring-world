;; Hand-written zero-import WebAssembly DSP kernel for `packages/audio/src/obsidian-steppe/engine.ts`.
;; Static 1-page memory (65,536 B, 0 imports, 0 memory.grow), strictly <= 4,096 B compiled binary.
;;
;; Memory map (all regions disjoint, max byte 33,791 < 65,536):
;;   0..327      stateF64[0..40]  (41 x f64)
;;     0: sr, 1: invSr, 2: smooth, 3: lfoInc, 4: lfoDepth
;;     5: harpLevel, 6: humLevel, 7: masterGainTarget, 8: shardRateHz, 9: columnRateHz
;;     10: shardBaseHz, 11: columnBaseHz, 12: shardSweep, 13: shardDecay, 14: columnDecay
;;     15: harpEnv, 16: humEnv, 17: masterGain, 18: gustLfoPhase, 19: peakAbs
;;     20..24: harpSvfL (a1, a2, a3, ic1, ic2)  bytes 160..199
;;     25..29: harpSvfR (a1, a2, a3, ic1, ic2)  bytes 200..239
;;     30..34: humSvfL  (a1, a2, a3, ic1, ic2)  bytes 240..279
;;     35..39: humSvfR  (a1, a2, a3, ic1, ic2)  bytes 280..319
;;     40: sampleGain                           bytes 320..327
;;   512..551    stateI32[0..9]   (10 x i32)
;;     512: rng (u32), 516: active, 520: monoFold, 524: sampleMonoAudio, 528: nextVoice
;;     532: samplesUntilShard, 536: samplesUntilColumn, 540: shardCount, 544: columnCount
;;     548: canTrigger
;;   640..847    6-voice SoA pool (MAX_VOICES = 6)
;;     640..645: vActive (6 x u8)
;;     648..653: vKind   (6 x u8)
;;     656..679: vPhase  (6 x f32)
;;     680..703: vFreq   (6 x f32)
;;     704..727: vSweep  (6 x f32)
;;     728..751: vEnv    (6 x f32)
;;     752..775: vDecay  (6 x f32)
;;     776..799: vGainL  (6 x f32)
;;     800..823: vGainR  (6 x f32)
;;     824..847: vOvertoneRatio (6 x f32)
;;   1024..17407  outL[0..4095] (4096 x f32)
;;   17408..33791 outR[0..4095] (4096 x f32)
(module
  (memory (export "mem") 1 1)

  ;; Non-finite & denormal flush matching soundscape/dsp.ts (DENORMAL_FLOOR = 1e-20).
  (func $flushDenormal (param $x f64) (result f64)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (f64.gt (f64.abs (local.get $x)) (f64.const 1e-20))
      (then (return (local.get $x)))
    )
    (f64.const 0.0)
  )

  ;; Soft clipper matching obsidian-steppe/engine.ts (0.75 knee, 0.35 slope).
  (func $softClip (param $x f64) (result f64)
    (local $a f64)
    (local.set $a (f64.abs (local.get $x)))
    (if (f64.le (local.get $a) (f64.const 0.75))
      (then (return (local.get $x)))
    )
    (f64.div
      (local.get $x)
      (f64.add
        (f64.const 1.0)
        (f64.mul (f64.const 0.35) (f64.sub (local.get $a) (f64.const 0.75)))
      )
    )
  )

  ;; Deterministic XorShift32 PRNG producing [-1, 1), bit-exact with soundscape/dsp.ts.
  (func $rngNext (result f64)
    (local $x i32)
    (local.set $x (i32.load (i32.const 512)))
    (if (i32.eqz (local.get $x))
      (then (local.set $x (i32.const 1)))
    )
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (i32.store (i32.const 512) (local.get $x))
    (f64.sub
      (f64.mul
        (f64.convert_i32_u (local.get $x))
        (f64.const 4.656612873077392578125e-10)
      )
      (f64.const 1.0)
    )
  )

  ;; High-accuracy sin(rad) via 2*pi reduction, pi/2 symmetry fold, and degree-17 odd Horner (< 1e-13 err).
  (func $sinRad (param $rad f64) (result f64)
    (local $k f64)
    (local $x f64)
    (local $x2 f64)
    (if (f64.ne (f64.sub (local.get $rad) (local.get $rad)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $k
      (f64.floor
        (f64.add
          (f64.mul (local.get $rad) (f64.const 0.15915494309189533576888376337251))
          (f64.const 0.5)
        )
      )
    )
    (local.set $x
      (f64.sub
        (local.get $rad)
        (f64.mul (local.get $k) (f64.const 6.283185307179586476925286766559))
      )
    )
    (if (f64.gt (local.get $x) (f64.const 1.5707963267948966192313216916398))
      (then
        (local.set $x (f64.sub (f64.const 3.1415926535897932384626433832795) (local.get $x)))
      )
      (else
        (if (f64.lt (local.get $x) (f64.const -1.5707963267948966192313216916398))
          (then
            (local.set $x (f64.sub (f64.const -3.1415926535897932384626433832795) (local.get $x)))
          )
        )
      )
    )
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    ;; x * (1 + x^2 * (-1/6 + x^2 * (1/120 + x^2 * (-1/5040 + x^2 * (1/362880 + x^2 * (-1/39916800 + x^2 * (1/6227020800 + x^2 * (-1/1307674368000 + x^2 * 1/355687428096000))))))))
    (f64.mul
      (local.get $x)
      (f64.add
        (f64.const 1.0)
        (f64.mul
          (local.get $x2)
          (f64.add
            (f64.const -0.16666666666666666666666666666667)
            (f64.mul
              (local.get $x2)
              (f64.add
                (f64.const 0.008333333333333333333333333333333)
                (f64.mul
                  (local.get $x2)
                  (f64.add
                    (f64.const -0.0001984126984126984126984126984127)
                    (f64.mul
                      (local.get $x2)
                      (f64.add
                        (f64.const 2.7557319223985890652557319223986e-6)
                        (f64.mul
                          (local.get $x2)
                          (f64.add
                            (f64.const -2.5052108385441718775052108385442e-8)
                            (f64.mul
                              (local.get $x2)
                              (f64.add
                                (f64.const 1.6059043836821614599392377170155e-10)
                                (f64.mul
                                  (local.get $x2)
                                  (f64.add
                                    (f64.const -7.6471637318198164759011319857881e-13)
                                    (f64.mul
                                      (local.get $x2)
                                      (f64.const 2.8114572543455207631989455830103e-15)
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
      )
    )
  )

  ;; Zavalishin TPT SVF bandpass step, exact mirror of soundscape/dsp.ts TptSvf.stepBand.
  ;; State layout at $base: +0 a1, +8 a2, +16 a3, +24 ic1, +32 ic2.
  (func $svfStepBand (param $base i32) (param $input f64) (result f64)
    (local $x f64)
    (local $ic1 f64)
    (local $ic2 f64)
    (local $v3 f64)
    (local $v1 f64)
    (local $v2 f64)
    (local.set $x (local.get $input))
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (local.set $x (f64.const 0.0)))
    )
    (local.set $ic1 (f64.load offset=24 (local.get $base)))
    (local.set $ic2 (f64.load offset=32 (local.get $base)))
    (local.set $v3 (f64.sub (local.get $x) (local.get $ic2)))
    (local.set $v1
      (f64.add
        (f64.mul (f64.load offset=0 (local.get $base)) (local.get $ic1))
        (f64.mul (f64.load offset=8 (local.get $base)) (local.get $v3))
      )
    )
    (local.set $v2
      (f64.add
        (local.get $ic2)
        (f64.add
          (f64.mul (f64.load offset=8 (local.get $base)) (local.get $ic1))
          (f64.mul (f64.load offset=16 (local.get $base)) (local.get $v3))
        )
      )
    )
    (if
      (i32.or
        (f64.ne (f64.sub (local.get $v1) (local.get $v1)) (f64.const 0.0))
        (f64.ne (f64.sub (local.get $v2) (local.get $v2)) (f64.const 0.0))
      )
      (then
        (f64.store offset=24 (local.get $base) (f64.const 0.0))
        (f64.store offset=32 (local.get $base) (f64.const 0.0))
        (return (f64.const 0.0))
      )
    )
    (f64.store offset=24 (local.get $base) (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1)))
    (f64.store offset=32 (local.get $base) (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2)))
    (local.get $v1)
  )

  ;; Allocates voice slot 0..5 (first inactive slot, else round-robin nextVoice).
  (func $allocVoice (result i32)
    (local $i i32)
    (local $idx i32)
    (local.set $i (i32.const 0))
    (block $found
      (loop $scan
        (br_if $found (i32.ge_u (local.get $i) (i32.const 6)))
        (if (i32.eqz (i32.load8_u (i32.add (i32.const 640) (local.get $i))))
          (then (return (local.get $i)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $scan)
      )
    )
    (local.set $idx (i32.load (i32.const 528)))
    (if (i32.ge_u (local.get $idx) (i32.const 6))
      (then (local.set $idx (i32.const 0)))
    )
    (i32.store (i32.const 528) (i32.rem_u (i32.add (local.get $idx) (i32.const 1)) (i32.const 6)))
    (local.get $idx)
  )

  ;; Constant-power pan matching engine.ts #setVoicePan (uses sampleMonoAudio at byte 524, NOT monoFold).
  (func $setVoicePan (param $slot i32) (param $pan f64)
    (local $p f64)
    (local $angle f64)
    (local $off i32)
    (if (i32.ne (i32.load (i32.const 524)) (i32.const 0))
      (then (local.set $p (f64.const 0.0)))
      (else
        (local.set $p (local.get $pan))
        (if (f64.ne (f64.sub (local.get $p) (local.get $p)) (f64.const 0.0))
          (then (local.set $p (f64.const 0.0)))
          (else
            (if (f64.lt (local.get $p) (f64.const -1.0)) (then (local.set $p (f64.const -1.0))))
            (if (f64.gt (local.get $p) (f64.const 1.0)) (then (local.set $p (f64.const 1.0))))
          )
        )
      )
    )
    (local.set $angle
      (f64.mul
        (f64.add (local.get $p) (f64.const 1.0))
        (f64.const 0.78539816339744830961566084581988) ;; 0.25 * PI
      )
    )
    (local.set $off (i32.shl (local.get $slot) (i32.const 2)))
    ;; cos(angle) = sin(pi/2 - angle), sin(angle)
    (f32.store
      (i32.add (i32.const 776) (local.get $off))
      (f32.demote_f64
        (call $sinRad (f64.sub (f64.const 1.5707963267948966192313216916398) (local.get $angle)))
      )
    )
    (f32.store
      (i32.add (i32.const 800) (local.get $off))
      (f32.demote_f64 (call $sinRad (local.get $angle)))
    )
  )

  ;; Spawns autonomous vitreous shard clink (kind 0) and schedules next shard timer.
  (func $spawnShard
    (local $u0 f64)
    (local $u1 f64)
    (local $u2 f64)
    (local $strength f64)
    (local $amp f64)
    (local $pScale f64)
    (local $freq f64)
    (local $slot i32)
    (local $off i32)
    (local $rate f64)
    (local $u f64)
    (local $wait i32)

    (local.set $u0 (f64.add (f64.mul (call $rngNext) (f64.const 0.5)) (f64.const 0.5)))
    (local.set $u1 (call $rngNext))
    (local.set $u2 (f64.add (f64.mul (call $rngNext) (f64.const 0.5)) (f64.const 0.5)))

    (if (i32.ne (i32.load (i32.const 548)) (i32.const 0))
      (then
        (local.set $strength (f64.add (f64.const 0.38) (f64.mul (f64.const 0.48) (local.get $u0))))
        (if (f64.lt (local.get $strength) (f64.const 0.0)) (then (local.set $strength (f64.const 0.0))))
        (if (f64.gt (local.get $strength) (f64.const 1.0)) (then (local.set $strength (f64.const 1.0))))
        (local.set $amp (f64.mul (local.get $strength) (f64.const 0.2)))
        (if (f64.gt (local.get $amp) (f64.const 1e-4))
          (then
            (local.set $pScale (f64.add (f64.const 0.78) (f64.mul (f64.const 0.52) (local.get $u2))))
            (if (f64.lt (local.get $pScale) (f64.const 0.5)) (then (local.set $pScale (f64.const 0.5))))
            (if (f64.gt (local.get $pScale) (f64.const 2.2)) (then (local.set $pScale (f64.const 2.2))))
            (local.set $freq (f64.mul (f64.load (i32.const 80)) (local.get $pScale)))
            (if (f64.lt (local.get $freq) (f64.const 750.0)) (then (local.set $freq (f64.const 750.0))))
            (if (f64.gt (local.get $freq) (f64.const 5600.0)) (then (local.set $freq (f64.const 5600.0))))
            (local.set $slot (call $allocVoice))
            (local.set $off (i32.shl (local.get $slot) (i32.const 2)))
            (i32.store8 (i32.add (i32.const 640) (local.get $slot)) (i32.const 1))
            (i32.store8 (i32.add (i32.const 648) (local.get $slot)) (i32.const 0))
            (f32.store (i32.add (i32.const 656) (local.get $off)) (f32.const 0.0))
            (f32.store (i32.add (i32.const 680) (local.get $off)) (f32.demote_f64 (local.get $freq)))
            (f32.store (i32.add (i32.const 704) (local.get $off)) (f32.demote_f64 (f64.load (i32.const 96))))
            (f32.store (i32.add (i32.const 728) (local.get $off)) (f32.demote_f64 (local.get $amp)))
            (f32.store (i32.add (i32.const 752) (local.get $off)) (f32.demote_f64 (f64.load (i32.const 104))))
            (f32.store (i32.add (i32.const 824) (local.get $off)) (f32.const 2.76))
            (call $setVoicePan (local.get $slot) (f64.mul (local.get $u1) (f64.const 0.85)))
            (i32.store (i32.const 540) (i32.add (i32.load (i32.const 540)) (i32.const 1)))
          )
        )
      )
    )

    ;; #scheduleNextShard()
    (local.set $rate (f64.load (i32.const 64)))
    (if (f64.le (local.get $rate) (f64.const 0.0))
      (then
        (i32.store
          (i32.const 532)
          (i32.trunc_sat_f64_s (f64.floor (f64.add (f64.mul (f64.load (i32.const 0)) (f64.const 0.5)) (f64.const 0.5))))
        )
        (return)
      )
    )
    (local.set $u (f64.max (f64.const 0.15) (f64.add (f64.mul (call $rngNext) (f64.const 0.5)) (f64.const 0.5))))
    (local.set $wait
      (i32.trunc_sat_f64_s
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
    )
    (if (i32.lt_s (local.get $wait) (i32.const 64))
      (then (local.set $wait (i32.const 64)))
    )
    (i32.store (i32.const 532) (local.get $wait))
  )

  ;; Spawns autonomous basalt column resonance (kind 1) and schedules next column timer.
  (func $spawnColumn
    (local $u0 f64)
    (local $u1 f64)
    (local $u2 f64)
    (local $strength f64)
    (local $amp f64)
    (local $pScale f64)
    (local $freq f64)
    (local $slot i32)
    (local $off i32)
    (local $rate f64)
    (local $u f64)
    (local $wait i32)

    (local.set $u0 (f64.add (f64.mul (call $rngNext) (f64.const 0.5)) (f64.const 0.5)))
    (local.set $u1 (call $rngNext))
    (local.set $u2 (f64.add (f64.mul (call $rngNext) (f64.const 0.5)) (f64.const 0.5)))

    (if (i32.ne (i32.load (i32.const 548)) (i32.const 0))
      (then
        (local.set $strength (f64.add (f64.const 0.4) (f64.mul (f64.const 0.45) (local.get $u0))))
        (if (f64.lt (local.get $strength) (f64.const 0.0)) (then (local.set $strength (f64.const 0.0))))
        (if (f64.gt (local.get $strength) (f64.const 1.0)) (then (local.set $strength (f64.const 1.0))))
        (local.set $amp (f64.mul (local.get $strength) (f64.const 0.17)))
        (if (f64.gt (local.get $amp) (f64.const 1e-4))
          (then
            (local.set $pScale (f64.add (f64.const 0.75) (f64.mul (f64.const 0.5) (local.get $u2))))
            (if (f64.lt (local.get $pScale) (f64.const 0.5)) (then (local.set $pScale (f64.const 0.5))))
            (if (f64.gt (local.get $pScale) (f64.const 2.0)) (then (local.set $pScale (f64.const 2.0))))
            (local.set $freq (f64.mul (f64.load (i32.const 88)) (local.get $pScale)))
            (if (f64.lt (local.get $freq) (f64.const 110.0)) (then (local.set $freq (f64.const 110.0))))
            (if (f64.gt (local.get $freq) (f64.const 1400.0)) (then (local.set $freq (f64.const 1400.0))))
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
            (call $setVoicePan (local.get $slot) (f64.mul (local.get $u1) (f64.const 0.85)))
            (i32.store (i32.const 544) (i32.add (i32.load (i32.const 544)) (i32.const 1)))
          )
        )
      )
    )

    ;; #scheduleNextColumn()
    (local.set $rate (f64.load (i32.const 72)))
    (if (f64.le (local.get $rate) (f64.const 0.0))
      (then
        (i32.store
          (i32.const 536)
          (i32.trunc_sat_f64_s (f64.floor (f64.add (f64.mul (f64.load (i32.const 0)) (f64.const 1.2)) (f64.const 0.5))))
        )
        (return)
      )
    )
    (local.set $u (f64.max (f64.const 0.15) (f64.add (f64.mul (call $rngNext) (f64.const 0.5)) (f64.const 0.5))))
    (local.set $wait
      (i32.trunc_sat_f64_s
        (f64.floor
          (f64.add
            (f64.mul
              (f64.div (f64.load (i32.const 0)) (local.get $rate))
              (f64.add (f64.const 0.5) (f64.mul (f64.const 1.25) (local.get $u)))
            )
            (f64.const 0.5)
          )
        )
      )
    )
    (if (i32.lt_s (local.get $wait) (i32.const 256))
      (then (local.set $wait (i32.const 256)))
    )
    (i32.store (i32.const 536) (local.get $wait))
  )

  ;; Renders `frames` (clamped to [0, 4096]) stereo samples into outL (1024..) and outR (17408..).
  (func (export "renderBlock") (param $frames i32) (param $flushEnd i32)
    (local $n i32)
    (local $v i32)
    (local $vOff i32)
    (local $outOff i32)
    (local $active i32)
    (local $monoFold i32)
    (local $invSr f64)
    (local $smooth f64)
    (local $lfoInc f64)
    (local $lfoDepth f64)
    (local $harpTarget f64)
    (local $humTarget f64)
    (local $masterTarget f64)
    (local $shardRate f64)
    (local $columnRate f64)
    (local $harpEnv f64)
    (local $humEnv f64)
    (local $masterGain f64)
    (local $gustPhase f64)
    (local $peak f64)
    (local $gustMod f64)
    (local $wL f64)
    (local $wR f64)
    (local $harpL f64)
    (local $harpR f64)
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
    (local $m f64)
    (local $aL f64)
    (local $aR f64)
    (local $timer i32)

    (if (i32.le_s (local.get $frames) (i32.const 0))
      (then (return))
    )
    (if (i32.gt_s (local.get $frames) (i32.const 4096))
      (then (local.set $frames (i32.const 4096)))
    )

    (local.set $invSr (f64.load (i32.const 8)))
    (local.set $smooth (f64.load (i32.const 16)))
    (local.set $lfoInc (f64.load (i32.const 24)))
    (local.set $lfoDepth (f64.load (i32.const 32)))
    (local.set $harpTarget (f64.load (i32.const 40)))
    (local.set $humTarget (f64.load (i32.const 48)))
    (local.set $masterTarget (f64.load (i32.const 56)))
    (local.set $shardRate (f64.load (i32.const 64)))
    (local.set $columnRate (f64.load (i32.const 72)))
    (local.set $harpEnv (f64.load (i32.const 120)))
    (local.set $humEnv (f64.load (i32.const 128)))
    (local.set $masterGain (f64.load (i32.const 136)))
    (local.set $gustPhase (f64.load (i32.const 144)))
    (local.set $peak (f64.load (i32.const 152)))
    (local.set $active (i32.load (i32.const 516)))
    (local.set $monoFold (i32.load (i32.const 520)))

    (local.set $n (i32.const 0))
    (block $done
      (loop $sampleLoop
        (br_if $done (i32.ge_s (local.get $n) (local.get $frames)))

        (if (i32.ne (local.get $active) (i32.const 0))
          (then
            (if (f64.gt (local.get $shardRate) (f64.const 0.0))
              (then
                (local.set $timer (i32.sub (i32.load (i32.const 532)) (i32.const 1)))
                (i32.store (i32.const 532) (local.get $timer))
                (if (i32.le_s (local.get $timer) (i32.const 0))
                  (then (call $spawnShard))
                )
              )
            )
            (if (f64.gt (local.get $columnRate) (f64.const 0.0))
              (then
                (local.set $timer (i32.sub (i32.load (i32.const 536)) (i32.const 1)))
                (i32.store (i32.const 536) (local.get $timer))
                (if (i32.le_s (local.get $timer) (i32.const 0))
                  (then (call $spawnColumn))
                )
              )
            )
          )
        )

        (local.set $harpEnv
          (f64.add (local.get $harpEnv) (f64.mul (f64.sub (local.get $harpTarget) (local.get $harpEnv)) (local.get $smooth)))
        )
        (local.set $humEnv
          (f64.add (local.get $humEnv) (f64.mul (f64.sub (local.get $humTarget) (local.get $humEnv)) (local.get $smooth)))
        )
        (local.set $masterGain
          (f64.add (local.get $masterGain) (f64.mul (f64.sub (local.get $masterTarget) (local.get $masterGain)) (local.get $smooth)))
        )

        (local.set $gustMod (f64.const 1.0))
        (if (f64.gt (local.get $lfoDepth) (f64.const 0.0))
          (then
            (local.set $gustPhase (f64.add (local.get $gustPhase) (local.get $lfoInc)))
            (if (f64.ge (local.get $gustPhase) (f64.const 6.283185307179586476925286766559))
              (then (local.set $gustPhase (f64.sub (local.get $gustPhase) (f64.const 6.283185307179586476925286766559))))
            )
            (local.set $gustMod
              (f64.add (f64.const 1.0) (f64.mul (local.get $lfoDepth) (call $sinRad (local.get $gustPhase))))
            )
          )
        )

        (local.set $wL (call $rngNext))
        (local.set $wR (call $rngNext))
        (local.set $harpL
          (f64.mul
            (f64.mul (call $svfStepBand (i32.const 160) (local.get $wL)) (local.get $harpEnv))
            (local.get $gustMod)
          )
        )
        (local.set $harpR
          (f64.mul
            (f64.mul (call $svfStepBand (i32.const 200) (local.get $wR)) (local.get $harpEnv))
            (local.get $gustMod)
          )
        )
        (local.set $humL
          (f64.mul
            (call $svfStepBand
              (i32.const 240)
              (f64.add (f64.mul (local.get $wL) (f64.const 0.7)) (f64.mul (local.get $wR) (f64.const 0.3)))
            )
            (local.get $humEnv)
          )
        )
        (local.set $humR
          (f64.mul
            (call $svfStepBand
              (i32.const 280)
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
            (if (i32.ne (i32.load8_u (i32.add (i32.const 640) (local.get $v))) (i32.const 0))
              (then
                (local.set $vOff (i32.shl (local.get $v) (i32.const 2)))
                (local.set $env
                  (f64.mul
                    (f64.promote_f32 (f32.load (i32.add (i32.const 728) (local.get $vOff))))
                    (f64.promote_f32 (f32.load (i32.add (i32.const 752) (local.get $vOff))))
                  )
                )
                (if (f64.lt (local.get $env) (f64.const 1e-5))
                  (then
                    (i32.store8 (i32.add (i32.const 640) (local.get $v)) (i32.const 0))
                    (f32.store (i32.add (i32.const 728) (local.get $vOff)) (f32.const 0.0))
                  )
                  (else
                    (f32.store (i32.add (i32.const 728) (local.get $vOff)) (f32.demote_f64 (local.get $env)))
                    (local.set $freq
                      (f64.min
                        (f64.const 6400.0)
                        (f64.max
                          (f64.const 80.0)
                          (f64.mul
                            (f64.promote_f32 (f32.load (i32.add (i32.const 680) (local.get $vOff))))
                            (f64.promote_f32 (f32.load (i32.add (i32.const 704) (local.get $vOff))))
                          )
                        )
                      )
                    )
                    (f32.store (i32.add (i32.const 680) (local.get $vOff)) (f32.demote_f64 (local.get $freq)))
                    (local.set $ph
                      (f64.add
                        (f64.promote_f32 (f32.load (i32.add (i32.const 656) (local.get $vOff))))
                        (f64.mul
                          (f64.mul (f64.const 6.283185307179586476925286766559) (local.get $freq))
                          (local.get $invSr)
                        )
                      )
                    )
                    (if (f64.ge (local.get $ph) (f64.const 6.283185307179586476925286766559))
                      (then (local.set $ph (f64.sub (local.get $ph) (f64.const 6.283185307179586476925286766559))))
                    )
                    (f32.store (i32.add (i32.const 656) (local.get $vOff)) (f32.demote_f64 (local.get $ph)))

                    (local.set $ratio (f64.promote_f32 (f32.load (i32.add (i32.const 824) (local.get $vOff)))))
                    (if (i32.eqz (i32.load8_u (i32.add (i32.const 648) (local.get $v))))
                      (then
                        (local.set $sig
                          (f64.add
                            (f64.mul (call $sinRad (local.get $ph)) (f64.const 0.68))
                            (f64.mul (call $sinRad (f64.mul (local.get $ph) (local.get $ratio))) (f64.const 0.32))
                          )
                        )
                      )
                      (else
                        (local.set $sig
                          (f64.add
                            (f64.mul (call $sinRad (local.get $ph)) (f64.const 0.78))
                            (f64.mul (call $sinRad (f64.mul (local.get $ph) (local.get $ratio))) (f64.const 0.22))
                          )
                        )
                      )
                    )
                    (local.set $s (f64.mul (local.get $sig) (local.get $env)))
                    (local.set $vSumL
                      (f64.add
                        (local.get $vSumL)
                        (f64.mul (local.get $s) (f64.promote_f32 (f32.load (i32.add (i32.const 776) (local.get $vOff)))))
                      )
                    )
                    (local.set $vSumR
                      (f64.add
                        (local.get $vSumR)
                        (f64.mul (local.get $s) (f64.promote_f32 (f32.load (i32.add (i32.const 800) (local.get $vOff)))))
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
              (f64.mul
                (f64.add (f64.add (local.get $harpL) (local.get $humL)) (local.get $vSumL))
                (local.get $masterGain)
              )
            )
          )
        )
        (local.set $outR
          (call $softClip
            (call $flushDenormal
              (f64.mul
                (f64.add (f64.add (local.get $harpR) (local.get $humR)) (local.get $vSumR))
                (local.get $masterGain)
              )
            )
          )
        )

        (if (i32.ne (local.get $monoFold) (i32.const 0))
          (then
            (local.set $m (f64.mul (f64.const 0.5) (f64.add (local.get $outL) (local.get $outR))))
            (local.set $outL (local.get $m))
            (local.set $outR (local.get $m))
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

    (if (i32.ne (local.get $flushEnd) (i32.const 0))
      (then
        (local.set $harpEnv (call $flushDenormal (local.get $harpEnv)))
        (local.set $humEnv (call $flushDenormal (local.get $humEnv)))
        (local.set $masterGain (call $flushDenormal (local.get $masterGain)))
      )
    )

    (f64.store (i32.const 120) (local.get $harpEnv))
    (f64.store (i32.const 128) (local.get $humEnv))
    (f64.store (i32.const 136) (local.get $masterGain))
    (f64.store (i32.const 144) (local.get $gustPhase))
    (f64.store (i32.const 152) (local.get $peak))
  )
)

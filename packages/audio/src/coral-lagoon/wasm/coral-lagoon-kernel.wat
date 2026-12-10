;; Zero-import WebAssembly AudioWorklet DSP Kernel for `packages/audio/src/coral-lagoon`
;; (`arcward-coral-lagoon`, shallow lagoon surf wash, resonant sub-swell, snapping-shrimp
;; cavitation crackles, and rising-pitch Minnaert reef bubble pops).
;;
;; Single static 64 KiB page (0 memory.grow, 0 imports, <= 4,096 B compiled binary).
;; Static memory layout (65,536 B total):
;;   0..327       f64[41]      scalar params, envelopes, peakAbs, and 4x TptSvf (ic1,ic2,a1,a2,a3)
;;   512..551     i32[10]      rng, timers, nextVoice, counts, active/mono/trigger flags
;;   640..663     i32[6]       vActive
;;   664..687     i32[6]       vKind (0 = shrimp, 1 = bubble)
;;   688..711     f32[6]       vPhase
;;   712..735     f32[6]       vFreq
;;   736..759     f32[6]       vSweep
;;   760..783     f32[6]       vEnv
;;   784..807     f32[6]       vDecay
;;   808..831     f32[6]       vGainL
;;   832..855     f32[6]       vGainR
;;   856..879     f32[6]       vOvertoneRatio
;;   1024..17407  f32[4096]    outL
;;   17408..33791 f32[4096]    outR

(module
  (memory (export "mem") 1 1)

  (global $Z f64 (f64.const 0.0))
  (global $ONE f64 (f64.const 1.0))
  (global $HALF f64 (f64.const 0.5))
  (global $TWO f64 (f64.const 2.0))
  (global $PI f64 (f64.const 3.141592653589793))
  (global $TWO_PI f64 (f64.const 6.283185307179586))
  (global $HALF_PI f64 (f64.const 1.5707963267948966))
  (global $DENORM f64 (f64.const 1e-20))

  (func $flush (param $x f64) (result f64)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (global.get $Z))
      (then (return (global.get $Z)))
    )
    (if (f64.le (f64.abs (local.get $x)) (global.get $DENORM))
      (then (return (global.get $Z)))
    )
    (local.get $x)
  )

  (func $soft_clip (param $x f64) (result f64)
    (local $a f64)
    (local.set $a (f64.abs (local.get $x)))
    (if (f64.le (local.get $a) (f64.const 0.75))
      (then (return (local.get $x)))
    )
    (f64.div (local.get $x) (f64.add (global.get $ONE) (f64.mul (f64.const 0.35) (f64.sub (local.get $a) (f64.const 0.75)))))
  )

  ;; High-accuracy sin(x) (< 1e-11 error for all finite x) via range reduction to [-PI/2, PI/2] + 8-term odd poly.
  (func $sin (param $x f64) (result f64)
    (local $r f64) (local $r2 f64) (local $p f64)
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (global.get $TWO_PI) (f64.floor (f64.div (f64.add (local.get $x) (global.get $PI)) (global.get $TWO_PI))))
      )
    )
    (if (f64.gt (local.get $r) (global.get $HALF_PI))
      (then (local.set $r (f64.sub (global.get $PI) (local.get $r))))
      (else
        (if (f64.lt (local.get $r) (f64.neg (global.get $HALF_PI)))
          (then (local.set $r (f64.sub (f64.neg (global.get $PI)) (local.get $r))))
        )
      )
    )
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $p (f64.add (f64.const 1.6059043836821613e-10) (f64.mul (local.get $r2) (f64.const -7.647163731819816e-13))))
    (local.set $p (f64.add (f64.const -2.505210838544172e-8) (f64.mul (local.get $r2) (local.get $p))))
    (local.set $p (f64.add (f64.const 2.7557319223985893e-6) (f64.mul (local.get $r2) (local.get $p))))
    (local.set $p (f64.add (f64.const -1.984126984126984e-4) (f64.mul (local.get $r2) (local.get $p))))
    (local.set $p (f64.add (f64.const 8.333333333333333e-3) (f64.mul (local.get $r2) (local.get $p))))
    (local.set $p (f64.add (f64.const -1.6666666666666666e-1) (f64.mul (local.get $r2) (local.get $p))))
    (f64.mul (local.get $r) (f64.add (global.get $ONE) (f64.mul (local.get $r2) (local.get $p))))
  )

  ;; Bit-exact XorShift32.next() matching packages/audio/src/soundscape/dsp.ts.
  (func $rng_next (result f64)
    (local $x i32)
    (local.set $x (i32.load offset=512 (i32.const 0)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (i32.store offset=512 (i32.const 0) (local.get $x))
    (f64.sub (f64.div (f64.convert_i32_u (local.get $x)) (f64.const 2147483648.0)) (global.get $ONE))
  )

  ;; Bit-exact TptSvf.stepBand at byte base $ptr (ic1, ic2, a1, a2, a3).
  (func $svf_band (param $ptr i32) (param $in f64) (result f64)
    (local $ic1 f64) (local $ic2 f64) (local $a2 f64) (local $v3 f64) (local $v1 f64) (local $v2 f64)
    (local.set $ic1 (f64.load offset=0 (local.get $ptr)))
    (local.set $ic2 (f64.load offset=8 (local.get $ptr)))
    (local.set $a2 (f64.load offset=24 (local.get $ptr)))
    (local.set $v3 (f64.sub (local.get $in) (local.get $ic2)))
    (local.set $v1 (f64.add (f64.mul (f64.load offset=16 (local.get $ptr)) (local.get $ic1)) (f64.mul (local.get $a2) (local.get $v3))))
    (local.set $v2 (f64.add (f64.add (local.get $ic2) (f64.mul (local.get $a2) (local.get $ic1))) (f64.mul (f64.load offset=32 (local.get $ptr)) (local.get $v3))))
    (if (i32.or (f64.ne (f64.sub (local.get $v1) (local.get $v1)) (global.get $Z)) (f64.ne (f64.sub (local.get $v2) (local.get $v2)) (global.get $Z)))
      (then
        (f64.store offset=0 (local.get $ptr) (global.get $Z))
        (f64.store offset=8 (local.get $ptr) (global.get $Z))
        (return (global.get $Z))
      )
    )
    (f64.store offset=0 (local.get $ptr) (f64.sub (f64.mul (global.get $TWO) (local.get $v1)) (local.get $ic1)))
    (f64.store offset=8 (local.get $ptr) (f64.sub (f64.mul (global.get $TWO) (local.get $v2)) (local.get $ic2)))
    (local.get $v1)
  )

  ;; Allocates first inactive voice slot [0..5] or steals round-robin via nextVoice.
  (func $alloc_voice (result i32)
    (local $i i32) (local $idx i32)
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
    (local.set $idx (i32.load offset=524 (i32.const 0)))
    (i32.store offset=524 (i32.const 0) (i32.rem_u (i32.add (local.get $idx) (i32.const 1)) (i32.const 6)))
    (local.get $idx)
  )

  ;; Spawns either snapping-shrimp (kind=0) or reef bubble (kind=1) transient voice.
  (func $spawn_voice (param $kind i32) (param $strength f64) (param $pan f64) (param $pScale f64)
    (local $amp f64) (local $freq f64) (local $slot i32) (local $off i32) (local $p f64) (local $ang f64)
    (if (i32.eqz (i32.load offset=548 (i32.const 0))) (then (return)))
    (local.set $amp
      (f64.mul
        (f64.min (global.get $ONE) (f64.max (global.get $Z) (local.get $strength)))
        (select (f64.const 0.19) (f64.const 0.18) (i32.eqz (local.get $kind)))
      )
    )
    (if (f64.le (local.get $amp) (f64.const 1e-4)) (then (return)))
    (local.set $pScale (f64.min (global.get $TWO) (f64.max (global.get $HALF) (local.get $pScale))))
    (if (i32.eqz (local.get $kind))
      (then
        (local.set $freq (f64.min (f64.const 6800.0) (f64.max (f64.const 1200.0) (f64.mul (f64.load offset=80 (i32.const 0)) (local.get $pScale)))))
      )
      (else
        (local.set $freq (f64.min (f64.const 1800.0) (f64.max (f64.const 180.0) (f64.mul (f64.load offset=88 (i32.const 0)) (local.get $pScale)))))
      )
    )
    (local.set $slot (call $alloc_voice))
    (local.set $off (i32.shl (local.get $slot) (i32.const 2)))
    (i32.store offset=640 (local.get $off) (i32.const 1))
    (i32.store offset=664 (local.get $off) (local.get $kind))
    (f32.store offset=688 (local.get $off) (f32.const 0.0))
    (f32.store offset=712 (local.get $off) (f32.demote_f64 (local.get $freq)))
    (f32.store offset=760 (local.get $off) (f32.demote_f64 (local.get $amp)))
    (if (i32.eqz (local.get $kind))
      (then
        (f32.store offset=736 (local.get $off) (f32.demote_f64 (f64.load offset=96 (i32.const 0))))
        (f32.store offset=784 (local.get $off) (f32.demote_f64 (f64.load offset=104 (i32.const 0))))
        (f32.store offset=856 (local.get $off) (f32.const 2.38))
        (i32.store offset=528 (i32.const 0) (i32.add (i32.load offset=528 (i32.const 0)) (i32.const 1)))
      )
      (else
        (f32.store offset=736 (local.get $off) (f32.demote_f64 (f64.load offset=112 (i32.const 0))))
        (f32.store offset=784 (local.get $off) (f32.demote_f64 (f64.load offset=120 (i32.const 0))))
        (f32.store offset=856 (local.get $off) (f32.const 2.0))
        (i32.store offset=532 (i32.const 0) (i32.add (i32.load offset=532 (i32.const 0)) (i32.const 1)))
      )
    )
    (local.set $p
      (select
        (global.get $Z)
        (f64.min (global.get $ONE) (f64.max (f64.const -1.0) (local.get $pan)))
        (i32.load offset=544 (i32.const 0))
      )
    )
    (local.set $ang (f64.mul (f64.mul (f64.add (local.get $p) (global.get $ONE)) (f64.const 0.25)) (global.get $PI)))
    (f32.store offset=808 (local.get $off) (f32.demote_f64 (call $sin (f64.add (local.get $ang) (global.get $HALF_PI)))))
    (f32.store offset=832 (local.get $off) (f32.demote_f64 (call $sin (local.get $ang))))
  )

  ;; Schedules next transient inter-arrival timer in samples.
  (func $schedule_next (param $rate f64) (param $minSamp i32) (result i32)
    (local $u f64) (local $mean f64) (local $n i32)
    (if (f64.le (local.get $rate) (global.get $Z))
      (then (return (i32.trunc_f64_s (f64.floor (f64.add (f64.mul (f64.load offset=0 (i32.const 0)) (global.get $HALF)) (global.get $HALF))))))
    )
    (local.set $u (f64.max (f64.const 0.15) (f64.add (f64.mul (call $rng_next) (global.get $HALF)) (global.get $HALF))))
    (local.set $mean (f64.div (f64.load offset=0 (i32.const 0)) (local.get $rate)))
    (local.set $n
      (i32.trunc_f64_s
        (f64.floor
          (f64.add
            (f64.mul (local.get $mean) (f64.add (f64.const 0.45) (f64.mul (f64.const 1.1) (local.get $u))))
            (global.get $HALF)
          )
        )
      )
    )
    (select (local.get $minSamp) (local.get $n) (i32.lt_s (local.get $n) (local.get $minSamp)))
  )

  ;; Renders up to 4,096 stereo frames into outL [1024..17407] and outR [17408..33791].
  (func (export "renderBlock") (param $frames i32) (param $flushEnd i32)
    (local $n i32) (local $v i32) (local $vOff i32) (local $pOff i32)
    (local $active i32) (local $mono i32) (local $tShrimp i32) (local $tBubble i32)
    (local $invSr f64) (local $smooth f64) (local $lfoInc f64) (local $lfoDepth f64)
    (local $tSurf f64) (local $tSwell f64) (local $tMaster f64)
    (local $shrimpRate f64) (local $bubbleRate f64)
    (local $surfEnv f64) (local $swellEnv f64) (local $masterGain f64) (local $lfoPhase f64) (local $peak f64)
    (local $u0 f64) (local $u1 f64) (local $u2 f64)
    (local $waveMod f64) (local $wL f64) (local $wR f64)
    (local $surfL f64) (local $surfR f64) (local $swellL f64) (local $swellR f64)
    (local $vSumL f64) (local $vSumR f64)
    (local $env f64) (local $freq f64) (local $ph f64) (local $ratio f64) (local $sig f64) (local $s f64)
    (local $outL f64) (local $outR f64) (local $m f64)

    (if (i32.le_s (local.get $frames) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $frames) (i32.const 4096))
      (then (local.set $frames (i32.const 4096)))
    )

    (local.set $invSr (f64.load offset=8 (i32.const 0)))
    (local.set $smooth (f64.load offset=16 (i32.const 0)))
    (local.set $lfoInc (f64.load offset=24 (i32.const 0)))
    (local.set $lfoDepth (f64.load offset=32 (i32.const 0)))
    (local.set $tSurf (f64.load offset=40 (i32.const 0)))
    (local.set $tSwell (f64.load offset=48 (i32.const 0)))
    (local.set $tMaster (f64.load offset=56 (i32.const 0)))
    (local.set $shrimpRate (f64.load offset=64 (i32.const 0)))
    (local.set $bubbleRate (f64.load offset=72 (i32.const 0)))

    (local.set $surfEnv (f64.load offset=128 (i32.const 0)))
    (local.set $swellEnv (f64.load offset=136 (i32.const 0)))
    (local.set $masterGain (f64.load offset=144 (i32.const 0)))
    (local.set $lfoPhase (f64.load offset=152 (i32.const 0)))
    (local.set $peak (f64.load offset=160 (i32.const 0)))

    (local.set $tShrimp (i32.load offset=516 (i32.const 0)))
    (local.set $tBubble (i32.load offset=520 (i32.const 0)))
    (local.set $active (i32.load offset=536 (i32.const 0)))
    (local.set $mono (i32.load offset=540 (i32.const 0)))

    (block $done
      (loop $frame_loop
        (br_if $done (i32.ge_s (local.get $n) (local.get $frames)))

        (if (local.get $active)
          (then
            (if (f64.gt (local.get $shrimpRate) (global.get $Z))
              (then
                (local.set $tShrimp (i32.sub (local.get $tShrimp) (i32.const 1)))
                (if (i32.le_s (local.get $tShrimp) (i32.const 0))
                  (then
                    (local.set $u0 (f64.add (f64.mul (call $rng_next) (global.get $HALF)) (global.get $HALF)))
                    (local.set $u1 (call $rng_next))
                    (local.set $u2 (f64.add (f64.mul (call $rng_next) (global.get $HALF)) (global.get $HALF)))
                    (call $spawn_voice (i32.const 0)
                      (f64.add (f64.const 0.32) (f64.mul (f64.const 0.52) (local.get $u0)))
                      (f64.mul (local.get $u1) (f64.const 0.9))
                      (f64.add (f64.const 0.78) (f64.mul (global.get $HALF) (local.get $u2)))
                    )
                    (local.set $tShrimp (call $schedule_next (local.get $shrimpRate) (i32.const 256)))
                  )
                )
              )
            )
            (if (f64.gt (local.get $bubbleRate) (global.get $Z))
              (then
                (local.set $tBubble (i32.sub (local.get $tBubble) (i32.const 1)))
                (if (i32.le_s (local.get $tBubble) (i32.const 0))
                  (then
                    (local.set $u0 (f64.add (f64.mul (call $rng_next) (global.get $HALF)) (global.get $HALF)))
                    (local.set $u1 (call $rng_next))
                    (local.set $u2 (f64.add (f64.mul (call $rng_next) (global.get $HALF)) (global.get $HALF)))
                    (call $spawn_voice (i32.const 1)
                      (f64.add (f64.const 0.35) (f64.mul (f64.const 0.48) (local.get $u0)))
                      (f64.mul (local.get $u1) (f64.const 0.85))
                      (f64.add (f64.const 0.75) (f64.mul (f64.const 0.55) (local.get $u2)))
                    )
                    (local.set $tBubble (call $schedule_next (local.get $bubbleRate) (i32.const 512)))
                  )
                )
              )
            )
          )
        )

        (local.set $surfEnv (f64.add (local.get $surfEnv) (f64.mul (f64.sub (local.get $tSurf) (local.get $surfEnv)) (local.get $smooth))))
        (local.set $swellEnv (f64.add (local.get $swellEnv) (f64.mul (f64.sub (local.get $tSwell) (local.get $swellEnv)) (local.get $smooth))))
        (local.set $masterGain (f64.add (local.get $masterGain) (f64.mul (f64.sub (local.get $tMaster) (local.get $masterGain)) (local.get $smooth))))

        (local.set $waveMod (global.get $ONE))
        (if (f64.gt (local.get $lfoDepth) (global.get $Z))
          (then
            (local.set $lfoPhase (f64.add (local.get $lfoPhase) (local.get $lfoInc)))
            (if (f64.ge (local.get $lfoPhase) (global.get $TWO_PI))
              (then (local.set $lfoPhase (f64.sub (local.get $lfoPhase) (global.get $TWO_PI))))
            )
            (local.set $waveMod (f64.add (global.get $ONE) (f64.mul (local.get $lfoDepth) (call $sin (local.get $lfoPhase)))))
          )
        )

        (local.set $wL (call $rng_next))
        (local.set $wR (call $rng_next))
        (local.set $surfL (f64.mul (f64.mul (call $svf_band (i32.const 168) (local.get $wL)) (local.get $surfEnv)) (local.get $waveMod)))
        (local.set $surfR (f64.mul (f64.mul (call $svf_band (i32.const 208) (local.get $wR)) (local.get $surfEnv)) (local.get $waveMod)))
        (local.set $swellL (f64.mul (call $svf_band (i32.const 248) (f64.add (f64.mul (local.get $wL) (f64.const 0.65)) (f64.mul (local.get $wR) (f64.const 0.35)))) (local.get $swellEnv)))
        (local.set $swellR (f64.mul (call $svf_band (i32.const 288) (f64.add (f64.mul (local.get $wR) (f64.const 0.65)) (f64.mul (local.get $wL) (f64.const 0.35)))) (local.get $swellEnv)))

        (local.set $vSumL (global.get $Z))
        (local.set $vSumR (global.get $Z))
        (local.set $v (i32.const 0))
        (block $v_done
          (loop $v_loop
            (br_if $v_done (i32.ge_s (local.get $v) (i32.const 6)))
            (local.set $vOff (i32.shl (local.get $v) (i32.const 2)))
            (if (i32.load offset=640 (local.get $vOff))
              (then
                (local.set $env (f64.mul (f64.promote_f32 (f32.load offset=760 (local.get $vOff))) (f64.promote_f32 (f32.load offset=784 (local.get $vOff)))))
                (if (f64.lt (local.get $env) (f64.const 1e-5))
                  (then
                    (i32.store offset=640 (local.get $vOff) (i32.const 0))
                    (f32.store offset=760 (local.get $vOff) (f32.const 0.0))
                  )
                  (else
                    (f32.store offset=760 (local.get $vOff) (f32.demote_f64 (local.get $env)))
                    (local.set $freq
                      (f64.min (f64.const 7400.0)
                        (f64.max (f64.const 120.0)
                          (f64.mul (f64.promote_f32 (f32.load offset=712 (local.get $vOff))) (f64.promote_f32 (f32.load offset=736 (local.get $vOff))))
                        )
                      )
                    )
                    (f32.store offset=712 (local.get $vOff) (f32.demote_f64 (local.get $freq)))
                    (local.set $ph (f64.add (f64.promote_f32 (f32.load offset=688 (local.get $vOff))) (f64.mul (f64.mul (global.get $TWO_PI) (local.get $freq)) (local.get $invSr))))
                    (if (f64.ge (local.get $ph) (global.get $TWO_PI))
                      (then (local.set $ph (f64.sub (local.get $ph) (global.get $TWO_PI))))
                    )
                    (f32.store offset=688 (local.get $vOff) (f32.demote_f64 (local.get $ph)))
                    (local.set $ratio (f64.promote_f32 (f32.load offset=856 (local.get $vOff))))
                    (if (i32.eqz (i32.load offset=664 (local.get $vOff)))
                      (then
                        (local.set $sig (f64.add (f64.mul (call $sin (local.get $ph)) (f64.const 0.62)) (f64.mul (call $sin (f64.mul (local.get $ph) (local.get $ratio))) (f64.const 0.38))))
                      )
                      (else
                        (local.set $sig (f64.add (f64.mul (call $sin (local.get $ph)) (f64.const 0.84)) (f64.mul (call $sin (f64.mul (local.get $ph) (local.get $ratio))) (f64.const 0.16))))
                      )
                    )
                    (local.set $s (f64.mul (local.get $sig) (local.get $env)))
                    (local.set $vSumL (f64.add (local.get $vSumL) (f64.mul (local.get $s) (f64.promote_f32 (f32.load offset=808 (local.get $vOff))))))
                    (local.set $vSumR (f64.add (local.get $vSumR) (f64.mul (local.get $s) (f64.promote_f32 (f32.load offset=832 (local.get $vOff))))))
                  )
                )
              )
            )
            (local.set $v (i32.add (local.get $v) (i32.const 1)))
            (br $v_loop)
          )
        )

        (local.set $outL (call $soft_clip (call $flush (f64.mul (f64.add (f64.add (local.get $surfL) (local.get $swellL)) (local.get $vSumL)) (local.get $masterGain)))))
        (local.set $outR (call $soft_clip (call $flush (f64.mul (f64.add (f64.add (local.get $surfR) (local.get $swellR)) (local.get $vSumR)) (local.get $masterGain)))))
        (if (local.get $mono)
          (then
            (local.set $m (f64.mul (global.get $HALF) (f64.add (local.get $outL) (local.get $outR))))
            (local.set $outL (local.get $m))
            (local.set $outR (local.get $m))
          )
        )

        (local.set $pOff (i32.shl (local.get $n) (i32.const 2)))
        (f32.store offset=1024 (local.get $pOff) (f32.demote_f64 (local.get $outL)))
        (f32.store offset=17408 (local.get $pOff) (f32.demote_f64 (local.get $outR)))
        (local.set $peak (f64.max (local.get $peak) (f64.max (f64.abs (local.get $outL)) (f64.abs (local.get $outR)))))

        (local.set $n (i32.add (local.get $n) (i32.const 1)))
        (br $frame_loop)
      )
    )

    (if (local.get $flushEnd)
      (then
        (local.set $surfEnv (call $flush (local.get $surfEnv)))
        (local.set $swellEnv (call $flush (local.get $swellEnv)))
        (local.set $masterGain (call $flush (local.get $masterGain)))
      )
    )
    (f64.store offset=128 (i32.const 0) (local.get $surfEnv))
    (f64.store offset=136 (i32.const 0) (local.get $swellEnv))
    (f64.store offset=144 (i32.const 0) (local.get $masterGain))
    (f64.store offset=152 (i32.const 0) (local.get $lfoPhase))
    (f64.store offset=160 (i32.const 0) (local.get $peak))
    (i32.store offset=516 (i32.const 0) (local.get $tShrimp))
    (i32.store offset=520 (i32.const 0) (local.get $tBubble))
  )
)

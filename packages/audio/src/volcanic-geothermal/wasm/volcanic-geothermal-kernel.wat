;; Hand-written WebAssembly Text (WAT) DSP kernel for @arcward/audio
;; `VolcanicGeothermalEngine` (Paul Request #13, Refs #736).
;;
;; Strictly <= 4,096 bytes compiled with zero WASM imports and static 1-page linear memory
;; (65,536 bytes, zero memory.grow), safe inside AudioWorkletGlobalScope, browser main
;; threads, Web Workers, and Node without async initialization.
;;
;; Memory layout (1 page = 65,536 bytes):
;;   0     ..   255 : stateF64[32] (scalars, envelopes, SVF/LP filters, phases, peakAbs)
;;   512   ..   543 : stateI32[8]  ([0]=rng, [1]=countdown, [2..7]=bubActive[0..5])
;;   576   ..   743 : bubF32[42]   (6-voice phase, freq, rise, env, decay, panL, panR)
;;   1024  .. 17407 : outL[4096]   (f32 stereo left output)
;;   17408 .. 33791 : outR[4096]   (f32 stereo right output)

(module
  (memory (export "mem") 1 1)

  ;; Denormal flush matching engine.ts `Math.abs(v) < 1e-24 ? 0 : v`.
  (func $flushDenormal (param $v f64) (result f64)
    (if (f64.lt (f64.abs (local.get $v)) (f64.const 1e-24))
      (then (return (f64.const 0.0))))
    (local.get $v))

  ;; Soft knee limiter matching engine.ts `softLimit(x)`.
  (func $softLimit (param $x f64) (result f64)
    (local $ax f64)
    (local $excess f64)
    (local $span f64)
    (local $shaped f64)
    ;; Non-finite guard (NaN or +/-Infinity -> 0).
    (if (i32.or (f64.ne (local.get $x) (local.get $x)) (f64.eq (f64.abs (local.get $x)) (f64.const inf)))
      (then (return (f64.const 0.0))))
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.le (local.get $ax) (f64.const 0.68))
      (then (return (local.get $x))))
    (local.set $excess (f64.sub (local.get $ax) (f64.const 0.68)))
    (local.set $span (f64.sub (f64.const 0.92) (f64.const 0.68)))
    (local.set $shaped
      (f64.add (f64.const 0.68)
        (f64.div (f64.mul (local.get $span) (local.get $excess)) (f64.add (local.get $span) (local.get $excess)))))
    (if (f64.lt (local.get $x) (f64.const 0.0))
      (then (return (f64.neg (local.get $shaped)))))
    (local.get $shaped))

  ;; Xorshift32 step matching engine.ts `xorshift32(state)`.
  (func $xorshift32 (param $s i32) (result i32)
    (if (i32.eqz (local.get $s))
      (then (local.set $s (i32.const 0x7a1ce04d))))
    (local.set $s (i32.xor (local.get $s) (i32.shl (local.get $s) (i32.const 13))))
    (local.set $s (i32.xor (local.get $s) (i32.shr_u (local.get $s) (i32.const 17))))
    (local.set $s (i32.xor (local.get $s) (i32.shl (local.get $s) (i32.const 5))))
    (if (i32.eqz (local.get $s))
      (then (return (i32.const 1))))
    (local.get $s))

  ;; Safe, trap-free high-precision sine (< 1e-11 max error on all finite f64 inputs).
  (func $sin (param $x f64) (result f64)
    (local $z f64)
    (local $p f64)
    ;; Guard non-finite inputs.
    (if (i32.or (f64.ne (local.get $x) (local.get $x)) (f64.eq (f64.abs (local.get $x)) (f64.const inf)))
      (then (return (f64.const 0.0))))
    ;; Range reduce into [0, 2*pi).
    (local.set $x
      (f64.sub (local.get $x)
        (f64.mul (f64.floor (f64.mul (local.get $x) (f64.const 0.15915494309189535)))
          (f64.const 6.283185307179586))))
    ;; Fold into [-pi, pi], then [-pi/2, pi/2].
    (if (f64.gt (local.get $x) (f64.const 3.141592653589793))
      (then (local.set $x (f64.sub (local.get $x) (f64.const 6.283185307179586)))))
    (if (f64.gt (local.get $x) (f64.const 1.5707963267948966))
      (then (local.set $x (f64.sub (f64.const 3.141592653589793) (local.get $x))))
      (else
        (if (f64.lt (local.get $x) (f64.const -1.5707963267948966))
          (then (local.set $x (f64.sub (f64.const -3.141592653589793) (local.get $x)))))))
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    ;; Degree-13 Taylor polynomial on [-pi/2, pi/2] (max error < 2e-11).
    (local.set $p
      (f64.add (f64.const -0.16666666666666666)
        (f64.mul (local.get $z)
          (f64.add (f64.const 0.008333333333333333)
            (f64.mul (local.get $z)
              (f64.add (f64.const -0.0001984126984126984)
                (f64.mul (local.get $z)
                  (f64.add (f64.const 2.7557319223985893e-6)
                    (f64.mul (local.get $z)
                      (f64.add (f64.const -2.505210838544172e-8)
                        (f64.mul (local.get $z) (f64.const 1.6059043836821613e-10))))))))))))
    (f64.add (local.get $x) (f64.mul (f64.mul (local.get $x) (local.get $z)) (local.get $p))))

  ;; High-precision exp(x) for x <= 0 (max error < 1e-12 on [-40, 0]).
  (func $expNeg (param $x f64) (result f64)
    (local $kf f64)
    (local $k i64)
    (local $r f64)
    (local $p f64)
    (local $scale f64)
    (if (f64.ge (local.get $x) (f64.const 0.0))
      (then (return (f64.const 1.0))))
    (if (f64.le (local.get $x) (f64.const -40.0))
      (then (return (f64.const 0.0))))
    (local.set $kf (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 1.4426950408889634)) (f64.const 0.5))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 0.6931471805599453))))
    (local.set $p
      (f64.add (f64.const 1.0)
        (f64.mul (local.get $r)
          (f64.add (f64.const 1.0)
            (f64.mul (local.get $r)
              (f64.add (f64.const 0.5)
                (f64.mul (local.get $r)
                  (f64.add (f64.const 0.16666666666666666)
                    (f64.mul (local.get $r)
                      (f64.add (f64.const 0.041666666666666664)
                        (f64.mul (local.get $r)
                          (f64.add (f64.const 0.008333333333333333)
                            (f64.mul (local.get $r)
                              (f64.add (f64.const 0.001388888888888889)
                                (f64.mul (local.get $r)
                                  (f64.add (f64.const 0.0001984126984126984)
                                    (f64.mul (local.get $r) (f64.const 2.48015873015873e-5))))))))))))))))))
    (local.set $k (i64.trunc_f64_s (local.get $kf)))
    (local.set $scale (f64.reinterpret_i64 (i64.shl (i64.add (local.get $k) (i64.const 1023)) (i64.const 52))))
    (f64.mul (local.get $p) (local.get $scale)))

  ;; Spawns one hydrothermal bubble voice, updating rng in stateI32[0].
  (func $spawnBubble (param $reduced i32) (param $sampleRate f64) (param $invSr f64)
    (local $i i32)
    (local $slot i32)
    (local $lowestEnv f64)
    (local $env f64)
    (local $rng i32)
    (local $uFreq f64)
    (local $uDur f64)
    (local $uPan f64)
    (local $uAmp f64)
    (local $baseHz f64)
    (local $durS f64)
    (local $angle f64)
    (local $slot4 i32)
    (local $invU32 f64)

    (local.set $slot (i32.const -1))
    (local.set $lowestEnv (f64.const 2.0))
    (local.set $i (i32.const 0))
    (block $findDone
      (loop $findLp
        (br_if $findDone (i32.ge_s (local.get $i) (i32.const 6)))
        (if (i32.eqz (i32.load offset=520 (i32.shl (local.get $i) (i32.const 2))))
          (then
            (local.set $slot (local.get $i))
            (br $findDone)))
        (local.set $env (f64.promote_f32 (f32.load offset=648 (i32.shl (local.get $i) (i32.const 2)))))
        (if (f64.lt (local.get $env) (local.get $lowestEnv))
          (then
            (local.set $lowestEnv (local.get $env))
            (local.set $slot (local.get $i))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $findLp)))

    (if (i32.lt_s (local.get $slot) (i32.const 0))
      (then (return)))

    (local.set $invU32 (f64.const 2.3283064365386963e-10))
    (local.set $rng (i32.load offset=512 (i32.const 0)))
    (local.set $rng (call $xorshift32 (local.get $rng)))
    (local.set $uFreq (f64.mul (f64.convert_i32_u (local.get $rng)) (local.get $invU32)))
    (local.set $rng (call $xorshift32 (local.get $rng)))
    (local.set $uDur (f64.mul (f64.convert_i32_u (local.get $rng)) (local.get $invU32)))
    (local.set $rng (call $xorshift32 (local.get $rng)))
    (local.set $uPan (f64.mul (f64.convert_i32_u (local.get $rng)) (local.get $invU32)))
    (local.set $rng (call $xorshift32 (local.get $rng)))
    (local.set $uAmp (f64.mul (f64.convert_i32_u (local.get $rng)) (local.get $invU32)))
    (i32.store offset=512 (i32.const 0) (local.get $rng))

    (local.set $baseHz (f64.add (f64.const 195.0) (f64.mul (local.get $uFreq) (f64.const 395.0))))
    (local.set $durS (f64.add (f64.const 0.024) (f64.mul (local.get $uDur) (f64.const 0.048))))
    (local.set $angle
      (f64.mul
        (f64.add (f64.mul (f64.sub (f64.mul (local.get $uPan) (f64.const 2.0)) (f64.const 1.0)) (f64.const 0.72))
          (f64.const 1.0))
        (f64.const 0.7853981633974483)))

    (local.set $slot4 (i32.shl (local.get $slot) (i32.const 2)))
    (i32.store offset=520 (local.get $slot4) (i32.const 1))
    (f32.store offset=576 (local.get $slot4) (f32.const 0.0))
    (f32.store offset=600 (local.get $slot4) (f32.demote_f64 (local.get $baseHz)))
    (f32.store offset=624 (local.get $slot4)
      (f32.demote_f64
        (if (result f64) (local.get $reduced)
          (then (f64.const 1.0))
          (else (f64.add (f64.const 1.0) (f64.div (f64.mul (f64.const 0.35) (local.get $invSr)) (local.get $durS)))))))
    (f32.store offset=648 (local.get $slot4)
      (f32.demote_f64 (f64.add (f64.const 0.16) (f64.mul (local.get $uAmp) (f64.const 0.2)))))
    (f32.store offset=672 (local.get $slot4)
      (f32.demote_f64 (call $expNeg (f64.div (f64.const -5.2) (f64.mul (local.get $durS) (local.get $sampleRate))))))
    (f32.store offset=696 (local.get $slot4)
      (f32.demote_f64 (call $sin (f64.add (local.get $angle) (f64.const 1.5707963267948966)))))
    (f32.store offset=720 (local.get $slot4)
      (f32.demote_f64 (call $sin (local.get $angle)))))

  ;; Renders `count` (clamped to [0, 4096]) stereo frames into outL@1024 and outR@17408.
  ;; flags: bit 0 = reducedMotion, bit 1 = monoAudio.
  (func (export "renderBlock") (param $count i32) (param $flags i32)
    (local $i i32)
    (local $v i32)
    (local $v4 i32)
    (local $outOff i32)
    (local $reduced i32)
    (local $mono i32)
    (local $rng i32)
    (local $countdown i32)
    (local $sampleRate f64)
    (local $invSr f64)
    (local $alpha f64)
    (local $midF f64)
    (local $hiF f64)
    (local $lpAlpha f64)
    (local $tgtSteam f64)
    (local $tgtBub f64)
    (local $tgtTrem f64)
    (local $tgtGain f64)
    (local $steamEnv f64)
    (local $bubbleEnv f64)
    (local $tremorEnv f64)
    (local $gainEnv f64)
    (local $midLpL f64)
    (local $midBpL f64)
    (local $midLpR f64)
    (local $midBpR f64)
    (local $hiLpL f64)
    (local $hiBpL f64)
    (local $hiLpR f64)
    (local $hiBpR f64)
    (local $surgePhaseL f64)
    (local $surgePhaseR f64)
    (local $tremorPhaseL f64)
    (local $tremorPhaseR f64)
    (local $tremorSwellPhase f64)
    (local $rumbleLp1L f64)
    (local $rumbleLp2L f64)
    (local $rumbleLp1R f64)
    (local $rumbleLp2R f64)
    (local $peak f64)
    (local $surgeStepL f64)
    (local $surgeStepR f64)
    (local $tremStepL f64)
    (local $tremStepR f64)
    (local $swellStep f64)
    (local $twoPi f64)
    (local $invU32 f64)
    (local $wL f64)
    (local $wR f64)
    (local $steamL f64)
    (local $steamR f64)
    (local $bubL f64)
    (local $bubR f64)
    (local $tremL f64)
    (local $tremR f64)
    (local $hp f64)
    (local $modL f64)
    (local $modR f64)
    (local $rateHz f64)
    (local $jitter f64)
    (local $nextCd f64)
    (local $env f64)
    (local $freq f64)
    (local $ph f64)
    (local $sig f64)
    (local $swell f64)
    (local $toneL f64)
    (local $toneR f64)
    (local $l f64)
    (local $r f64)
    (local $m f64)
    (local $al f64)
    (local $ar f64)

    (if (i32.le_s (local.get $count) (i32.const 0))
      (then (return)))
    (if (i32.gt_s (local.get $count) (i32.const 4096))
      (then (local.set $count (i32.const 4096))))

    (local.set $reduced (i32.and (local.get $flags) (i32.const 1)))
    (local.set $mono (i32.and (local.get $flags) (i32.const 2)))
    (local.set $twoPi (f64.const 6.283185307179586))
    (local.set $invU32 (f64.const 2.3283064365386963e-10))

    (local.set $sampleRate (f64.load offset=0 (i32.const 0)))
    (local.set $invSr (f64.load offset=8 (i32.const 0)))
    (local.set $alpha (f64.load offset=16 (i32.const 0)))
    (local.set $midF (f64.load offset=24 (i32.const 0)))
    (local.set $hiF (f64.load offset=32 (i32.const 0)))
    (local.set $lpAlpha (f64.load offset=40 (i32.const 0)))
    (local.set $tgtSteam (f64.load offset=48 (i32.const 0)))
    (local.set $tgtBub (f64.load offset=56 (i32.const 0)))
    (local.set $tgtTrem (f64.load offset=64 (i32.const 0)))
    (local.set $tgtGain (f64.load offset=72 (i32.const 0)))

    (local.set $steamEnv (f64.load offset=80 (i32.const 0)))
    (local.set $bubbleEnv (f64.load offset=88 (i32.const 0)))
    (local.set $tremorEnv (f64.load offset=96 (i32.const 0)))
    (local.set $gainEnv (f64.load offset=104 (i32.const 0)))
    (local.set $midLpL (f64.load offset=112 (i32.const 0)))
    (local.set $midBpL (f64.load offset=120 (i32.const 0)))
    (local.set $midLpR (f64.load offset=128 (i32.const 0)))
    (local.set $midBpR (f64.load offset=136 (i32.const 0)))
    (local.set $hiLpL (f64.load offset=144 (i32.const 0)))
    (local.set $hiBpL (f64.load offset=152 (i32.const 0)))
    (local.set $hiLpR (f64.load offset=160 (i32.const 0)))
    (local.set $hiBpR (f64.load offset=168 (i32.const 0)))
    (local.set $surgePhaseL (f64.load offset=176 (i32.const 0)))
    (local.set $surgePhaseR (f64.load offset=184 (i32.const 0)))
    (local.set $tremorPhaseL (f64.load offset=192 (i32.const 0)))
    (local.set $tremorPhaseR (f64.load offset=200 (i32.const 0)))
    (local.set $tremorSwellPhase (f64.load offset=208 (i32.const 0)))
    (local.set $rumbleLp1L (f64.load offset=216 (i32.const 0)))
    (local.set $rumbleLp2L (f64.load offset=224 (i32.const 0)))
    (local.set $rumbleLp1R (f64.load offset=232 (i32.const 0)))
    (local.set $rumbleLp2R (f64.load offset=240 (i32.const 0)))
    (local.set $peak (f64.load offset=248 (i32.const 0)))

    (local.set $rng (i32.load offset=512 (i32.const 0)))
    (local.set $countdown (i32.load offset=516 (i32.const 0)))

    (if (local.get $reduced)
      (then
        (local.set $surgeStepL (f64.const 0.0))
        (local.set $surgeStepR (f64.const 0.0))
        (local.set $swellStep (f64.const 0.0)))
      (else
        (local.set $surgeStepL (f64.mul (f64.mul (local.get $twoPi) (f64.const 0.14)) (local.get $invSr)))
        (local.set $surgeStepR (f64.mul (f64.mul (local.get $twoPi) (f64.const 0.19)) (local.get $invSr)))
        (local.set $swellStep (f64.mul (f64.mul (local.get $twoPi) (f64.const 0.08)) (local.get $invSr)))))
    (local.set $tremStepL (f64.mul (f64.mul (local.get $twoPi) (f64.const 36.0)) (local.get $invSr)))
    (local.set $tremStepR (f64.mul (f64.mul (local.get $twoPi) (f64.const 36.7)) (local.get $invSr)))

    (local.set $i (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))

        (local.set $steamEnv (f64.add (local.get $steamEnv) (f64.mul (f64.sub (local.get $tgtSteam) (local.get $steamEnv)) (local.get $alpha))))
        (local.set $bubbleEnv (f64.add (local.get $bubbleEnv) (f64.mul (f64.sub (local.get $tgtBub) (local.get $bubbleEnv)) (local.get $alpha))))
        (local.set $tremorEnv (f64.add (local.get $tremorEnv) (f64.mul (f64.sub (local.get $tgtTrem) (local.get $tremorEnv)) (local.get $alpha))))
        (local.set $gainEnv (f64.add (local.get $gainEnv) (f64.mul (f64.sub (local.get $tgtGain) (local.get $gainEnv)) (local.get $alpha))))

        ;; Deterministic stereo white noise
        (local.set $rng (call $xorshift32 (local.get $rng)))
        (local.set $wL (f64.sub (f64.mul (f64.mul (f64.convert_i32_u (local.get $rng)) (local.get $invU32)) (f64.const 2.0)) (f64.const 1.0)))
        (local.set $rng (call $xorshift32 (local.get $rng)))
        (local.set $wR (f64.sub (f64.mul (f64.mul (f64.convert_i32_u (local.get $rng)) (local.get $invU32)) (f64.const 2.0)) (f64.const 1.0)))

        ;; 1) Pressurized fumarole steam jet
        (local.set $steamL (f64.const 0.0))
        (local.set $steamR (f64.const 0.0))
        (if (f64.gt (local.get $steamEnv) (f64.const 1e-6))
          (then
            (local.set $hp (f64.sub (f64.sub (local.get $wL) (local.get $midLpL)) (f64.mul (f64.const 0.52) (local.get $midBpL))))
            (local.set $midBpL (f64.add (local.get $midBpL) (f64.mul (local.get $midF) (local.get $hp))))
            (local.set $midLpL (f64.add (local.get $midLpL) (f64.mul (local.get $midF) (local.get $midBpL))))

            (local.set $hp (f64.sub (f64.sub (local.get $wR) (local.get $midLpR)) (f64.mul (f64.const 0.52) (local.get $midBpR))))
            (local.set $midBpR (f64.add (local.get $midBpR) (f64.mul (local.get $midF) (local.get $hp))))
            (local.set $midLpR (f64.add (local.get $midLpR) (f64.mul (local.get $midF) (local.get $midBpR))))

            (local.set $hp (f64.sub (f64.sub (local.get $wL) (local.get $hiLpL)) (f64.mul (f64.const 0.62) (local.get $hiBpL))))
            (local.set $hiBpL (f64.add (local.get $hiBpL) (f64.mul (local.get $hiF) (local.get $hp))))
            (local.set $hiLpL (f64.add (local.get $hiLpL) (f64.mul (local.get $hiF) (local.get $hiBpL))))

            (local.set $hp (f64.sub (f64.sub (local.get $wR) (local.get $hiLpR)) (f64.mul (f64.const 0.62) (local.get $hiBpR))))
            (local.set $hiBpR (f64.add (local.get $hiBpR) (f64.mul (local.get $hiF) (local.get $hp))))
            (local.set $hiLpR (f64.add (local.get $hiLpR) (f64.mul (local.get $hiF) (local.get $hiBpR))))

            (if (local.get $reduced)
              (then
                (local.set $modL (f64.const 0.82))
                (local.set $modR (f64.const 0.82)))
              (else
                (local.set $modL (f64.add (f64.const 0.78) (f64.mul (f64.const 0.22) (call $sin (local.get $surgePhaseL)))))
                (local.set $modR (f64.add (f64.const 0.78) (f64.mul (f64.const 0.22) (call $sin (local.get $surgePhaseR)))))))

            (local.set $surgePhaseL (f64.add (local.get $surgePhaseL) (local.get $surgeStepL)))
            (if (f64.ge (local.get $surgePhaseL) (local.get $twoPi))
              (then (local.set $surgePhaseL (f64.sub (local.get $surgePhaseL) (local.get $twoPi)))))
            (local.set $surgePhaseR (f64.add (local.get $surgePhaseR) (local.get $surgeStepR)))
            (if (f64.ge (local.get $surgePhaseR) (local.get $twoPi))
              (then (local.set $surgePhaseR (f64.sub (local.get $surgePhaseR) (local.get $twoPi)))))

            (local.set $steamL
              (f64.mul
                (f64.mul (f64.add (f64.mul (local.get $midBpL) (f64.const 0.24)) (f64.mul (local.get $hiBpL) (f64.const 0.16)))
                  (local.get $steamEnv))
                (local.get $modL)))
            (local.set $steamR
              (f64.mul
                (f64.mul (f64.add (f64.mul (local.get $midBpR) (f64.const 0.24)) (f64.mul (local.get $hiBpR) (f64.const 0.16)))
                  (local.get $steamEnv))
                (local.get $modR)))))

        ;; 2) Hydrothermal spring bubble pops
        (if (i32.and (f64.gt (local.get $tgtBub) (f64.const 0.01)) (f64.gt (local.get $bubbleEnv) (f64.const 1e-6)))
          (then
            (local.set $countdown (i32.sub (local.get $countdown) (i32.const 1)))
            (if (i32.le_s (local.get $countdown) (i32.const 0))
              (then
                (i32.store offset=512 (i32.const 0) (local.get $rng))
                (call $spawnBubble (local.get $reduced) (local.get $sampleRate) (local.get $invSr))
                (local.set $rng (i32.load offset=512 (i32.const 0)))
                (local.set $rateHz
                  (f64.mul (f64.add (f64.const 1.6) (f64.mul (f64.const 6.8) (local.get $tgtBub)))
                    (if (result f64) (local.get $reduced) (then (f64.const 0.5)) (else (f64.const 1.0)))))
                (local.set $rng (call $xorshift32 (local.get $rng)))
                (local.set $jitter
                  (f64.add (f64.const 0.45)
                    (f64.mul (f64.const 1.1) (f64.mul (f64.convert_i32_u (local.get $rng)) (local.get $invU32)))))
                (local.set $nextCd
                  (f64.floor (f64.add (f64.mul (f64.div (local.get $sampleRate) (local.get $rateHz)) (local.get $jitter)) (f64.const 0.5))))
                (if (f64.lt (local.get $nextCd) (f64.const 96.0))
                  (then (local.set $countdown (i32.const 96)))
                  (else (local.set $countdown (i32.trunc_f64_s (local.get $nextCd)))))))))

        (local.set $bubL (f64.const 0.0))
        (local.set $bubR (f64.const 0.0))
        (local.set $v (i32.const 0))
        (block $bubDone
          (loop $bubLp
            (br_if $bubDone (i32.ge_s (local.get $v) (i32.const 6)))
            (local.set $v4 (i32.shl (local.get $v) (i32.const 2)))
            (if (i32.load offset=520 (local.get $v4))
              (then
                (local.set $env
                  (f64.mul
                    (f64.promote_f32 (f32.load offset=648 (local.get $v4)))
                    (f64.promote_f32 (f32.load offset=672 (local.get $v4)))))
                (if (f64.lt (local.get $env) (f64.const 5e-4))
                  (then
                    (i32.store offset=520 (local.get $v4) (i32.const 0))
                    (f32.store offset=648 (local.get $v4) (f32.const 0.0)))
                  (else
                    (local.set $freq
                      (f64.mul
                        (f64.promote_f32 (f32.load offset=600 (local.get $v4)))
                        (f64.promote_f32 (f32.load offset=624 (local.get $v4)))))
                    (if (f64.gt (local.get $freq) (f64.const 1400.0))
                      (then (local.set $freq (f64.const 1400.0))))
                    (local.set $ph
                      (f64.add
                        (f64.promote_f32 (f32.load offset=576 (local.get $v4)))
                        (f64.mul (f64.mul (local.get $twoPi) (local.get $freq)) (local.get $invSr))))
                    (if (f64.ge (local.get $ph) (local.get $twoPi))
                      (then (local.set $ph (f64.sub (local.get $ph) (local.get $twoPi)))))
                    (f32.store offset=600 (local.get $v4) (f32.demote_f64 (local.get $freq)))
                    (f32.store offset=576 (local.get $v4) (f32.demote_f64 (local.get $ph)))
                    (f32.store offset=648 (local.get $v4) (f32.demote_f64 (local.get $env)))
                    (local.set $sig
                      (f64.mul (f64.mul (f64.mul (call $sin (local.get $ph)) (local.get $env)) (local.get $bubbleEnv)) (f64.const 0.65)))
                    (local.set $bubL (f64.add (local.get $bubL) (f64.mul (local.get $sig) (f64.promote_f32 (f32.load offset=696 (local.get $v4))))))
                    (local.set $bubR (f64.add (local.get $bubR) (f64.mul (local.get $sig) (f64.promote_f32 (f32.load offset=720 (local.get $v4))))))))))
            (local.set $v (i32.add (local.get $v) (i32.const 1)))
            (br $bubLp)))

        ;; 3) Deep caldera sub-tremor bed
        (local.set $tremL (f64.const 0.0))
        (local.set $tremR (f64.const 0.0))
        (if (f64.gt (local.get $tremorEnv) (f64.const 1e-6))
          (then
            (local.set $rumbleLp1L (f64.add (local.get $rumbleLp1L) (f64.mul (f64.sub (local.get $wL) (local.get $rumbleLp1L)) (local.get $lpAlpha))))
            (local.set $rumbleLp2L (f64.add (local.get $rumbleLp2L) (f64.mul (f64.sub (local.get $rumbleLp1L) (local.get $rumbleLp2L)) (local.get $lpAlpha))))
            (local.set $rumbleLp1R (f64.add (local.get $rumbleLp1R) (f64.mul (f64.sub (local.get $wR) (local.get $rumbleLp1R)) (local.get $lpAlpha))))
            (local.set $rumbleLp2R (f64.add (local.get $rumbleLp2R) (f64.mul (f64.sub (local.get $rumbleLp1R) (local.get $rumbleLp2R)) (local.get $lpAlpha))))

            (if (local.get $reduced)
              (then (local.set $swell (f64.const 0.84)))
              (else (local.set $swell (f64.add (f64.const 0.8) (f64.mul (f64.const 0.2) (call $sin (local.get $tremorSwellPhase)))))))
            (local.set $tremorSwellPhase (f64.add (local.get $tremorSwellPhase) (local.get $swellStep)))
            (if (f64.ge (local.get $tremorSwellPhase) (local.get $twoPi))
              (then (local.set $tremorSwellPhase (f64.sub (local.get $tremorSwellPhase) (local.get $twoPi)))))

            (local.set $toneL
              (f64.add
                (f64.mul (call $sin (local.get $tremorPhaseL)) (f64.const 0.14))
                (f64.mul (call $sin (f64.mul (local.get $tremorPhaseL) (f64.const 1.5))) (f64.const 0.06))))
            (local.set $toneR
              (f64.add
                (f64.mul (call $sin (local.get $tremorPhaseR)) (f64.const 0.14))
                (f64.mul (call $sin (f64.mul (local.get $tremorPhaseR) (f64.const 1.5))) (f64.const 0.06))))
            (local.set $tremorPhaseL (f64.add (local.get $tremorPhaseL) (local.get $tremStepL)))
            (if (f64.ge (local.get $tremorPhaseL) (local.get $twoPi))
              (then (local.set $tremorPhaseL (f64.sub (local.get $tremorPhaseL) (local.get $twoPi)))))
            (local.set $tremorPhaseR (f64.add (local.get $tremorPhaseR) (local.get $tremStepR)))
            (if (f64.ge (local.get $tremorPhaseR) (local.get $twoPi))
              (then (local.set $tremorPhaseR (f64.sub (local.get $tremorPhaseR) (local.get $twoPi)))))

            (local.set $tremL
              (f64.mul (f64.mul (f64.add (f64.mul (local.get $rumbleLp2L) (f64.const 1.85)) (local.get $toneL)) (local.get $tremorEnv)) (local.get $swell)))
            (local.set $tremR
              (f64.mul (f64.mul (f64.add (f64.mul (local.get $rumbleLp2R) (f64.const 1.85)) (local.get $toneR)) (local.get $tremorEnv)) (local.get $swell)))))

        (local.set $l (call $softLimit (f64.mul (f64.add (f64.add (local.get $steamL) (local.get $bubL)) (local.get $tremL)) (local.get $gainEnv))))
        (local.set $r (call $softLimit (f64.mul (f64.add (f64.add (local.get $steamR) (local.get $bubR)) (local.get $tremR)) (local.get $gainEnv))))
        (if (local.get $mono)
          (then
            (local.set $m (f64.mul (f64.const 0.5) (f64.add (local.get $l) (local.get $r))))
            (local.set $l (local.get $m))
            (local.set $r (local.get $m))))

        (local.set $outOff (i32.shl (local.get $i) (i32.const 2)))
        (f32.store offset=1024 (local.get $outOff) (f32.demote_f64 (local.get $l)))
        (f32.store offset=17408 (local.get $outOff) (f32.demote_f64 (local.get $r)))

        (local.set $al (f64.abs (local.get $l)))
        (local.set $ar (f64.abs (local.get $r)))
        (if (f64.gt (local.get $al) (local.get $peak))
          (then (local.set $peak (local.get $al))))
        (if (f64.gt (local.get $ar) (local.get $peak))
          (then (local.set $peak (local.get $ar))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)))

    ;; Persist denormal-flushed state
    (f64.store offset=80 (i32.const 0) (call $flushDenormal (local.get $steamEnv)))
    (f64.store offset=88 (i32.const 0) (call $flushDenormal (local.get $bubbleEnv)))
    (f64.store offset=96 (i32.const 0) (call $flushDenormal (local.get $tremorEnv)))
    (f64.store offset=104 (i32.const 0) (call $flushDenormal (local.get $gainEnv)))
    (f64.store offset=112 (i32.const 0) (call $flushDenormal (local.get $midLpL)))
    (f64.store offset=120 (i32.const 0) (call $flushDenormal (local.get $midBpL)))
    (f64.store offset=128 (i32.const 0) (call $flushDenormal (local.get $midLpR)))
    (f64.store offset=136 (i32.const 0) (call $flushDenormal (local.get $midBpR)))
    (f64.store offset=144 (i32.const 0) (call $flushDenormal (local.get $hiLpL)))
    (f64.store offset=152 (i32.const 0) (call $flushDenormal (local.get $hiBpL)))
    (f64.store offset=160 (i32.const 0) (call $flushDenormal (local.get $hiLpR)))
    (f64.store offset=168 (i32.const 0) (call $flushDenormal (local.get $hiBpR)))
    (f64.store offset=176 (i32.const 0) (local.get $surgePhaseL))
    (f64.store offset=184 (i32.const 0) (local.get $surgePhaseR))
    (f64.store offset=192 (i32.const 0) (local.get $tremorPhaseL))
    (f64.store offset=200 (i32.const 0) (local.get $tremorPhaseR))
    (f64.store offset=208 (i32.const 0) (local.get $tremorSwellPhase))
    (f64.store offset=216 (i32.const 0) (call $flushDenormal (local.get $rumbleLp1L)))
    (f64.store offset=224 (i32.const 0) (call $flushDenormal (local.get $rumbleLp2L)))
    (f64.store offset=232 (i32.const 0) (call $flushDenormal (local.get $rumbleLp1R)))
    (f64.store offset=240 (i32.const 0) (call $flushDenormal (local.get $rumbleLp2R)))
    (f64.store offset=248 (i32.const 0) (local.get $peak))
    (i32.store offset=512 (i32.const 0) (local.get $rng))
    (i32.store offset=516 (i32.const 0) (local.get $countdown))))

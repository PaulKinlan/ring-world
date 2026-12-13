;; Hand-written WebAssembly kernel for @arcward/audio SystemSpaceVoice 48 kHz AudioWorklet DSP
;; (cabin duct noise+hum, rim launch harmonics+pulse, reentry plasma SVF, polyphonic events, tanh soft clip).
;; Strictly <= 4,096 bytes with zero external imports for synchronous `new WebAssembly.Module`.
;;
;; Memory layout (1 page = 65,536 bytes):
;;   0..655     : stateF64[0..81] (phases 0..4, smoothers 5..9, 4x TptSvf filters 10..29,
;;                evElapsedS 30..33, evDurationS 34..37, evIntensity 38..41,
;;                evPanL 42..45, evPanR 46..49, evPartialFreq 50..65, evPartialPhase 66..81)
;;   1024..1043 : stateI32[0..4] (rngState 0, evCode[0..3] 1..4)
;;   4096..20479: outL f32[0..4095]
;;   20480..36863: outR f32[0..4095]
(module
  (memory (export "mem") 1 4)

  ;; sin(2*pi * u) via exact quadrant folding onto [0, pi/2] + 13th-degree Taylor polynomial (< 1e-12 err).
  (func $sinTwoPi (param $u f64) (result f64)
    (local $q f64)
    (local $sign f64)
    (local $r f64)
    (local $r2 f64)
    (local $p f64)

    (local.set $u (f64.sub (local.get $u) (f64.floor (local.get $u))))
    (local.set $sign (f64.const 1.0))
    (if (f64.lt (local.get $u) (f64.const 0.25))
      (then (local.set $q (local.get $u)))
      (else
        (if (f64.lt (local.get $u) (f64.const 0.5))
          (then (local.set $q (f64.sub (f64.const 0.5) (local.get $u))))
          (else
            (local.set $sign (f64.const -1.0))
            (if (f64.lt (local.get $u) (f64.const 0.75))
              (then (local.set $q (f64.sub (local.get $u) (f64.const 0.5))))
              (else (local.set $q (f64.sub (f64.const 1.0) (local.get $u))))
            )
          )
        )
      )
    )
    (local.set $r (f64.mul (local.get $q) (f64.const 6.283185307179586)))
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $p (f64.const 1.6059043836821613e-10))
    (local.set $p (f64.add (f64.const -2.505210838544172e-8) (f64.mul (local.get $r2) (local.get $p))))
    (local.set $p (f64.add (f64.const 2.7557319223985893e-6) (f64.mul (local.get $r2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.0001984126984126984) (f64.mul (local.get $r2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.16666666666666666) (f64.mul (local.get $r2) (local.get $p))))
    (f64.mul
      (local.get $sign)
      (f64.add (local.get $r) (f64.mul (f64.mul (local.get $r) (local.get $r2)) (local.get $p)))
    )
  )

  ;; Fast accurate exp(-x) for x >= 0 via binary range reduction (2^-k * exp(r), |r| <= ln2/2).
  (func $expNeg (param $x f64) (result f64)
    (local $k i64)
    (local $kf f64)
    (local $r f64)
    (local $p f64)
    (local $scale f64)

    (if (f64.le (local.get $x) (f64.const 0.0)) (then (return (f64.const 1.0))))
    (if (f64.gt (local.get $x) (f64.const 45.0)) (then (return (f64.const 0.0))))

    (local.set $kf (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 1.4426950408889634)) (f64.const 0.5))))
    (local.set $k (i64.trunc_sat_f64_s (local.get $kf)))
    (local.set $r (f64.sub (f64.mul (local.get $kf) (f64.const 0.6931471805599453)) (local.get $x)))

    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (f64.const 0.1111111111111111))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (f64.div (local.get $p) (f64.const 8.0)))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (f64.div (local.get $p) (f64.const 7.0)))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (f64.div (local.get $p) (f64.const 6.0)))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (f64.div (local.get $p) (f64.const 5.0)))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (f64.div (local.get $p) (f64.const 4.0)))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (f64.div (local.get $p) (f64.const 3.0)))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (f64.div (local.get $p) (f64.const 2.0)))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (local.get $p))))

    (local.set $scale (f64.reinterpret_i64 (i64.shl (i64.sub (i64.const 1023) (local.get $k)) (i64.const 52))))
    (f64.mul (local.get $p) (local.get $scale))
  )

  ;; tanh(x) clamped strictly to [-0.95, 0.95] with denormal flush.
  (func $clampedTanh (param $x f64) (result f32)
    (local $ax f64)
    (local $e f64)
    (local $t f64)
    (if (f64.ge (local.get $x) (f64.const 1.8317808230692313)) (then (return (f32.const 0.95))))
    (if (f64.le (local.get $x) (f64.const -1.8317808230692313)) (then (return (f32.const -0.95))))
    (local.set $ax (f64.abs (local.get $x)))
    ;; NaN-safe: !(ax > 1e-20) also returns 0 for NaN (TS clampFinite -> 0).
    (if (i32.eqz (f64.gt (local.get $ax) (f64.const 1e-20))) (then (return (f32.const 0.0))))
    (local.set $e (call $expNeg (f64.mul (local.get $ax) (f64.const 2.0))))
    (local.set $t (f64.div (f64.sub (f64.const 1.0) (local.get $e)) (f64.add (f64.const 1.0) (local.get $e))))
    (if (f64.lt (local.get $x) (f64.const 0.0)) (then (local.set $t (f64.neg (local.get $t)))))
    (if (f64.le (f64.abs (local.get $t)) (f64.const 1e-20)) (then (return (f32.const 0.0))))
    (f32.demote_f64 (local.get $t))
  )

  (func $flushDenorm (param $x f64) (result f64)
    (if (result f64) (f64.gt (f64.abs (local.get $x)) (f64.const 1e-20))
      (then (local.get $x))
      (else (f64.const 0.0))
    )
  )

  ;; TptSvf step: mode 0 = stepBand (returns v1), mode 1 = stepLow (returns v2).
  ;; State layout at base byte pointer: +0 ic1, +8 ic2, +16 a1, +24 a2, +32 a3.
  (func $svfStep (param $base i32) (param $x f64) (param $low i32) (result f64)
    (local $ic1 f64)
    (local $ic2 f64)
    (local $a1 f64)
    (local $a2 f64)
    (local $v3 f64)
    (local $v1 f64)
    (local $v2 f64)
    (local.set $ic1 (f64.load (local.get $base)))
    (local.set $ic2 (f64.load (i32.add (local.get $base) (i32.const 8))))
    (local.set $a1 (f64.load (i32.add (local.get $base) (i32.const 16))))
    (local.set $a2 (f64.load (i32.add (local.get $base) (i32.const 24))))
    (local.set $v3 (f64.sub (local.get $x) (local.get $ic2)))
    (local.set $v1 (f64.add (f64.mul (local.get $a1) (local.get $ic1)) (f64.mul (local.get $a2) (local.get $v3))))
    (local.set $v2
      (f64.add
        (f64.add (local.get $ic2) (f64.mul (local.get $a2) (local.get $ic1)))
        (f64.mul (f64.load (i32.add (local.get $base) (i32.const 32))) (local.get $v3))
      )
    )
    (f64.store (local.get $base) (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1)))
    (f64.store (i32.add (local.get $base) (i32.const 8)) (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2)))
    (if (result f64) (local.get $low) (then (local.get $v2)) (else (local.get $v1)))
  )

  ;; Inline XorShift32 returning sample in [-1, 1); mutates rng at byte 1024 only once per block.
  (func $nextRng (result f64)
    (local $x i32)
    (local.set $x (i32.load (i32.const 1024)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (i32.store (i32.const 1024) (local.get $x))
    (f64.sub (f64.div (f64.convert_i32_u (local.get $x)) (f64.const 2147483648.0)) (f64.const 1.0))
  )

  (func $wrapUnit (param $p f64) (result f64)
    (if (result f64) (f64.ge (local.get $p) (f64.const 1.0))
      (then (f64.sub (local.get $p) (f64.floor (local.get $p))))
      (else (local.get $p))
    )
  )

  (func (export "renderBlock")
    (param $n i32)
    (param $dt f64)
    (param $k f64)
    (param $cabinTarget f64)
    (param $launchTarget f64)
    (param $plasmaTarget f64)
    (param $launchHzTarget f64)
    (param $masterTarget f64)
    (param $launchSpeedFactor f64)
    (param $dockL f64)
    (param $dockR f64)
    (param $flags i32)

    (local $i i32)
    (local $needCabin i32)
    (local $needLaunch i32)
    (local $needPlasma i32)
    (local $hasEvents i32)
    (local $panMono i32)
    (local $collapseMono i32)

    ;; Loaded continuous phases & smoothers kept in registers
    (local $phCabA f64)
    (local $phCabB f64)
    (local $phLnA f64)
    (local $phLnB f64)
    (local $phLnPulse f64)
    (local $sCab f64)
    (local $sLn f64)
    (local $sPl f64)
    (local $sHz f64)
    (local $sMst f64)

    (local $outL f64)
    (local $outR f64)
    (local $noise f64)
    (local $sig f64)
    (local $spread f64)
    (local $pulseHz f64)

    ;; Event slot temps
    (local $slot i32)
    (local $evCode i32)
    (local $elapsed f64)
    (local $dur f64)
    (local $u f64)
    (local $env f64)
    (local $evSamp f64)
    (local $m i32)
    (local $pIdx i32)
    (local $ph f64)
    (local $glide f64)
    (local $off4 i32)
    (local $vX v128)
    (local $vMin v128)
    (local $vMax v128)
    (local $vEps v128)
    (local $f f32)

    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $n) (i32.const 4096)) (then (local.set $n (i32.const 4096))))
    (local.set $needCabin (i32.and (local.get $flags) (i32.const 1)))
    (local.set $needLaunch (i32.and (local.get $flags) (i32.const 2)))
    (local.set $needPlasma (i32.and (local.get $flags) (i32.const 4)))
    (local.set $hasEvents (i32.and (local.get $flags) (i32.const 8)))
    (local.set $panMono (i32.and (local.get $flags) (i32.const 16)))
    (local.set $collapseMono (i32.and (local.get $flags) (i32.const 32)))
    (local.set $pulseHz (f64.add (f64.const 5.5) (f64.mul (local.get $launchSpeedFactor) (f64.const 10.5))))

    ;; Load stateF64 0..9
    (local.set $phCabA (f64.load (i32.const 0)))
    (local.set $phCabB (f64.load (i32.const 8)))
    (local.set $phLnA (f64.load (i32.const 16)))
    (local.set $phLnB (f64.load (i32.const 24)))
    (local.set $phLnPulse (f64.load (i32.const 32)))
    (local.set $sCab (f64.load (i32.const 40)))
    (local.set $sLn (f64.load (i32.const 48)))
    (local.set $sPl (f64.load (i32.const 56)))
    (local.set $sHz (f64.load (i32.const 64)))
    (local.set $sMst (f64.load (i32.const 72)))

    (local.set $i (i32.const 0))
    (loop $sampleLoop
      ;; Exponential parameter smoothers
      (local.set $sCab (call $flushDenorm (f64.add (local.get $sCab) (f64.mul (f64.sub (local.get $cabinTarget) (local.get $sCab)) (local.get $k)))))
      (local.set $sLn (call $flushDenorm (f64.add (local.get $sLn) (f64.mul (f64.sub (local.get $launchTarget) (local.get $sLn)) (local.get $k)))))
      (local.set $sPl (call $flushDenorm (f64.add (local.get $sPl) (f64.mul (f64.sub (local.get $plasmaTarget) (local.get $sPl)) (local.get $k)))))
      (local.set $sHz (f64.add (local.get $sHz) (f64.mul (f64.sub (local.get $launchHzTarget) (local.get $sHz)) (local.get $k))))
      (local.set $sMst (call $flushDenorm (f64.add (local.get $sMst) (f64.mul (f64.sub (local.get $masterTarget) (local.get $sMst)) (local.get $k)))))

      (local.set $outL (f64.const 0.0))
      (local.set $outR (f64.const 0.0))

      ;; 1. Cabin airflow + hull resonance (svf0 @ byte 80)
      (if (i32.and (i32.ne (local.get $needCabin) (i32.const 0)) (f64.gt (local.get $sCab) (f64.const 1e-6)))
        (then
          (local.set $noise (call $nextRng))
          (local.set $phCabA (call $wrapUnit (f64.add (local.get $phCabA) (f64.mul (f64.const 68.0) (local.get $dt)))))
          (local.set $phCabB (call $wrapUnit (f64.add (local.get $phCabB) (f64.mul (f64.const 102.0) (local.get $dt)))))
          (local.set $sig
            (f64.mul
              (f64.add
                (f64.mul (call $svfStep (i32.const 80) (local.get $noise) (i32.const 0)) (f64.const 0.11))
                (f64.add
                  (f64.mul (f64.const 0.075) (call $sinTwoPi (local.get $phCabA)))
                  (f64.mul (f64.const 0.032) (call $sinTwoPi (local.get $phCabB)))
                )
              )
              (local.get $sCab)
            )
          )
          (if (local.get $panMono)
            (then (local.set $spread (f64.const 0.0)))
            (else (local.set $spread (f64.mul (f64.mul (f64.const 0.015) (call $sinTwoPi (f64.add (local.get $phCabB) (f64.const 0.25)))) (local.get $sCab))))
          )
          (local.set $outL (f64.add (local.get $sig) (local.get $spread)))
          (local.set $outR (f64.sub (local.get $sig) (local.get $spread)))
        )
      )

      ;; 2. Magnetic rim-port launch rail thrum
      (if (i32.and (i32.ne (local.get $needLaunch) (i32.const 0)) (f64.gt (local.get $sLn) (f64.const 1e-6)))
        (then
          (local.set $phLnA (call $wrapUnit (f64.add (local.get $phLnA) (f64.mul (local.get $sHz) (local.get $dt)))))
          (local.set $phLnB (call $wrapUnit (f64.add (local.get $phLnB) (f64.mul (f64.mul (local.get $sHz) (f64.const 1.503)) (local.get $dt)))))
          (local.set $phLnPulse (call $wrapUnit (f64.add (local.get $phLnPulse) (f64.mul (local.get $pulseHz) (local.get $dt)))))
          (local.set $sig
            (f64.mul
              (f64.mul
                (f64.add
                  (f64.mul (f64.const 0.16) (call $sinTwoPi (local.get $phLnA)))
                  (f64.add
                    (f64.mul (f64.const 0.07) (call $sinTwoPi (local.get $phLnB)))
                    (f64.mul (f64.const 0.03) (call $sinTwoPi (f64.mul (local.get $phLnA) (f64.const 3.0))))
                  )
                )
                (f64.add (f64.const 0.72) (f64.mul (f64.const 0.28) (call $sinTwoPi (local.get $phLnPulse))))
              )
              (local.get $sLn)
            )
          )
          (local.set $outL (f64.add (local.get $outL) (f64.mul (local.get $sig) (local.get $dockL))))
          (local.set $outR (f64.add (local.get $outR) (f64.mul (local.get $sig) (local.get $dockR))))
        )
      )

      ;; 3. Return-entry atmospheric plasma onset (svf1 @ byte 120, svf3 @ byte 200)
      (if (i32.and (i32.ne (local.get $needPlasma) (i32.const 0)) (f64.gt (local.get $sPl) (f64.const 1e-6)))
        (then
          (local.set $noise (call $nextRng))
          (local.set $sig
            (f64.mul
              (f64.add
                (f64.mul (call $svfStep (i32.const 120) (local.get $noise) (i32.const 0)) (f64.const 0.28))
                (f64.mul (call $svfStep (i32.const 200) (local.get $noise) (i32.const 1)) (f64.const 0.24))
              )
              (local.get $sPl)
            )
          )
          (local.set $outL (f64.add (local.get $outL) (f64.mul (local.get $sig) (local.get $dockL))))
          (local.set $outR (f64.add (local.get $outR) (f64.mul (local.get $sig) (local.get $dockR))))
        )
      )

      ;; 4. Polyphonic one-shot events (slots 0..3)
      (if (local.get $hasEvents)
        (then
          (local.set $slot (i32.const 0))
          (loop $evLoop
            (local.set $evCode (i32.load (i32.add (i32.const 1028) (i32.shl (local.get $slot) (i32.const 2)))))
            (if (local.get $evCode)
              (then
                (local.set $elapsed (f64.add (f64.load (i32.add (i32.const 240) (i32.shl (local.get $slot) (i32.const 3)))) (local.get $dt)))
                (local.set $dur (f64.load (i32.add (i32.const 272) (i32.shl (local.get $slot) (i32.const 3)))))
                (if (f64.ge (local.get $elapsed) (local.get $dur))
                  (then (i32.store (i32.add (i32.const 1028) (i32.shl (local.get $slot) (i32.const 2))) (i32.const 0)))
                  (else
                    (f64.store (i32.add (i32.const 240) (i32.shl (local.get $slot) (i32.const 3))) (local.get $elapsed))
                    (local.set $u (f64.div (local.get $elapsed) (local.get $dur)))
                    (local.set $evSamp (f64.const 0.0))
                    (local.set $pIdx (i32.shl (local.get $slot) (i32.const 2)))

                    (if (i32.eq (local.get $evCode) (i32.const 3))
                      (then
                        ;; gate-jump: 4 shimmer partials
                        (local.set $env (f64.mul (f64.min (f64.const 1.0) (f64.div (local.get $elapsed) (f64.const 0.08))) (call $expNeg (f64.mul (local.get $u) (f64.const 2.8)))))
                        (local.set $glide (f64.add (f64.const 1.0) (f64.mul (f64.const 0.018) (local.get $u))))
                        (local.set $m (i32.const 0))
                        (loop $partLoop
                          (local.set $ph
                            (call $wrapUnit
                              (f64.add
                                (f64.load (i32.add (i32.const 528) (i32.shl (i32.add (local.get $pIdx) (local.get $m)) (i32.const 3))))
                                (f64.mul (f64.mul (f64.load (i32.add (i32.const 400) (i32.shl (i32.add (local.get $pIdx) (local.get $m)) (i32.const 3)))) (local.get $glide)) (local.get $dt))
                              )
                            )
                          )
                          (f64.store (i32.add (i32.const 528) (i32.shl (i32.add (local.get $pIdx) (local.get $m)) (i32.const 3))) (local.get $ph))
                          (local.set $evSamp
                            (f64.add
                              (local.get $evSamp)
                              (f64.mul
                                (f64.div (f64.const 0.14) (f64.add (f64.const 1.0) (f64.mul (f64.convert_i32_s (local.get $m)) (f64.const 0.35))))
                                (call $sinTwoPi (local.get $ph))
                              )
                            )
                          )
                          (local.set $m (i32.add (local.get $m) (i32.const 1)))
                          (br_if $partLoop (i32.lt_s (local.get $m) (i32.const 4)))
                        )
                      )
                      (else
                        (if (i32.eq (local.get $evCode) (i32.const 1))
                          (then
                            ;; rim-launch
                            (local.set $env (f64.mul (f64.min (f64.const 1.0) (f64.div (local.get $elapsed) (f64.const 0.012))) (call $expNeg (f64.mul (local.get $u) (f64.const 4.2)))))
                            (local.set $glide (f64.sub (f64.const 1.25) (f64.mul (f64.const 0.55) (local.get $u))))
                            (local.set $ph (call $wrapUnit (f64.add (f64.load (i32.add (i32.const 528) (i32.shl (local.get $pIdx) (i32.const 3)))) (f64.mul (f64.mul (f64.load (i32.add (i32.const 400) (i32.shl (local.get $pIdx) (i32.const 3)))) (local.get $glide)) (local.get $dt)))))
                            (f64.store (i32.add (i32.const 528) (i32.shl (local.get $pIdx) (i32.const 3))) (local.get $ph))
                            (local.set $evSamp (f64.mul (f64.const 0.2) (call $sinTwoPi (local.get $ph))))

                            (local.set $ph (call $wrapUnit (f64.add (f64.load (i32.add (i32.const 536) (i32.shl (local.get $pIdx) (i32.const 3)))) (f64.mul (f64.mul (f64.load (i32.add (i32.const 408) (i32.shl (local.get $pIdx) (i32.const 3)))) (local.get $glide)) (local.get $dt)))))
                            (f64.store (i32.add (i32.const 536) (i32.shl (local.get $pIdx) (i32.const 3))) (local.get $ph))
                            (local.set $evSamp (f64.add (local.get $evSamp) (f64.mul (f64.const 0.09) (call $sinTwoPi (local.get $ph)))))
                          )
                          (else
                            (if (i32.eq (local.get $evCode) (i32.const 2))
                              (then
                                ;; plasma-entry (svf2 @ byte 160)
                                (local.set $env (f64.mul (f64.min (f64.const 1.0) (f64.div (local.get $elapsed) (f64.const 0.05))) (call $expNeg (f64.mul (local.get $u) (f64.const 3.1)))))
                                (local.set $ph (call $wrapUnit (f64.add (f64.load (i32.add (i32.const 528) (i32.shl (local.get $pIdx) (i32.const 3)))) (f64.mul (f64.load (i32.add (i32.const 400) (i32.shl (local.get $pIdx) (i32.const 3)))) (local.get $dt)))))
                                (f64.store (i32.add (i32.const 528) (i32.shl (local.get $pIdx) (i32.const 3))) (local.get $ph))
                                (local.set $evSamp
                                  (f64.add
                                    (f64.mul (call $svfStep (i32.const 160) (call $nextRng) (i32.const 0)) (f64.const 0.32))
                                    (f64.mul (f64.const 0.08) (call $sinTwoPi (local.get $ph)))
                                  )
                                )
                              )
                              (else
                                ;; dock-seal
                                (local.set $env (f64.mul (f64.min (f64.const 1.0) (f64.div (local.get $elapsed) (f64.const 0.01))) (call $expNeg (f64.mul (local.get $u) (f64.const 4.5)))))
                                (local.set $m (i32.add (local.get $pIdx) (if (result i32) (f64.gt (local.get $u) (f64.const 0.32)) (then (i32.const 1)) (else (i32.const 0)))))
                                ;; Single continuous phase slot (pIdx) for both chime notes; only the frequency switches.
                                (local.set $ph (call $wrapUnit (f64.add (f64.load (i32.add (i32.const 528) (i32.shl (local.get $pIdx) (i32.const 3)))) (f64.mul (f64.load (i32.add (i32.const 400) (i32.shl (local.get $m) (i32.const 3)))) (local.get $dt)))))
                                (f64.store (i32.add (i32.const 528) (i32.shl (local.get $pIdx) (i32.const 3))) (local.get $ph))
                                (local.set $evSamp (f64.mul (f64.const 0.16) (call $sinTwoPi (local.get $ph))))
                              )
                            )
                          )
                        )
                      )
                    )

                    (local.set $evSamp (f64.mul (f64.mul (local.get $evSamp) (local.get $env)) (f64.load (i32.add (i32.const 304) (i32.shl (local.get $slot) (i32.const 3))))))
                    (local.set $outL (f64.add (local.get $outL) (f64.mul (local.get $evSamp) (f64.load (i32.add (i32.const 336) (i32.shl (local.get $slot) (i32.const 3)))))))
                    (local.set $outR (f64.add (local.get $outR) (f64.mul (local.get $evSamp) (f64.load (i32.add (i32.const 368) (i32.shl (local.get $slot) (i32.const 3)))))))
                  )
                )
              )
            )
            (local.set $slot (i32.add (local.get $slot) (i32.const 1)))
            (br_if $evLoop (i32.lt_s (local.get $slot) (i32.const 4)))
          )
        )
      )

      (if (local.get $collapseMono)
        (then
          (f32.store
            (i32.add (i32.const 4096) (i32.shl (local.get $i) (i32.const 2)))
            (call $clampedTanh (f64.mul (f64.mul (f64.const 0.5) (f64.add (local.get $outL) (local.get $outR))) (local.get $sMst)))
          )
        )
        (else
          (f32.store
            (i32.add (i32.const 4096) (i32.shl (local.get $i) (i32.const 2)))
            (call $clampedTanh (f64.mul (local.get $outL) (local.get $sMst)))
          )
          (f32.store
            (i32.add (i32.const 20480) (i32.shl (local.get $i) (i32.const 2)))
            (call $clampedTanh (f64.mul (local.get $outR) (local.get $sMst)))
          )
        )
      )

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $sampleLoop (i32.lt_s (local.get $i) (local.get $n)))
    )

    ;; Vectorized v128 f32x4 hard-clamp [-0.95, 0.95] + denormal flush post-pass
    (local.set $vMin (f32x4.splat (f32.const -0.95)))
    (local.set $vMax (f32x4.splat (f32.const 0.95)))
    (local.set $vEps (f32x4.splat (f32.const 1e-20)))
    (local.set $i (i32.const 0))
    (block $simdDone
      (loop $simdLoop
        (br_if $simdDone (i32.gt_s (i32.add (local.get $i) (i32.const 4)) (local.get $n)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $vX (v128.load (i32.add (i32.const 4096) (local.get $off4))))
        (local.set $vX (f32x4.min (local.get $vMax) (f32x4.max (local.get $vMin) (local.get $vX))))
        (local.set $vX (v128.and (local.get $vX) (f32x4.gt (f32x4.abs (local.get $vX)) (local.get $vEps))))
        (v128.store (i32.add (i32.const 4096) (local.get $off4)) (local.get $vX))
        (if (i32.eqz (local.get $collapseMono))
          (then
            (local.set $vX (v128.load (i32.add (i32.const 20480) (local.get $off4))))
            (local.set $vX (f32x4.min (local.get $vMax) (f32x4.max (local.get $vMin) (local.get $vX))))
            (local.set $vX (v128.and (local.get $vX) (f32x4.gt (f32x4.abs (local.get $vX)) (local.get $vEps))))
            (v128.store (i32.add (i32.const 20480) (local.get $off4)) (local.get $vX))
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $simdLoop)
      )
    )
    (block $tailDone
      (loop $tailLoop
        (br_if $tailDone (i32.ge_s (local.get $i) (local.get $n)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $f (f32.load (i32.add (i32.const 4096) (local.get $off4))))
        (if (f32.le (f32.abs (local.get $f)) (f32.const 1e-20))
          (then (f32.store (i32.add (i32.const 4096) (local.get $off4)) (f32.const 0.0)))
          (else (f32.store (i32.add (i32.const 4096) (local.get $off4)) (f32.min (f32.const 0.95) (f32.max (f32.const -0.95) (local.get $f)))))
        )
        (if (i32.eqz (local.get $collapseMono))
          (then
            (local.set $f (f32.load (i32.add (i32.const 20480) (local.get $off4))))
            (if (f32.le (f32.abs (local.get $f)) (f32.const 1e-20))
              (then (f32.store (i32.add (i32.const 20480) (local.get $off4)) (f32.const 0.0)))
              (else (f32.store (i32.add (i32.const 20480) (local.get $off4)) (f32.min (f32.const 0.95) (f32.max (f32.const -0.95) (local.get $f)))))
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tailLoop)
      )
    )

    ;; Persist scalar phases & smoothers back into stateF64[0..9]
    (f64.store (i32.const 0) (local.get $phCabA))
    (f64.store (i32.const 8) (local.get $phCabB))
    (f64.store (i32.const 16) (local.get $phLnA))
    (f64.store (i32.const 24) (local.get $phLnB))
    (f64.store (i32.const 32) (local.get $phLnPulse))
    (f64.store (i32.const 40) (local.get $sCab))
    (f64.store (i32.const 48) (local.get $sLn))
    (f64.store (i32.const 56) (local.get $sPl))
    (f64.store (i32.const 64) (local.get $sHz))
    (f64.store (i32.const 72) (local.get $sMst))

    ;; Flush filter states ic1, ic2 for filters 0..3 (byte offsets 80, 120, 160, 200)
    (local.set $slot (i32.const 80))
    (loop $flushLoop
      (f64.store (local.get $slot) (call $flushDenorm (f64.load (local.get $slot))))
      (f64.store (i32.add (local.get $slot) (i32.const 8)) (call $flushDenorm (f64.load (i32.add (local.get $slot) (i32.const 8)))))
      (local.set $slot (i32.add (local.get $slot) (i32.const 40)))
      (br_if $flushLoop (i32.le_s (local.get $slot) (i32.const 200)))
    )
  )
)

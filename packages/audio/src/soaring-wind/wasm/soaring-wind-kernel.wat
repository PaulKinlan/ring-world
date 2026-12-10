;; Zero-import <= 4,096 B WAT/WASM DSP kernel for @arcward/audio `soaring-wind`.
;; Fixed 1-page static linear memory (65,536 B), 0 imports, synchronous compilation.
;;
;; Memory map (65,536 B):
;;   0..159       stateF64[20]  (smoothAlpha, wEnv, tEnv, cEnv, gEnv, 12 SVF states, 2 phases, peakAbs)
;;   256..275     ctrl[5]       (rngL u32, rngR u32, mono i32, reducedMotion i32, anyGust i32)
;;   512..647     blockF64[17]  (4 targets, a1/2/3 W, T, C, whistlePanL/R, lfoInc T/C)
;;   1024..1027   gustActive    (u8[4])
;;   1056..1343   gustSoA       (9 x f64[4]: env, decay, panL, panR, ic1, ic2, a1, a2, a3)
;;   4096..20479  outL[4096]    (f32)
;;   20480..36863 outR[4096]    (f32)

(module
  (memory (export "mem") 1 1)

  (func $sin (param $x f64) (result f64)
    (local $s f64) (local $u f64)
    (if (i32.or (f64.lt (local.get $x) (f64.const 0.0)) (f64.ge (local.get $x) (f64.const 6.283185307179586)))
      (then
        (local.set $x
          (f64.sub
            (local.get $x)
            (f64.mul
              (f64.const 6.283185307179586)
              (f64.floor (f64.mul (local.get $x) (f64.const 0.15915494309189535))))))
        (if (f64.lt (local.get $x) (f64.const 0.0))
          (then (local.set $x (f64.add (local.get $x) (f64.const 6.283185307179586)))))))
    (local.set $s (f64.const 1.0))
    (if (f64.gt (local.get $x) (f64.const 3.141592653589793))
      (then
        (local.set $x (f64.sub (local.get $x) (f64.const 3.141592653589793)))
        (local.set $s (f64.const -1.0))))
    (if (f64.gt (local.get $x) (f64.const 1.5707963267948966))
      (then (local.set $x (f64.sub (f64.const 3.141592653589793) (local.get $x)))))
    (local.set $u (f64.mul (local.get $x) (local.get $x)))
    (f64.mul
      (local.get $s)
      (f64.mul
        (local.get $x)
        (f64.add
          (f64.const 1.0)
          (f64.mul
            (local.get $u)
            (f64.add
              (f64.const -0.16666666666666666)
              (f64.mul
                (local.get $u)
                (f64.add
                  (f64.const 0.008333333333333333)
                  (f64.mul
                    (local.get $u)
                    (f64.add
                      (f64.const -0.0001984126984126984)
                      (f64.mul
                        (local.get $u)
                        (f64.add
                          (f64.const 2.7557319223985893e-6)
                          (f64.mul (local.get $u) (f64.const -2.505210838544172e-8)))))))))))))
  )

  (func $flush_denormal (param $x f64) (result f64)
    (local $ax f64)
    (local.set $ax (f64.abs (local.get $x)))
    (if (i32.and (f64.gt (local.get $ax) (f64.const 1e-20)) (f64.lt (local.get $ax) (f64.const inf)))
      (then (return (local.get $x))))
    (f64.const 0.0)
  )

  (func $soft_clip (param $x f64) (result f64)
    (local $a f64) (local $excess f64) (local $limited f64)
    (local.set $a (f64.abs (local.get $x)))
    (if (f64.le (local.get $a) (f64.const 0.85)) (then (return (local.get $x))))
    (local.set $excess (f64.sub (local.get $a) (f64.const 0.85)))
    (local.set $limited
      (f64.add
        (f64.const 0.85)
        (f64.div
          (f64.mul (f64.const 0.14) (local.get $excess))
          (f64.add (f64.const 0.14) (local.get $excess)))))
    (if (result f64) (f64.lt (local.get $x) (f64.const 0.0))
      (then (f64.neg (local.get $limited)))
      (else (local.get $limited)))
  )

  ;; Renders `frames` (1..4096) stereo soaring wind samples into outL (4096) & outR (20480).
  (func (export "render") (param $frames i32)
    (local $alpha f64)
    (local $wEnv f64) (local $tEnv f64) (local $cEnv f64) (local $gEnv f64)
    (local $wL1 f64) (local $wL2 f64) (local $wR1 f64) (local $wR2 f64)
    (local $tL1 f64) (local $tL2 f64) (local $tR1 f64) (local $tR2 f64)
    (local $cL1 f64) (local $cL2 f64) (local $cR1 f64) (local $cR2 f64)
    (local $tPhase f64) (local $cPhase f64) (local $peak f64)
    (local $rngL i32) (local $rngR i32) (local $mono i32) (local $reducedMotion i32) (local $anyGust i32)
    (local $tW f64) (local $tT f64) (local $tC f64) (local $tG f64)
    (local $a1W f64) (local $a2W f64) (local $a3W f64)
    (local $a1T f64) (local $a2T f64) (local $a3T f64)
    (local $a1C f64) (local $a2C f64) (local $a3C f64)
    (local $panL f64) (local $panR f64) (local $tInc f64) (local $cInc f64)
    (local $i i32) (local $i4 i32) (local $gIdx i32) (local $g8 i32)
    (local $nL f64) (local $nR f64) (local $sigL f64) (local $sigR f64)
    (local $v3 f64) (local $v1 f64) (local $v2 f64)
    (local $v3r f64) (local $v1r f64) (local $v2r f64)
    (local $mod f64) (local $gain f64)
    (local $ic1 f64) (local $ic2 f64) (local $gEnvV f64) (local $sampleG f64)
    (local $oL f64) (local $oR f64) (local $m f64) (local $aL f64) (local $aR f64)

    (local.set $alpha  (f64.load offset=0   (i32.const 0)))
    (local.set $wEnv   (f64.load offset=8   (i32.const 0)))
    (local.set $tEnv   (f64.load offset=16  (i32.const 0)))
    (local.set $cEnv   (f64.load offset=24  (i32.const 0)))
    (local.set $gEnv   (f64.load offset=32  (i32.const 0)))
    (local.set $wL1    (f64.load offset=40  (i32.const 0)))
    (local.set $wL2    (f64.load offset=48  (i32.const 0)))
    (local.set $wR1    (f64.load offset=56  (i32.const 0)))
    (local.set $wR2    (f64.load offset=64  (i32.const 0)))
    (local.set $tL1    (f64.load offset=72  (i32.const 0)))
    (local.set $tL2    (f64.load offset=80  (i32.const 0)))
    (local.set $tR1    (f64.load offset=88  (i32.const 0)))
    (local.set $tR2    (f64.load offset=96  (i32.const 0)))
    (local.set $cL1    (f64.load offset=104 (i32.const 0)))
    (local.set $cL2    (f64.load offset=112 (i32.const 0)))
    (local.set $cR1    (f64.load offset=120 (i32.const 0)))
    (local.set $cR2    (f64.load offset=128 (i32.const 0)))
    (local.set $tPhase (f64.load offset=136 (i32.const 0)))
    (local.set $cPhase (f64.load offset=144 (i32.const 0)))
    (local.set $peak   (f64.load offset=152 (i32.const 0)))

    (local.set $rngL          (i32.load offset=256 (i32.const 0)))
    (local.set $rngR          (i32.load offset=260 (i32.const 0)))
    (local.set $mono          (i32.load offset=264 (i32.const 0)))
    (local.set $reducedMotion (i32.load offset=268 (i32.const 0)))
    (local.set $anyGust       (i32.load offset=272 (i32.const 0)))

    (local.set $tW   (f64.load offset=512 (i32.const 0)))
    (local.set $tT   (f64.load offset=520 (i32.const 0)))
    (local.set $tC   (f64.load offset=528 (i32.const 0)))
    (local.set $tG   (f64.load offset=536 (i32.const 0)))
    (local.set $a1W  (f64.load offset=544 (i32.const 0)))
    (local.set $a2W  (f64.load offset=552 (i32.const 0)))
    (local.set $a3W  (f64.load offset=560 (i32.const 0)))
    (local.set $a1T  (f64.load offset=568 (i32.const 0)))
    (local.set $a2T  (f64.load offset=576 (i32.const 0)))
    (local.set $a3T  (f64.load offset=584 (i32.const 0)))
    (local.set $a1C  (f64.load offset=592 (i32.const 0)))
    (local.set $a2C  (f64.load offset=600 (i32.const 0)))
    (local.set $a3C  (f64.load offset=608 (i32.const 0)))
    (local.set $panL (f64.load offset=616 (i32.const 0)))
    (local.set $panR (f64.load offset=624 (i32.const 0)))
    (local.set $tInc (f64.load offset=632 (i32.const 0)))
    (local.set $cInc (f64.load offset=640 (i32.const 0)))

    (local.set $i (i32.const 0))
    (block $done
      (loop $S
        (br_if $done (i32.ge_s (local.get $i) (local.get $frames)))

        (local.set $wEnv (f64.add (local.get $wEnv) (f64.mul (f64.sub (local.get $tW) (local.get $wEnv)) (local.get $alpha))))
        (local.set $tEnv (f64.add (local.get $tEnv) (f64.mul (f64.sub (local.get $tT) (local.get $tEnv)) (local.get $alpha))))
        (local.set $cEnv (f64.add (local.get $cEnv) (f64.mul (f64.sub (local.get $tC) (local.get $cEnv)) (local.get $alpha))))
        (local.set $gEnv (f64.add (local.get $gEnv) (f64.mul (f64.sub (local.get $tG) (local.get $gEnv)) (local.get $alpha))))

        ;; rngL
        (local.set $rngL (i32.xor (local.get $rngL) (i32.shl (local.get $rngL) (i32.const 13))))
        (local.set $rngL (i32.xor (local.get $rngL) (i32.shr_u (local.get $rngL) (i32.const 17))))
        (local.set $rngL (i32.xor (local.get $rngL) (i32.shl (local.get $rngL) (i32.const 5))))
        (if (i32.eqz (local.get $rngL)) (then (local.set $rngL (i32.const 1))))
        (local.set $nL
          (f64.sub
            (f64.mul (f64.mul (f64.convert_i32_u (local.get $rngL)) (f64.const 4.656612875245797e-10)) (f64.const 2.0))
            (f64.const 1.0)))

        (if (local.get $mono)
          (then (local.set $nR (local.get $nL)))
          (else
            (local.set $rngR (i32.xor (local.get $rngR) (i32.shl (local.get $rngR) (i32.const 13))))
            (local.set $rngR (i32.xor (local.get $rngR) (i32.shr_u (local.get $rngR) (i32.const 17))))
            (local.set $rngR (i32.xor (local.get $rngR) (i32.shl (local.get $rngR) (i32.const 5))))
            (if (i32.eqz (local.get $rngR)) (then (local.set $rngR (i32.const 3))))
            (local.set $nR
              (f64.sub
                (f64.mul (f64.mul (f64.convert_i32_u (local.get $rngR)) (f64.const 4.656612875245797e-10)) (f64.const 2.0))
                (f64.const 1.0)))))

        (local.set $sigL (f64.const 0.0))
        (local.set $sigR (f64.const 0.0))

        ;; 1. Wing-whistle bandpass (TPT SVF).
        (if (f64.gt (local.get $wEnv) (f64.const 1e-5))
          (then
            (local.set $v3  (f64.sub (local.get $nL) (local.get $wL2)))
            (local.set $v1  (f64.add (f64.mul (local.get $a1W) (local.get $wL1)) (f64.mul (local.get $a2W) (local.get $v3))))
            (local.set $v2  (f64.add (local.get $wL2) (f64.add (f64.mul (local.get $a2W) (local.get $wL1)) (f64.mul (local.get $a3W) (local.get $v3)))))
            (local.set $wL1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $wL1)))
            (local.set $wL2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $wL2)))

            (local.set $v3r (f64.sub (local.get $nR) (local.get $wR2)))
            (local.set $v1r (f64.add (f64.mul (local.get $a1W) (local.get $wR1)) (f64.mul (local.get $a2W) (local.get $v3r))))
            (local.set $v2r (f64.add (local.get $wR2) (f64.add (f64.mul (local.get $a2W) (local.get $wR1)) (f64.mul (local.get $a3W) (local.get $v3r)))))
            (local.set $wR1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1r)) (local.get $wR1)))
            (local.set $wR2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2r)) (local.get $wR2)))

            (local.set $sigL (f64.add (local.get $sigL) (f64.mul (f64.mul (f64.mul (local.get $v1)  (local.get $wEnv)) (local.get $panL)) (f64.const 0.42))))
            (local.set $sigR (f64.add (local.get $sigR) (f64.mul (f64.mul (f64.mul (local.get $v1r) (local.get $wEnv)) (local.get $panR)) (f64.const 0.42))))))

        ;; 2. Thermal updraft low-mid swell.
        (if (f64.gt (local.get $tEnv) (f64.const 1e-5))
          (then
            (local.set $tPhase (f64.add (local.get $tPhase) (local.get $tInc)))
            (if (f64.ge (local.get $tPhase) (f64.const 6.283185307179586))
              (then (local.set $tPhase (f64.sub (local.get $tPhase) (f64.const 6.283185307179586)))))
            (local.set $mod
              (if (result f64) (local.get $reducedMotion)
                (then (f64.const 1.0))
                (else (f64.add (f64.const 0.84) (f64.mul (f64.const 0.16) (call $sin (local.get $tPhase)))))))

            (local.set $v3  (f64.sub (local.get $nL) (local.get $tL2)))
            (local.set $v1  (f64.add (f64.mul (local.get $a1T) (local.get $tL1)) (f64.mul (local.get $a2T) (local.get $v3))))
            (local.set $v2  (f64.add (local.get $tL2) (f64.add (f64.mul (local.get $a2T) (local.get $tL1)) (f64.mul (local.get $a3T) (local.get $v3)))))
            (local.set $tL1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $tL1)))
            (local.set $tL2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $tL2)))

            (local.set $v3r (f64.sub (local.get $nR) (local.get $tR2)))
            (local.set $v1r (f64.add (f64.mul (local.get $a1T) (local.get $tR1)) (f64.mul (local.get $a2T) (local.get $v3r))))
            (local.set $v2r (f64.add (local.get $tR2) (f64.add (f64.mul (local.get $a2T) (local.get $tR1)) (f64.mul (local.get $a3T) (local.get $v3r)))))
            (local.set $tR1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1r)) (local.get $tR1)))
            (local.set $tR2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2r)) (local.get $tR2)))

            (local.set $gain (f64.mul (f64.mul (local.get $tEnv) (local.get $mod)) (f64.const 0.55)))
            (local.set $sigL (f64.add (local.get $sigL) (f64.mul (f64.add (local.get $v1)  (f64.mul (f64.const 0.45) (local.get $v2)))  (local.get $gain))))
            (local.set $sigR (f64.add (local.get $sigR) (f64.mul (f64.add (local.get $v1r) (f64.mul (f64.const 0.45) (local.get $v2r))) (local.get $gain))))))

        ;; 3. Cloud-deck moisture flutter.
        (if (f64.gt (local.get $cEnv) (f64.const 1e-5))
          (then
            (local.set $cPhase (f64.add (local.get $cPhase) (local.get $cInc)))
            (if (f64.ge (local.get $cPhase) (f64.const 6.283185307179586))
              (then (local.set $cPhase (f64.sub (local.get $cPhase) (f64.const 6.283185307179586)))))
            (local.set $mod
              (if (result f64) (local.get $reducedMotion)
                (then (f64.const 1.0))
                (else (f64.add (f64.const 0.86) (f64.mul (f64.const 0.14) (call $sin (local.get $cPhase)))))))

            (local.set $v3  (f64.sub (local.get $nL) (local.get $cL2)))
            (local.set $v1  (f64.add (f64.mul (local.get $a1C) (local.get $cL1)) (f64.mul (local.get $a2C) (local.get $v3))))
            (local.set $v2  (f64.add (local.get $cL2) (f64.add (f64.mul (local.get $a2C) (local.get $cL1)) (f64.mul (local.get $a3C) (local.get $v3)))))
            (local.set $cL1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $cL1)))
            (local.set $cL2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $cL2)))

            (local.set $v3r (f64.sub (local.get $nR) (local.get $cR2)))
            (local.set $v1r (f64.add (f64.mul (local.get $a1C) (local.get $cR1)) (f64.mul (local.get $a2C) (local.get $v3r))))
            (local.set $v2r (f64.add (local.get $cR2) (f64.add (f64.mul (local.get $a2C) (local.get $cR1)) (f64.mul (local.get $a3C) (local.get $v3r)))))
            (local.set $cR1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1r)) (local.get $cR1)))
            (local.set $cR2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2r)) (local.get $cR2)))

            (local.set $gain (f64.mul (f64.mul (local.get $cEnv) (local.get $mod)) (f64.const 0.34)))
            (local.set $sigL (f64.add (local.get $sigL) (f64.mul (local.get $v1)  (local.get $gain))))
            (local.set $sigR (f64.add (local.get $sigR) (f64.mul (local.get $v1r) (local.get $gain))))))

        ;; 4. Fixed 4-voice gust/vortex pool.
        (if (local.get $anyGust)
          (then
            (local.set $gIdx (i32.const 0))
            (block $g_done
              (loop $G
                (br_if $g_done (i32.ge_s (local.get $gIdx) (i32.const 4)))
                (if (i32.load8_u offset=1024 (local.get $gIdx))
                  (then
                    (local.set $g8 (i32.shl (local.get $gIdx) (i32.const 3)))
                    (local.set $ic1 (f64.load offset=1184 (local.get $g8)))
                    (local.set $ic2 (f64.load offset=1216 (local.get $g8)))
                    (local.set $v3 (f64.sub (local.get $nL) (local.get $ic2)))
                    (local.set $v1 (f64.add (f64.mul (f64.load offset=1248 (local.get $g8)) (local.get $ic1)) (f64.mul (f64.load offset=1280 (local.get $g8)) (local.get $v3))))
                    (local.set $v2 (f64.add (local.get $ic2) (f64.add (f64.mul (f64.load offset=1280 (local.get $g8)) (local.get $ic1)) (f64.mul (f64.load offset=1312 (local.get $g8)) (local.get $v3)))))
                    (local.set $ic1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1)))
                    (local.set $ic2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2)))
                    (local.set $gEnvV (f64.load offset=1056 (local.get $g8)))
                    (local.set $sampleG (f64.mul (local.get $v1) (local.get $gEnvV)))
                    (local.set $sigL (f64.add (local.get $sigL) (f64.mul (local.get $sampleG) (f64.load offset=1120 (local.get $g8)))))
                    (local.set $sigR (f64.add (local.get $sigR) (f64.mul (local.get $sampleG) (f64.load offset=1152 (local.get $g8)))))
                    (local.set $gEnvV (f64.mul (local.get $gEnvV) (f64.load offset=1088 (local.get $g8))))
                    (if (f64.lt (local.get $gEnvV) (f64.const 1e-5))
                      (then
                        (i32.store8 offset=1024 (local.get $gIdx) (i32.const 0))
                        (f64.store offset=1056 (local.get $g8) (f64.const 0.0))
                        (f64.store offset=1184 (local.get $g8) (f64.const 0.0))
                        (f64.store offset=1216 (local.get $g8) (f64.const 0.0)))
                      (else
                        (f64.store offset=1056 (local.get $g8) (local.get $gEnvV))
                        (f64.store offset=1184 (local.get $g8) (local.get $ic1))
                        (f64.store offset=1216 (local.get $g8) (local.get $ic2))))))
                (local.set $gIdx (i32.add (local.get $gIdx) (i32.const 1)))
                (br $G)))))

        (local.set $oL (call $soft_clip (f64.mul (local.get $sigL) (local.get $gEnv))))
        (local.set $oR (call $soft_clip (f64.mul (local.get $sigR) (local.get $gEnv))))
        (if (local.get $mono)
          (then
            (local.set $m (f64.mul (f64.const 0.5) (f64.add (local.get $oL) (local.get $oR))))
            (local.set $oL (local.get $m))
            (local.set $oR (local.get $m))))

        (local.set $i4 (i32.shl (local.get $i) (i32.const 2)))
        (f32.store offset=4096  (local.get $i4) (f32.demote_f64 (local.get $oL)))
        (f32.store offset=20480 (local.get $i4) (f32.demote_f64 (local.get $oR)))

        (local.set $aL (f64.abs (local.get $oL)))
        (local.set $aR (f64.abs (local.get $oR)))
        (if (f64.gt (local.get $aL) (local.get $peak)) (then (local.set $peak (local.get $aL))))
        (if (f64.gt (local.get $aR) (local.get $peak)) (then (local.set $peak (local.get $aR))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $S)
      )
    )

    (f64.store offset=8   (i32.const 0) (call $flush_denormal (local.get $wEnv)))
    (f64.store offset=16  (i32.const 0) (call $flush_denormal (local.get $tEnv)))
    (f64.store offset=24  (i32.const 0) (call $flush_denormal (local.get $cEnv)))
    (f64.store offset=32  (i32.const 0) (call $flush_denormal (local.get $gEnv)))
    (f64.store offset=40  (i32.const 0) (call $flush_denormal (local.get $wL1)))
    (f64.store offset=48  (i32.const 0) (call $flush_denormal (local.get $wL2)))
    (f64.store offset=56  (i32.const 0) (call $flush_denormal (local.get $wR1)))
    (f64.store offset=64  (i32.const 0) (call $flush_denormal (local.get $wR2)))
    (f64.store offset=72  (i32.const 0) (call $flush_denormal (local.get $tL1)))
    (f64.store offset=80  (i32.const 0) (call $flush_denormal (local.get $tL2)))
    (f64.store offset=88  (i32.const 0) (call $flush_denormal (local.get $tR1)))
    (f64.store offset=96  (i32.const 0) (call $flush_denormal (local.get $tR2)))
    (f64.store offset=104 (i32.const 0) (call $flush_denormal (local.get $cL1)))
    (f64.store offset=112 (i32.const 0) (call $flush_denormal (local.get $cL2)))
    (f64.store offset=120 (i32.const 0) (call $flush_denormal (local.get $cR1)))
    (f64.store offset=128 (i32.const 0) (call $flush_denormal (local.get $cR2)))
    (f64.store offset=136 (i32.const 0) (local.get $tPhase))
    (f64.store offset=144 (i32.const 0) (local.get $cPhase))
    (f64.store offset=152 (i32.const 0) (local.get $peak))
    (i32.store offset=256 (i32.const 0) (local.get $rngL))
    (i32.store offset=260 (i32.const 0) (local.get $rngR))
  )
)

;; Zero-import <= 4,096 B WAT/WASM DSP kernel for @arcward/audio `maglev-transit`.
;; Fixed 1-page static linear memory (65,536 B), 0 imports, synchronous compilation.
;;
;; Memory map (65,536 B):
;;   0..215     stateF64[27]   (dt, alpha, 6 env, 3 phase, peakAbs, 3x5 SVF state)
;;   256..259   rng            (u32 xorshift32 state)
;;   512..575   targetF64[8]   (coil, coilHz, tube, rim, brake, gain, masterGain, bulkheadRate)
;;   768..779   flagsI32[3]    (activeFlag, canConduct, mono)
;;   1024..1039 detentAmp      (f32[4])
;;   1040..1055 detentDecay    (f32[4])
;;   1056..1071 detentPanL     (f32[4])
;;   1072..1087 detentPanR     (f32[4])
;;   1088..1119 detentPhaseA   (f64[4])
;;   1120..1151 detentPhaseB   (f64[4])
;;   1152..1183 detentFreqA    (f64[4])
;;   1184..1215 detentFreqB    (f64[4])
;;   4096..20479  outL[4096]   (f32)
;;   20480..36863 outR[4096]   (f32)

(module
  (memory (export "mem") 1 1)

  (func $wrap01 (param $x f64) (result f64)
    (local $r f64)
    (local.set $r (f64.sub (local.get $x) (f64.floor (local.get $x))))
    (if (f64.ge (local.get $r) (f64.const 1.0)) (then (return (f64.const 0.0))))
    (local.get $r)
  )

  ;; Degree-11 quadrant-folded Taylor sin(2*pi*p) for p in [0, 1) (< 6e-8 max error).
  (func $sin_turn (param $p f64) (result f64)
    (local $x f64) (local $s f64) (local $u f64)
    (local.set $x (f64.mul (call $wrap01 (local.get $p)) (f64.const 6.283185307179586)))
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
    (local $ax f64) (local $excess f64) (local $shaped f64)
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.le (local.get $ax) (f64.const 0.72)) (then (return (local.get $x))))
    (local.set $excess (f64.sub (local.get $ax) (f64.const 0.72)))
    (local.set $shaped
      (f64.add
        (f64.const 0.72)
        (f64.div
          (f64.mul (f64.const 0.26) (local.get $excess))
          (f64.add (f64.const 0.26) (local.get $excess)))))
    (if (result f64) (f64.lt (local.get $x) (f64.const 0.0))
      (then (f64.neg (local.get $shaped)))
      (else (local.get $shaped)))
  )

  (func $rng_next (result f64)
    (local $x i32)
    (local.set $x (i32.load offset=256 (i32.const 0)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (i32.store offset=256 (i32.const 0) (local.get $x))
    (f64.sub
      (f64.div (f64.convert_i32_u (local.get $x)) (f64.const 2147483648.0))
      (f64.const 1.0))
  )

  (func $svf_step_band (param $off i32) (param $x f64) (result f64)
    (local $ic1 f64) (local $ic2 f64) (local $v3 f64) (local $v1 f64) (local $v2 f64)
    (local.set $ic1 (f64.load offset=0 (local.get $off)))
    (local.set $ic2 (f64.load offset=8 (local.get $off)))
    (local.set $v3 (f64.sub (local.get $x) (local.get $ic2)))
    (local.set $v1
      (f64.add
        (f64.mul (f64.load offset=16 (local.get $off)) (local.get $ic1))
        (f64.mul (f64.load offset=24 (local.get $off)) (local.get $v3))))
    (local.set $v2
      (f64.add
        (local.get $ic2)
        (f64.add
          (f64.mul (f64.load offset=24 (local.get $off)) (local.get $ic1))
          (f64.mul (f64.load offset=32 (local.get $off)) (local.get $v3)))))
    (f64.store offset=0 (local.get $off) (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1)))
    (f64.store offset=8 (local.get $off) (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2)))
    (local.get $v1)
  )

  (func $svf_flush (param $off i32)
    (f64.store offset=0 (local.get $off) (call $flush_denormal (f64.load offset=0 (local.get $off))))
    (f64.store offset=8 (local.get $off) (call $flush_denormal (f64.load offset=8 (local.get $off))))
  )

  ;; Renders `frames` (1..4096) stereo samples into outL (4096) & outR (20480).
  ;; Returns 0 on exact silent fast-path (callers zero output directly), 1 when synthesized.
  (func (export "renderBlock") (param $frames i32) (result i32)
    (local $activeFlag i32) (local $mono i32) (local $activeDetents i32)
    (local $i i32) (local $k i32) (local $k4 i32) (local $k8 i32) (local $i4 i32)
    (local $dt f64) (local $alpha f64)
    (local $coilEnv f64) (local $coilHzEnv f64) (local $tubeEnv f64)
    (local $rimEnv f64) (local $brakeEnv f64) (local $gainEnv f64)
    (local $coilPhase f64) (local $bulkheadPhase f64) (local $brakePhase f64)
    (local $peak f64)
    (local $tCoil f64) (local $tCoilHz f64) (local $tTube f64) (local $tRim f64)
    (local $tBrake f64) (local $tGain f64) (local $tMaster f64) (local $bulkheadRate f64)
    (local $l f64) (local $r f64) (local $hum f64) (local $passBy f64)
    (local $tubeNoise f64) (local $g f64) (local $whine f64)
    (local $amp f64) (local $pa f64) (local $pb f64) (local $chime f64)
    (local $master f64) (local $finalL f64) (local $finalR f64) (local $m f64) (local $am f64)
    (local $detentMaster f64)

    (local.set $activeFlag (i32.load offset=768 (i32.const 0)))
    (if (i32.eqz (i32.load offset=772 (i32.const 0)))
      (then
        (f32.store offset=1024 (i32.const 0) (f32.const 0.0))
        (f32.store offset=1028 (i32.const 0) (f32.const 0.0))
        (f32.store offset=1032 (i32.const 0) (f32.const 0.0))
        (f32.store offset=1036 (i32.const 0) (f32.const 0.0))))

    (local.set $activeDetents (i32.const 0))
    (local.set $k (i32.const 0))
    (block $det_cnt_done
      (loop $DC
        (br_if $det_cnt_done (i32.ge_s (local.get $k) (i32.const 4)))
        (if (f64.gt (f64.promote_f32 (f32.load offset=1024 (i32.shl (local.get $k) (i32.const 2)))) (f64.const 1e-6))
          (then (local.set $activeDetents (i32.add (local.get $activeDetents) (i32.const 1)))))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $DC)
      )
    )

    (local.set $coilEnv (f64.load offset=16 (i32.const 0)))
    (local.set $tubeEnv (f64.load offset=32 (i32.const 0)))
    (local.set $rimEnv  (f64.load offset=40 (i32.const 0)))
    (local.set $brakeEnv (f64.load offset=48 (i32.const 0)))

    (if (i32.and
          (i32.and (i32.eqz (local.get $activeFlag)) (i32.eqz (local.get $activeDetents)))
          (i32.and
            (i32.and (f64.le (local.get $coilEnv) (f64.const 1e-6)) (f64.le (local.get $tubeEnv) (f64.const 1e-6)))
            (i32.and (f64.le (local.get $rimEnv) (f64.const 1e-6)) (f64.le (local.get $brakeEnv) (f64.const 1e-6)))))
      (then
        (f64.store offset=16 (i32.const 0) (f64.const 0.0))
        (f64.store offset=32 (i32.const 0) (f64.const 0.0))
        (f64.store offset=40 (i32.const 0) (f64.const 0.0))
        (f64.store offset=48 (i32.const 0) (f64.const 0.0))
        (f64.store offset=56 (i32.const 0) (f64.const 0.0))
        (return (i32.const 0))))

    (local.set $dt            (f64.load offset=0  (i32.const 0)))
    (local.set $alpha         (f64.load offset=8  (i32.const 0)))
    (local.set $coilHzEnv     (f64.load offset=24 (i32.const 0)))
    (local.set $gainEnv       (f64.load offset=56 (i32.const 0)))
    (local.set $coilPhase     (f64.load offset=64 (i32.const 0)))
    (local.set $bulkheadPhase (f64.load offset=72 (i32.const 0)))
    (local.set $brakePhase    (f64.load offset=80 (i32.const 0)))
    (local.set $peak          (f64.load offset=88 (i32.const 0)))

    (local.set $tCoil        (f64.load offset=512 (i32.const 0)))
    (local.set $tCoilHz      (f64.load offset=520 (i32.const 0)))
    (local.set $tTube        (f64.load offset=528 (i32.const 0)))
    (local.set $tRim         (f64.load offset=536 (i32.const 0)))
    (local.set $tBrake       (f64.load offset=544 (i32.const 0)))
    (local.set $tGain        (f64.load offset=552 (i32.const 0)))
    (local.set $tMaster      (f64.load offset=560 (i32.const 0)))
    (local.set $bulkheadRate (f64.load offset=568 (i32.const 0)))
    (local.set $mono         (i32.load offset=776 (i32.const 0)))
    (local.set $detentMaster (if (result f64) (i32.gt_s (local.get $activeDetents) (i32.const 0)) (then (local.get $tMaster)) (else (f64.const 0.0))))

    (local.set $i (i32.const 0))
    (block $samples_done
      (loop $S
        (br_if $samples_done (i32.ge_s (local.get $i) (local.get $frames)))

        (local.set $coilEnv   (f64.add (local.get $coilEnv)   (f64.mul (f64.sub (local.get $tCoil)   (local.get $coilEnv))   (local.get $alpha))))
        (local.set $coilHzEnv (f64.add (local.get $coilHzEnv) (f64.mul (f64.sub (local.get $tCoilHz) (local.get $coilHzEnv)) (local.get $alpha))))
        (local.set $tubeEnv   (f64.add (local.get $tubeEnv)   (f64.mul (f64.sub (local.get $tTube)   (local.get $tubeEnv))   (local.get $alpha))))
        (local.set $rimEnv    (f64.add (local.get $rimEnv)    (f64.mul (f64.sub (local.get $tRim)    (local.get $rimEnv))    (local.get $alpha))))
        (local.set $brakeEnv  (f64.add (local.get $brakeEnv)  (f64.mul (f64.sub (local.get $tBrake)  (local.get $brakeEnv))  (local.get $alpha))))
        (local.set $gainEnv   (f64.add (local.get $gainEnv)   (f64.mul (f64.sub (local.get $tGain)   (local.get $gainEnv))   (local.get $alpha))))

        (local.set $l (f64.const 0.0))
        (local.set $r (f64.const 0.0))

        ;; 1. Coil hum (fundamental + 3rd harmonic).
        (if (f64.gt (local.get $coilEnv) (f64.const 1e-6))
          (then
            (local.set $coilPhase (call $wrap01 (f64.add (local.get $coilPhase) (f64.mul (local.get $coilHzEnv) (local.get $dt)))))
            (local.set $hum
              (f64.mul
                (f64.mul
                  (f64.add
                    (f64.mul (f64.const 0.74) (call $sin_turn (local.get $coilPhase)))
                    (f64.mul (f64.const 0.26) (call $sin_turn (call $wrap01 (f64.mul (local.get $coilPhase) (f64.const 3.0))))))
                  (f64.const 0.16))
                (local.get $coilEnv)))
            (local.set $l (f64.add (local.get $l) (local.get $hum)))
            (local.set $r (f64.add (local.get $r) (local.get $hum)))))

        ;; 2. Tube tunnel resonance + bulkhead pass-by whoosh.
        (if (f64.gt (local.get $tubeEnv) (f64.const 1e-6))
          (then
            (local.set $bulkheadPhase (call $wrap01 (f64.add (local.get $bulkheadPhase) (f64.mul (local.get $bulkheadRate) (local.get $dt)))))
            (local.set $passBy (f64.add (f64.const 0.65) (f64.mul (f64.const 0.35) (call $sin_turn (local.get $bulkheadPhase)))))
            (local.set $tubeNoise
              (f64.mul
                (f64.mul
                  (f64.mul (call $svf_step_band (i32.const 96) (call $rng_next)) (local.get $passBy))
                  (f64.const 0.22))
                (local.get $tubeEnv)))
            (local.set $l (f64.add (local.get $l) (f64.mul (local.get $tubeNoise) (f64.const 1.03))))
            (local.set $r (f64.add (local.get $r) (f64.mul (local.get $tubeNoise) (f64.const 0.97))))))

        ;; 3. Rim-wall aerodynamic wind shear.
        (if (f64.gt (local.get $rimEnv) (f64.const 1e-6))
          (then
            (local.set $g (f64.mul (f64.const 0.2) (local.get $rimEnv)))
            (local.set $l (f64.add (local.get $l) (f64.mul (call $svf_step_band (i32.const 136) (call $rng_next)) (local.get $g))))
            (local.set $r (f64.add (local.get $r) (f64.mul (call $svf_step_band (i32.const 176) (call $rng_next)) (local.get $g))))))

        ;; 4. Regenerative braking whine.
        (if (f64.gt (local.get $brakeEnv) (f64.const 1e-6))
          (then
            (local.set $brakePhase
              (call $wrap01
                (f64.add
                  (local.get $brakePhase)
                  (f64.mul (f64.add (f64.mul (local.get $coilHzEnv) (f64.const 2.5)) (f64.const 140.0)) (local.get $dt)))))
            (local.set $whine (f64.mul (f64.mul (call $sin_turn (local.get $brakePhase)) (f64.const 0.08)) (local.get $brakeEnv)))
            (local.set $l (f64.add (local.get $l) (local.get $whine)))
            (local.set $r (f64.add (local.get $r) (local.get $whine)))))

        ;; 5. Fixed 4-voice station brake-chime detents.
        (local.set $k (i32.const 0))
        (block $det_done
          (loop $D
            (br_if $det_done (i32.ge_s (local.get $k) (i32.const 4)))
            (local.set $k4 (i32.shl (local.get $k) (i32.const 2)))
            (local.set $amp (f64.promote_f32 (f32.load offset=1024 (local.get $k4))))
            (if (f64.le (local.get $amp) (f64.const 1e-6))
              (then (f32.store offset=1024 (local.get $k4) (f32.const 0.0)))
              (else
                (local.set $k8 (i32.shl (local.get $k) (i32.const 3)))
                (local.set $pa (call $wrap01 (f64.add (f64.load offset=1088 (local.get $k8)) (f64.mul (f64.load offset=1152 (local.get $k8)) (local.get $dt)))))
                (local.set $pb (call $wrap01 (f64.add (f64.load offset=1120 (local.get $k8)) (f64.mul (f64.load offset=1184 (local.get $k8)) (local.get $dt)))))
                (f64.store offset=1088 (local.get $k8) (local.get $pa))
                (f64.store offset=1120 (local.get $k8) (local.get $pb))
                (local.set $chime
                  (f64.mul
                    (f64.add
                      (f64.mul (f64.const 0.6) (call $sin_turn (local.get $pa)))
                      (f64.mul (f64.const 0.4) (call $sin_turn (local.get $pb))))
                    (local.get $amp)))
                (local.set $l (f64.add (local.get $l) (f64.mul (local.get $chime) (f64.promote_f32 (f32.load offset=1056 (local.get $k4))))))
                (local.set $r (f64.add (local.get $r) (f64.mul (local.get $chime) (f64.promote_f32 (f32.load offset=1072 (local.get $k4))))))
                (f32.store offset=1024 (local.get $k4)
                  (f32.demote_f64 (f64.mul (local.get $amp) (f64.promote_f32 (f32.load offset=1040 (local.get $k4))))))
              ))
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $D)
          )
        )

        (local.set $master (f64.max (local.get $gainEnv) (local.get $detentMaster)))
        (local.set $finalL (call $flush_denormal (call $soft_clip (f64.mul (local.get $l) (local.get $master)))))
        (local.set $finalR (call $flush_denormal (call $soft_clip (f64.mul (local.get $r) (local.get $master)))))
        (local.set $i4 (i32.shl (local.get $i) (i32.const 2)))

        (if (local.get $mono)
          (then
            (local.set $m (call $flush_denormal (f64.mul (f64.const 0.5) (f64.add (local.get $finalL) (local.get $finalR)))))
            (f32.store offset=4096  (local.get $i4) (f32.demote_f64 (local.get $m)))
            (f32.store offset=20480 (local.get $i4) (f32.demote_f64 (local.get $m)))
            (local.set $am (f64.abs (local.get $m)))
            (if (f64.gt (local.get $am) (local.get $peak)) (then (local.set $peak (local.get $am)))))
          (else
            (f32.store offset=4096  (local.get $i4) (f32.demote_f64 (local.get $finalL)))
            (f32.store offset=20480 (local.get $i4) (f32.demote_f64 (local.get $finalR)))
            (local.set $am (f64.max (f64.abs (local.get $finalL)) (f64.abs (local.get $finalR))))
            (if (f64.gt (local.get $am) (local.get $peak)) (then (local.set $peak (local.get $am))))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $S)
      )
    )

    (if (i32.eqz (local.get $activeFlag))
      (then
        (if (f64.le (local.get $coilEnv)  (f64.const 1e-6)) (then (local.set $coilEnv  (f64.const 0.0))))
        (if (f64.le (local.get $tubeEnv)  (f64.const 1e-6)) (then (local.set $tubeEnv  (f64.const 0.0))))
        (if (f64.le (local.get $rimEnv)   (f64.const 1e-6)) (then (local.set $rimEnv   (f64.const 0.0))))
        (if (f64.le (local.get $brakeEnv) (f64.const 1e-6)) (then (local.set $brakeEnv (f64.const 0.0))))))

    (f64.store offset=16 (i32.const 0) (local.get $coilEnv))
    (f64.store offset=24 (i32.const 0) (local.get $coilHzEnv))
    (f64.store offset=32 (i32.const 0) (local.get $tubeEnv))
    (f64.store offset=40 (i32.const 0) (local.get $rimEnv))
    (f64.store offset=48 (i32.const 0) (local.get $brakeEnv))
    (f64.store offset=56 (i32.const 0) (local.get $gainEnv))
    (f64.store offset=64 (i32.const 0) (local.get $coilPhase))
    (f64.store offset=72 (i32.const 0) (local.get $bulkheadPhase))
    (f64.store offset=80 (i32.const 0) (local.get $brakePhase))
    (f64.store offset=88 (i32.const 0) (local.get $peak))
    (call $svf_flush (i32.const 96))
    (call $svf_flush (i32.const 136))
    (call $svf_flush (i32.const 176))
    (i32.const 1)
  )
)

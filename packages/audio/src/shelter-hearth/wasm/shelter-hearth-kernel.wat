;; Zero-import <= 4,096 B WAT/WASM DSP kernel for @arcward/audio `shelter-hearth`.
;; Fixed 1-page static linear memory (65,536 B), 0 imports, synchronous compilation.
;;
;; Memory map (65,536 B):
;;   0..271      stateF64[34]  (dt, alpha, 5 env, 6 phase, peakAbs, 4x5 SVF state)
;;   384..387    rng           (u32 xorshift32 state)
;;   512..583    targetF64[9]  (ember, storm, creak, beacon, gain, masterGain, hearthHzA, hearthHzB, rateScale)
;;   768..779    flagsI32[3]   (activeFlag, mono, activeEmbers)
;;   1024..1047  emberAmp      (f32[6])
;;   1048..1071  emberDecay    (f32[6])
;;   1072..1095  emberPhase    (f32[6])
;;   1096..1119  emberFreq     (f32[6])
;;   1120..1143  emberPanL     (f32[6])
;;   1144..1167  emberPanR     (f32[6])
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
    (local.set $x (i32.load offset=384 (i32.const 0)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (i32.store offset=384 (i32.const 0) (local.get $x))
    (f64.sub
      (f64.div (f64.convert_i32_u (local.get $x)) (f64.const 2147483648.0))
      (f64.const 1.0))
  )

  (func $svf_step (param $off i32) (param $x f64) (param $low i32) (result f64)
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
    (if (result f64) (local.get $low) (then (local.get $v2)) (else (local.get $v1)))
  )

  (func $svf_flush (param $off i32)
    (f64.store offset=0 (local.get $off) (call $flush_denormal (f64.load offset=0 (local.get $off))))
    (f64.store offset=8 (local.get $off) (call $flush_denormal (f64.load offset=8 (local.get $off))))
  )

  ;; Renders `frames` (1..4096) stereo samples into outL (4096) & outR (20480).
  (func (export "renderBlock") (param $frames i32)
    (local $activeFlag i32) (local $mono i32) (local $activeEmbers i32)
    (local $i i32) (local $k i32) (local $k4 i32) (local $i4 i32)
    (local $dt f64) (local $alpha f64)
    (local $emberEnv f64) (local $stormEnv f64) (local $creakEnv f64) (local $beaconEnv f64) (local $gainEnv f64)
    (local $hearthPhaseA f64) (local $hearthPhaseB f64) (local $creakLfoPhase f64)
    (local $beaconPhaseA f64) (local $beaconPhaseB f64) (local $beaconLfoPhase f64)
    (local $peak f64)
    (local $tEmber f64) (local $tStorm f64) (local $tCreak f64) (local $tBeacon f64) (local $tGain f64)
    (local $tMaster f64) (local $hearthHzA f64) (local $hearthHzB f64) (local $rateScale f64)
    (local $emberMaster f64)
    (local $l f64) (local $r f64)
    (local $warmTone f64) (local $emberNoise f64) (local $hearth f64)
    (local $amp f64) (local $ph f64) (local $snap f64)
    (local $g f64) (local $pulse f64) (local $creak f64) (local $breathe f64) (local $hum f64)
    (local $master f64) (local $finalL f64) (local $finalR f64) (local $m f64) (local $am f64)

    (local.set $dt             (f64.load offset=0  (i32.const 0)))
    (local.set $alpha          (f64.load offset=8  (i32.const 0)))
    (local.set $emberEnv       (f64.load offset=16 (i32.const 0)))
    (local.set $stormEnv       (f64.load offset=24 (i32.const 0)))
    (local.set $creakEnv       (f64.load offset=32 (i32.const 0)))
    (local.set $beaconEnv      (f64.load offset=40 (i32.const 0)))
    (local.set $gainEnv        (f64.load offset=48 (i32.const 0)))
    (local.set $hearthPhaseA   (f64.load offset=56 (i32.const 0)))
    (local.set $hearthPhaseB   (f64.load offset=64 (i32.const 0)))
    (local.set $creakLfoPhase  (f64.load offset=72 (i32.const 0)))
    (local.set $beaconPhaseA   (f64.load offset=80 (i32.const 0)))
    (local.set $beaconPhaseB   (f64.load offset=88 (i32.const 0)))
    (local.set $beaconLfoPhase (f64.load offset=96 (i32.const 0)))
    (local.set $peak           (f64.load offset=104 (i32.const 0)))

    (local.set $tEmber    (f64.load offset=512 (i32.const 0)))
    (local.set $tStorm    (f64.load offset=520 (i32.const 0)))
    (local.set $tCreak    (f64.load offset=528 (i32.const 0)))
    (local.set $tBeacon   (f64.load offset=536 (i32.const 0)))
    (local.set $tGain     (f64.load offset=544 (i32.const 0)))
    (local.set $tMaster   (f64.load offset=552 (i32.const 0)))
    (local.set $hearthHzA (f64.load offset=560 (i32.const 0)))
    (local.set $hearthHzB (f64.load offset=568 (i32.const 0)))
    (local.set $rateScale (f64.load offset=576 (i32.const 0)))

    (local.set $activeFlag   (i32.load offset=768 (i32.const 0)))
    (local.set $mono         (i32.load offset=772 (i32.const 0)))
    (local.set $activeEmbers (i32.load offset=776 (i32.const 0)))
    (local.set $emberMaster (if (result f64) (i32.gt_s (local.get $activeEmbers) (i32.const 0)) (then (local.get $tMaster)) (else (f64.const 0.0))))

    (local.set $i (i32.const 0))
    (block $samples_done
      (loop $S
        (br_if $samples_done (i32.ge_s (local.get $i) (local.get $frames)))

        (local.set $emberEnv  (f64.add (local.get $emberEnv)  (f64.mul (f64.sub (local.get $tEmber)  (local.get $emberEnv))  (local.get $alpha))))
        (local.set $stormEnv  (f64.add (local.get $stormEnv)  (f64.mul (f64.sub (local.get $tStorm)  (local.get $stormEnv))  (local.get $alpha))))
        (local.set $creakEnv  (f64.add (local.get $creakEnv)  (f64.mul (f64.sub (local.get $tCreak)  (local.get $creakEnv))  (local.get $alpha))))
        (local.set $beaconEnv (f64.add (local.get $beaconEnv) (f64.mul (f64.sub (local.get $tBeacon) (local.get $beaconEnv)) (local.get $alpha))))
        (local.set $gainEnv   (f64.add (local.get $gainEnv)   (f64.mul (f64.sub (local.get $tGain)   (local.get $gainEnv))   (local.get $alpha))))

        (local.set $l (f64.const 0.0))
        (local.set $r (f64.const 0.0))

        ;; 1. Warm hearth ember glow bed.
        (if (f64.gt (local.get $emberEnv) (f64.const 1e-6))
          (then
            (local.set $hearthPhaseA (call $wrap01 (f64.add (local.get $hearthPhaseA) (f64.mul (local.get $hearthHzA) (local.get $dt)))))
            (local.set $hearthPhaseB (call $wrap01 (f64.add (local.get $hearthPhaseB) (f64.mul (local.get $hearthHzB) (local.get $dt)))))
            (local.set $warmTone
              (f64.add
                (f64.mul (f64.const 0.55) (call $sin_turn (local.get $hearthPhaseA)))
                (f64.mul (f64.const 0.25) (call $sin_turn (local.get $hearthPhaseB)))))
            (local.set $emberNoise (f64.mul (call $svf_step (i32.const 112) (call $rng_next) (i32.const 1)) (f64.const 0.24)))
            (local.set $hearth
              (f64.mul
                (f64.add (f64.mul (local.get $warmTone) (f64.const 0.075)) (local.get $emberNoise))
                (local.get $emberEnv)))
            (local.set $l (f64.add (local.get $l) (f64.mul (local.get $hearth) (f64.const 1.02))))
            (local.set $r (f64.add (local.get $r) (f64.mul (local.get $hearth) (f64.const 0.98))))))

        ;; 2. Fixed 6-voice hearth ember snaps.
        (local.set $k (i32.const 0))
        (block $em_done
          (loop $E
            (br_if $em_done (i32.ge_s (local.get $k) (i32.const 6)))
            (local.set $k4 (i32.shl (local.get $k) (i32.const 2)))
            (local.set $amp (f64.promote_f32 (f32.load offset=1024 (local.get $k4))))
            (if (f64.le (local.get $amp) (f64.const 1e-6))
              (then (f32.store offset=1024 (local.get $k4) (f32.const 0.0)))
              (else
                (local.set $ph
                  (call $wrap01
                    (f64.add
                      (f64.promote_f32 (f32.load offset=1072 (local.get $k4)))
                      (f64.mul (f64.promote_f32 (f32.load offset=1096 (local.get $k4))) (local.get $dt)))))
                (f32.store offset=1072 (local.get $k4) (f32.demote_f64 (local.get $ph)))
                (local.set $snap
                  (f64.mul
                    (f64.add
                      (f64.mul (call $sin_turn (local.get $ph)) (f64.const 0.55))
                      (f64.mul (call $rng_next) (f64.const 0.45)))
                    (local.get $amp)))
                (local.set $l (f64.add (local.get $l) (f64.mul (local.get $snap) (f64.promote_f32 (f32.load offset=1120 (local.get $k4))))))
                (local.set $r (f64.add (local.get $r) (f64.mul (local.get $snap) (f64.promote_f32 (f32.load offset=1144 (local.get $k4))))))
                (f32.store offset=1024 (local.get $k4)
                  (f32.demote_f64 (f64.mul (local.get $amp) (f64.promote_f32 (f32.load offset=1048 (local.get $k4))))))
              ))
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $E)
          )
        )

        ;; 3. Muffled exterior storm/wind/rain drumming.
        (if (f64.gt (local.get $stormEnv) (f64.const 1e-6))
          (then
            (local.set $g (f64.mul (local.get $stormEnv) (f64.const 0.22)))
            (local.set $l (f64.add (local.get $l) (f64.mul (call $svf_step (i32.const 152) (call $rng_next) (i32.const 1)) (local.get $g))))
            (local.set $r (f64.add (local.get $r) (f64.mul (call $svf_step (i32.const 192) (call $rng_next) (i32.const 1)) (local.get $g))))))

        ;; 4. Slow structural settling creaks.
        (if (f64.gt (local.get $creakEnv) (f64.const 1e-6))
          (then
            (local.set $creakLfoPhase
              (call $wrap01 (f64.add (local.get $creakLfoPhase) (f64.mul (f64.mul (f64.const 0.17) (local.get $rateScale)) (local.get $dt)))))
            (local.set $pulse
              (f64.div
                (f64.max (f64.const 0.0) (f64.sub (call $sin_turn (local.get $creakLfoPhase)) (f64.const 0.72)))
                (f64.const 0.28)))
            (if (f64.gt (local.get $pulse) (f64.const 1e-4))
              (then
                (local.set $creak
                  (f64.mul
                    (f64.mul
                      (f64.mul (call $svf_step (i32.const 232) (call $rng_next) (i32.const 0)) (local.get $pulse))
                      (local.get $pulse))
                    (local.get $creakEnv)))
                (local.set $l (f64.add (local.get $l) (f64.mul (local.get $creak) (f64.const 0.14))))
                (local.set $r (f64.add (local.get $r) (f64.mul (local.get $creak) (f64.const 0.10))))))))

        ;; 5. Beacon lantern fifth resonance (196 Hz & 293.66 Hz).
        (if (f64.gt (local.get $beaconEnv) (f64.const 1e-6))
          (then
            (local.set $beaconPhaseA (call $wrap01 (f64.add (local.get $beaconPhaseA) (f64.mul (f64.const 196.0) (local.get $dt)))))
            (local.set $beaconPhaseB (call $wrap01 (f64.add (local.get $beaconPhaseB) (f64.mul (f64.const 293.66) (local.get $dt)))))
            (local.set $beaconLfoPhase
              (call $wrap01 (f64.add (local.get $beaconLfoPhase) (f64.mul (f64.mul (f64.const 0.12) (local.get $rateScale)) (local.get $dt)))))
            (local.set $breathe (f64.add (f64.const 0.72) (f64.mul (f64.const 0.28) (call $sin_turn (local.get $beaconLfoPhase)))))
            (local.set $hum
              (f64.mul
                (f64.mul
                  (f64.mul
                    (f64.add
                      (f64.mul (f64.const 0.62) (call $sin_turn (local.get $beaconPhaseA)))
                      (f64.mul (f64.const 0.38) (call $sin_turn (local.get $beaconPhaseB))))
                    (f64.const 0.055))
                  (local.get $breathe))
                (local.get $beaconEnv)))
            (local.set $l (f64.add (local.get $l) (local.get $hum)))
            (local.set $r (f64.add (local.get $r) (local.get $hum)))))

        (local.set $master (f64.max (local.get $gainEnv) (local.get $emberMaster)))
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
        (if (f64.le (local.get $emberEnv)  (f64.const 1e-6)) (then (local.set $emberEnv  (f64.const 0.0))))
        (if (f64.le (local.get $stormEnv)  (f64.const 1e-6)) (then (local.set $stormEnv  (f64.const 0.0))))
        (if (f64.le (local.get $creakEnv)  (f64.const 1e-6)) (then (local.set $creakEnv  (f64.const 0.0))))
        (if (f64.le (local.get $beaconEnv) (f64.const 1e-6)) (then (local.set $beaconEnv (f64.const 0.0))))))

    (f64.store offset=16  (i32.const 0) (local.get $emberEnv))
    (f64.store offset=24  (i32.const 0) (local.get $stormEnv))
    (f64.store offset=32  (i32.const 0) (local.get $creakEnv))
    (f64.store offset=40  (i32.const 0) (local.get $beaconEnv))
    (f64.store offset=48  (i32.const 0) (local.get $gainEnv))
    (f64.store offset=56  (i32.const 0) (local.get $hearthPhaseA))
    (f64.store offset=64  (i32.const 0) (local.get $hearthPhaseB))
    (f64.store offset=72  (i32.const 0) (local.get $creakLfoPhase))
    (f64.store offset=80  (i32.const 0) (local.get $beaconPhaseA))
    (f64.store offset=88  (i32.const 0) (local.get $beaconPhaseB))
    (f64.store offset=96  (i32.const 0) (local.get $beaconLfoPhase))
    (f64.store offset=104 (i32.const 0) (local.get $peak))
    (call $svf_flush (i32.const 112))
    (call $svf_flush (i32.const 152))
    (call $svf_flush (i32.const 192))
    (call $svf_flush (i32.const 232))
  )
)

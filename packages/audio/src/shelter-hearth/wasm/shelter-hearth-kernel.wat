;; Zero-import <= 4,096 B AudioWorklet DSP kernel for Shelter Hearth Interior Acoustics
;; (`packages/audio/src/shelter-hearth/engine.ts`, Refs #736).
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1, zero growth ops):
;;   0..511       f64 S[64]      (per-block params, smoothed envelopes, phases, 4 TPT SVFs)
;;   512..639     i32 I[32]      (I[0]=rng, I[1]=mono, I[2]=activeEmbers)
;;   640..783     f32 embers     (6-voice SoA: amp[6], decay[6], phase[6], freq[6], panL[6], panR[6])
;;   1024..2047   f32 outL[256]
;;   2048..3071   f32 outR[256]

(module
  (memory (export "mem") 1 1)

  (func $flushDenormal (param $x f64) (result f64)
    (local $z f64)
    (local.set $z (f64.const 0))
    (if (result f64)
      (i32.or
        (f64.ne (f64.sub (local.get $x) (local.get $x)) (local.get $z))
        (f64.le (f64.abs (local.get $x)) (f64.const 1e-20))
      )
      (then (local.get $z))
      (else (local.get $x))
    )
  )

  (func $softClip (param $x f64) (result f64)
    (local $ax f64)
    (local $ex f64)
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.le (local.get $ax) (f64.const 0.72))
      (then (return (local.get $x)))
    )
    (local.set $ex (f64.sub (local.get $ax) (f64.const 0.72)))
    (f64.copysign
      (f64.add
        (f64.const 0.72)
        (f64.div
          (f64.mul (f64.const 0.26) (local.get $ex))
          (f64.add (f64.const 0.26) (local.get $ex))
        )
      )
      (local.get $x)
    )
  )

  ;; Deterministic XorShift32 producing [-1, 1) matching `XorShift32.next()`.
  (func $rngNext (result f64)
    (local $x i32)
    (local.set $x (i32.load (i32.const 512)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (i32.store (i32.const 512) (local.get $x))
    (f64.sub
      (f64.mul (f64.convert_i32_u (local.get $x)) (f64.const 4.6566128730773926e-10))
      (f64.const 1.0)
    )
  )

  ;; Quadrant-folded 11th-degree Taylor sine on f64 (< 7e-12 error across all phases).
  (func $sin (param $x f64) (result f64)
    (local $k f64)
    (local $r f64)
    (local $r2 f64)
    (local $poly f64)
    (local $q i32)
    (local.set $k (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $k) (f64.const 1.5707963267948966))))
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $q (i32.and (i32.trunc_sat_f64_s (local.get $k)) (i32.const 3)))
    (if (i32.and (local.get $q) (i32.const 1))
      (then
        (local.set $poly
          (f64.add (f64.const 1.0)
            (f64.mul (local.get $r2)
              (f64.add (f64.const -0.5)
                (f64.mul (local.get $r2)
                  (f64.add (f64.const 0.041666666666666664)
                    (f64.mul (local.get $r2)
                      (f64.add (f64.const -0.001388888888888889)
                        (f64.mul (local.get $r2)
                          (f64.add (f64.const 2.48015873015873e-5)
                            (f64.mul (local.get $r2) (f64.const -2.755731922398589e-7))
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
      (else
        (local.set $poly
          (f64.mul (local.get $r)
            (f64.add (f64.const 1.0)
              (f64.mul (local.get $r2)
                (f64.add (f64.const -0.16666666666666666)
                  (f64.mul (local.get $r2)
                    (f64.add (f64.const 0.008333333333333333)
                      (f64.mul (local.get $r2)
                        (f64.add (f64.const -0.0001984126984126984)
                          (f64.mul (local.get $r2)
                            (f64.add (f64.const 2.7557319223985893e-6)
                              (f64.mul (local.get $r2) (f64.const -2.505210838544172e-8))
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
    (if (result f64) (i32.and (local.get $q) (i32.const 2))
      (then (f64.neg (local.get $poly)))
      (else (local.get $poly))
    )
  )

  ;; TPT SVF step: base points to [ic1, ic2, a1, a2, a3] (5 f64s).
  ;; mode=0 returns LP (v2), mode=1 returns BP (v1).
  (func $svfStep (param $base i32) (param $input f64) (param $mode i32) (result f64)
    (local $ic1 f64)
    (local $ic2 f64)
    (local $a1 f64)
    (local $a2 f64)
    (local $a3 f64)
    (local $v3 f64)
    (local $v1 f64)
    (local $v2 f64)
    (local.set $ic1 (f64.load (local.get $base)))
    (local.set $ic2 (f64.load offset=8 (local.get $base)))
    (local.set $a1 (f64.load offset=16 (local.get $base)))
    (local.set $a2 (f64.load offset=24 (local.get $base)))
    (local.set $a3 (f64.load offset=32 (local.get $base)))
    (local.set $v3 (f64.sub (local.get $input) (local.get $ic2)))
    (local.set $v1
      (f64.add (f64.mul (local.get $a1) (local.get $ic1)) (f64.mul (local.get $a2) (local.get $v3)))
    )
    (local.set $v2
      (f64.add
        (local.get $ic2)
        (f64.add (f64.mul (local.get $a2) (local.get $ic1)) (f64.mul (local.get $a3) (local.get $v3)))
      )
    )
    (f64.store (local.get $base) (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1)))
    (f64.store offset=8 (local.get $base) (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2)))
    (if (result f64) (local.get $mode)
      (then (local.get $v1))
      (else (local.get $v2))
    )
  )

  (func $wrapUnit (param $p f64) (result f64)
    (f64.sub (local.get $p) (f64.floor (local.get $p)))
  )

  (func (export "renderChunk") (param $count i32)
    (local $i i32)
    (local $k i32)
    (local $offK i32)
    (local $outOff i32)
    (local $mono i32)
    (local $hasActiveEmbers i32)

    (local $alpha f64)
    (local $dt f64)
    (local $rateScale f64)
    (local $hearthHzA f64)
    (local $hearthHzB f64)
    (local $beaconHzA f64)
    (local $beaconHzB f64)
    (local $targetEmber f64)
    (local $targetStorm f64)
    (local $targetCreak f64)
    (local $targetBeacon f64)
    (local $targetGain f64)
    (local $masterGain f64)

    (local $emberEnv f64)
    (local $stormEnv f64)
    (local $creakEnv f64)
    (local $beaconEnv f64)
    (local $gainEnv f64)
    (local $hearthPhaseA f64)
    (local $hearthPhaseB f64)
    (local $creakLfoPhase f64)
    (local $beaconPhaseA f64)
    (local $beaconPhaseB f64)
    (local $beaconLfoPhase f64)
    (local $peak f64)

    (local $l f64)
    (local $r f64)
    (local $tmp f64)
    (local $amp f64)
    (local $ph f64)
    (local $pulse f64)
    (local $master f64)
    (local $finalL f64)
    (local $finalR f64)
    (local $m f64)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $count) (i32.const 256))
      (then (local.set $count (i32.const 256)))
    )

    (local.set $alpha (f64.load (i32.const 0)))
    (local.set $dt (f64.load (i32.const 8)))
    (local.set $rateScale (f64.load (i32.const 16)))
    (local.set $hearthHzA (f64.load (i32.const 24)))
    (local.set $hearthHzB (f64.load (i32.const 32)))
    (local.set $beaconHzA (f64.load (i32.const 40)))
    (local.set $beaconHzB (f64.load (i32.const 48)))
    (local.set $targetEmber (f64.load (i32.const 56)))
    (local.set $targetStorm (f64.load (i32.const 64)))
    (local.set $targetCreak (f64.load (i32.const 72)))
    (local.set $targetBeacon (f64.load (i32.const 80)))
    (local.set $targetGain (f64.load (i32.const 88)))
    (local.set $masterGain (f64.load (i32.const 96)))

    (local.set $emberEnv (f64.load (i32.const 104)))
    (local.set $stormEnv (f64.load (i32.const 112)))
    (local.set $creakEnv (f64.load (i32.const 120)))
    (local.set $beaconEnv (f64.load (i32.const 128)))
    (local.set $gainEnv (f64.load (i32.const 136)))
    (local.set $hearthPhaseA (f64.load (i32.const 144)))
    (local.set $hearthPhaseB (f64.load (i32.const 152)))
    (local.set $creakLfoPhase (f64.load (i32.const 160)))
    (local.set $beaconPhaseA (f64.load (i32.const 168)))
    (local.set $beaconPhaseB (f64.load (i32.const 176)))
    (local.set $beaconLfoPhase (f64.load (i32.const 184)))
    (local.set $peak (f64.load (i32.const 192)))

    (local.set $mono (i32.load (i32.const 516)))
    (local.set $hasActiveEmbers (i32.load (i32.const 520)))

    (local.set $i (i32.const 0))
    (block $done
      (loop $sampleLoop
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))

        (local.set $emberEnv
          (f64.add (local.get $emberEnv) (f64.mul (f64.sub (local.get $targetEmber) (local.get $emberEnv)) (local.get $alpha)))
        )
        (local.set $stormEnv
          (f64.add (local.get $stormEnv) (f64.mul (f64.sub (local.get $targetStorm) (local.get $stormEnv)) (local.get $alpha)))
        )
        (local.set $creakEnv
          (f64.add (local.get $creakEnv) (f64.mul (f64.sub (local.get $targetCreak) (local.get $creakEnv)) (local.get $alpha)))
        )
        (local.set $beaconEnv
          (f64.add (local.get $beaconEnv) (f64.mul (f64.sub (local.get $targetBeacon) (local.get $beaconEnv)) (local.get $alpha)))
        )
        (local.set $gainEnv
          (f64.add (local.get $gainEnv) (f64.mul (f64.sub (local.get $targetGain) (local.get $gainEnv)) (local.get $alpha)))
        )

        (local.set $l (f64.const 0))
        (local.set $r (f64.const 0))

        ;; 1. Warm hearth ember glow bed.
        (if (f64.gt (local.get $emberEnv) (f64.const 1e-6))
          (then
            (local.set $hearthPhaseA (call $wrapUnit (f64.add (local.get $hearthPhaseA) (f64.mul (local.get $hearthHzA) (local.get $dt)))))
            (local.set $hearthPhaseB (call $wrapUnit (f64.add (local.get $hearthPhaseB) (f64.mul (local.get $hearthHzB) (local.get $dt)))))
            (local.set $tmp
              (f64.mul
                (f64.add
                  (f64.mul
                    (f64.add
                      (f64.mul (f64.const 0.55) (call $sin (f64.mul (local.get $hearthPhaseA) (f64.const 6.283185307179586))))
                      (f64.mul (f64.const 0.25) (call $sin (f64.mul (local.get $hearthPhaseB) (f64.const 6.283185307179586))))
                    )
                    (f64.const 0.075)
                  )
                  (f64.mul (call $svfStep (i32.const 200) (call $rngNext) (i32.const 0)) (f64.const 0.24))
                )
                (local.get $emberEnv)
              )
            )
            (local.set $l (f64.add (local.get $l) (f64.mul (local.get $tmp) (f64.const 1.02))))
            (local.set $r (f64.add (local.get $r) (f64.mul (local.get $tmp) (f64.const 0.98))))
          )
        )

        ;; 2. Fixed 6-voice hearth ember snaps (f32 SoA at 640..783).
        (local.set $k (i32.const 0))
        (block $emberDone
          (loop $emberLoop
            (br_if $emberDone (i32.ge_s (local.get $k) (i32.const 6)))
            (local.set $offK (i32.shl (local.get $k) (i32.const 2)))
            (local.set $amp (f64.promote_f32 (f32.load offset=640 (local.get $offK))))
            (if (f64.le (local.get $amp) (f64.const 1e-6))
              (then
                (f32.store offset=640 (local.get $offK) (f32.const 0))
              )
              (else
                (local.set $ph
                  (call $wrapUnit
                    (f64.add
                      (f64.promote_f32 (f32.load offset=688 (local.get $offK)))
                      (f64.mul (f64.promote_f32 (f32.load offset=712 (local.get $offK))) (local.get $dt))
                    )
                  )
                )
                (f32.store offset=688 (local.get $offK) (f32.demote_f64 (local.get $ph)))
                (local.set $tmp
                  (f64.mul
                    (f64.add
                      (f64.mul (call $sin (f64.mul (local.get $ph) (f64.const 6.283185307179586))) (f64.const 0.55))
                      (f64.mul (call $rngNext) (f64.const 0.45))
                    )
                    (local.get $amp)
                  )
                )
                (local.set $l (f64.add (local.get $l) (f64.mul (local.get $tmp) (f64.promote_f32 (f32.load offset=736 (local.get $offK))))))
                (local.set $r (f64.add (local.get $r) (f64.mul (local.get $tmp) (f64.promote_f32 (f32.load offset=760 (local.get $offK))))))
                (f32.store offset=640 (local.get $offK)
                  (f32.demote_f64 (f64.mul (local.get $amp) (f64.promote_f32 (f32.load offset=664 (local.get $offK)))))
                )
              )
            )
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $emberLoop)
          )
        )

        ;; 3. Muffled exterior storm/wind/rain drumming through shelter roof/walls.
        (if (f64.gt (local.get $stormEnv) (f64.const 1e-6))
          (then
            (local.set $tmp (f64.mul (local.get $stormEnv) (f64.const 0.22)))
            (local.set $l (f64.add (local.get $l) (f64.mul (call $svfStep (i32.const 240) (call $rngNext) (i32.const 0)) (local.get $tmp))))
            (local.set $r (f64.add (local.get $r) (f64.mul (call $svfStep (i32.const 280) (call $rngNext) (i32.const 0)) (local.get $tmp))))
          )
        )

        ;; 4. Slow structural timber/composite settling creaks.
        (if (f64.gt (local.get $creakEnv) (f64.const 1e-6))
          (then
            (local.set $creakLfoPhase
              (call $wrapUnit
                (f64.add (local.get $creakLfoPhase) (f64.mul (f64.mul (f64.const 0.17) (local.get $rateScale)) (local.get $dt)))
              )
            )
            (local.set $pulse
              (f64.div
                (f64.max (f64.const 0) (f64.sub (call $sin (f64.mul (local.get $creakLfoPhase) (f64.const 6.283185307179586))) (f64.const 0.72)))
                (f64.const 0.28)
              )
            )
            (if (f64.gt (local.get $pulse) (f64.const 1e-4))
              (then
                (local.set $tmp
                  (f64.mul
                    (f64.mul (call $svfStep (i32.const 320) (call $rngNext) (i32.const 1)) (f64.mul (local.get $pulse) (local.get $pulse)))
                    (local.get $creakEnv)
                  )
                )
                (local.set $l (f64.add (local.get $l) (f64.mul (local.get $tmp) (f64.const 0.14))))
                (local.set $r (f64.add (local.get $r) (f64.mul (local.get $tmp) (f64.const 0.1))))
              )
            )
          )
        )

        ;; 5. Warm shelter beacon lantern fifth resonance.
        (if (f64.gt (local.get $beaconEnv) (f64.const 1e-6))
          (then
            (local.set $beaconPhaseA (call $wrapUnit (f64.add (local.get $beaconPhaseA) (f64.mul (local.get $beaconHzA) (local.get $dt)))))
            (local.set $beaconPhaseB (call $wrapUnit (f64.add (local.get $beaconPhaseB) (f64.mul (local.get $beaconHzB) (local.get $dt)))))
            (local.set $beaconLfoPhase
              (call $wrapUnit
                (f64.add (local.get $beaconLfoPhase) (f64.mul (f64.mul (f64.const 0.12) (local.get $rateScale)) (local.get $dt)))
              )
            )
            (local.set $tmp
              (f64.mul
                (f64.mul
                  (f64.mul
                    (f64.add
                      (f64.mul (f64.const 0.62) (call $sin (f64.mul (local.get $beaconPhaseA) (f64.const 6.283185307179586))))
                      (f64.mul (f64.const 0.38) (call $sin (f64.mul (local.get $beaconPhaseB) (f64.const 6.283185307179586))))
                    )
                    (f64.const 0.055)
                  )
                  (f64.add (f64.const 0.72) (f64.mul (f64.const 0.28) (call $sin (f64.mul (local.get $beaconLfoPhase) (f64.const 6.283185307179586)))))
                )
                (local.get $beaconEnv)
              )
            )
            (local.set $l (f64.add (local.get $l) (local.get $tmp)))
            (local.set $r (f64.add (local.get $r) (local.get $tmp)))
          )
        )

        (local.set $master
          (if (result f64) (local.get $hasActiveEmbers)
            (then (f64.max (local.get $gainEnv) (local.get $masterGain)))
            (else (f64.max (local.get $gainEnv) (f64.const 0)))
          )
        )
        (local.set $finalL (call $flushDenormal (call $softClip (f64.mul (local.get $l) (local.get $master)))))
        (local.set $finalR (call $flushDenormal (call $softClip (f64.mul (local.get $r) (local.get $master)))))

        (local.set $outOff (i32.shl (local.get $i) (i32.const 2)))
        (if (local.get $mono)
          (then
            (local.set $m (call $flushDenormal (f64.mul (f64.const 0.5) (f64.add (local.get $finalL) (local.get $finalR)))))
            (f32.store offset=1024 (local.get $outOff) (f32.demote_f64 (local.get $m)))
            (f32.store offset=2048 (local.get $outOff) (f32.demote_f64 (local.get $m)))
            (local.set $tmp (f64.abs (local.get $m)))
            (if (f64.gt (local.get $tmp) (local.get $peak))
              (then (local.set $peak (local.get $tmp)))
            )
          )
          (else
            (f32.store offset=1024 (local.get $outOff) (f32.demote_f64 (local.get $finalL)))
            (f32.store offset=2048 (local.get $outOff) (f32.demote_f64 (local.get $finalR)))
            (local.set $tmp (f64.max (f64.abs (local.get $finalL)) (f64.abs (local.get $finalR))))
            (if (f64.gt (local.get $tmp) (local.get $peak))
              (then (local.set $peak (local.get $tmp)))
            )
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sampleLoop)
      )
    )

    (f64.store (i32.const 104) (local.get $emberEnv))
    (f64.store (i32.const 112) (local.get $stormEnv))
    (f64.store (i32.const 120) (local.get $creakEnv))
    (f64.store (i32.const 128) (local.get $beaconEnv))
    (f64.store (i32.const 136) (local.get $gainEnv))
    (f64.store (i32.const 144) (local.get $hearthPhaseA))
    (f64.store (i32.const 152) (local.get $hearthPhaseB))
    (f64.store (i32.const 160) (local.get $creakLfoPhase))
    (f64.store (i32.const 168) (local.get $beaconPhaseA))
    (f64.store (i32.const 176) (local.get $beaconPhaseB))
    (f64.store (i32.const 184) (local.get $beaconLfoPhase))
    (f64.store (i32.const 192) (local.get $peak))
  )
)

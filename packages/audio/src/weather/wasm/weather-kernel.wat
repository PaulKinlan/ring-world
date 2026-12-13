;; Hand-written zero-import WAT DSP kernel for `@arcward/audio` WeatherVoice (#736).
;; Compiled to `weather-kernel.wasm` (<= 4,096 B) for synchronous `new WebAssembly.Module(...)`
;; compilation on AudioWorklet threads, Web Workers, browsers, and Node.
;;
;; Linear Memory (1 page = 65,536 B):
;;   0..63     SCALARS_I32 (16 x i32):
;;               +0 rng, +4 rainNoiseL, +8 rainNoiseR, +12 thunderRng,
;;               +16 nextDropSamples, +20 activeDrops, +24 totalDrops, +28 activeThunder,
;;               +32 rainActive, +36 thunderActive, +40 mono, +44 hasRight
;;   64..127   SCALARS_F64 (8 x f64):
;;               +64 rainGain, +72 targetRainGain, +80 smoothRate, +88 openRainEnv,
;;               +96 rainGainParam, +104 rainIntensity, +112 dropRate, +120 sampleRate
;;   128..447  8 x TptSvf (each 40 B: +0 ic1, +8 ic2, +16 a1, +24 a2, +32 a3):
;;               128 rainBandL, 168 rainBandR, 208 rainShelterLpL, 248 rainShelterLpR,
;;               288 thSubSvf[0], 328 thSubSvf[1], 368 thAirLp[0], 408 thAirLp[1]
;;   512..767  6-slot Drop Pool:
;;               512 dropActive[6] (u8), 520 dropGainL[6] (f32), 544 dropGainR[6] (f32),
;;               576 dropPhase[6] (f64), 624 dropFreqHz[6] (f64), 672 dropEnv[6] (f64),
;;               720 dropDecay[6] (f64)
;;   768..919  2-slot Thunder Pool:
;;               768 thActive[2] (u8), 776 thAge[2] (i32), 784 thTotal[2] (i32),
;;               792 thPanL[2] (f32), 800 thPanR[2] (f32),
;;               808 thCrackEnv[2] (f64), 824 thCrackDecay[2] (f64), 840 thRumbleGain[2] (f64),
;;               856 thModPhaseA[2] (f64), 872 thModPhaseB[2] (f64),
;;               888 thModIncA[2] (f64), 904 thModIncB[2] (f64)
;;   1024..3071 outL[512] (f32)
;;   3072..5119 outR[512] (f32)

(module
  (memory (export "mem") 1 1)

  (func $flushDenormal (param $x f64) (result f64)
    (if (result f64)
      (f64.gt (f64.abs (local.get $x)) (f64.const 1e-20))
      (then (local.get $x))
      (else (f64.const 0.0))
    )
  )

  (func $softLimit (param $raw f64) (result f64)
    (local $abs f64)
    (if (result f64) (f64.eq (local.get $raw) (f64.const 0.0))
      (then (f64.const 0.0))
      (else
        (local.set $abs (f64.abs (local.get $raw)))
        (call $flushDenormal
          (f64.div
            (f64.mul (f64.const 0.9) (local.get $raw))
            (f64.add (f64.const 0.9) (local.get $abs))
          )
        )
      )
    )
  )

  (func $xorshiftU32 (param $off i32) (result i32)
    (local $x i32)
    (local.set $x (i32.load (local.get $off)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (i32.store (local.get $off) (local.get $x))
    (local.get $x)
  )

  (func $nextSigned (param $off i32) (result f64)
    (f64.sub
      (f64.div
        (f64.convert_i32_u (call $xorshiftU32 (local.get $off)))
        (f64.const 2147483648.0)
      )
      (f64.const 1.0)
    )
  )

  (func $nextUnit (param $off i32) (result f64)
    (f64.div
      (f64.convert_i32_u (call $xorshiftU32 (local.get $off)))
      (f64.const 4294967296.0)
    )
  )

  ;; Fast symmetric Taylor sin(theta) for theta in [0, 2*PI] (< 7e-10 max error).
  (func $sinApprox (param $theta f64) (result f64)
    (local $x f64)
    (local $x2 f64)
    (local.set $x (local.get $theta))
    (if (f64.gt (local.get $x) (f64.const 3.141592653589793))
      (then (local.set $x (f64.sub (local.get $x) (f64.const 6.283185307179586))))
    )
    (if (f64.gt (local.get $x) (f64.const 1.5707963267948966))
      (then (local.set $x (f64.sub (f64.const 3.141592653589793) (local.get $x))))
      (else
        (if (f64.lt (local.get $x) (f64.const -1.5707963267948966))
          (then (local.set $x (f64.sub (f64.const -3.141592653589793) (local.get $x))))
        )
      )
    )
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (f64.mul
      (local.get $x)
      (f64.add
        (f64.const 1.0)
        (f64.mul
          (local.get $x2)
          (f64.add
            (f64.const -0.16666666666666666)
            (f64.mul
              (local.get $x2)
              (f64.add
                (f64.const 0.008333333333333333)
                (f64.mul
                  (local.get $x2)
                  (f64.add
                    (f64.const -0.0001984126984126984)
                    (f64.mul
                      (local.get $x2)
                      (f64.add
                        (f64.const 0.0000027557319223985893)
                        (f64.mul
                          (local.get $x2)
                          (f64.add
                            (f64.const -2.505210838544172e-8)
                            (f64.mul (local.get $x2) (f64.const 1.6059043836821613e-10))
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

  ;; Fast exp(x) for x <= 0 via 2^k * exp(r) (< 2e-10 max error).
  (func $expNeg (param $x f64) (result f64)
    (local $k i32)
    (local $r f64)
    (local $poly f64)
    (if (f64.le (local.get $x) (f64.const -64.0))
      (then (return (f64.const 0.0)))
    )
    (if (f64.ge (local.get $x) (f64.const 0.0))
      (then (return (f64.const 1.0)))
    )
    (local.set $k
      (i32.trunc_f64_s
        (f64.nearest (f64.mul (local.get $x) (f64.const 1.4426950408889634)))
      )
    )
    (local.set $r
      (f64.sub (local.get $x) (f64.mul (f64.convert_i32_s (local.get $k)) (f64.const 0.6931471805599453)))
    )
    (local.set $poly
      (f64.add
        (f64.const 1.0)
        (f64.mul
          (local.get $r)
          (f64.add
            (f64.const 1.0)
            (f64.mul
              (local.get $r)
              (f64.add
                (f64.const 0.5)
                (f64.mul
                  (local.get $r)
                  (f64.add
                    (f64.const 0.16666666666666666)
                    (f64.mul
                      (local.get $r)
                      (f64.add
                        (f64.const 0.041666666666666664)
                        (f64.mul
                          (local.get $r)
                          (f64.add
                            (f64.const 0.008333333333333333)
                            (f64.mul
                              (local.get $r)
                              (f64.add
                                (f64.const 0.001388888888888889)
                                (f64.mul
                                  (local.get $r)
                                  (f64.add
                                    (f64.const 0.0001984126984126984)
                                    (f64.mul (local.get $r) (f64.const 0.0000248015873015873))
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
    (f64.mul
      (local.get $poly)
      (f64.reinterpret_i64
        (i64.shl
          (i64.add (i64.const 1023) (i64.extend_i32_s (local.get $k)))
          (i64.const 52)
        )
      )
    )
  )

  ;; TPT SVF step: returns v1 (bandpass) when mode==0, v2 (lowpass) when mode!=0.
  (func $svfStep (param $off i32) (param $input f64) (param $mode i32) (result f64)
    (local $ic1 f64)
    (local $ic2 f64)
    (local $v3 f64)
    (local $v1 f64)
    (local $v2 f64)
    (local $a2 f64)
    (local.set $ic1 (f64.load (local.get $off)))
    (local.set $ic2 (f64.load offset=8 (local.get $off)))
    (local.set $v3 (f64.sub (local.get $input) (local.get $ic2)))
    (local.set $a2 (f64.load offset=24 (local.get $off)))
    (local.set $v1
      (f64.add
        (f64.mul (f64.load offset=16 (local.get $off)) (local.get $ic1))
        (f64.mul (local.get $a2) (local.get $v3))
      )
    )
    (local.set $v2
      (f64.add
        (local.get $ic2)
        (f64.add
          (f64.mul (local.get $a2) (local.get $ic1))
          (f64.mul (f64.load offset=32 (local.get $off)) (local.get $v3))
        )
      )
    )
    (f64.store (local.get $off) (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1)))
    (f64.store offset=8 (local.get $off) (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2)))
    (select (local.get $v2) (local.get $v1) (local.get $mode))
  )

  (func $svfReset (param $off i32)
    (f64.store (local.get $off) (f64.const 0.0))
    (f64.store offset=8 (local.get $off) (f64.const 0.0))
  )

  (func $svfFlush (param $off i32)
    (f64.store (local.get $off) (call $flushDenormal (f64.load (local.get $off))))
    (f64.store offset=8 (local.get $off) (call $flushDenormal (f64.load offset=8 (local.get $off))))
  )

  (func $scheduleNextDrop (param $rainRate f64) (param $sr f64)
    (local $r f64)
    (local $minS f64)
    (local $maxS f64)
    (local $waitS f64)
    (local $samples i32)
    ;; clamp01(rainRate)
    (local.set $r (f64.const 0.0))
    (if (f64.gt (local.get $rainRate) (f64.const 0.0))
      (then
        (local.set $r (f64.min (local.get $rainRate) (f64.const 1.0)))
      )
    )
    (if (f64.le (local.get $r) (f64.const 0.02))
      (then
        (i32.store offset=16 (i32.const 0) (i32.const -1))
        (return)
      )
    )
    (local.set $minS (f64.add (f64.const 0.006) (f64.mul (f64.const 0.045) (f64.sub (f64.const 1.0) (local.get $r)))))
    (local.set $maxS (f64.add (f64.const 0.022) (f64.mul (f64.const 0.14) (f64.sub (f64.const 1.0) (local.get $r)))))
    (local.set $waitS
      (f64.add
        (local.get $minS)
        (f64.mul (f64.sub (local.get $maxS) (local.get $minS)) (call $nextUnit (i32.const 0)))
      )
    )
    (local.set $samples
      (i32.trunc_f64_s
        (f64.floor (f64.add (f64.mul (local.get $waitS) (local.get $sr)) (f64.const 0.5)))
      )
    )
    (if (i32.lt_s (local.get $samples) (i32.const 32))
      (then (local.set $samples (i32.const 32)))
    )
    (i32.store offset=16 (i32.const 0) (local.get $samples))
  )

  (func $spawnDrop (param $rainIntensity f64) (param $mono i32) (param $sr f64)
    (local $d i32)
    (local $slot i32)
    (local $quietest i32)
    (local $quietVal f64)
    (local $e f64)
    (local $baseHz f64)
    (local $durS f64)
    (local $pan f64)
    (local $angle f64)
    (local $gl f64)
    (local $gr f64)
    (local $off8 i32)
    (local.set $slot (i32.const -1))
    (local.set $quietVal (f64.const 2.0))
    (local.set $d (i32.const 0))
    (block $done
      (loop $find
        (br_if $done (i32.ge_s (local.get $d) (i32.const 6)))
        (if (i32.eqz (i32.load8_u (i32.add (i32.const 512) (local.get $d))))
          (then
            (local.set $slot (local.get $d))
            (br $done)
          )
        )
        (local.set $e (f64.load (i32.add (i32.const 672) (i32.shl (local.get $d) (i32.const 3)))))
        (if (f64.lt (local.get $e) (local.get $quietVal))
          (then
            (local.set $quietVal (local.get $e))
            (local.set $quietest (local.get $d))
          )
        )
        (local.set $d (i32.add (local.get $d) (i32.const 1)))
        (br $find)
      )
    )
    (if (i32.lt_s (local.get $slot) (i32.const 0))
      (then (local.set $slot (local.get $quietest)))
    )

    (local.set $baseHz (f64.add (f64.const 950.0) (f64.mul (f64.const 3400.0) (call $nextUnit (i32.const 0)))))
    (local.set $durS (f64.add (f64.const 0.004) (f64.mul (f64.const 0.007) (call $nextUnit (i32.const 0)))))
    (local.set $pan
      (f64.mul
        (f64.sub (f64.mul (call $nextUnit (i32.const 0)) (f64.const 2.0)) (f64.const 1.0))
        (f64.const 0.92)
      )
    )
    (if (local.get $mono)
      (then (local.set $pan (f64.const 0.0)))
    )
    ;; Constant-power pan: angle = (p + 1) * pi / 4
    (local.set $angle (f64.mul (f64.add (local.get $pan) (f64.const 1.0)) (f64.const 0.7853981633974483)))
    (local.set $gl (call $sinApprox (f64.sub (f64.const 1.5707963267948966) (local.get $angle))))
    (local.set $gr (call $sinApprox (local.get $angle)))
    (if (f64.lt (local.get $gl) (f64.const 1e-7)) (then (local.set $gl (f64.const 0.0))))
    (if (f64.lt (local.get $gr) (f64.const 1e-7)) (then (local.set $gr (f64.const 0.0))))

    (i32.store8 (i32.add (i32.const 512) (local.get $slot)) (i32.const 1))
    (local.set $off8 (i32.shl (local.get $slot) (i32.const 3)))
    (f64.store (i32.add (i32.const 576) (local.get $off8)) (f64.const 0.0))
    (f64.store (i32.add (i32.const 624) (local.get $off8)) (local.get $baseHz))
    (f64.store
      (i32.add (i32.const 672) (local.get $off8))
      (f64.mul
        (f64.add (f64.const 0.08) (f64.mul (f64.const 0.14) (call $nextUnit (i32.const 0))))
        (f64.add (f64.const 0.45) (f64.mul (f64.const 0.55) (local.get $rainIntensity)))
      )
    )
    (f64.store
      (i32.add (i32.const 720) (local.get $off8))
      (call $expNeg (f64.div (f64.const -5.0) (f64.mul (local.get $durS) (local.get $sr))))
    )
    (f32.store
      (i32.add (i32.const 520) (i32.shl (local.get $slot) (i32.const 2)))
      (f32.demote_f64 (local.get $gl))
    )
    (f32.store
      (i32.add (i32.const 544) (i32.shl (local.get $slot) (i32.const 2)))
      (f32.demote_f64 (local.get $gr))
    )
    (i32.store offset=24 (i32.const 0) (i32.add (i32.load offset=24 (i32.const 0)) (i32.const 1)))
  )

  ;; Renders up to 512 frames into outL (byte 1024) and outR (byte 3072).
  (func (export "renderBlock") (param $count i32) (param $flushEnd i32)
    (local $rainActive i32)
    (local $thunderActive i32)
    (local $mono i32)
    (local $hasRight i32)
    (local $rainG f64)
    (local $targetRainGain f64)
    (local $k f64)
    (local $dropScale f64)
    (local $rainIntensity f64)
    (local $dropRate f64)
    (local $sr f64)
    (local $twoPiOverSr f64)
    (local $maxDropHz f64)
    (local $i i32)
    (local $mixL f64)
    (local $mixR f64)
    (local $rL f64)
    (local $rR f64)
    (local $d i32)
    (local $off8 i32)
    (local $dL f64)
    (local $dR f64)
    (local $dAlive i32)
    (local $env f64)
    (local $freq f64)
    (local $phase f64)
    (local $sDrop f64)
    (local $rm f64)
    (local $v i32)
    (local $tAlive i32)
    (local $age i32)
    (local $total i32)
    (local $norm f64)
    (local $atk f64)
    (local $decayEnv f64)
    (local $mA f64)
    (local $mB f64)
    (local $roll f64)
    (local $white f64)
    (local $sub f64)
    (local $crackEnv f64)
    (local $rawThunder f64)
    (local $shaped f64)
    (local $tm f64)
    (local $outL f64)
    (local $off4 i32)
    (local $vX v128)
    (local $vLim v128)
    (local $vEps v128)

    (local.set $rainActive (i32.load offset=32 (i32.const 0)))
    (local.set $thunderActive (i32.load offset=36 (i32.const 0)))
    (local.set $mono (i32.load offset=40 (i32.const 0)))
    (local.set $hasRight (i32.load offset=44 (i32.const 0)))

    (local.set $rainG (f64.load offset=64 (i32.const 0)))
    (local.set $targetRainGain (f64.load offset=72 (i32.const 0)))
    (local.set $k (f64.load offset=80 (i32.const 0)))
    (local.set $dropScale (f64.mul (f64.load offset=88 (i32.const 0)) (f64.load offset=96 (i32.const 0))))
    (local.set $rainIntensity (f64.load offset=104 (i32.const 0)))
    (local.set $dropRate (f64.load offset=112 (i32.const 0)))
    (local.set $sr (f64.load offset=120 (i32.const 0)))
    (local.set $twoPiOverSr (f64.div (f64.const 6.283185307179586) (local.get $sr)))
    (local.set $maxDropHz (f64.mul (local.get $sr) (f64.const 0.42)))

    (local.set $i (i32.const 0))
    (block $samplesDone
      (loop $samples
        (br_if $samplesDone (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $rainG
          (f64.add (local.get $rainG) (f64.mul (f64.sub (local.get $targetRainGain) (local.get $rainG)) (local.get $k)))
        )
        (local.set $mixL (f64.const 0.0))
        (local.set $mixR (f64.const 0.0))

        (if (local.get $rainActive)
          (then
            (local.set $rL (f64.mul (call $svfStep (i32.const 128) (call $nextSigned (i32.const 4)) (i32.const 0)) (local.get $rainG)))
            (local.set $rR (f64.mul (call $svfStep (i32.const 168) (call $nextSigned (i32.const 8)) (i32.const 0)) (local.get $rainG)))

            (if (i32.ge_s (i32.load offset=16 (i32.const 0)) (i32.const 0))
              (then
                (i32.store offset=16 (i32.const 0) (i32.sub (i32.load offset=16 (i32.const 0)) (i32.const 1)))
                (if (i32.le_s (i32.load offset=16 (i32.const 0)) (i32.const 0))
                  (then
                    (call $spawnDrop (local.get $rainIntensity) (local.get $mono) (local.get $sr))
                    (call $scheduleNextDrop (local.get $dropRate) (local.get $sr))
                  )
                )
              )
            )

            (local.set $dL (f64.const 0.0))
            (local.set $dR (f64.const 0.0))
            (local.set $dAlive (i32.const 0))
            (local.set $d (i32.const 0))
            (loop $drops
              (if (i32.load8_u (i32.add (i32.const 512) (local.get $d)))
                (then
                  (local.set $off8 (i32.shl (local.get $d) (i32.const 3)))
                  (local.set $env (f64.load (i32.add (i32.const 672) (local.get $off8))))
                  (if (f64.lt (local.get $env) (f64.const 1e-5))
                    (then
                      (i32.store8 (i32.add (i32.const 512) (local.get $d)) (i32.const 0))
                    )
                    (else
                      (local.set $dAlive (i32.add (local.get $dAlive) (i32.const 1)))
                      (local.set $freq (f64.load (i32.add (i32.const 624) (local.get $off8))))
                      (local.set $phase
                        (f64.add
                          (f64.load (i32.add (i32.const 576) (local.get $off8)))
                          (f64.mul (local.get $freq) (local.get $twoPiOverSr))
                        )
                      )
                      (if (f64.ge (local.get $phase) (f64.const 6.283185307179586))
                        (then (local.set $phase (f64.sub (local.get $phase) (f64.const 6.283185307179586))))
                      )
                      (f64.store (i32.add (i32.const 576) (local.get $off8)) (local.get $phase))
                      (f64.store
                        (i32.add (i32.const 624) (local.get $off8))
                        (f64.min (local.get $maxDropHz) (f64.mul (local.get $freq) (f64.const 1.0012)))
                      )
                      (f64.store
                        (i32.add (i32.const 672) (local.get $off8))
                        (f64.mul (local.get $env) (f64.load (i32.add (i32.const 720) (local.get $off8))))
                      )
                      (local.set $sDrop (f64.mul (call $sinApprox (local.get $phase)) (local.get $env)))
                      (local.set $dL
                        (f64.add
                          (local.get $dL)
                          (f64.mul
                            (local.get $sDrop)
                            (f64.promote_f32 (f32.load (i32.add (i32.const 520) (i32.shl (local.get $d) (i32.const 2)))))
                          )
                        )
                      )
                      (local.set $dR
                        (f64.add
                          (local.get $dR)
                          (f64.mul
                            (local.get $sDrop)
                            (f64.promote_f32 (f32.load (i32.add (i32.const 544) (i32.shl (local.get $d) (i32.const 2)))))
                          )
                        )
                      )
                    )
                  )
                )
              )
              (local.set $d (i32.add (local.get $d) (i32.const 1)))
              (br_if $drops (i32.lt_s (local.get $d) (i32.const 6)))
            )
            (i32.store offset=20 (i32.const 0) (local.get $dAlive))

            (local.set $rL
              (call $svfStep (i32.const 208) (f64.add (local.get $rL) (f64.mul (local.get $dL) (local.get $dropScale))) (i32.const 1))
            )
            (local.set $rR
              (call $svfStep (i32.const 248) (f64.add (local.get $rR) (f64.mul (local.get $dR) (local.get $dropScale))) (i32.const 1))
            )
            (if (local.get $mono)
              (then
                (local.set $rm (f64.mul (f64.add (local.get $rL) (local.get $rR)) (f64.const 0.7071067811865476)))
                (local.set $mixL (f64.add (local.get $mixL) (local.get $rm)))
                (local.set $mixR (f64.add (local.get $mixR) (local.get $rm)))
              )
              (else
                (local.set $mixL (f64.add (local.get $mixL) (local.get $rL)))
                (local.set $mixR (f64.add (local.get $mixR) (local.get $rR)))
              )
            )
          )
        )

        (if (local.get $thunderActive)
          (then
            (local.set $tAlive (i32.const 0))
            (local.set $v (i32.const 0))
            (loop $thunders
              (if (i32.load8_u (i32.add (i32.const 768) (local.get $v)))
                (then
                  (local.set $age (i32.load (i32.add (i32.const 776) (i32.shl (local.get $v) (i32.const 2)))))
                  (local.set $total (i32.load (i32.add (i32.const 784) (i32.shl (local.get $v) (i32.const 2)))))
                  (if (i32.ge_s (local.get $age) (local.get $total))
                    (then
                      (i32.store8 (i32.add (i32.const 768) (local.get $v)) (i32.const 0))
                      (call $svfReset (i32.add (i32.const 288) (i32.mul (local.get $v) (i32.const 40))))
                      (call $svfReset (i32.add (i32.const 368) (i32.mul (local.get $v) (i32.const 40))))
                    )
                    (else
                      (local.set $tAlive (i32.add (local.get $tAlive) (i32.const 1)))
                      (i32.store
                        (i32.add (i32.const 776) (i32.shl (local.get $v) (i32.const 2)))
                        (i32.add (local.get $age) (i32.const 1))
                      )
                      (local.set $norm
                        (f64.div (f64.convert_i32_s (local.get $age)) (f64.convert_i32_s (local.get $total)))
                      )
                      (local.set $atk (f64.const 1.0))
                      (if (i32.lt_s (local.get $age) (i32.const 320))
                        (then
                          ;; cos(x) = sin(pi/2 + x)
                          (local.set $atk
                            (f64.sub
                              (f64.const 0.5)
                              (f64.mul
                                (f64.const 0.5)
                                (call $sinApprox
                                  (f64.add
                                    (f64.const 1.5707963267948966)
                                    (f64.div
                                      (f64.mul (f64.const 3.141592653589793) (f64.convert_i32_s (local.get $age)))
                                      (f64.const 320.0)
                                    )
                                  )
                                )
                              )
                            )
                          )
                        )
                      )
                      (local.set $decayEnv
                        (f64.mul (f64.sub (f64.const 1.0) (local.get $norm)) (f64.sub (f64.const 1.0) (local.get $norm)))
                      )
                      (local.set $off8 (i32.shl (local.get $v) (i32.const 3)))

                      (local.set $mA
                        (f64.add
                          (f64.load (i32.add (i32.const 856) (local.get $off8)))
                          (f64.load (i32.add (i32.const 888) (local.get $off8)))
                        )
                      )
                      (if (f64.ge (local.get $mA) (f64.const 6.283185307179586))
                        (then (local.set $mA (f64.sub (local.get $mA) (f64.const 6.283185307179586))))
                      )
                      (f64.store (i32.add (i32.const 856) (local.get $off8)) (local.get $mA))

                      (local.set $mB
                        (f64.add
                          (f64.load (i32.add (i32.const 872) (local.get $off8)))
                          (f64.load (i32.add (i32.const 904) (local.get $off8)))
                        )
                      )
                      (if (f64.ge (local.get $mB) (f64.const 6.283185307179586))
                        (then (local.set $mB (f64.sub (local.get $mB) (f64.const 6.283185307179586))))
                      )
                      (f64.store (i32.add (i32.const 872) (local.get $off8)) (local.get $mB))

                      (local.set $roll
                        (f64.add
                          (f64.const 0.58)
                          (f64.add
                            (f64.mul (f64.const 0.26) (call $sinApprox (local.get $mA)))
                            (f64.mul (f64.const 0.16) (call $sinApprox (local.get $mB)))
                          )
                        )
                      )
                      (local.set $white (call $nextSigned (i32.const 12)))
                      (local.set $sub
                        (call $svfStep
                          (i32.add (i32.const 288) (i32.mul (local.get $v) (i32.const 40)))
                          (local.get $white)
                          (i32.const 0)
                        )
                      )
                      (local.set $crackEnv (f64.load (i32.add (i32.const 808) (local.get $off8))))
                      (f64.store
                        (i32.add (i32.const 808) (local.get $off8))
                        (f64.mul (local.get $crackEnv) (f64.load (i32.add (i32.const 824) (local.get $off8))))
                      )
                      (local.set $rawThunder
                        (f64.add
                          (f64.mul
                            (f64.mul
                              (f64.mul
                                (f64.add
                                  (f64.mul (local.get $sub) (f64.const 1.9))
                                  (f64.mul (local.get $white) (f64.const 0.42))
                                )
                                (local.get $decayEnv)
                              )
                              (local.get $roll)
                            )
                            (f64.load (i32.add (i32.const 840) (local.get $off8)))
                          )
                          (f64.mul (local.get $white) (local.get $crackEnv))
                        )
                      )
                      (local.set $shaped
                        (f64.mul
                          (call $svfStep
                            (i32.add (i32.const 368) (i32.mul (local.get $v) (i32.const 40)))
                            (local.get $rawThunder)
                            (i32.const 1)
                          )
                          (local.get $atk)
                        )
                      )
                      (if (local.get $mono)
                        (then
                          (local.set $tm (f64.mul (local.get $shaped) (f64.const 0.7071067811865476)))
                          (local.set $mixL (f64.add (local.get $mixL) (local.get $tm)))
                          (local.set $mixR (f64.add (local.get $mixR) (local.get $tm)))
                        )
                        (else
                          (local.set $mixL
                            (f64.add
                              (local.get $mixL)
                              (f64.mul
                                (local.get $shaped)
                                (f64.promote_f32 (f32.load (i32.add (i32.const 792) (i32.shl (local.get $v) (i32.const 2)))))
                              )
                            )
                          )
                          (local.set $mixR
                            (f64.add
                              (local.get $mixR)
                              (f64.mul
                                (local.get $shaped)
                                (f64.promote_f32 (f32.load (i32.add (i32.const 800) (i32.shl (local.get $v) (i32.const 2)))))
                              )
                            )
                          )
                        )
                      )
                    )
                  )
                )
              )
              (local.set $v (i32.add (local.get $v) (i32.const 1)))
              (br_if $thunders (i32.lt_s (local.get $v) (i32.const 2)))
            )
            (i32.store offset=28 (i32.const 0) (local.get $tAlive))
          )
        )

        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (f32.store (i32.add (i32.const 1024) (local.get $off4)) (f32.demote_f64 (local.get $mixL)))
        (if (local.get $hasRight)
          (then
            (if (i32.eqz (local.get $mono))
              (then
                (f32.store (i32.add (i32.const 3072) (local.get $off4)) (f32.demote_f64 (local.get $mixR)))
              )
            )
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $samples)
      )
    )

    ;; Vectorized v128 f32x4 softLimit, denormal flush, and mono copy post-pass.
    (local.set $vLim (f32x4.splat (f32.const 0.9)))
    (local.set $vEps (f32x4.splat (f32.const 1e-20)))
    (local.set $i (i32.const 0))
    (block $simdDone
      (loop $simdLoop
        (br_if $simdDone (i32.gt_s (i32.add (local.get $i) (i32.const 4)) (local.get $count)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $vX (v128.load (i32.add (i32.const 1024) (local.get $off4))))
        (local.set $vX
          (f32x4.div
            (f32x4.mul (local.get $vLim) (local.get $vX))
            (f32x4.add (local.get $vLim) (f32x4.abs (local.get $vX)))
          )
        )
        (local.set $vX (v128.and (local.get $vX) (f32x4.gt (f32x4.abs (local.get $vX)) (local.get $vEps))))
        (v128.store (i32.add (i32.const 1024) (local.get $off4)) (local.get $vX))
        (if (local.get $hasRight)
          (then
            (if (local.get $mono)
              (then (v128.store (i32.add (i32.const 3072) (local.get $off4)) (local.get $vX)))
              (else
                (local.set $vX (v128.load (i32.add (i32.const 3072) (local.get $off4))))
                (local.set $vX
                  (f32x4.div
                    (f32x4.mul (local.get $vLim) (local.get $vX))
                    (f32x4.add (local.get $vLim) (f32x4.abs (local.get $vX)))
                  )
                )
                (local.set $vX (v128.and (local.get $vX) (f32x4.gt (f32x4.abs (local.get $vX)) (local.get $vEps))))
                (v128.store (i32.add (i32.const 3072) (local.get $off4)) (local.get $vX))
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $simdLoop)
      )
    )
    (block $tailDone
      (loop $tailLoop
        (br_if $tailDone (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $outL (call $softLimit (f64.promote_f32 (f32.load (i32.add (i32.const 1024) (local.get $off4))))))
        (f32.store (i32.add (i32.const 1024) (local.get $off4)) (f32.demote_f64 (local.get $outL)))
        (if (local.get $hasRight)
          (then
            (if (local.get $mono)
              (then (f32.store (i32.add (i32.const 3072) (local.get $off4)) (f32.demote_f64 (local.get $outL))))
              (else
                (f32.store
                  (i32.add (i32.const 3072) (local.get $off4))
                  (f32.demote_f64 (call $softLimit (f64.promote_f32 (f32.load (i32.add (i32.const 3072) (local.get $off4))))))
                )
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tailLoop)
      )
    )

    (if (local.get $flushEnd)
      (then
        (if (local.get $rainActive)
          (then
            (call $svfFlush (i32.const 128))
            (call $svfFlush (i32.const 168))
            (call $svfFlush (i32.const 208))
            (call $svfFlush (i32.const 248))
          )
        )
        (if (local.get $thunderActive)
          (then
            (if (i32.load8_u (i32.const 768))
              (then
                (call $svfFlush (i32.const 288))
                (call $svfFlush (i32.const 368))
              )
            )
            (if (i32.load8_u (i32.const 769))
              (then
                (call $svfFlush (i32.const 328))
                (call $svfFlush (i32.const 408))
              )
            )
          )
        )
        (if
          (i32.and
            (f64.eq (local.get $targetRainGain) (f64.const 0.0))
            (f64.lt (local.get $rainG) (f64.const 1e-6))
          )
          (then (local.set $rainG (f64.const 0.0)))
          (else (local.set $rainG (call $flushDenormal (local.get $rainG))))
        )
      )
    )
    (f64.store offset=64 (i32.const 0) (local.get $rainG))
  )
)

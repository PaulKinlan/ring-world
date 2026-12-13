;; Zero-import deterministic stereo DSP kernel for `@arcward/audio` `AlpineGlacierEngine`
;; (`packages/audio/src/alpine-glacier/engine.ts`).
;;
;; Strictly <= 4,096 bytes with static single-page linear memory (zero `memory.grow` and zero
;; imports) so `new WebAssembly.Module(bytes)` compiles synchronously in AudioWorkletGlobalScope,
;; Web Workers, browsers, and Node.
;;
;; Linear Memory (1 page = 65,536 B):
;;   0..63     scalI32 / rngU32 (16 x i32):
;;               +0  rng (u32), +4 calvingCount, +8 strainCountdown, +12 calveCountdown,
;;               +16 rivCountdown, +20 reduced (0|1), +24 mono (0|1)
;;   64..383   scalF64 (40 x f64):
;;               +64  sampleRate, +72 invSr, +80 smoothAlpha, +88 spinHpAlpha, +96 spinBpF,
;;               +104 calveLpAlpha, +112 crackDecay, +120 rumbleDecay, +128 strainDecay,
;;               +144 tgtCreak, +152 tgtCalve, +160 tgtSpin, +168 tgtMelt, +176 tgtGain,
;;               +184 creakEnv, +192 spindriftEnv, +200 meltEnv, +208 gainEnv,
;;               +216 creakPhaseL, +224 creakPhaseR, +232 groanLfoPhase,
;;               +240 strainEnv, +248 strainFreq, +256 strainPhase,
;;               +264 calveCrackEnv, +272 calveRumbleEnv, +280 calvePanL, +288 calvePanR,
;;               +296 calveLp1, +304 calveLp2, +312 prevNoiseL, +320 prevNoiseR,
;;               +328 spinLpL, +336 spinBpL, +344 spinLpR, +352 spinBpR,
;;               +360 gustPhaseL, +368 gustPhaseR, +376 peakAbs
;;   384..495  4-slot Meltwater Rivulet Pool:
;;               +384 rivActive[4] (u8),
;;               +400 rivPhase[4] (f32), +416 rivFreq[4] (f32), +432 rivEnv[4] (f32),
;;               +448 rivDecay[4] (f32), +464 rivPanL[4] (f32), +480 rivPanR[4] (f32)
;;   1024..17407  outL[4096] (f32)
;;   17408..33791 outR[4096] (f32)

(module
  (memory (export "mem") 1 1)

  (func $flush (param $v f64) (result f64)
    (select
      (local.get $v)
      (f64.const 0.0)
      (f64.ge (f64.abs (local.get $v)) (f64.const 1e-24))
    )
  )

  (func $wrapPhase (param $p f64) (result f64)
    (if (result f64) (f64.ge (local.get $p) (f64.const 6.283185307179586))
      (then (f64.sub (local.get $p) (f64.const 6.283185307179586)))
      (else (local.get $p))
    )
  )

  (func $softLimit (param $x f64) (result f64)
    (local $ax f64)
    (local $excess f64)
    (local $span f64)
    (local $shaped f64)
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.le (local.get $ax) (f64.const 0.68))
      (then (return (local.get $x)))
    )
    (local.set $excess (f64.sub (local.get $ax) (f64.const 0.68)))
    (local.set $span (f64.sub (f64.const 0.92) (f64.const 0.68)))
    (local.set $shaped
      (f64.add
        (f64.const 0.68)
        (f64.div
          (f64.mul (local.get $span) (local.get $excess))
          (f64.add (local.get $span) (local.get $excess))
        )
      )
    )
    (if (result f64) (f64.lt (local.get $x) (f64.const 0.0))
      (then (f64.neg (local.get $shaped)))
      (else (local.get $shaped))
    )
  )

  (func $nextUniform (result f64)
    (local $x i32)
    (local.set $x (i32.load (i32.const 0)))
    (if (i32.eqz (local.get $x))
      (then (local.set $x (i32.const 0x5f3759df)))
    )
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (if (i32.eqz (local.get $x))
      (then (local.set $x (i32.const 1)))
    )
    (i32.store (i32.const 0) (local.get $x))
    (f64.mul (f64.convert_i32_u (local.get $x)) (f64.const 2.3283064365386963e-10))
  )

  ;; Quadrant-folded 13th-degree Taylor sine on f64 (cos(x) = sin(x + PI/2)).
  (func $sin (param $x f64) (result f64)
    (local $k f64)
    (local $r f64)
    (local $r2 f64)
    (local $poly f64)
    (local $q i32)
    (if (i32.or
          (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
          (f64.ge (f64.abs (local.get $x)) (f64.const 1e9))
        )
      (then (return (f64.const 0.0)))
    )
    (local.set $k (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $r
      (f64.sub
        (f64.sub
          (f64.sub (local.get $x) (f64.mul (local.get $k) (f64.const 1.5707963267341256)))
          (f64.mul (local.get $k) (f64.const 6.077100506303966e-11))
        )
        (f64.mul (local.get $k) (f64.const 2.0222662487959506e-21))
      )
    )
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
                            (f64.mul (local.get $r2)
                              (f64.add (f64.const -2.7557319223985893e-7)
                                (f64.mul (local.get $r2) (f64.const 2.08767569878681e-9))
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
                              (f64.mul (local.get $r2)
                                (f64.add (f64.const -2.505210838544172e-8)
                                  (f64.mul (local.get $r2) (f64.const 1.6059043836821613e-10))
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
    (if (result f64) (i32.ge_s (local.get $q) (i32.const 2))
      (then (f64.neg (local.get $poly)))
      (else (local.get $poly))
    )
  )

  (func $cos (param $x f64) (result f64)
    (call $sin (f64.add (local.get $x) (f64.const 1.5707963267948966)))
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
      (i32.trunc_sat_f64_s
        (f64.nearest (f64.mul (local.get $x) (f64.const 1.4426950408889634)))
      )
    )
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.convert_i32_s (local.get $k)) (f64.const 0.6931471805599453))
      )
    )
    (local.set $poly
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

  (func $spawnRivulet (param $sr f64)
    (local $v i32)
    (local $slot i32)
    (local $lowest f64)
    (local $env f64)
    (local $uF f64)
    (local $uD f64)
    (local $uP f64)
    (local $uA f64)
    (local $durS f64)
    (local $pan f64)
    (local $angle f64)
    (local $off4 i32)

    (local.set $slot (i32.const -1))
    (local.set $lowest (f64.const 2.0))
    (local.set $v (i32.const 0))
    (block $done
      (loop $scan
        (br_if $done (i32.ge_s (local.get $v) (i32.const 4)))
        (if (i32.eqz (i32.load8_u (i32.add (i32.const 384) (local.get $v))))
          (then
            (local.set $slot (local.get $v))
            (br $done)
          )
        )
        (local.set $env
          (f64.promote_f32
            (f32.load (i32.add (i32.const 432) (i32.shl (local.get $v) (i32.const 2))))
          )
        )
        (if (f64.lt (local.get $env) (local.get $lowest))
          (then
            (local.set $lowest (local.get $env))
            (local.set $slot (local.get $v))
          )
        )
        (local.set $v (i32.add (local.get $v) (i32.const 1)))
        (br $scan)
      )
    )
    (if (i32.lt_s (local.get $slot) (i32.const 0)) (then (return)))

    (local.set $uF (call $nextUniform))
    (local.set $uD (call $nextUniform))
    (local.set $uP (call $nextUniform))
    (local.set $uA (call $nextUniform))
    (local.set $durS (f64.add (f64.const 0.012) (f64.mul (local.get $uD) (f64.const 0.024))))
    (local.set $pan
      (f64.mul
        (f64.sub (f64.mul (local.get $uP) (f64.const 2.0)) (f64.const 1.0))
        (f64.const 0.78)
      )
    )
    (local.set $angle
      (f64.mul (f64.add (local.get $pan) (f64.const 1.0)) (f64.const 0.7853981633974483))
    )

    (i32.store8 (i32.add (i32.const 384) (local.get $slot)) (i32.const 1))
    (local.set $off4 (i32.shl (local.get $slot) (i32.const 2)))
    (f32.store (i32.add (i32.const 400) (local.get $off4)) (f32.const 0.0))
    (f32.store
      (i32.add (i32.const 416) (local.get $off4))
      (f32.demote_f64 (f64.add (f64.const 620.0) (f64.mul (local.get $uF) (f64.const 860.0))))
    )
    (f32.store
      (i32.add (i32.const 432) (local.get $off4))
      (f32.demote_f64 (f64.add (f64.const 0.09) (f64.mul (local.get $uA) (f64.const 0.12))))
    )
    (f32.store
      (i32.add (i32.const 448) (local.get $off4))
      (f32.demote_f64
        (call $expNeg (f64.div (f64.const -5.6) (f64.mul (local.get $durS) (local.get $sr))))
      )
    )
    (f32.store
      (i32.add (i32.const 464) (local.get $off4))
      (f32.demote_f64 (call $cos (local.get $angle)))
    )
    (f32.store
      (i32.add (i32.const 480) (local.get $off4))
      (f32.demote_f64 (call $sin (local.get $angle)))
    )
  )

  ;; Renders up to 4,096 stereo samples into f32 outL (1024) and outR (17408).
  (func (export "renderBlock") (param $count i32)
    (local $i i32)
    (local $reduced i32)
    (local $mono i32)
    (local $strainCountdown i32)
    (local $calveCountdown i32)
    (local $rivCountdown i32)

    ;; Fixed per-engine & per-block constants
    (local $sr f64) (local $invSr f64) (local $alpha f64)
    (local $hpA f64) (local $spinF f64) (local $calveLpA f64)
    (local $crackDecay f64) (local $rumbleDecay f64) (local $strainDecay f64)
    (local $tgtCreak f64) (local $tgtCalve f64) (local $tgtSpin f64)
    (local $tgtMelt f64) (local $tgtGain f64)
    (local $creakStepL f64) (local $creakStepR f64)
    (local $groanStep f64) (local $gustStepL f64) (local $gustStepR f64)

    ;; Persistent DSP state
    (local $creakEnv f64) (local $spindriftEnv f64) (local $meltEnv f64) (local $gainEnv f64)
    (local $creakPhaseL f64) (local $creakPhaseR f64) (local $groanLfoPhase f64)
    (local $strainEnv f64) (local $strainFreq f64) (local $strainPhase f64)
    (local $calveCrackEnv f64) (local $calveRumbleEnv f64)
    (local $calvePanL f64) (local $calvePanR f64)
    (local $calveLp1 f64) (local $calveLp2 f64)
    (local $prevNoiseL f64) (local $prevNoiseR f64)
    (local $spinLpL f64) (local $spinBpL f64) (local $spinLpR f64) (local $spinBpR f64)
    (local $gustPhaseL f64) (local $gustPhaseR f64)
    (local $peak f64)

    ;; Loop temporaries
    (local $wL f64) (local $wR f64)
    (local $iceL f64) (local $iceR f64)
    (local $rateHz f64) (local $swell f64) (local $baseL f64) (local $baseR f64) (local $strainSig f64)
    (local $str f64) (local $pan f64) (local $angle f64)
    (local $calveL f64) (local $calveR f64)
    (local $crackSig f64) (local $rumbleSig f64) (local $combined f64)
    (local $spinL f64) (local $spinR f64)
    (local $hpL f64) (local $hpR f64) (local $svHp f64)
    (local $gustL f64) (local $gustR f64)
    (local $rivL f64) (local $rivR f64)
    (local $v i32) (local $off4 i32) (local $rEnv f64) (local $rPh f64) (local $rSig f64)
    (local $outL f64) (local $outR f64) (local $absL f64) (local $absR f64) (local $m f64)
    (local $steps i32)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $count) (i32.const 4096))
      (then (local.set $count (i32.const 4096)))
    )

    (local.set $strainCountdown (i32.load offset=8 (i32.const 0)))
    (local.set $calveCountdown (i32.load offset=12 (i32.const 0)))
    (local.set $rivCountdown (i32.load offset=16 (i32.const 0)))
    (local.set $reduced (i32.load offset=20 (i32.const 0)))
    (local.set $mono (i32.load offset=24 (i32.const 0)))

    (local.set $sr (f64.load offset=64 (i32.const 0)))
    (local.set $invSr (f64.load offset=72 (i32.const 0)))
    (local.set $alpha (f64.load offset=80 (i32.const 0)))
    (local.set $hpA (f64.load offset=88 (i32.const 0)))
    (local.set $spinF (f64.load offset=96 (i32.const 0)))
    (local.set $calveLpA (f64.load offset=104 (i32.const 0)))
    (local.set $crackDecay (f64.load offset=112 (i32.const 0)))
    (local.set $rumbleDecay (f64.load offset=120 (i32.const 0)))
    (local.set $strainDecay (f64.load offset=128 (i32.const 0)))

    (local.set $tgtCreak (f64.load offset=144 (i32.const 0)))
    (local.set $tgtCalve (f64.load offset=152 (i32.const 0)))
    (local.set $tgtSpin (f64.load offset=160 (i32.const 0)))
    (local.set $tgtMelt (f64.load offset=168 (i32.const 0)))
    (local.set $tgtGain (f64.load offset=176 (i32.const 0)))

    (local.set $creakEnv (f64.load offset=184 (i32.const 0)))
    (local.set $spindriftEnv (f64.load offset=192 (i32.const 0)))
    (local.set $meltEnv (f64.load offset=200 (i32.const 0)))
    (local.set $gainEnv (f64.load offset=208 (i32.const 0)))
    (local.set $creakPhaseL (f64.load offset=216 (i32.const 0)))
    (local.set $creakPhaseR (f64.load offset=224 (i32.const 0)))
    (local.set $groanLfoPhase (f64.load offset=232 (i32.const 0)))
    (local.set $strainEnv (f64.load offset=240 (i32.const 0)))
    (local.set $strainFreq (f64.load offset=248 (i32.const 0)))
    (local.set $strainPhase (f64.load offset=256 (i32.const 0)))
    (local.set $calveCrackEnv (f64.load offset=264 (i32.const 0)))
    (local.set $calveRumbleEnv (f64.load offset=272 (i32.const 0)))
    (local.set $calvePanL (f64.load offset=280 (i32.const 0)))
    (local.set $calvePanR (f64.load offset=288 (i32.const 0)))
    (local.set $calveLp1 (f64.load offset=296 (i32.const 0)))
    (local.set $calveLp2 (f64.load offset=304 (i32.const 0)))
    (local.set $prevNoiseL (f64.load offset=312 (i32.const 0)))
    (local.set $prevNoiseR (f64.load offset=320 (i32.const 0)))
    (local.set $spinLpL (f64.load offset=328 (i32.const 0)))
    (local.set $spinBpL (f64.load offset=336 (i32.const 0)))
    (local.set $spinLpR (f64.load offset=344 (i32.const 0)))
    (local.set $spinBpR (f64.load offset=352 (i32.const 0)))
    (local.set $gustPhaseL (f64.load offset=360 (i32.const 0)))
    (local.set $gustPhaseR (f64.load offset=368 (i32.const 0)))
    (local.set $peak (f64.load offset=376 (i32.const 0)))

    (local.set $creakStepL (f64.mul (f64.const 326.7256359733385) (local.get $invSr)))
    (local.set $creakStepR (f64.mul (f64.const 331.75218421908214) (local.get $invSr)))
    (if (local.get $reduced)
      (then
        (local.set $groanStep (f64.const 0.0))
        (local.set $gustStepL (f64.const 0.0))
        (local.set $gustStepR (f64.const 0.0))
      )
      (else
        (local.set $groanStep (f64.mul (f64.const 0.6911503837897545) (local.get $invSr)))
        (local.set $gustStepL (f64.mul (f64.const 1.0681415022205298) (local.get $invSr)))
        (local.set $gustStepR (f64.mul (f64.const 1.4451326206513049) (local.get $invSr)))
      )
    )

    (local.set $i (i32.const 0))
    (block $loop_end
      (loop $sample_loop
        (br_if $loop_end (i32.ge_s (local.get $i) (local.get $count)))

        (local.set $creakEnv
          (f64.add (local.get $creakEnv)
            (f64.mul (f64.sub (local.get $tgtCreak) (local.get $creakEnv)) (local.get $alpha))
          )
        )
        (local.set $spindriftEnv
          (f64.add (local.get $spindriftEnv)
            (f64.mul (f64.sub (local.get $tgtSpin) (local.get $spindriftEnv)) (local.get $alpha))
          )
        )
        (local.set $meltEnv
          (f64.add (local.get $meltEnv)
            (f64.mul (f64.sub (local.get $tgtMelt) (local.get $meltEnv)) (local.get $alpha))
          )
        )
        (local.set $gainEnv
          (f64.add (local.get $gainEnv)
            (f64.mul (f64.sub (local.get $tgtGain) (local.get $gainEnv)) (local.get $alpha))
          )
        )

        (local.set $wL (f64.sub (f64.mul (call $nextUniform) (f64.const 2.0)) (f64.const 1.0)))
        (local.set $wR (f64.sub (f64.mul (call $nextUniform) (f64.const 2.0)) (f64.const 1.0)))

        ;; 1) Deep sub-ice resonant creaks & groans
        (local.set $iceL (f64.const 0.0))
        (local.set $iceR (f64.const 0.0))
        (if (i32.or
              (f64.gt (local.get $creakEnv) (f64.const 1e-6))
              (f64.gt (local.get $strainEnv) (f64.const 1e-6))
            )
          (then
            (if (f64.gt (local.get $tgtCreak) (f64.const 0.02))
              (then
                (local.set $strainCountdown (i32.sub (local.get $strainCountdown) (i32.const 1)))
                (if (i32.le_s (local.get $strainCountdown) (i32.const 0))
                  (then
                    (local.set $strainEnv
                      (f64.add (f64.const 0.28) (f64.mul (f64.const 0.24) (call $nextUniform)))
                    )
                    (local.set $strainFreq
                      (f64.add (f64.const 84.0) (f64.mul (f64.const 62.0) (call $nextUniform)))
                    )
                    (local.set $strainPhase (f64.const 0.0))
                    (local.set $rateHz
                      (f64.mul
                        (f64.add (f64.const 0.4) (f64.mul (f64.const 1.2) (local.get $tgtCreak)))
                        (select (f64.const 0.5) (f64.const 1.0) (local.get $reduced))
                      )
                    )
                    (local.set $steps
                      (i32.trunc_sat_f64_s
                        (f64.floor
                          (f64.add
                            (f64.mul
                              (f64.div (local.get $sr) (local.get $rateHz))
                              (f64.add (f64.const 0.5) (call $nextUniform))
                            )
                            (f64.const 0.5)
                          )
                        )
                      )
                    )
                    (local.set $strainCountdown
                      (select (i32.const 240) (local.get $steps) (i32.lt_s (local.get $steps) (i32.const 240)))
                    )
                  )
                )
              )
            )
            (if (local.get $reduced)
              (then (local.set $swell (f64.const 0.8)))
              (else
                (local.set $swell
                  (f64.add
                    (f64.const 0.72)
                    (f64.mul (f64.const 0.28) (call $sin (local.get $groanLfoPhase)))
                  )
                )
              )
            )
            (local.set $groanLfoPhase
              (call $wrapPhase (f64.add (local.get $groanLfoPhase) (local.get $groanStep)))
            )

            (local.set $baseL
              (f64.add
                (f64.mul (call $sin (local.get $creakPhaseL)) (f64.const 0.14))
                (f64.mul (call $sin (f64.mul (local.get $creakPhaseL) (f64.const 1.65))) (f64.const 0.06))
              )
            )
            (local.set $baseR
              (f64.add
                (f64.mul (call $sin (local.get $creakPhaseR)) (f64.const 0.14))
                (f64.mul (call $sin (f64.mul (local.get $creakPhaseR) (f64.const 1.65))) (f64.const 0.06))
              )
            )
            (local.set $creakPhaseL
              (call $wrapPhase (f64.add (local.get $creakPhaseL) (local.get $creakStepL)))
            )
            (local.set $creakPhaseR
              (call $wrapPhase (f64.add (local.get $creakPhaseR) (local.get $creakStepR)))
            )

            (local.set $strainSig (f64.const 0.0))
            (if (f64.gt (local.get $strainEnv) (f64.const 1e-6))
              (then
                (local.set $strainPhase
                  (call $wrapPhase
                    (f64.add
                      (local.get $strainPhase)
                      (f64.mul (f64.const 6.283185307179586) (f64.mul (local.get $strainFreq) (local.get $invSr)))
                    )
                  )
                )
                (local.set $strainSig
                  (f64.mul
                    (call $sin (local.get $strainPhase))
                    (f64.mul (local.get $strainEnv) (f64.const 0.22))
                  )
                )
                (local.set $strainEnv (f64.mul (local.get $strainEnv) (local.get $strainDecay)))
              )
            )
            (local.set $iceL
              (f64.mul
                (f64.add (f64.mul (local.get $baseL) (local.get $swell)) (local.get $strainSig))
                (local.get $creakEnv)
              )
            )
            (local.set $iceR
              (f64.mul
                (f64.add
                  (f64.mul (local.get $baseR) (local.get $swell))
                  (f64.mul (local.get $strainSig) (f64.const 0.88))
                )
                (local.get $creakEnv)
              )
            )
          )
        )

        ;; 2) Stochastic calving cracks & muffled bass rumbles
        (if (f64.gt (local.get $tgtCalve) (f64.const 0.02))
          (then
            (local.set $calveCountdown (i32.sub (local.get $calveCountdown) (i32.const 1)))
            (if (i32.le_s (local.get $calveCountdown) (i32.const 0))
              (then
                (local.set $str
                  (f64.add (f64.const 0.45) (f64.mul (f64.const 0.5) (call $nextUniform)))
                )
                (local.set $pan
                  (f64.mul
                    (f64.sub (f64.mul (call $nextUniform) (f64.const 2.0)) (f64.const 1.0))
                    (f64.const 0.85)
                  )
                )
                (local.set $angle
                  (f64.mul (f64.add (local.get $pan) (f64.const 1.0)) (f64.const 0.7853981633974483))
                )
                (local.set $calveCrackEnv
                  (f64.min
                    (f64.const 1.0)
                    (f64.max (local.get $calveCrackEnv) (f64.mul (f64.const 0.55) (local.get $str)))
                  )
                )
                (local.set $calveRumbleEnv
                  (f64.min
                    (f64.const 1.0)
                    (f64.max (local.get $calveRumbleEnv) (f64.mul (f64.const 0.72) (local.get $str)))
                  )
                )
                (local.set $calvePanL (call $cos (local.get $angle)))
                (local.set $calvePanR (call $sin (local.get $angle)))
                (i32.store offset=4 (i32.const 0)
                  (i32.add (i32.load offset=4 (i32.const 0)) (i32.const 1))
                )
                (local.set $rateHz
                  (f64.mul
                    (f64.add (f64.const 0.35) (f64.mul (f64.const 1.15) (local.get $tgtCalve)))
                    (select (f64.const 0.45) (f64.const 1.0) (local.get $reduced))
                  )
                )
                (local.set $steps
                  (i32.trunc_sat_f64_s
                    (f64.floor
                      (f64.add
                        (f64.mul
                          (f64.div (local.get $sr) (local.get $rateHz))
                          (f64.add (f64.const 0.55) (call $nextUniform))
                        )
                        (f64.const 0.5)
                      )
                    )
                  )
                )
                (local.set $calveCountdown
                  (select (i32.const 384) (local.get $steps) (i32.lt_s (local.get $steps) (i32.const 384)))
                )
              )
            )
          )
        )

        (local.set $calveL (f64.const 0.0))
        (local.set $calveR (f64.const 0.0))
        (if (i32.or
              (f64.gt (local.get $calveCrackEnv) (f64.const 1e-6))
              (f64.gt (local.get $calveRumbleEnv) (f64.const 1e-6))
            )
          (then
            (local.set $crackSig
              (f64.mul
                (f64.mul (f64.sub (local.get $wL) (local.get $prevNoiseL)) (f64.const 0.5))
                (f64.mul (local.get $calveCrackEnv) (f64.const 0.48))
              )
            )
            (local.set $calveLp1
              (f64.add
                (local.get $calveLp1)
                (f64.mul (f64.sub (local.get $wL) (local.get $calveLp1)) (local.get $calveLpA))
              )
            )
            (local.set $calveLp2
              (f64.add
                (local.get $calveLp2)
                (f64.mul (f64.sub (local.get $calveLp1) (local.get $calveLp2)) (local.get $calveLpA))
              )
            )
            (local.set $rumbleSig
              (f64.mul (local.get $calveLp2) (f64.mul (local.get $calveRumbleEnv) (f64.const 2.1)))
            )
            (local.set $combined (f64.add (local.get $crackSig) (local.get $rumbleSig)))
            (local.set $calveL (f64.mul (local.get $combined) (local.get $calvePanL)))
            (local.set $calveR (f64.mul (local.get $combined) (local.get $calvePanR)))
            (local.set $calveCrackEnv (f64.mul (local.get $calveCrackEnv) (local.get $crackDecay)))
            (local.set $calveRumbleEnv (f64.mul (local.get $calveRumbleEnv) (local.get $rumbleDecay)))
          )
        )

        ;; 3) Crystalline high-pass spindrift hiss
        (local.set $spinL (f64.const 0.0))
        (local.set $spinR (f64.const 0.0))
        (if (f64.gt (local.get $spindriftEnv) (f64.const 1e-6))
          (then
            (local.set $hpL (f64.sub (local.get $wL) (f64.mul (local.get $hpA) (local.get $prevNoiseL))))
            (local.set $hpR (f64.sub (local.get $wR) (f64.mul (local.get $hpA) (local.get $prevNoiseR))))

            (local.set $svHp
              (f64.sub
                (f64.sub (local.get $hpL) (local.get $spinLpL))
                (f64.mul (f64.const 0.58) (local.get $spinBpL))
              )
            )
            (local.set $spinBpL
              (f64.add (local.get $spinBpL) (f64.mul (local.get $spinF) (local.get $svHp)))
            )
            (local.set $spinLpL
              (f64.add (local.get $spinLpL) (f64.mul (local.get $spinF) (local.get $spinBpL)))
            )

            (local.set $svHp
              (f64.sub
                (f64.sub (local.get $hpR) (local.get $spinLpR))
                (f64.mul (f64.const 0.58) (local.get $spinBpR))
              )
            )
            (local.set $spinBpR
              (f64.add (local.get $spinBpR) (f64.mul (local.get $spinF) (local.get $svHp)))
            )
            (local.set $spinLpR
              (f64.add (local.get $spinLpR) (f64.mul (local.get $spinF) (local.get $spinBpR)))
            )

            (if (local.get $reduced)
              (then
                (local.set $gustL (f64.const 0.82))
                (local.set $gustR (f64.const 0.82))
              )
              (else
                (local.set $gustL
                  (f64.add (f64.const 0.76) (f64.mul (f64.const 0.24) (call $sin (local.get $gustPhaseL))))
                )
                (local.set $gustR
                  (f64.add (f64.const 0.76) (f64.mul (f64.const 0.24) (call $sin (local.get $gustPhaseR))))
                )
              )
            )
            (local.set $gustPhaseL
              (call $wrapPhase (f64.add (local.get $gustPhaseL) (local.get $gustStepL)))
            )
            (local.set $gustPhaseR
              (call $wrapPhase (f64.add (local.get $gustPhaseR) (local.get $gustStepR)))
            )

            (local.set $spinL
              (f64.mul
                (f64.mul (local.get $spinBpL) (f64.const 0.22))
                (f64.mul (local.get $spindriftEnv) (local.get $gustL))
              )
            )
            (local.set $spinR
              (f64.mul
                (f64.mul (local.get $spinBpR) (f64.const 0.22))
                (f64.mul (local.get $spindriftEnv) (local.get $gustR))
              )
            )
          )
        )
        (local.set $prevNoiseL (local.get $wL))
        (local.set $prevNoiseR (local.get $wR))

        ;; 4) Glacial meltwater rivulet trickle (4-voice pool)
        (if (i32.and
              (f64.gt (local.get $tgtMelt) (f64.const 0.02))
              (f64.gt (local.get $meltEnv) (f64.const 1e-6))
            )
          (then
            (local.set $rivCountdown (i32.sub (local.get $rivCountdown) (i32.const 1)))
            (if (i32.le_s (local.get $rivCountdown) (i32.const 0))
              (then
                (call $spawnRivulet (local.get $sr))
                (local.set $rateHz
                  (f64.mul
                    (f64.add (f64.const 2.2) (f64.mul (f64.const 7.5) (local.get $tgtMelt)))
                    (select (f64.const 0.55) (f64.const 1.0) (local.get $reduced))
                  )
                )
                (local.set $steps
                  (i32.trunc_sat_f64_s
                    (f64.floor
                      (f64.add
                        (f64.mul
                          (f64.div (local.get $sr) (local.get $rateHz))
                          (f64.add (f64.const 0.4) (f64.mul (f64.const 1.1) (call $nextUniform)))
                        )
                        (f64.const 0.5)
                      )
                    )
                  )
                )
                (local.set $rivCountdown
                  (select (i32.const 96) (local.get $steps) (i32.lt_s (local.get $steps) (i32.const 96)))
                )
              )
            )
          )
        )

        (local.set $rivL (f64.const 0.0))
        (local.set $rivR (f64.const 0.0))
        (local.set $v (i32.const 0))
        (block $riv_done
          (loop $riv_loop
            (br_if $riv_done (i32.ge_s (local.get $v) (i32.const 4)))
            (if (i32.ne (i32.load8_u (i32.add (i32.const 384) (local.get $v))) (i32.const 0))
              (then
                (local.set $off4 (i32.shl (local.get $v) (i32.const 2)))
                (local.set $rEnv
                  (f64.mul
                    (f64.promote_f32 (f32.load (i32.add (i32.const 432) (local.get $off4))))
                    (f64.promote_f32 (f32.load (i32.add (i32.const 448) (local.get $off4))))
                  )
                )
                (if (f64.lt (local.get $rEnv) (f64.const 5e-4))
                  (then
                    (i32.store8 (i32.add (i32.const 384) (local.get $v)) (i32.const 0))
                    (f32.store (i32.add (i32.const 432) (local.get $off4)) (f32.const 0.0))
                  )
                  (else
                    (local.set $rPh
                      (call $wrapPhase
                        (f64.add
                          (f64.promote_f32 (f32.load (i32.add (i32.const 400) (local.get $off4))))
                          (f64.mul
                            (f64.const 6.283185307179586)
                            (f64.mul
                              (f64.promote_f32 (f32.load (i32.add (i32.const 416) (local.get $off4))))
                              (local.get $invSr)
                            )
                          )
                        )
                      )
                    )
                    (f32.store
                      (i32.add (i32.const 400) (local.get $off4))
                      (f32.demote_f64 (local.get $rPh))
                    )
                    (f32.store
                      (i32.add (i32.const 432) (local.get $off4))
                      (f32.demote_f64 (local.get $rEnv))
                    )
                    (local.set $rSig
                      (f64.mul
                        (call $sin (local.get $rPh))
                        (f64.mul (local.get $rEnv) (f64.mul (local.get $meltEnv) (f64.const 0.55)))
                      )
                    )
                    (local.set $rivL
                      (f64.add
                        (local.get $rivL)
                        (f64.mul
                          (local.get $rSig)
                          (f64.promote_f32 (f32.load (i32.add (i32.const 464) (local.get $off4))))
                        )
                      )
                    )
                    (local.set $rivR
                      (f64.add
                        (local.get $rivR)
                        (f64.mul
                          (local.get $rSig)
                          (f64.promote_f32 (f32.load (i32.add (i32.const 480) (local.get $off4))))
                        )
                      )
                    )
                  )
                )
              )
            )
            (local.set $v (i32.add (local.get $v) (i32.const 1)))
            (br $riv_loop)
          )
        )

        ;; Final mix, soft limiter & mono fold-down
        (local.set $outL
          (call $softLimit
            (f64.mul
              (f64.add (f64.add (local.get $iceL) (local.get $calveL)) (f64.add (local.get $spinL) (local.get $rivL)))
              (local.get $gainEnv)
            )
          )
        )
        (local.set $outR
          (call $softLimit
            (f64.mul
              (f64.add (f64.add (local.get $iceR) (local.get $calveR)) (f64.add (local.get $spinR) (local.get $rivR)))
              (local.get $gainEnv)
            )
          )
        )
        (if (local.get $mono)
          (then
            (local.set $m (f64.mul (f64.const 0.5) (f64.add (local.get $outL) (local.get $outR))))
            (local.set $outL (local.get $m))
            (local.set $outR (local.get $m))
          )
        )

        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (f32.store (i32.add (i32.const 1024) (local.get $off4)) (f32.demote_f64 (local.get $outL)))
        (f32.store (i32.add (i32.const 17408) (local.get $off4)) (f32.demote_f64 (local.get $outR)))

        (local.set $absL (f64.abs (local.get $outL)))
        (local.set $absR (f64.abs (local.get $outR)))
        (if (f64.gt (local.get $absL) (local.get $peak)) (then (local.set $peak (local.get $absL))))
        (if (f64.gt (local.get $absR) (local.get $peak)) (then (local.set $peak (local.get $absR))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sample_loop)
      )
    )

    ;; Flush persistent state back to linear memory
    (i32.store offset=8 (i32.const 0) (local.get $strainCountdown))
    (i32.store offset=12 (i32.const 0) (local.get $calveCountdown))
    (i32.store offset=16 (i32.const 0) (local.get $rivCountdown))

    (f64.store offset=184 (i32.const 0) (call $flush (local.get $creakEnv)))
    (f64.store offset=192 (i32.const 0) (call $flush (local.get $spindriftEnv)))
    (f64.store offset=200 (i32.const 0) (call $flush (local.get $meltEnv)))
    (f64.store offset=208 (i32.const 0) (call $flush (local.get $gainEnv)))
    (f64.store offset=216 (i32.const 0) (local.get $creakPhaseL))
    (f64.store offset=224 (i32.const 0) (local.get $creakPhaseR))
    (f64.store offset=232 (i32.const 0) (local.get $groanLfoPhase))
    (f64.store offset=240 (i32.const 0) (call $flush (local.get $strainEnv)))
    (f64.store offset=248 (i32.const 0) (local.get $strainFreq))
    (f64.store offset=256 (i32.const 0) (local.get $strainPhase))
    (f64.store offset=264 (i32.const 0) (call $flush (local.get $calveCrackEnv)))
    (f64.store offset=272 (i32.const 0) (call $flush (local.get $calveRumbleEnv)))
    (f64.store offset=280 (i32.const 0) (local.get $calvePanL))
    (f64.store offset=288 (i32.const 0) (local.get $calvePanR))
    (f64.store offset=296 (i32.const 0) (call $flush (local.get $calveLp1)))
    (f64.store offset=304 (i32.const 0) (call $flush (local.get $calveLp2)))
    (f64.store offset=312 (i32.const 0) (local.get $prevNoiseL))
    (f64.store offset=320 (i32.const 0) (local.get $prevNoiseR))
    (f64.store offset=328 (i32.const 0) (call $flush (local.get $spinLpL)))
    (f64.store offset=336 (i32.const 0) (call $flush (local.get $spinBpL)))
    (f64.store offset=344 (i32.const 0) (call $flush (local.get $spinLpR)))
    (f64.store offset=352 (i32.const 0) (call $flush (local.get $spinBpR)))
    (f64.store offset=360 (i32.const 0) (local.get $gustPhaseL))
    (f64.store offset=368 (i32.const 0) (local.get $gustPhaseR))
    (f64.store offset=376 (i32.const 0) (local.get $peak))
  )
)

;; Zero-import WAT/WASM DSP synthesis kernel for `@arcward/audio` `AmbientMusicVoice`
;; (`packages/audio/src/music/voice.ts`).
;;
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously inside
;; AudioWorkletGlobalScope, Web Workers, browser main threads, and Node.
;;
;; Memory layout (1 page = 65,536 bytes):
;;   0..3:        envStage (i32: 0=idle, 1=attack, 2=hold, 3=dissolve)
;;   4..7:        envHoldSamples (i32)
;;   8..39:       mActive[8] (i32)
;;   40..71:      mDelay[8] (i32)
;;   72..103:     mElapsed[8] (i32)
;;   104..135:    mAttack[8] (i32)
;;   136..239:    13 f64 scalars:
;;                  136 envLevel, 144 envPeak, 152 envAttackStep, 160 envDissolveMul,
;;                  168 breathPhase, 176 driftPhase,
;;                  184 gainSlew, 192 windDuckSlew, 200 daylightSlew, 208 eclipseSlew, 216 enclosureSlew,
;;                  224 lpL, 232 lpR
;;   256..495:    6-voice pad arrays (f64[6] = 48 B each):
;;                  256 padPhase, 304 padPhaseInc, 352 padAmp, 400 padPanL, 448 padPanR
;;   512..1023:   8-slot motif arrays (f64[8] = 64 B each):
;;                  512 mReleaseRate, 576 mPhase, 640 mPhaseInc, 704 mOvertonePhase,
;;                  768 mOvertoneInc, 832 mAmp, 896 mPanL, 960 mPanR
;;   1024..17407: outL[4096] (f32)
;;   17408..33791: outR[4096] (f32)

(module
  (memory (export "mem") 1 1)

  ;; Matches TS `flushDenormal(x)`: zeros non-finite or |x| <= 1e-20.
  (func $flush (param $v f64) (result f64)
    (select
      (local.get $v)
      (f64.const 0.0)
      (i32.and
        (f64.eq (f64.sub (local.get $v) (local.get $v)) (f64.const 0.0))
        (f64.gt (f64.abs (local.get $v)) (f64.const 1e-20))
      )
    )
  )

  ;; Wraps angle in [0, 4*PI) by subtracting TWO_PI when >= TWO_PI.
  (func $wrapPh (param $ph f64) (result f64)
    (select
      (f64.sub (local.get $ph) (f64.const 6.283185307179586))
      (local.get $ph)
      (f64.ge (local.get $ph) (f64.const 6.283185307179586))
    )
  )

  ;; High-precision exp(x) via range reduction x = n*ln(2) + r, |r| <= ln(2)/2.
  (func $exp (param $x f64) (result f64)
    (local $nf f64)
    (local $r f64)
    (local $p f64)
    (if (f64.lt (local.get $x) (f64.const -40.0)) (then (return (f64.const 0.0))))
    (if (f64.gt (local.get $x) (f64.const 40.0)) (then (return (f64.const 2.3538526683702e17))))
    (local.set $nf (f64.nearest (f64.mul (local.get $x) (f64.const 1.4426950408889634))))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $nf) (f64.const 0.6931471803691238)))
        (f64.mul (local.get $nf) (f64.const 1.9082149292705877e-10))
      )
    )
    (local.set $p (f64.add (f64.const 0.0001984126984126984) (f64.mul (local.get $r) (f64.const 2.48015873015873e-5))))
    (local.set $p (f64.add (f64.const 0.001388888888888889) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.16666666666666666) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.5) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (local.get $p))))
    (f64.mul
      (local.get $p)
      (f64.reinterpret_i64 (i64.shl (i64.add (i64.trunc_f64_s (local.get $nf)) (i64.const 1023)) (i64.const 52)))
    )
  )

  ;; High-precision sin(x) via pi/2 quadrant reduction and minimax/Taylor polynomials.
  (func $sin (param $x f64) (result f64)
    (local $kf f64)
    (local $k i32)
    (local $r f64)
    (local $r2 f64)
    (local $p f64)
    (local.set $kf (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $k (i32.and (i32.wrap_i64 (i64.trunc_f64_s (local.get $kf))) (i32.const 3)))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 1.5707963267948966))))
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (if (i32.and (local.get $k) (i32.const 1))
      (then
        (local.set $p (f64.add (f64.const 2.48015873015873e-5) (f64.mul (local.get $r2) (f64.const -2.7557319223985893e-7))))
        (local.set $p (f64.add (f64.const -0.001388888888888889) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const -0.5) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r2) (local.get $p))))
      )
      (else
        (local.set $p (f64.add (f64.const 2.755731922398589e-6) (f64.mul (local.get $r2) (f64.const -2.505210838544172e-8))))
        (local.set $p (f64.add (f64.const -0.0001984126984126984) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const -0.16666666666666666) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.mul (local.get $r) (f64.add (f64.const 1.0) (f64.mul (local.get $r2) (local.get $p)))))
      )
    )
    (select (f64.neg (local.get $p)) (local.get $p) (i32.and (local.get $k) (i32.const 2)))
  )

  ;; Soft ceiling limiter matching TS `softLimit(x)` with SOFT_KNEE=0.36, PEAK_CEILING=0.52.
  (func $softLimit (param $x f64) (result f64)
    (local $ax f64)
    (local $headroom f64)
    (local $u f64)
    (local $th f64)
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.le (local.get $ax) (f64.const 0.36))
      (then (return (local.get $x)))
    )
    (local.set $headroom (f64.sub (f64.const 0.52) (f64.const 0.36)))
    (local.set $u (f64.div (f64.sub (local.get $ax) (f64.const 0.36)) (local.get $headroom)))
    (if (f64.ge (local.get $u) (f64.const 20.0))
      (then (local.set $th (f64.const 1.0)))
      (else
        (local.set $th
          (f64.sub
            (f64.const 1.0)
            (f64.div (f64.const 2.0) (f64.add (call $exp (f64.mul (local.get $u) (f64.const 2.0))) (f64.const 1.0)))
          )
        )
      )
    )
    (f64.copysign
      (f64.add (f64.const 0.36) (f64.mul (local.get $headroom) (local.get $th)))
      (local.get $x)
    )
  )

  ;; Renders `count` frames (clamped to [0, 4096]) into outL/outR, updating all voice state in mem.
  (func (export "renderBlock")
    (param $count i32)
    (param $mono i32)
    (param $maxCutoff f64)
    (param $invSr f64)
    (param $slewAlpha f64)
    (param $targetGain f64)
    (param $targetWindDuck f64)
    (param $targetDaylight f64)
    (param $targetEclipse f64)
    (param $targetEnclosure f64)
    (param $breathInc f64)
    (param $driftInc f64)
    (param $driftRatioDepth f64)
    (param $baseBrightnessHz f64)
    (result i32)

    (local $n i32)
    (local $i i32)
    (local $outOff i32)
    (local $v i32)
    (local $vOff i32)
    (local $m i32)
    (local $mI32Off i32)
    (local $mF64Off i32)

    (local $envStage i32)
    (local $envHoldSamples i32)
    (local $envLevel f64)
    (local $envPeak f64)
    (local $envAttackStep f64)
    (local $envDissolveMul f64)
    (local $breathPhase f64)
    (local $driftPhase f64)
    (local $gainSlew f64)
    (local $windDuckSlew f64)
    (local $daylightSlew f64)
    (local $eclipseSlew f64)
    (local $enclosureSlew f64)
    (local $lpL f64)
    (local $lpR f64)

    (local $breathMod f64)
    (local $driftMul f64)
    (local $sumL f64)
    (local $sumR f64)
    (local $padGain f64)
    (local $highWeight f64)
    (local $ph f64)
    (local $oph f64)
    (local $base f64)
    (local $warm f64)
    (local $s f64)

    (local $delay i32)
    (local $elapsed i32)
    (local $attack i32)
    (local $amp f64)
    (local $env f64)
    (local $overtoneAmt f64)

    (local $cutoffHz f64)
    (local $lpAlpha f64)
    (local $scale f64)
    (local $outL f64)
    (local $outR f64)
    (local $monoMix f64)

    (local.set $n (select (local.get $count) (i32.const 0) (i32.gt_s (local.get $count) (i32.const 0))))
    (local.set $n (select (local.get $n) (i32.const 4096) (i32.le_s (local.get $n) (i32.const 4096))))
    (if (i32.eqz (local.get $n)) (then (return (i32.const 0))))

    (local.set $envStage (i32.load (i32.const 0)))
    (local.set $envHoldSamples (i32.load (i32.const 4)))
    (local.set $envLevel (f64.load (i32.const 136)))
    (local.set $envPeak (f64.load (i32.const 144)))
    (local.set $envAttackStep (f64.load (i32.const 152)))
    (local.set $envDissolveMul (f64.load (i32.const 160)))
    (local.set $breathPhase (f64.load (i32.const 168)))
    (local.set $driftPhase (f64.load (i32.const 176)))
    (local.set $gainSlew (f64.load (i32.const 184)))
    (local.set $windDuckSlew (f64.load (i32.const 192)))
    (local.set $daylightSlew (f64.load (i32.const 200)))
    (local.set $eclipseSlew (f64.load (i32.const 208)))
    (local.set $enclosureSlew (f64.load (i32.const 216)))
    (local.set $lpL (f64.load (i32.const 224)))
    (local.set $lpR (f64.load (i32.const 232)))

    (local.set $i (i32.const 0))
    (block $done
      (loop $frameLoop
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))

        ;; Control slews.
        (local.set $gainSlew (f64.add (local.get $gainSlew) (f64.mul (f64.sub (local.get $targetGain) (local.get $gainSlew)) (local.get $slewAlpha))))
        (local.set $windDuckSlew (f64.add (local.get $windDuckSlew) (f64.mul (f64.sub (local.get $targetWindDuck) (local.get $windDuckSlew)) (local.get $slewAlpha))))
        (local.set $daylightSlew (f64.add (local.get $daylightSlew) (f64.mul (f64.sub (local.get $targetDaylight) (local.get $daylightSlew)) (local.get $slewAlpha))))
        (local.set $eclipseSlew (f64.add (local.get $eclipseSlew) (f64.mul (f64.sub (local.get $targetEclipse) (local.get $eclipseSlew)) (local.get $slewAlpha))))
        (local.set $enclosureSlew (f64.add (local.get $enclosureSlew) (f64.mul (f64.sub (local.get $targetEnclosure) (local.get $enclosureSlew)) (local.get $slewAlpha))))

        ;; Advance bloom envelope (1=attack, 2=hold, 3=dissolve, 0=idle).
        (if (i32.eq (local.get $envStage) (i32.const 1))
          (then
            (local.set $envLevel (f64.add (local.get $envLevel) (local.get $envAttackStep)))
            (if (f64.ge (local.get $envLevel) (local.get $envPeak))
              (then
                (local.set $envLevel (local.get $envPeak))
                (local.set $envStage (i32.const 2))
              )
            )
          )
          (else
            (if (i32.eq (local.get $envStage) (i32.const 2))
              (then
                (local.set $envHoldSamples (i32.sub (local.get $envHoldSamples) (i32.const 1)))
                (if (i32.le_s (local.get $envHoldSamples) (i32.const 0))
                  (then (local.set $envStage (i32.const 3)))
                )
              )
              (else
                (if (i32.eq (local.get $envStage) (i32.const 3))
                  (then
                    (local.set $envLevel (call $flush (f64.mul (local.get $envLevel) (local.get $envDissolveMul))))
                    (if (f64.le (local.get $envLevel) (f64.const 1e-5))
                      (then
                        (local.set $envLevel (f64.const 0.0))
                        (local.set $envStage (i32.const 0))
                      )
                    )
                  )
                )
              )
            )
          )
        )

        ;; Breath & gentle analog drift LFOs.
        (local.set $breathPhase (call $wrapPh (f64.add (local.get $breathPhase) (local.get $breathInc))))
        (local.set $driftPhase (call $wrapPh (f64.add (local.get $driftPhase) (local.get $driftInc))))
        (local.set $breathMod (f64.add (f64.const 0.84) (f64.mul (f64.const 0.16) (call $sin (local.get $breathPhase)))))
        (local.set $driftMul (f64.add (f64.const 1.0) (f64.mul (local.get $driftRatioDepth) (call $sin (local.get $driftPhase)))))

        (local.set $sumL (f64.const 0.0))
        (local.set $sumR (f64.const 0.0))

        ;; 1. 6-partial harmonic pad layer.
        (if (f64.gt (local.get $envLevel) (f64.const 1e-5))
          (then
            (local.set $padGain (f64.mul (local.get $envLevel) (local.get $breathMod)))
            (local.set $highWeight (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.55) (local.get $eclipseSlew))))
            (local.set $v (i32.const 0))
            (loop $padLoop
              (local.set $vOff (i32.shl (local.get $v) (i32.const 3)))
              (local.set $ph
                (call $wrapPh
                  (f64.add
                    (f64.load offset=256 (local.get $vOff))
                    (f64.mul (f64.load offset=304 (local.get $vOff)) (local.get $driftMul))
                  )
                )
              )
              (f64.store offset=256 (local.get $vOff) (local.get $ph))

              (local.set $base (call $sin (local.get $ph)))
              (local.set $warm
                (f64.add
                  (local.get $base)
                  (f64.mul (f64.const 0.08) (call $sin (f64.mul (local.get $ph) (f64.const 2.0))))
                )
              )
              (local.set $s
                (f64.mul
                  (local.get $warm)
                  (f64.mul
                    (f64.load offset=352 (local.get $vOff))
                    (f64.mul
                      (select (local.get $highWeight) (f64.const 1.0) (i32.ge_s (local.get $v) (i32.const 4)))
                      (local.get $padGain)
                    )
                  )
                )
              )
              (local.set $sumL (f64.add (local.get $sumL) (f64.mul (local.get $s) (f64.load offset=400 (local.get $vOff)))))
              (local.set $sumR (f64.add (local.get $sumR) (f64.mul (local.get $s) (f64.load offset=448 (local.get $vOff)))))

              (local.set $v (i32.add (local.get $v) (i32.const 1)))
              (br_if $padLoop (i32.lt_s (local.get $v) (i32.const 6)))
            )
          )
        )

        ;; 2. 8-slot sparse motif bell/felt-harp notes.
        (local.set $overtoneAmt
          (f64.mul
            (f64.mul (f64.const 0.14) (f64.add (f64.const 0.45) (f64.mul (f64.const 0.55) (local.get $daylightSlew))))
            (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.5) (local.get $eclipseSlew)))
          )
        )
        (local.set $m (i32.const 0))
        (loop $motifLoop
          (block $nextMotif
            (local.set $mI32Off (i32.shl (local.get $m) (i32.const 2)))
            (br_if $nextMotif (i32.eqz (i32.load offset=8 (local.get $mI32Off))))

            (local.set $delay (i32.load offset=40 (local.get $mI32Off)))
            (if (i32.gt_s (local.get $delay) (i32.const 0))
              (then
                (i32.store offset=40 (local.get $mI32Off) (i32.sub (local.get $delay) (i32.const 1)))
                (br $nextMotif)
              )
            )

            (local.set $mF64Off (i32.shl (local.get $m) (i32.const 3)))
            (local.set $elapsed (i32.load offset=72 (local.get $mI32Off)))
            (local.set $attack (i32.load offset=104 (local.get $mI32Off)))
            (local.set $amp (f64.load offset=832 (local.get $mF64Off)))
            (if (i32.lt_s (local.get $elapsed) (local.get $attack))
              (then
                (local.set $env (f64.div (f64.convert_i32_s (i32.add (local.get $elapsed) (i32.const 1))) (f64.convert_i32_s (local.get $attack))))
              )
              (else
                (local.set $amp (call $flush (f64.mul (local.get $amp) (f64.load offset=512 (local.get $mF64Off)))))
                (f64.store offset=832 (local.get $mF64Off) (local.get $amp))
                (local.set $env (f64.const 1.0))
                (if (f64.le (local.get $amp) (f64.const 1e-5))
                  (then
                    (i32.store offset=8 (local.get $mI32Off) (i32.const 0))
                    (br $nextMotif)
                  )
                )
              )
            )
            (i32.store offset=72 (local.get $mI32Off) (i32.add (local.get $elapsed) (i32.const 1)))

            (local.set $ph
              (call $wrapPh
                (f64.add
                  (f64.load offset=576 (local.get $mF64Off))
                  (f64.mul (f64.load offset=640 (local.get $mF64Off)) (local.get $driftMul))
                )
              )
            )
            (f64.store offset=576 (local.get $mF64Off) (local.get $ph))

            (local.set $oph
              (call $wrapPh
                (f64.add
                  (f64.load offset=704 (local.get $mF64Off))
                  (f64.load offset=768 (local.get $mF64Off))
                )
              )
            )
            (f64.store offset=704 (local.get $mF64Off) (local.get $oph))

            (local.set $s
              (f64.mul
                (f64.add
                  (call $sin (local.get $ph))
                  (f64.mul (local.get $overtoneAmt) (call $sin (local.get $oph)))
                )
                (f64.mul (local.get $amp) (local.get $env))
              )
            )
            (local.set $sumL (f64.add (local.get $sumL) (f64.mul (local.get $s) (f64.load offset=896 (local.get $mF64Off)))))
            (local.set $sumR (f64.add (local.get $sumR) (f64.mul (local.get $s) (f64.load offset=960 (local.get $mF64Off)))))
          )
          (local.set $m (i32.add (local.get $m) (i32.const 1)))
          (br_if $motifLoop (i32.lt_s (local.get $m) (i32.const 8)))
        )

        ;; 3. One-pole warm stereo lowpass modulated by daylight, eclipse, enclosure.
        (local.set $cutoffHz
          (f64.mul
            (local.get $baseBrightnessHz)
            (f64.mul
              (f64.add (f64.const 0.45) (f64.mul (f64.const 0.55) (local.get $daylightSlew)))
              (f64.mul
                (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.42) (local.get $eclipseSlew)))
                (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.35) (local.get $enclosureSlew)))
              )
            )
          )
        )
        (if (f64.ne (local.get $cutoffHz) (local.get $cutoffHz))
          (then (local.set $cutoffHz (f64.const 1200.0)))
          (else
            (local.set $cutoffHz (f64.max (f64.const 300.0) (local.get $cutoffHz)))
            (local.set $cutoffHz (f64.min (local.get $maxCutoff) (local.get $cutoffHz)))
          )
        )
        (local.set $lpAlpha
          (f64.sub
            (f64.const 1.0)
            (call $exp (f64.mul (f64.const -6.283185307179586) (f64.mul (local.get $cutoffHz) (local.get $invSr))))
          )
        )
        (local.set $lpL (call $flush (f64.add (local.get $lpL) (f64.mul (f64.sub (local.get $sumL) (local.get $lpL)) (local.get $lpAlpha)))))
        (local.set $lpR (call $flush (f64.add (local.get $lpR) (f64.mul (f64.sub (local.get $sumR) (local.get $lpR)) (local.get $lpAlpha)))))

        ;; Soft ceiling limiter + stereo/mono fold-down + f32 write.
        (local.set $scale (f64.mul (local.get $gainSlew) (local.get $windDuckSlew)))
        (local.set $outL (call $softLimit (f64.mul (local.get $lpL) (local.get $scale))))
        (local.set $outR (call $softLimit (f64.mul (local.get $lpR) (local.get $scale))))
        (if (local.get $mono)
          (then
            (local.set $monoMix (f64.mul (f64.const 0.5) (f64.add (local.get $outL) (local.get $outR))))
            (local.set $outL (local.get $monoMix))
            (local.set $outR (local.get $monoMix))
          )
        )

        (local.set $outOff (i32.shl (local.get $i) (i32.const 2)))
        (f32.store offset=1024 (local.get $outOff) (f32.demote_f64 (call $flush (local.get $outL))))
        (f32.store offset=17408 (local.get $outOff) (f32.demote_f64 (call $flush (local.get $outR))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $frameLoop)
      )
    )

    ;; Persist state back to linear memory.
    (i32.store (i32.const 0) (local.get $envStage))
    (i32.store (i32.const 4) (local.get $envHoldSamples))
    (f64.store (i32.const 136) (local.get $envLevel))
    (f64.store (i32.const 168) (local.get $breathPhase))
    (f64.store (i32.const 176) (local.get $driftPhase))
    (f64.store (i32.const 184) (local.get $gainSlew))
    (f64.store (i32.const 192) (local.get $windDuckSlew))
    (f64.store (i32.const 200) (local.get $daylightSlew))
    (f64.store (i32.const 208) (local.get $eclipseSlew))
    (f64.store (i32.const 216) (local.get $enclosureSlew))
    (f64.store (i32.const 224) (local.get $lpL))
    (f64.store (i32.const 232) (local.get $lpR))
    (local.get $n)
  )
)

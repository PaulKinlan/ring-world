;; Zero-import synchronous WebAssembly kernel for `CraftAudioVoice` inner DSP rendering
;; (`packages/audio/src/craft/voice.ts`, `Refs #736`).
;; Uses f64 complex phasor rotation per sub-block (<= 128 samples) re-anchored from exact phases
;; so the inner sample loop executes with zero trig/limiter function calls and <= 1e-6 f32 parity.
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously everywhere.
;;
;; Linear memory layout (1 page = 65,536 bytes):
;;   0x0000 .. 0x0147 : f64[41] state + block parameters (slots 0..13 rw, 14..16 out peaks, 17..40 ro)
;;   0x0148 .. 0x014B : i32 rng (XorShift32 u32 state, rw)
;;   0x1000 .. 0x4FFF : f32[4096] outL (max chunk = 4096 samples)
;;   0x5000 .. 0x8FFF : f32[4096] outR (max chunk = 4096 samples)

(module
  (memory (export "mem") 1 1)

  ;; Flush denormal magnitudes (<= 1e-20) to +0.0.
  (func $flush (param $x f64) (result f64)
    (if (result f64) (f64.gt (f64.abs (local.get $x)) (f64.const 1e-20))
      (then (local.get $x))
      (else (f64.const 0.0))
    )
  )

  ;; Wrap phase in [0, 2*PI).
  (func $wrap_phase (param $p f64) (result f64)
    (local $res f64)
    (local.set $res
      (f64.sub
        (local.get $p)
        (f64.mul
          (f64.floor (f64.mul (local.get $p) (f64.const 0.15915494309189535)))
          (f64.const 6.283185307179586)
        )
      )
    )
    (if (f64.ge (local.get $res) (f64.const 6.283185307179586))
      (then (local.set $res (f64.sub (local.get $res) (f64.const 6.283185307179586))))
    )
    (if (f64.lt (local.get $res) (f64.const 0.0))
      (then (local.set $res (f64.add (local.get $res) (f64.const 6.283185307179586))))
    )
    (local.get $res)
  )

  ;; sin(r) on |r| <= PI/4 via degree-9 Estrin (< 2e-9 abs error).
  (func $sin_poly (param $r f64) (result f64)
    (local $r2 f64)
    (local $r4 f64)
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $r4 (f64.mul (local.get $r2) (local.get $r2)))
    (f64.mul (local.get $r)
      (f64.add
        (f64.add (f64.const 1.0) (f64.mul (local.get $r2) (f64.const -0.16666666666666666)))
        (f64.mul (local.get $r4)
          (f64.add
            (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r2) (f64.const -0.0001984126984126984)))
            (f64.mul (local.get $r4) (f64.const 0.0000027557319223985893))
          )
        )
      )
    )
  )

  ;; cos(r) on |r| <= PI/4 via degree-10 Estrin (< 4e-10 abs error).
  (func $cos_poly (param $r f64) (result f64)
    (local $r2 f64)
    (local $r4 f64)
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $r4 (f64.mul (local.get $r2) (local.get $r2)))
    (f64.add
      (f64.add (f64.const 1.0) (f64.mul (local.get $r2) (f64.const -0.5)))
      (f64.mul (local.get $r4)
        (f64.add
          (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r2) (f64.const -0.001388888888888889)))
          (f64.mul (local.get $r4)
            (f64.add (f64.const 0.0000248015873015873) (f64.mul (local.get $r2) (f64.const -2.7557319223985893e-7)))
          )
        )
      )
    )
  )

  ;; High-accuracy sin (isCos=0) or cos (isCos=1) using 3-term Cody-Waite PI/2 reduction.
  (func $trig (param $x f64) (param $isCos i32) (result f64)
    (local $kf f64)
    (local $r f64)
    (local $q i32)
    (local $v f64)
    (if (i32.or (f64.ne (local.get $x) (local.get $x)) (f64.ge (f64.abs (local.get $x)) (f64.const 1e9)))
      (then (return (f64.const 0.0)))
    )
    (local.set $kf (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $r
      (f64.sub
        (f64.sub
          (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 1.570796012878418)))
          (f64.mul (local.get $kf) (f64.const 3.139164164167596e-7))
        )
        (f64.mul (local.get $kf) (f64.const 6.223372171896613e-14))
      )
    )
    (local.set $q (i32.and (i32.add (i32.trunc_f64_s (local.get $kf)) (local.get $isCos)) (i32.const 3)))
    (local.set $v
      (if (result f64) (i32.and (local.get $q) (i32.const 1))
        (then (call $cos_poly (local.get $r)))
        (else (call $sin_poly (local.get $r)))
      )
    )
    (if (result f64) (i32.and (local.get $q) (i32.const 2))
      (then (f64.neg (local.get $v)))
      (else (local.get $v))
    )
  )

  ;; Render up to 4,096 stereo or mono craft audio samples from memF64/memI32 state.
  ;; flags bits:
  ;;   0..1 : tier (0=flycycle, 1=ship, 2=suit)
  ;;   2    : hasRight (4)
  ;;   3    : mono (8)
  (func (export "renderBlock") (param $count i32) (param $flags i32) (result i32)
    (local $rem i32)
    (local $sub i32)
    (local $subF f64)
    (local $base i32)
    (local $i i32)
    (local $off i32)
    (local $tier i32)
    (local $hasRight i32)
    (local $mono i32)

    ;; Mutable voice state kept in registers.
    (local $mEnv f64)
    (local $pL f64)
    (local $pR f64)
    (local $pT f64)
    (local $pSub f64)
    (local $pC1 f64)
    (local $pC2 f64)
    (local $pC3 f64)
    (local $engIc1 f64)
    (local $engIc2 f64)
    (local $slipIc1 f64)
    (local $slipIc2 f64)
    (local $hullIc1 f64)
    (local $hullIc2 f64)
    (local $rng i32)

    ;; Peak levels for CraftAudioFrame.
    (local $maxEngine f64)
    (local $maxSlip f64)
    (local $maxOut f64)

    ;; Read-only block parameters.
    (local $targetMaster f64)
    (local $mAlpha f64)
    (local $incL f64)
    (local $incR f64)
    (local $incT f64)
    (local $incSub f64)
    (local $incC1 f64)
    (local $incC2 f64)
    (local $incC3 f64)
    (local $engineGain f64)
    (local $slipGain f64)
    (local $chordGain f64)
    (local $panL f64)
    (local $panR f64)
    (local $rotorDiffScale f64)
    (local $engA1 f64)
    (local $engA2 f64)
    (local $engA3 f64)
    (local $slipA1 f64)
    (local $slipA2 f64)
    (local $slipA3 f64)
    (local $hullA1 f64)
    (local $hullA2 f64)
    (local $hullA3 f64)

    ;; Phasor increments & current complex oscillator states.
    (local $ciL f64) (local $siL f64) (local $cL f64) (local $sL f64)
    (local $ciR f64) (local $siR f64) (local $cR f64) (local $sR f64)
    (local $ciT f64) (local $siT f64) (local $cT f64) (local $sT f64)
    (local $ciSub f64) (local $siSub f64) (local $cSub f64) (local $sSub f64)
    (local $ciC1 f64) (local $siC1 f64) (local $cC1 f64) (local $sC1 f64)
    (local $ciC2 f64) (local $siC2 f64) (local $cC2 f64) (local $sC2 f64)
    (local $ciC3 f64) (local $siC3 f64) (local $cC3 f64) (local $sC3 f64)
    (local $tmp f64)

    ;; Per-sample temporaries.
    (local $engRawL f64)
    (local $engRawR f64)
    (local $x f64)
    (local $v1 f64)
    (local $v2 f64)
    (local $v3 f64)
    (local $absEng f64)
    (local $slipSample f64)
    (local $absSlip f64)
    (local $chordSample f64)
    (local $engCore f64)
    (local $monoCoreL f64)
    (local $raw f64)
    (local $absRaw f64)
    (local $outL f64)
    (local $outR f64)
    (local $absOut f64)
    (local $vX v128)
    (local $vLim v128)
    (local $vEps v128)
    (local $vPeak v128)
    (local $p f32)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $count) (i32.const 4096))
      (then (local.set $count (i32.const 4096)))
    )

    (local.set $tier (i32.and (local.get $flags) (i32.const 3)))
    (local.set $hasRight (i32.and (local.get $flags) (i32.const 4)))
    (local.set $mono (i32.and (local.get $flags) (i32.const 8)))

    ;; Load mutable state.
    (local.set $mEnv (f64.load (i32.const 0)))
    (local.set $pL (f64.load (i32.const 8)))
    (local.set $pR (f64.load (i32.const 16)))
    (local.set $pT (f64.load (i32.const 24)))
    (local.set $pSub (f64.load (i32.const 32)))
    (local.set $pC1 (f64.load (i32.const 40)))
    (local.set $pC2 (f64.load (i32.const 48)))
    (local.set $pC3 (f64.load (i32.const 56)))
    (local.set $engIc1 (f64.load (i32.const 64)))
    (local.set $engIc2 (f64.load (i32.const 72)))
    (local.set $slipIc1 (f64.load (i32.const 80)))
    (local.set $slipIc2 (f64.load (i32.const 88)))
    (local.set $hullIc1 (f64.load (i32.const 96)))
    (local.set $hullIc2 (f64.load (i32.const 104)))
    (local.set $rng (i32.load (i32.const 328)))

    ;; Load block parameters.
    (local.set $targetMaster (f64.load (i32.const 136)))
    (local.set $mAlpha (f64.load (i32.const 144)))
    (local.set $incL (f64.load (i32.const 152)))
    (local.set $incR (f64.load (i32.const 160)))
    (local.set $incT (f64.load (i32.const 168)))
    (local.set $incSub (f64.load (i32.const 176)))
    (local.set $incC1 (f64.load (i32.const 184)))
    (local.set $incC2 (f64.load (i32.const 192)))
    (local.set $incC3 (f64.load (i32.const 200)))
    (local.set $engineGain (f64.load (i32.const 208)))
    (local.set $slipGain (f64.load (i32.const 216)))
    (local.set $chordGain (f64.load (i32.const 224)))
    (local.set $panL (f64.load (i32.const 232)))
    (local.set $panR (f64.load (i32.const 240)))
    (local.set $rotorDiffScale (f64.load (i32.const 248)))
    (local.set $engA1 (f64.load (i32.const 256)))
    (local.set $engA2 (f64.load (i32.const 264)))
    (local.set $engA3 (f64.load (i32.const 272)))
    (local.set $slipA1 (f64.load (i32.const 280)))
    (local.set $slipA2 (f64.load (i32.const 288)))
    (local.set $slipA3 (f64.load (i32.const 296)))
    (local.set $hullA1 (f64.load (i32.const 304)))
    (local.set $hullA2 (f64.load (i32.const 312)))
    (local.set $hullA3 (f64.load (i32.const 320)))

    ;; Compute per-step unit phasor increments once per renderBlock call.
    (local.set $ciL (call $trig (local.get $incL) (i32.const 1)))
    (local.set $siL (call $trig (local.get $incL) (i32.const 0)))
    (local.set $ciR (call $trig (local.get $incR) (i32.const 1)))
    (local.set $siR (call $trig (local.get $incR) (i32.const 0)))
    (local.set $ciT (call $trig (local.get $incT) (i32.const 1)))
    (local.set $siT (call $trig (local.get $incT) (i32.const 0)))
    (local.set $ciSub (call $trig (local.get $incSub) (i32.const 1)))
    (local.set $siSub (call $trig (local.get $incSub) (i32.const 0)))
    (if (f64.gt (local.get $chordGain) (f64.const 0.0))
      (then
        (local.set $ciC1 (call $trig (local.get $incC1) (i32.const 1)))
        (local.set $siC1 (call $trig (local.get $incC1) (i32.const 0)))
        (local.set $ciC2 (call $trig (local.get $incC2) (i32.const 1)))
        (local.set $siC2 (call $trig (local.get $incC2) (i32.const 0)))
        (local.set $ciC3 (call $trig (local.get $incC3) (i32.const 1)))
        (local.set $siC3 (call $trig (local.get $incC3) (i32.const 0)))
      )
    )

    (local.set $maxEngine (f64.const 0.0))
    (local.set $maxSlip (f64.const 0.0))
    (local.set $maxOut (f64.const 0.0))
    (local.set $base (i32.const 0))
    (local.set $rem (local.get $count))

    ;; Render in <= 128-sample sub-blocks re-anchoring exact trig phases to keep drift < 1e-13.
    (loop $chunk
      (local.set $sub
        (if (result i32) (i32.gt_s (local.get $rem) (i32.const 128))
          (then (i32.const 128))
          (else (local.get $rem))
        )
      )

      (local.set $cL (call $trig (local.get $pL) (i32.const 1)))
      (local.set $sL (call $trig (local.get $pL) (i32.const 0)))
      (local.set $cR (call $trig (local.get $pR) (i32.const 1)))
      (local.set $sR (call $trig (local.get $pR) (i32.const 0)))
      (local.set $cT (call $trig (local.get $pT) (i32.const 1)))
      (local.set $sT (call $trig (local.get $pT) (i32.const 0)))
      (local.set $cSub (call $trig (local.get $pSub) (i32.const 1)))
      (local.set $sSub (call $trig (local.get $pSub) (i32.const 0)))
      (if (f64.gt (local.get $chordGain) (f64.const 0.0))
        (then
          (local.set $cC1 (call $trig (local.get $pC1) (i32.const 1)))
          (local.set $sC1 (call $trig (local.get $pC1) (i32.const 0)))
          (local.set $cC2 (call $trig (local.get $pC2) (i32.const 1)))
          (local.set $sC2 (call $trig (local.get $pC2) (i32.const 0)))
          (local.set $cC3 (call $trig (local.get $pC3) (i32.const 1)))
          (local.set $sC3 (call $trig (local.get $pC3) (i32.const 0)))
        )
      )

      (local.set $i (i32.const 0))
      (loop $sample
        ;; 0. Smooth master envelope.
        (local.set $mEnv
          (f64.add (local.get $mEnv)
            (f64.mul (f64.sub (local.get $targetMaster) (local.get $mEnv)) (local.get $mAlpha))
          )
        )

        ;; 1. Rotate complex engine / rotor phasors (zero sin() calls inside sample loop).
        (local.set $tmp (f64.add (f64.mul (local.get $sL) (local.get $ciL)) (f64.mul (local.get $cL) (local.get $siL))))
        (local.set $cL (f64.sub (f64.mul (local.get $cL) (local.get $ciL)) (f64.mul (local.get $sL) (local.get $siL))))
        (local.set $sL (local.get $tmp))

        (local.set $tmp (f64.add (f64.mul (local.get $sR) (local.get $ciR)) (f64.mul (local.get $cR) (local.get $siR))))
        (local.set $cR (f64.sub (f64.mul (local.get $cR) (local.get $ciR)) (f64.mul (local.get $sR) (local.get $siR))))
        (local.set $sR (local.get $tmp))

        (local.set $tmp (f64.add (f64.mul (local.get $sT) (local.get $ciT)) (f64.mul (local.get $cT) (local.get $siT))))
        (local.set $cT (f64.sub (f64.mul (local.get $cT) (local.get $ciT)) (f64.mul (local.get $sT) (local.get $siT))))
        (local.set $sT (local.get $tmp))

        (local.set $tmp (f64.add (f64.mul (local.get $sSub) (local.get $ciSub)) (f64.mul (local.get $cSub) (local.get $siSub))))
        (local.set $cSub (f64.sub (f64.mul (local.get $cSub) (local.get $ciSub)) (f64.mul (local.get $sSub) (local.get $siSub))))
        (local.set $sSub (local.get $tmp))

        (if (i32.eq (local.get $tier) (i32.const 0))
          (then
            ;; Flycycle: whine = engF.stepBand(sT * 0.65 + sL * 0.35)
            (local.set $x (f64.add (f64.mul (local.get $sT) (f64.const 0.65)) (f64.mul (local.get $sL) (f64.const 0.35))))
            (local.set $v3 (f64.sub (local.get $x) (local.get $engIc2)))
            (local.set $v1 (f64.add (f64.mul (local.get $engA1) (local.get $engIc1)) (f64.mul (local.get $engA2) (local.get $v3))))
            (local.set $v2 (f64.add (f64.add (local.get $engIc2) (f64.mul (local.get $engA2) (local.get $engIc1))) (f64.mul (local.get $engA3) (local.get $v3))))
            (local.set $engIc1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $engIc1)))
            (local.set $engIc2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $engIc2)))

            (local.set $engRawL
              (f64.mul
                (f64.add
                  (f64.add (f64.mul (f64.const 0.46) (local.get $sL)) (f64.mul (f64.const 0.18) (local.get $sR)))
                  (f64.add (f64.mul (f64.const 0.26) (local.get $v1)) (f64.mul (f64.const 0.16) (local.get $sSub)))
                )
                (local.get $engineGain)
              )
            )
            (local.set $engRawR
              (f64.mul
                (f64.add
                  (f64.add (f64.mul (f64.const 0.18) (local.get $sL)) (f64.mul (f64.const 0.46) (local.get $sR)))
                  (f64.add (f64.mul (f64.const 0.26) (local.get $v1)) (f64.mul (f64.const 0.16) (local.get $sSub)))
                )
                (local.get $engineGain)
              )
            )
          )
          (else
            (if (i32.eq (local.get $tier) (i32.const 1))
              (then
                ;; Ship: drive = engF.stepLow(0.5 * sL + 0.35 * sSub + 0.25 * sT)
                (local.set $x
                  (f64.add
                    (f64.mul (f64.const 0.5) (local.get $sL))
                    (f64.add (f64.mul (f64.const 0.35) (local.get $sSub)) (f64.mul (f64.const 0.25) (local.get $sT)))
                  )
                )
                (local.set $v3 (f64.sub (local.get $x) (local.get $engIc2)))
                (local.set $v1 (f64.add (f64.mul (local.get $engA1) (local.get $engIc1)) (f64.mul (local.get $engA2) (local.get $v3))))
                (local.set $v2 (f64.add (f64.add (local.get $engIc2) (f64.mul (local.get $engA2) (local.get $engIc1))) (f64.mul (local.get $engA3) (local.get $v3))))
                (local.set $engIc1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $engIc1)))
                (local.set $engIc2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $engIc2)))

                (local.set $engRawL
                  (f64.mul
                    (f64.add
                      (f64.mul (f64.const 0.55) (local.get $v2))
                      (f64.add (f64.mul (f64.const 0.35) (local.get $sL)) (f64.mul (f64.const 0.2) (local.get $sSub)))
                    )
                    (local.get $engineGain)
                  )
                )
                (local.set $engRawR
                  (f64.mul
                    (f64.add
                      (f64.mul (f64.const 0.55) (local.get $v2))
                      (f64.add (f64.mul (f64.const 0.35) (local.get $sR)) (f64.mul (f64.const 0.2) (local.get $sSub)))
                    )
                    (local.get $engineGain)
                  )
                )
              )
              (else
                ;; Suit jet dash: jetNoise = engF.stepBand(rng.next() * 0.8 + sT * 0.35)
                (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 13))))
                (local.set $rng (i32.xor (local.get $rng) (i32.shr_u (local.get $rng) (i32.const 17))))
                (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 5))))
                (local.set $x
                  (f64.add
                    (f64.mul
                      (f64.sub (f64.div (f64.convert_i32_u (local.get $rng)) (f64.const 2147483648.0)) (f64.const 1.0))
                      (f64.const 0.8)
                    )
                    (f64.mul (local.get $sT) (f64.const 0.35))
                  )
                )
                (local.set $v3 (f64.sub (local.get $x) (local.get $engIc2)))
                (local.set $v1 (f64.add (f64.mul (local.get $engA1) (local.get $engIc1)) (f64.mul (local.get $engA2) (local.get $v3))))
                (local.set $v2 (f64.add (f64.add (local.get $engIc2) (f64.mul (local.get $engA2) (local.get $engIc1))) (f64.mul (local.get $engA3) (local.get $v3))))
                (local.set $engIc1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $engIc1)))
                (local.set $engIc2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $engIc2)))

                (local.set $engRawL
                  (f64.mul
                    (f64.add (f64.mul (f64.const 0.72) (local.get $v1)) (f64.mul (f64.const 0.28) (local.get $sL)))
                    (local.get $engineGain)
                  )
                )
                (local.set $engRawR (local.get $engRawL))
              )
            )
          )
        )

        (local.set $absEng (f64.mul (f64.max (f64.abs (local.get $engRawL)) (f64.abs (local.get $engRawR))) (local.get $mEnv)))
        (if (f64.gt (local.get $absEng) (local.get $maxEngine))
          (then (local.set $maxEngine (local.get $absEng)))
        )

        ;; 2. Aerodynamic slipstream noise.
        (local.set $slipSample (f64.const 0.0))
        (if (f64.gt (local.get $slipGain) (f64.const 0.0))
          (then
            (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 13))))
            (local.set $rng (i32.xor (local.get $rng) (i32.shr_u (local.get $rng) (i32.const 17))))
            (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 5))))
            (local.set $x (f64.sub (f64.div (f64.convert_i32_u (local.get $rng)) (f64.const 2147483648.0)) (f64.const 1.0)))
            (local.set $v3 (f64.sub (local.get $x) (local.get $slipIc2)))
            (local.set $v1 (f64.add (f64.mul (local.get $slipA1) (local.get $slipIc1)) (f64.mul (local.get $slipA2) (local.get $v3))))
            (local.set $v2 (f64.add (f64.add (local.get $slipIc2) (f64.mul (local.get $slipA2) (local.get $slipIc1))) (f64.mul (local.get $slipA3) (local.get $v3))))
            (local.set $slipIc1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $slipIc1)))
            (local.set $slipIc2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $slipIc2)))
            (local.set $slipSample (f64.mul (local.get $v1) (local.get $slipGain)))
            (local.set $absSlip (f64.mul (f64.abs (local.get $slipSample)) (local.get $mEnv)))
            (if (f64.gt (local.get $absSlip) (local.get $maxSlip))
              (then (local.set $maxSlip (local.get $absSlip)))
            )
          )
        )

        ;; 3. Boost chord swell via phasor rotation.
        (local.set $chordSample (f64.const 0.0))
        (if (f64.gt (local.get $chordGain) (f64.const 0.0))
          (then
            (local.set $tmp (f64.add (f64.mul (local.get $sC1) (local.get $ciC1)) (f64.mul (local.get $cC1) (local.get $siC1))))
            (local.set $cC1 (f64.sub (f64.mul (local.get $cC1) (local.get $ciC1)) (f64.mul (local.get $sC1) (local.get $siC1))))
            (local.set $sC1 (local.get $tmp))

            (local.set $tmp (f64.add (f64.mul (local.get $sC2) (local.get $ciC2)) (f64.mul (local.get $cC2) (local.get $siC2))))
            (local.set $cC2 (f64.sub (f64.mul (local.get $cC2) (local.get $ciC2)) (f64.mul (local.get $sC2) (local.get $siC2))))
            (local.set $sC2 (local.get $tmp))

            (local.set $tmp (f64.add (f64.mul (local.get $sC3) (local.get $ciC3)) (f64.mul (local.get $cC3) (local.get $siC3))))
            (local.set $cC3 (f64.sub (f64.mul (local.get $cC3) (local.get $ciC3)) (f64.mul (local.get $sC3) (local.get $siC3))))
            (local.set $sC3 (local.get $tmp))

            (local.set $chordSample
              (f64.mul
                (f64.add
                  (f64.mul (f64.const 0.5) (local.get $sC1))
                  (f64.add
                    (f64.mul (f64.const 0.32) (local.get $sC2))
                    (f64.mul (f64.const 0.18) (local.get $sC3))
                  )
                )
                (local.get $chordGain)
              )
            )
          )
        )

        ;; 4. Hull low-pass conduction + stereo pan / mono collapse + inlined soft limit.
        (local.set $engCore
          (if (result f64) (local.get $mono)
            (then (f64.mul (f64.const 0.5) (f64.add (local.get $engRawL) (local.get $engRawR))))
            (else (local.get $engRawL))
          )
        )
        (local.set $x (f64.add (local.get $engCore) (local.get $chordSample)))
        (local.set $v3 (f64.sub (local.get $x) (local.get $hullIc2)))
        (local.set $v1 (f64.add (f64.mul (local.get $hullA1) (local.get $hullIc1)) (f64.mul (local.get $hullA2) (local.get $v3))))
        (local.set $v2 (f64.add (f64.add (local.get $hullIc2) (f64.mul (local.get $hullA2) (local.get $hullIc1))) (f64.mul (local.get $hullA3) (local.get $v3))))
        (local.set $hullIc1 (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $hullIc1)))
        (local.set $hullIc2 (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $hullIc2)))
        (local.set $monoCoreL (local.get $v2))

        (local.set $raw
          (f64.mul
            (f64.mul (f64.add (local.get $monoCoreL) (local.get $slipSample)) (local.get $panL))
            (local.get $mEnv)
          )
        )
        (local.set $off (i32.shl (i32.add (local.get $base) (local.get $i)) (i32.const 2)))
        (f32.store (i32.add (i32.const 4096) (local.get $off)) (f32.demote_f64 (local.get $raw)))

        (if (local.get $hasRight)
          (then
            (if (i32.eqz (local.get $mono))
              (then
                (local.set $raw
                  (f64.mul
                    (f64.mul
                      (f64.add
                        (f64.add
                          (local.get $monoCoreL)
                          (f64.mul (f64.sub (local.get $engRawR) (local.get $engRawL)) (local.get $rotorDiffScale))
                        )
                        (local.get $slipSample)
                      )
                      (local.get $panR)
                    )
                    (local.get $mEnv)
                  )
                )
                (f32.store (i32.add (i32.const 20480) (local.get $off)) (f32.demote_f64 (local.get $raw)))
              )
            )
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $sample (i32.lt_s (local.get $i) (local.get $sub)))
      )

      ;; Advance exact f64 phase accumulators at sub-block boundary.
      (local.set $subF (f64.convert_i32_s (local.get $sub)))
      (local.set $pL (call $wrap_phase (f64.add (local.get $pL) (f64.mul (local.get $subF) (local.get $incL)))))
      (local.set $pR (call $wrap_phase (f64.add (local.get $pR) (f64.mul (local.get $subF) (local.get $incR)))))
      (local.set $pT (call $wrap_phase (f64.add (local.get $pT) (f64.mul (local.get $subF) (local.get $incT)))))
      (local.set $pSub (call $wrap_phase (f64.add (local.get $pSub) (f64.mul (local.get $subF) (local.get $incSub)))))
      (if (f64.gt (local.get $chordGain) (f64.const 0.0))
        (then
          (local.set $pC1 (call $wrap_phase (f64.add (local.get $pC1) (f64.mul (local.get $subF) (local.get $incC1)))))
          (local.set $pC2 (call $wrap_phase (f64.add (local.get $pC2) (f64.mul (local.get $subF) (local.get $incC2)))))
          (local.set $pC3 (call $wrap_phase (f64.add (local.get $pC3) (f64.mul (local.get $subF) (local.get $incC3)))))
        )
      )

      (local.set $base (i32.add (local.get $base) (local.get $sub)))
      (local.set $rem (i32.sub (local.get $rem) (local.get $sub)))
      (br_if $chunk (i32.gt_s (local.get $rem) (i32.const 0)))
    )

    ;; Vectorized v128 f32x4 soft-limiter, denormal flush, mono copy, and peak reduction.
    (local.set $vLim (f32x4.splat (f32.const 0.72)))
    (local.set $vEps (f32x4.splat (f32.const 1e-20)))
    (local.set $vPeak (f32x4.splat (f32.demote_f64 (local.get $maxOut))))
    (local.set $i (i32.const 0))
    (block $simdDone
      (loop $simdLoop
        (br_if $simdDone (i32.gt_s (i32.add (local.get $i) (i32.const 4)) (local.get $count)))
        (local.set $off (i32.shl (local.get $i) (i32.const 2)))
        (local.set $vX (v128.load (i32.add (i32.const 4096) (local.get $off))))
        (local.set $vX
          (f32x4.div
            (f32x4.mul (local.get $vLim) (local.get $vX))
            (f32x4.add (local.get $vLim) (f32x4.abs (local.get $vX)))
          )
        )
        (local.set $vX (v128.and (local.get $vX) (f32x4.gt (f32x4.abs (local.get $vX)) (local.get $vEps))))
        (v128.store (i32.add (i32.const 4096) (local.get $off)) (local.get $vX))
        (local.set $vPeak (f32x4.max (local.get $vPeak) (f32x4.abs (local.get $vX))))
        (if (local.get $hasRight)
          (then
            (if (local.get $mono)
              (then (v128.store (i32.add (i32.const 20480) (local.get $off)) (local.get $vX)))
              (else
                (local.set $vX (v128.load (i32.add (i32.const 20480) (local.get $off))))
                (local.set $vX
                  (f32x4.div
                    (f32x4.mul (local.get $vLim) (local.get $vX))
                    (f32x4.add (local.get $vLim) (f32x4.abs (local.get $vX)))
                  )
                )
                (local.set $vX (v128.and (local.get $vX) (f32x4.gt (f32x4.abs (local.get $vX)) (local.get $vEps))))
                (v128.store (i32.add (i32.const 20480) (local.get $off)) (local.get $vX))
                (local.set $vPeak (f32x4.max (local.get $vPeak) (f32x4.abs (local.get $vX))))
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $simdLoop)
      )
    )
    (local.set $p (f32x4.extract_lane 0 (local.get $vPeak)))
    (local.set $p (f32.max (local.get $p) (f32x4.extract_lane 1 (local.get $vPeak))))
    (local.set $p (f32.max (local.get $p) (f32x4.extract_lane 2 (local.get $vPeak))))
    (local.set $p (f32.max (local.get $p) (f32x4.extract_lane 3 (local.get $vPeak))))
    (local.set $maxOut (f64.max (local.get $maxOut) (f64.promote_f32 (local.get $p))))
    (block $tailDone
      (loop $tailLoop
        (br_if $tailDone (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off (i32.shl (local.get $i) (i32.const 2)))
        (local.set $raw (f64.promote_f32 (f32.load (i32.add (i32.const 4096) (local.get $off)))))
        (local.set $outL
          (f64.div (f64.mul (f64.const 0.72) (local.get $raw)) (f64.add (f64.const 0.72) (f64.abs (local.get $raw))))
        )
        (if (f64.le (f64.abs (local.get $outL)) (f64.const 1e-20))
          (then (local.set $outL (f64.const 0.0)))
        )
        (f32.store (i32.add (i32.const 4096) (local.get $off)) (f32.demote_f64 (local.get $outL)))
        (local.set $maxOut (f64.max (local.get $maxOut) (f64.abs (local.get $outL))))
        (if (local.get $hasRight)
          (then
            (if (local.get $mono)
              (then (f32.store (i32.add (i32.const 20480) (local.get $off)) (f32.demote_f64 (local.get $outL))))
              (else
                (local.set $raw (f64.promote_f32 (f32.load (i32.add (i32.const 20480) (local.get $off)))))
                (local.set $outR
                  (f64.div (f64.mul (f64.const 0.72) (local.get $raw)) (f64.add (f64.const 0.72) (f64.abs (local.get $raw))))
                )
                (if (f64.le (f64.abs (local.get $outR)) (f64.const 1e-20))
                  (then (local.set $outR (f64.const 0.0)))
                )
                (f32.store (i32.add (i32.const 20480) (local.get $off)) (f32.demote_f64 (local.get $outR)))
                (local.set $maxOut (f64.max (local.get $maxOut) (f64.abs (local.get $outR))))
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tailLoop)
      )
    )

    ;; Flush filter & envelope denormals at block boundary.
    (local.set $engIc1 (call $flush (local.get $engIc1)))
    (local.set $engIc2 (call $flush (local.get $engIc2)))
    (if (f64.le (local.get $slipGain) (f64.const 0.0))
      (then
        (local.set $slipIc1 (f64.const 0.0))
        (local.set $slipIc2 (f64.const 0.0))
      )
      (else
        (local.set $slipIc1 (call $flush (local.get $slipIc1)))
        (local.set $slipIc2 (call $flush (local.get $slipIc2)))
      )
    )
    (local.set $hullIc1 (call $flush (local.get $hullIc1)))
    (local.set $hullIc2 (call $flush (local.get $hullIc2)))
    (local.set $mEnv
      (if (result f64)
        (i32.and (f64.le (local.get $mEnv) (f64.const 1e-6)) (f64.eq (local.get $targetMaster) (f64.const 0.0)))
        (then (f64.const 0.0))
        (else (call $flush (local.get $mEnv)))
      )
    )

    ;; Store updated mutable state and peak levels back.
    (f64.store (i32.const 0) (local.get $mEnv))
    (f64.store (i32.const 8) (local.get $pL))
    (f64.store (i32.const 16) (local.get $pR))
    (f64.store (i32.const 24) (local.get $pT))
    (f64.store (i32.const 32) (local.get $pSub))
    (f64.store (i32.const 40) (local.get $pC1))
    (f64.store (i32.const 48) (local.get $pC2))
    (f64.store (i32.const 56) (local.get $pC3))
    (f64.store (i32.const 64) (local.get $engIc1))
    (f64.store (i32.const 72) (local.get $engIc2))
    (f64.store (i32.const 80) (local.get $slipIc1))
    (f64.store (i32.const 88) (local.get $slipIc2))
    (f64.store (i32.const 96) (local.get $hullIc1))
    (f64.store (i32.const 104) (local.get $hullIc2))
    (f64.store (i32.const 112) (local.get $maxEngine))
    (f64.store (i32.const 120) (local.get $maxSlip))
    (f64.store (i32.const 128) (local.get $maxOut))
    (i32.store (i32.const 328) (local.get $rng))

    (local.get $count)
  )
)

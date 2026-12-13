;; Zero-import WAT/WASM block synthesis kernel for `@arcward/audio` `AmbienceVoice`
;; (`packages/audio/src/ambience/voice.ts`).
;;
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously in
;; `AudioWorkletGlobalScope`, Web Workers, and Node with zero dynamic allocation per block.
;;
;; Linear memory layout (1 page = 65,536 bytes):
;;   i32 / u32 RNG states (bytes 0..15):
;;     0: wnL, 4: wnR, 8: qnL, 12: qnR
;;   f64 scalars & SVF state (bytes 16..335, 8-byte aligned):
;;     16..40:   wbG, wwG, waGL, waGR         (smoothed gains, updated in place)
;;     48..72:   tWbG, tWwG, tWaGL, tWaGR     (target gains)
;;     80:       k                            (per-sample smooth coeff)
;;     88:       gustAmp
;;     96:       waterEnv
;;     104:      (reserved)
;;     112..128: wbA1, wbA2, wbA3
;;     136..152: wwA1, wwA2, wwA3
;;     160..176: waA1, waA2, waA3
;;     184..200: mA1,  mA2,  mA3
;;     208..232: wb1L, wb2L, wb1R, wb2R
;;     240..264: ww1L, ww2L, ww1R, ww2R
;;     272..296: wa1L, wa2L, wa1R, wa2R
;;     304..328: m1L,  m2L,  m1R,  m2R
;;   f32 outputs (up to 4096 frames per invocation):
;;     512..16895:   outL (4096 * f32)
;;     16896..33279: outR (4096 * f32)

(module
  (memory (export "mem") 1 1)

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

  ;; High-accuracy tanh(x) matching Math.tanh(x) well below 1e-10 across (-inf, +inf):
  ;; - |x| >= 20: copysign(1.0, x)
  ;; - |x| < 0.25: degree-15 odd Taylor polynomial in u = x*x (no division, fast path)
  ;; - 0.25 <= |x| < 20: Cody-Waite range reduction for exp(2*|x|) + degree-9 polynomial
  (func $tanh (param $x f64) (result f64)
    (local $ax f64)
    (local $u f64)
    (local $z f64)
    (local $nf f64)
    (local $r f64)
    (local $p f64)
    (local $e2x f64)
    (if (f64.ne (local.get $x) (local.get $x))
      (then (return (local.get $x)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.ge (local.get $ax) (f64.const 20.0))
      (then (return (f64.copysign (f64.const 1.0) (local.get $x))))
    )
    (if (f64.lt (local.get $ax) (f64.const 0.25))
      (then
        (local.set $u (f64.mul (local.get $x) (local.get $x)))
        (local.set $p
          (f64.add (f64.const -0.0014558343870513183)
            (f64.mul (local.get $u) (f64.const 0.000590027440945586))
          )
        )
        (local.set $p
          (f64.add (f64.const 0.003592128036572481) (f64.mul (local.get $u) (local.get $p)))
        )
        (local.set $p
          (f64.add (f64.const -0.008863235529902197) (f64.mul (local.get $u) (local.get $p)))
        )
        (local.set $p
          (f64.add (f64.const 0.021869488536155203) (f64.mul (local.get $u) (local.get $p)))
        )
        (local.set $p
          (f64.add (f64.const -0.05396825396825397) (f64.mul (local.get $u) (local.get $p)))
        )
        (local.set $p
          (f64.add (f64.const 0.13333333333333333) (f64.mul (local.get $u) (local.get $p)))
        )
        (local.set $p
          (f64.add (f64.const -0.3333333333333333) (f64.mul (local.get $u) (local.get $p)))
        )
        (local.set $p
          (f64.add (f64.const 1.0) (f64.mul (local.get $u) (local.get $p)))
        )
        (return (f64.mul (local.get $x) (local.get $p)))
      )
    )
    (local.set $z (f64.mul (local.get $ax) (f64.const 2.0)))
    (local.set $nf (f64.nearest (f64.mul (local.get $z) (f64.const 1.4426950408889634))))
    ;; Cody-Waite subtraction with exact high-bit ln(2):
    ;; ln2_hi = 0.6931471803691238, ln2_lo = 1.9082149292705877e-10
    (local.set $r
      (f64.sub
        (f64.sub (local.get $z) (f64.mul (local.get $nf) (f64.const 0.6931471803691238)))
        (f64.mul (local.get $nf) (f64.const 1.9082149292705877e-10))
      )
    )
    (local.set $p
      (f64.add (f64.const 2.48015873015873e-5)
        (f64.mul (local.get $r) (f64.const 2.755731922398589e-6))
      )
    )
    (local.set $p
      (f64.add (f64.const 0.0001984126984126984) (f64.mul (local.get $r) (local.get $p)))
    )
    (local.set $p
      (f64.add (f64.const 0.001388888888888889) (f64.mul (local.get $r) (local.get $p)))
    )
    (local.set $p
      (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r) (local.get $p)))
    )
    (local.set $p
      (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r) (local.get $p)))
    )
    (local.set $p
      (f64.add (f64.const 0.16666666666666666) (f64.mul (local.get $r) (local.get $p)))
    )
    (local.set $p
      (f64.add (f64.const 0.5) (f64.mul (local.get $r) (local.get $p)))
    )
    (local.set $p
      (f64.add (f64.const 1.0) (f64.mul (local.get $r) (local.get $p)))
    )
    (local.set $p
      (f64.add (f64.const 1.0) (f64.mul (local.get $r) (local.get $p)))
    )
    (local.set $e2x
      (f64.mul
        (local.get $p)
        (f64.reinterpret_i64
          (i64.shl
            (i64.add (i64.trunc_sat_f64_s (local.get $nf)) (i64.const 1023))
            (i64.const 52)
          )
        )
      )
    )
    (f64.copysign
      (f64.sub
        (f64.const 1.0)
        (f64.div (f64.const 2.0) (f64.add (local.get $e2x) (f64.const 1.0)))
      )
      (local.get $x)
    )
  )

  ;; Renders `count` samples (1..4096) in place using preloaded memory state.
  ;; Clamps `count` > 4096 to 4096, and returns 0 if `count` <= 0.
  (func (export "renderBlock")
    (param $count i32)
    (param $hasRight i32)
    (param $mono i32)
    (result i32)

    (local $i i32)
    (local $off i32)

    ;; RNG states
    (local $wnL i32)
    (local $wnR i32)
    (local $qnL i32)
    (local $qnR i32)

    ;; Gains & block constants
    (local $wbG f64)
    (local $wwG f64)
    (local $waGL f64)
    (local $waGR f64)
    (local $tWbG f64)
    (local $tWwG f64)
    (local $tWaGL f64)
    (local $tWaGR f64)
    (local $k f64)
    (local $gustAmp f64)
    (local $waterEnv f64)

    ;; SVF coeffs
    (local $wbA1 f64)
    (local $wbA2 f64)
    (local $wbA3 f64)
    (local $wwA1 f64)
    (local $wwA2 f64)
    (local $wwA3 f64)
    (local $waA1 f64)
    (local $waA2 f64)
    (local $waA3 f64)
    (local $mA1 f64)
    (local $mA2 f64)
    (local $mA3 f64)

    ;; SVF states
    (local $wb1L f64)
    (local $wb2L f64)
    (local $wb1R f64)
    (local $wb2R f64)
    (local $ww1L f64)
    (local $ww2L f64)
    (local $ww1R f64)
    (local $ww2R f64)
    (local $wa1L f64)
    (local $wa2L f64)
    (local $wa1R f64)
    (local $wa2R f64)
    (local $m1L f64)
    (local $m2L f64)
    (local $m1R f64)
    (local $m2R f64)

    ;; Per-sample temps
    (local $wg f64)
    (local $whg f64)
    (local $wl f64)
    (local $wr f64)
    (local $nWind f64)
    (local $nWat f64)
    (local $v3 f64)
    (local $v1 f64)
    (local $v2 f64)
    (local $body f64)
    (local $whistle f64)
    (local $water f64)
    (local $mix f64)
    (local $filtL f64)
    (local $filtR f64)
    (local $monoOut f32)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $count) (i32.const 4096))
      (then (local.set $count (i32.const 4096)))
    )

    ;; Load RNG seeds
    (local.set $wnL (i32.load (i32.const 0)))
    (local.set $wnR (i32.load (i32.const 4)))
    (local.set $qnL (i32.load (i32.const 8)))
    (local.set $qnR (i32.load (i32.const 12)))

    ;; Load gains & targets
    (local.set $wbG (f64.load (i32.const 16)))
    (local.set $wwG (f64.load (i32.const 24)))
    (local.set $waGL (f64.load (i32.const 32)))
    (local.set $waGR (f64.load (i32.const 40)))
    (local.set $tWbG (f64.load (i32.const 48)))
    (local.set $tWwG (f64.load (i32.const 56)))
    (local.set $tWaGL (f64.load (i32.const 64)))
    (local.set $tWaGR (f64.load (i32.const 72)))
    (local.set $k (f64.load (i32.const 80)))
    (local.set $gustAmp (f64.load (i32.const 88)))
    (local.set $waterEnv (f64.load (i32.const 96)))

    ;; Load SVF coeffs
    (local.set $wbA1 (f64.load (i32.const 112)))
    (local.set $wbA2 (f64.load (i32.const 120)))
    (local.set $wbA3 (f64.load (i32.const 128)))
    (local.set $wwA1 (f64.load (i32.const 136)))
    (local.set $wwA2 (f64.load (i32.const 144)))
    (local.set $wwA3 (f64.load (i32.const 152)))
    (local.set $waA1 (f64.load (i32.const 160)))
    (local.set $waA2 (f64.load (i32.const 168)))
    (local.set $waA3 (f64.load (i32.const 176)))
    (local.set $mA1  (f64.load (i32.const 184)))
    (local.set $mA2  (f64.load (i32.const 192)))
    (local.set $mA3  (f64.load (i32.const 200)))

    ;; Load SVF states
    (local.set $wb1L (f64.load (i32.const 208)))
    (local.set $wb2L (f64.load (i32.const 216)))
    (local.set $wb1R (f64.load (i32.const 224)))
    (local.set $wb2R (f64.load (i32.const 232)))
    (local.set $ww1L (f64.load (i32.const 240)))
    (local.set $ww2L (f64.load (i32.const 248)))
    (local.set $ww1R (f64.load (i32.const 256)))
    (local.set $ww2R (f64.load (i32.const 264)))
    (local.set $wa1L (f64.load (i32.const 272)))
    (local.set $wa2L (f64.load (i32.const 280)))
    (local.set $wa1R (f64.load (i32.const 288)))
    (local.set $wa2R (f64.load (i32.const 296)))
    (local.set $m1L  (f64.load (i32.const 304)))
    (local.set $m2L  (f64.load (i32.const 312)))
    (local.set $m1R  (f64.load (i32.const 320)))
    (local.set $m2R  (f64.load (i32.const 328)))

    (local.set $i (i32.const 0))
    (loop $sampleLoop
      ;; Per-sample exponential gain smoothing
      (local.set $wbG (f64.add (local.get $wbG) (f64.mul (f64.sub (local.get $tWbG) (local.get $wbG)) (local.get $k))))
      (local.set $wwG (f64.add (local.get $wwG) (f64.mul (f64.sub (local.get $tWwG) (local.get $wwG)) (local.get $k))))
      (local.set $waGL (f64.add (local.get $waGL) (f64.mul (f64.sub (local.get $tWaGL) (local.get $waGL)) (local.get $k))))
      (local.set $waGR (f64.add (local.get $waGR) (f64.mul (f64.sub (local.get $tWaGR) (local.get $waGR)) (local.get $k))))

      (local.set $wg (f64.mul (local.get $wbG) (local.get $gustAmp)))
      (local.set $whg (f64.mul (local.get $wwG) (local.get $gustAmp)))
      (local.set $wl
        (if (result f64) (local.get $hasRight)
          (then (f64.mul (local.get $waGL) (local.get $waterEnv)))
          (else
            (f64.mul
              (f64.mul
                (f64.sqrt
                  (f64.add
                    (f64.mul (local.get $waGL) (local.get $waGL))
                    (f64.mul (local.get $waGR) (local.get $waGR))
                  )
                )
                (f64.const 0.7071067811865476)
              )
              (local.get $waterEnv)
            )
          )
        )
      )
      (local.set $wr (f64.mul (local.get $waGR) (local.get $waterEnv)))

      ;; Left wind RNG & noise [-1, 1)
      (local.set $wnL (i32.xor (local.get $wnL) (i32.shl (local.get $wnL) (i32.const 13))))
      (local.set $wnL (i32.xor (local.get $wnL) (i32.shr_u (local.get $wnL) (i32.const 17))))
      (local.set $wnL (i32.xor (local.get $wnL) (i32.shl (local.get $wnL) (i32.const 5))))
      (local.set $nWind (f64.sub (f64.mul (f64.convert_i32_u (local.get $wnL)) (f64.const 4.656612873077393e-10)) (f64.const 1.0)))

      ;; Left wind body SVF (low-pass)
      (local.set $v3 (f64.sub (local.get $nWind) (local.get $wb2L)))
      (local.set $v1 (f64.add (f64.mul (local.get $wbA1) (local.get $wb1L)) (f64.mul (local.get $wbA2) (local.get $v3))))
      (local.set $v2 (f64.add (local.get $wb2L) (f64.add (f64.mul (local.get $wbA2) (local.get $wb1L)) (f64.mul (local.get $wbA3) (local.get $v3)))))
      (local.set $wb1L (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $wb1L)))
      (local.set $wb2L (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $wb2L)))
      (local.set $body (local.get $v2))

      ;; Left wind whistle SVF (band-pass)
      (local.set $v3 (f64.sub (local.get $nWind) (local.get $ww2L)))
      (local.set $v1 (f64.add (f64.mul (local.get $wwA1) (local.get $ww1L)) (f64.mul (local.get $wwA2) (local.get $v3))))
      (local.set $v2 (f64.add (local.get $ww2L) (f64.add (f64.mul (local.get $wwA2) (local.get $ww1L)) (f64.mul (local.get $wwA3) (local.get $v3)))))
      (local.set $ww1L (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ww1L)))
      (local.set $ww2L (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ww2L)))
      (local.set $whistle (local.get $v1))

      ;; Left water RNG & SVF (low-pass)
      (local.set $qnL (i32.xor (local.get $qnL) (i32.shl (local.get $qnL) (i32.const 13))))
      (local.set $qnL (i32.xor (local.get $qnL) (i32.shr_u (local.get $qnL) (i32.const 17))))
      (local.set $qnL (i32.xor (local.get $qnL) (i32.shl (local.get $qnL) (i32.const 5))))
      (local.set $nWat (f64.sub (f64.mul (f64.convert_i32_u (local.get $qnL)) (f64.const 4.656612873077393e-10)) (f64.const 1.0)))

      (local.set $v3 (f64.sub (local.get $nWat) (local.get $wa2L)))
      (local.set $v1 (f64.add (f64.mul (local.get $waA1) (local.get $wa1L)) (f64.mul (local.get $waA2) (local.get $v3))))
      (local.set $v2 (f64.add (local.get $wa2L) (f64.add (f64.mul (local.get $waA2) (local.get $wa1L)) (f64.mul (local.get $waA3) (local.get $v3)))))
      (local.set $wa1L (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $wa1L)))
      (local.set $wa2L (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $wa2L)))
      (local.set $water (local.get $v2))

      ;; Left mix + master LP
      (local.set $mix
        (f64.add
          (f64.add (f64.mul (local.get $body) (local.get $wg)) (f64.mul (local.get $whistle) (local.get $whg)))
          (f64.mul (local.get $water) (local.get $wl))
        )
      )
      (local.set $v3 (f64.sub (local.get $mix) (local.get $m2L)))
      (local.set $v1 (f64.add (f64.mul (local.get $mA1) (local.get $m1L)) (f64.mul (local.get $mA2) (local.get $v3))))
      (local.set $filtL (f64.add (local.get $m2L) (f64.add (f64.mul (local.get $mA2) (local.get $m1L)) (f64.mul (local.get $mA3) (local.get $v3)))))
      (local.set $m1L (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $m1L)))
      (local.set $m2L (f64.sub (f64.mul (f64.const 2.0) (local.get $filtL)) (local.get $m2L)))

      (local.set $off (i32.shl (local.get $i) (i32.const 2)))

      (if (local.get $hasRight)
        (then
          ;; Right wind RNG & noise
          (local.set $wnR (i32.xor (local.get $wnR) (i32.shl (local.get $wnR) (i32.const 13))))
          (local.set $wnR (i32.xor (local.get $wnR) (i32.shr_u (local.get $wnR) (i32.const 17))))
          (local.set $wnR (i32.xor (local.get $wnR) (i32.shl (local.get $wnR) (i32.const 5))))
          (local.set $nWind (f64.sub (f64.mul (f64.convert_i32_u (local.get $wnR)) (f64.const 4.656612873077393e-10)) (f64.const 1.0)))

          ;; Right wind body SVF
          (local.set $v3 (f64.sub (local.get $nWind) (local.get $wb2R)))
          (local.set $v1 (f64.add (f64.mul (local.get $wbA1) (local.get $wb1R)) (f64.mul (local.get $wbA2) (local.get $v3))))
          (local.set $v2 (f64.add (local.get $wb2R) (f64.add (f64.mul (local.get $wbA2) (local.get $wb1R)) (f64.mul (local.get $wbA3) (local.get $v3)))))
          (local.set $wb1R (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $wb1R)))
          (local.set $wb2R (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $wb2R)))
          (local.set $body (local.get $v2))

          ;; Right wind whistle SVF
          (local.set $v3 (f64.sub (local.get $nWind) (local.get $ww2R)))
          (local.set $v1 (f64.add (f64.mul (local.get $wwA1) (local.get $ww1R)) (f64.mul (local.get $wwA2) (local.get $v3))))
          (local.set $v2 (f64.add (local.get $ww2R) (f64.add (f64.mul (local.get $wwA2) (local.get $ww1R)) (f64.mul (local.get $wwA3) (local.get $v3)))))
          (local.set $ww1R (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ww1R)))
          (local.set $ww2R (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ww2R)))
          (local.set $whistle (local.get $v1))

          ;; Right water RNG & SVF
          (local.set $qnR (i32.xor (local.get $qnR) (i32.shl (local.get $qnR) (i32.const 13))))
          (local.set $qnR (i32.xor (local.get $qnR) (i32.shr_u (local.get $qnR) (i32.const 17))))
          (local.set $qnR (i32.xor (local.get $qnR) (i32.shl (local.get $qnR) (i32.const 5))))
          (local.set $nWat (f64.sub (f64.mul (f64.convert_i32_u (local.get $qnR)) (f64.const 4.656612873077393e-10)) (f64.const 1.0)))

          (local.set $v3 (f64.sub (local.get $nWat) (local.get $wa2R)))
          (local.set $v1 (f64.add (f64.mul (local.get $waA1) (local.get $wa1R)) (f64.mul (local.get $waA2) (local.get $v3))))
          (local.set $v2 (f64.add (local.get $wa2R) (f64.add (f64.mul (local.get $waA2) (local.get $wa1R)) (f64.mul (local.get $waA3) (local.get $v3)))))
          (local.set $wa1R (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $wa1R)))
          (local.set $wa2R (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $wa2R)))
          (local.set $water (local.get $v2))

          ;; Right mix + master LP
          (local.set $mix
            (f64.add
              (f64.add (f64.mul (local.get $body) (local.get $wg)) (f64.mul (local.get $whistle) (local.get $whg)))
              (f64.mul (local.get $water) (local.get $wr))
            )
          )
          (local.set $v3 (f64.sub (local.get $mix) (local.get $m2R)))
          (local.set $v1 (f64.add (f64.mul (local.get $mA1) (local.get $m1R)) (f64.mul (local.get $mA2) (local.get $v3))))
          (local.set $filtR (f64.add (local.get $m2R) (f64.add (f64.mul (local.get $mA2) (local.get $m1R)) (f64.mul (local.get $mA3) (local.get $v3)))))
          (local.set $m1R (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $m1R)))
          (local.set $m2R (f64.sub (f64.mul (f64.const 2.0) (local.get $filtR)) (local.get $m2R)))

          (if (local.get $mono)
            (then
              (local.set $monoOut
                (f32.demote_f64
                  (call $flush
                    (call $tanh
                      (f64.mul
                        (f64.add (local.get $filtL) (local.get $filtR))
                        (f64.const 0.7071067811865476)
                      )
                    )
                  )
                )
              )
              (f32.store (i32.add (i32.const 512) (local.get $off)) (local.get $monoOut))
              (f32.store (i32.add (i32.const 16896) (local.get $off)) (local.get $monoOut))
            )
            (else
              (f32.store (i32.add (i32.const 512) (local.get $off)) (f32.demote_f64 (call $flush (call $tanh (local.get $filtL)))))
              (f32.store (i32.add (i32.const 16896) (local.get $off)) (f32.demote_f64 (call $flush (call $tanh (local.get $filtR)))))
            )
          )
        )
        (else
          (f32.store (i32.add (i32.const 512) (local.get $off)) (f32.demote_f64 (call $flush (call $tanh (local.get $filtL)))))
        )
      )

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $sampleLoop (i32.lt_s (local.get $i) (local.get $count)))
    )

    ;; Persist RNG seeds
    (i32.store (i32.const 0)  (local.get $wnL))
    (i32.store (i32.const 4)  (local.get $wnR))
    (i32.store (i32.const 8)  (local.get $qnL))
    (i32.store (i32.const 12) (local.get $qnR))

    ;; Persist smoothed gains
    (f64.store (i32.const 16) (local.get $wbG))
    (f64.store (i32.const 24) (local.get $wwG))
    (f64.store (i32.const 32) (local.get $waGL))
    (f64.store (i32.const 40) (local.get $waGR))

    ;; Flush denormals and persist SVF states
    (f64.store (i32.const 208) (call $flush (local.get $wb1L)))
    (f64.store (i32.const 216) (call $flush (local.get $wb2L)))
    (f64.store (i32.const 224) (call $flush (local.get $wb1R)))
    (f64.store (i32.const 232) (call $flush (local.get $wb2R)))
    (f64.store (i32.const 240) (call $flush (local.get $ww1L)))
    (f64.store (i32.const 248) (call $flush (local.get $ww2L)))
    (f64.store (i32.const 256) (call $flush (local.get $ww1R)))
    (f64.store (i32.const 264) (call $flush (local.get $ww2R)))
    (f64.store (i32.const 272) (call $flush (local.get $wa1L)))
    (f64.store (i32.const 280) (call $flush (local.get $wa2L)))
    (f64.store (i32.const 288) (call $flush (local.get $wa1R)))
    (f64.store (i32.const 296) (call $flush (local.get $wa2R)))
    (f64.store (i32.const 304) (call $flush (local.get $m1L)))
    (f64.store (i32.const 312) (call $flush (local.get $m2L)))
    (f64.store (i32.const 320) (call $flush (local.get $m1R)))
    (f64.store (i32.const 328) (call $flush (local.get $m2R)))

    (local.get $count)
  )
)

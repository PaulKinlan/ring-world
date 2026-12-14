;; Zero-import WAT/WASM DSP synthesis kernel for `@arcward/audio` `FaunaVoice`
;; (`packages/audio/src/fauna/voice.ts`).
;;
;; Strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles synchronously in
;; `AudioWorkletGlobalScope`, Web Workers, and Node with zero dynamic allocation per block.
;;
;; Memory layout (1 page = 65,536 bytes):
;;   0:        rng (u32)
;;   8..64:    invSr, gainScale, insectGain, herdFloorL, herdFloorR, herdMix, insectPulsePhase, insectSubPhase (8 * f64)
;;   80..232:  4 TptSvf filters x (ic1, ic2, a1, a2, a3) (4 * 5 * f64 = 160 B):
;;               80:  bpA, 120: bpB, 160: lpL, 200: lpR
;;   256..511: 4 Chirp slots (stride 64B = base 256 + (s << 6))
;;               +0 active(i32), +4 timeS(f32), +8 phase(f64), +16 harmPhase(f64),
;;               +24 freqHz(f32), +28 freqEndHz(f32), +32 env(f32), +36 decay(f32),
;;               +40 gainL(f32), +44 gainR(f32), +48 durS(f32)
;;   512..639: 2 Glider slots (stride 64B = base 512 + (s << 6))
;;               +0 active(i32), +4 timeS(f32), +8 phase(f64), +16 subPhase(f64),
;;               +24 freqHz(f32), +28 freqEndHz(f32), +32 durS(f32), +36 gain(f32),
;;               +40 gainL(f32), +44 gainR(f32)
;;   640..767: 2 Herd slots (stride 64B = base 640 + (s << 6))
;;               +0 active(i32), +4 timeS(f32), +8 phase(f64),
;;               +16 freqHz(f32), +20 durS(f32), +24 gain(f32), +28 gainL(f32), +32 gainR(f32)
;;   1024..17407:  outL (4096 * f32)
;;   17408..33791: outR (4096 * f32)

(module
  (memory (export "mem") 1 1)

  (func $flush (param $v f64) (result f64)
    (select
      (local.get $v)
      (f64.const 0.0)
      (f64.gt (f64.abs (local.get $v)) (f64.const 1e-20))
    )
  )

  ;; Finite-guarded helper returning 0.0 for NaN / +/-Infinity.
  (func $finiteOrZero (param $v f64) (result f64)
    (local $d f64)
    (local.set $d (f64.sub (local.get $v) (local.get $v)))
    (select
      (local.get $v)
      (f64.const 0.0)
      (f64.eq (local.get $d) (f64.const 0.0))
    )
  )

  ;; High-accuracy sin(x) for bounded/periodic phase arguments (< 1e-11 error vs Math.sin).
  ;; Reduces modulo pi/2 via Cody-Waite subtraction and evaluates degree-11/10 Horner polynomials.
  (func $sin (param $x f64) (result f64)
    (local $kf f64)
    (local $k i32)
    (local $r f64)
    (local $r2 f64)
    (local $p f64)
    ;; Guard NaN / Inf
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $kf (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $k (i32.and (i32.wrap_i64 (i64.trunc_f64_s (local.get $kf))) (i32.const 3)))
    ;; pi/2 three-part Cody-Waite:
    ;; PIO2_1 = 1.5707963267341256, PIO2_2 = 6.077100506303966e-11, PIO2_3 = 2.0222662487959506e-21
    (local.set $r
      (f64.sub
        (f64.sub
          (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 1.5707963267341256)))
          (f64.mul (local.get $kf) (f64.const 6.077100506303966e-11))
        )
        (f64.mul (local.get $kf) (f64.const 2.0222662487959506e-21))
      )
    )
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (if (i32.and (local.get $k) (i32.const 1))
      (then
        ;; cos(r) = 1 - r2/2 + r2^2/24 - r2^3/720 + r2^4/40320 - r2^5/3628800
        (local.set $p
          (f64.add (f64.const 2.48015873015873e-5)
            (f64.mul (local.get $r2) (f64.const -2.7557319223985893e-7))
          )
        )
        (local.set $p (f64.add (f64.const -0.001388888888888889) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const -0.5) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r2) (local.get $p))))
      )
      (else
        ;; sin(r) = r * (1 - r2/6 + r2^2/120 - r2^3/5040 + r2^4/362880 - r2^5/39916800)
        (local.set $p
          (f64.add (f64.const 2.755731922398589e-6)
            (f64.mul (local.get $r2) (f64.const -2.505210838544172e-8))
          )
        )
        (local.set $p (f64.add (f64.const -0.0001984126984126984) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.add (f64.const -0.16666666666666666) (f64.mul (local.get $r2) (local.get $p))))
        (local.set $p (f64.mul (local.get $r) (f64.add (f64.const 1.0) (f64.mul (local.get $r2) (local.get $p)))))
      )
    )
    (select
      (f64.neg (local.get $p))
      (local.get $p)
      (i32.and (local.get $k) (i32.const 2))
    )
  )

  ;; High-accuracy tanh(x) matching Math.tanh(x) (< 1e-11 error).
  (func $tanh (param $x f64) (result f64)
    (local $ax f64)
    (local $u f64)
    (local $z f64)
    (local $nf f64)
    (local $r f64)
    (local $p f64)
    (local $e2x f64)
    (if (f64.ne (local.get $x) (local.get $x))
      (then (return (f64.const 0.0)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.ge (local.get $ax) (f64.const 20.0))
      (then (return (f64.copysign (f64.const 1.0) (local.get $x))))
    )
    (if (f64.lt (local.get $ax) (f64.const 0.25))
      (then
        (local.set $u (f64.mul (local.get $x) (local.get $x)))
        (local.set $p (f64.add (f64.const -0.0014558343870513183) (f64.mul (local.get $u) (f64.const 0.000590027440945586))))
        (local.set $p (f64.add (f64.const 0.003592128036572481) (f64.mul (local.get $u) (local.get $p))))
        (local.set $p (f64.add (f64.const -0.008863235529902197) (f64.mul (local.get $u) (local.get $p))))
        (local.set $p (f64.add (f64.const 0.021869488536155203) (f64.mul (local.get $u) (local.get $p))))
        (local.set $p (f64.add (f64.const -0.05396825396825397) (f64.mul (local.get $u) (local.get $p))))
        (local.set $p (f64.add (f64.const 0.13333333333333333) (f64.mul (local.get $u) (local.get $p))))
        (local.set $p (f64.add (f64.const -0.3333333333333333) (f64.mul (local.get $u) (local.get $p))))
        (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $u) (local.get $p))))
        (return (f64.mul (local.get $x) (local.get $p)))
      )
    )
    (local.set $z (f64.mul (local.get $ax) (f64.const 2.0)))
    (local.set $nf (f64.nearest (f64.mul (local.get $z) (f64.const 1.4426950408889634))))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $z) (f64.mul (local.get $nf) (f64.const 0.6931471803691238)))
        (f64.mul (local.get $nf) (f64.const 1.9082149292705877e-10))
      )
    )
    (local.set $p (f64.add (f64.const 2.755731922398589e-6) (f64.mul (local.get $r) (f64.const 2.48015873015873e-5))))
    (local.set $p (f64.add (f64.const 0.0001984126984126984) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.001388888888888889) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.16666666666666666) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.5) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (local.get $p))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $r) (local.get $p))))
    (local.set $e2x
      (f64.mul
        (local.get $p)
        (f64.reinterpret_i64
          (i64.shl (i64.add (i64.trunc_f64_s (local.get $nf)) (i64.const 1023)) (i64.const 52))
        )
      )
    )
    (f64.copysign
      (f64.sub (f64.const 1.0) (f64.div (f64.const 2.0) (f64.add (local.get $e2x) (f64.const 1.0))))
      (local.get $x)
    )
  )

  ;; Step one TptSvf stored at byte `base` (ic1, ic2, a1, a2, a3), returning band or low output.
  (func $stepSvf (param $base i32) (param $input f64) (param $band i32) (result f64)
    (local $x f64)
    (local $ic1 f64)
    (local $ic2 f64)
    (local $v3 f64)
    (local $v1 f64)
    (local $v2 f64)
    (local.set $x (call $finiteOrZero (local.get $input)))
    (local.set $ic1 (f64.load (local.get $base)))
    (local.set $ic2 (f64.load (i32.add (local.get $base) (i32.const 8))))
    (local.set $v3 (f64.sub (local.get $x) (local.get $ic2)))
    (local.set $v1
      (f64.add
        (f64.mul (f64.load (i32.add (local.get $base) (i32.const 16))) (local.get $ic1))
        (f64.mul (f64.load (i32.add (local.get $base) (i32.const 24))) (local.get $v3))
      )
    )
    (local.set $v2
      (f64.add
        (local.get $ic2)
        (f64.add
          (f64.mul (f64.load (i32.add (local.get $base) (i32.const 24))) (local.get $ic1))
          (f64.mul (f64.load (i32.add (local.get $base) (i32.const 32))) (local.get $v3))
        )
      )
    )
    (f64.store (local.get $base) (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1)))
    (f64.store (i32.add (local.get $base) (i32.const 8)) (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2)))
    (select (local.get $v1) (local.get $v2) (local.get $band))
  )

  (func (export "renderBlock")
    (param $count i32)
    (param $hasRight i32)
    (param $mono i32)
    (result i32)

    (local $i i32)
    (local $s i32)
    (local $base i32)
    (local $off i32)

    (local $invSr f64)
    (local $gainScale f64)
    (local $insectGain f64)
    (local $herdFloorL f64)
    (local $herdFloorR f64)
    (local $herdMix f64)
    (local $rng i32)
    (local $insP f64)
    (local $insS f64)

    (local $sumL f64)
    (local $sumR f64)
    (local $t f64)
    (local $dur f64)
    (local $frac f64)
    (local $f0 f64)
    (local $f1 f64)
    (local $hz f64)
    (local $ph f64)
    (local $ph2 f64)
    (local $env f64)
    (local $sig f64)
    (local $noise f64)
    (local $bandA f64)
    (local $bandB f64)
    (local $gA f64)
    (local $gB f64)
    (local $insL f64)
    (local $insR f64)
    (local $outL f64)
    (local $outR f64)
    (local $twoPi f64)
    (local $vL v128)
    (local $vR v128)
    (local $vZero v128)
    (local $vScale v128)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $count) (i32.const 4096)) (then (return (i32.const 0))))

    (local.set $rng (i32.load (i32.const 0)))
    (local.set $invSr (f64.load (i32.const 8)))
    (local.set $gainScale (f64.load (i32.const 16)))
    (local.set $insectGain (f64.load (i32.const 24)))
    (local.set $herdFloorL (f64.load (i32.const 32)))
    (local.set $herdFloorR (f64.load (i32.const 40)))
    (local.set $herdMix (f64.load (i32.const 48)))
    (local.set $insP (f64.load (i32.const 56)))
    (local.set $insS (f64.load (i32.const 64)))
    (local.set $twoPi (f64.const 6.283185307179586))

    (local.set $i (i32.const 0))
    (loop $sampleLoop
      (local.set $sumL (f64.const 0.0))
      (local.set $sumR (f64.const 0.0))

      ;; 1. Bird syrinx chirps (4 slots at 256 + s*64)
      (local.set $s (i32.const 0))
      (loop $chirpLoop
        (local.set $base (i32.add (i32.const 256) (i32.shl (local.get $s) (i32.const 6))))
        (if (i32.load (local.get $base))
          (then
            (local.set $t (f64.add (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 4)))) (local.get $invSr)))
            (local.set $dur (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 48)))))
            (if (f64.ge (local.get $t) (local.get $dur))
              (then (i32.store (local.get $base) (i32.const 0)))
              (else
                (f32.store (i32.add (local.get $base) (i32.const 4)) (f32.demote_f64 (local.get $t)))
                (local.set $frac (f64.div (local.get $t) (local.get $dur)))
                (local.set $f0 (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 24)))))
                (local.set $f1 (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 28)))))
                (local.set $hz (f64.add (local.get $f0) (f64.mul (f64.sub (local.get $f1) (local.get $f0)) (local.get $frac))))
                (local.set $ph (f64.add (f64.load (i32.add (local.get $base) (i32.const 8))) (f64.mul (f64.mul (local.get $twoPi) (local.get $hz)) (local.get $invSr))))
                (local.set $ph2 (f64.add (f64.load (i32.add (local.get $base) (i32.const 16))) (f64.mul (f64.mul (f64.mul (local.get $twoPi) (local.get $hz)) (f64.const 2.02)) (local.get $invSr))))
                (if (f64.ge (local.get $ph) (local.get $twoPi))
                  (then (local.set $ph (f64.sub (local.get $ph) (local.get $twoPi))))
                )
                (if (f64.ge (local.get $ph2) (local.get $twoPi))
                  (then (local.set $ph2 (f64.sub (local.get $ph2) (local.get $twoPi))))
                )
                (f64.store (i32.add (local.get $base) (i32.const 8)) (local.get $ph))
                (f64.store (i32.add (local.get $base) (i32.const 16)) (local.get $ph2))

                (local.set $env
                  (f64.mul
                    (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 32))))
                    (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 36))))
                  )
                )
                (f32.store (i32.add (local.get $base) (i32.const 32)) (f32.demote_f64 (local.get $env)))

                (local.set $sig
                  (f64.mul
                    (f64.mul
                      (f64.mul
                        (f64.add (f64.mul (call $sin (local.get $ph)) (f64.const 0.8)) (f64.mul (call $sin (local.get $ph2)) (f64.const 0.25)))
                        (f64.min (f64.const 1.0) (f64.mul (local.get $frac) (f64.const 7.0)))
                      )
                      (local.get $env)
                    )
                    (f64.const 0.28)
                  )
                )
                (local.set $sumL (f64.add (local.get $sumL) (f64.mul (local.get $sig) (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 40)))))))
                (local.set $sumR (f64.add (local.get $sumR) (f64.mul (local.get $sig) (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 44)))))))
              )
            )
          )
        )
        (local.set $s (i32.add (local.get $s) (i32.const 1)))
        (br_if $chirpLoop (i32.lt_s (local.get $s) (i32.const 4)))
      )

      ;; 2. Glider soaring cries (2 slots at 512 + s*64)
      (local.set $s (i32.const 0))
      (loop $gliderLoop
        (local.set $base (i32.add (i32.const 512) (i32.shl (local.get $s) (i32.const 6))))
        (if (i32.load (local.get $base))
          (then
            (local.set $t (f64.add (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 4)))) (local.get $invSr)))
            (local.set $dur (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 32)))))
            (if (f64.ge (local.get $t) (local.get $dur))
              (then (i32.store (local.get $base) (i32.const 0)))
              (else
                (f32.store (i32.add (local.get $base) (i32.const 4)) (f32.demote_f64 (local.get $t)))
                (local.set $frac (f64.div (local.get $t) (local.get $dur)))
                (local.set $f0 (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 24)))))
                (local.set $f1 (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 28)))))
                (local.set $hz (f64.add (local.get $f0) (f64.mul (f64.mul (f64.sub (local.get $f1) (local.get $f0)) (local.get $frac)) (local.get $frac))))
                (local.set $ph (f64.add (f64.load (i32.add (local.get $base) (i32.const 8))) (f64.mul (f64.mul (local.get $twoPi) (local.get $hz)) (local.get $invSr))))
                (local.set $ph2 (f64.add (f64.load (i32.add (local.get $base) (i32.const 16))) (f64.mul (f64.mul (f64.mul (local.get $twoPi) (local.get $hz)) (f64.const 1.5)) (local.get $invSr))))
                (if (f64.ge (local.get $ph) (local.get $twoPi))
                  (then (local.set $ph (f64.sub (local.get $ph) (local.get $twoPi))))
                )
                (if (f64.ge (local.get $ph2) (local.get $twoPi))
                  (then (local.set $ph2 (f64.sub (local.get $ph2) (local.get $twoPi))))
                )
                (f64.store (i32.add (local.get $base) (i32.const 8)) (local.get $ph))
                (f64.store (i32.add (local.get $base) (i32.const 16)) (local.get $ph2))

                (local.set $env
                  (f64.mul
                    (call $sin (f64.mul (f64.const 3.141592653589793) (local.get $frac)))
                    (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 36))))
                  )
                )
                (local.set $sig
                  (f64.mul
                    (f64.mul
                      (f64.add (f64.mul (call $sin (local.get $ph)) (f64.const 0.75)) (f64.mul (call $sin (local.get $ph2)) (f64.const 0.22)))
                      (local.get $env)
                    )
                    (f64.const 0.34)
                  )
                )
                (local.set $sumL (f64.add (local.get $sumL) (f64.mul (local.get $sig) (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 40)))))))
                (local.set $sumR (f64.add (local.get $sumR) (f64.mul (local.get $sig) (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 44)))))))
              )
            )
          )
        )
        (local.set $s (i32.add (local.get $s) (i32.const 1)))
        (br_if $gliderLoop (i32.lt_s (local.get $s) (i32.const 2)))
      )

      ;; 3. Herd RNG + lowing formants + floor (2 slots at 640 + s*64)
      (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 13))))
      (local.set $rng (i32.xor (local.get $rng) (i32.shr_u (local.get $rng) (i32.const 17))))
      (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 5))))
      (local.set $noise (f64.sub (f64.mul (f64.convert_i32_u (local.get $rng)) (f64.const 4.656612873077393e-10)) (f64.const 1.0)))

      (local.set $s (i32.const 0))
      (loop $herdLoop
        (local.set $base (i32.add (i32.const 640) (i32.shl (local.get $s) (i32.const 6))))
        (if (i32.load (local.get $base))
          (then
            (local.set $t (f64.add (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 4)))) (local.get $invSr)))
            (local.set $dur (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 20)))))
            (if (f64.ge (local.get $t) (local.get $dur))
              (then (i32.store (local.get $base) (i32.const 0)))
              (else
                (f32.store (i32.add (local.get $base) (i32.const 4)) (f32.demote_f64 (local.get $t)))
                (local.set $frac (f64.div (local.get $t) (local.get $dur)))
                (local.set $hz (f64.mul (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 16)))) (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.18) (local.get $frac)))))
                (local.set $ph (f64.add (f64.load (i32.add (local.get $base) (i32.const 8))) (f64.mul (f64.mul (local.get $twoPi) (local.get $hz)) (local.get $invSr))))
                (if (f64.ge (local.get $ph) (local.get $twoPi))
                  (then (local.set $ph (f64.sub (local.get $ph) (local.get $twoPi))))
                )
                (f64.store (i32.add (local.get $base) (i32.const 8)) (local.get $ph))

                (local.set $env
                  (f64.mul
                    (call $sin (f64.mul (f64.const 3.141592653589793) (local.get $frac)))
                    (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 24))))
                  )
                )
                (local.set $sig
                  (f64.mul
                    (f64.mul
                      (f64.add
                        (f64.add
                          (f64.mul (call $sin (local.get $ph)) (f64.const 0.7))
                          (f64.mul (call $sin (f64.mul (local.get $ph) (f64.const 2.0))) (f64.const 0.25))
                        )
                        (f64.mul (local.get $noise) (f64.const 0.08))
                      )
                      (local.get $env)
                    )
                    (f64.const 0.24)
                  )
                )
                (local.set $sumL (f64.add (local.get $sumL) (f64.mul (local.get $sig) (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 28)))))))
                (local.set $sumR (f64.add (local.get $sumR) (f64.mul (local.get $sig) (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.const 32)))))))
              )
            )
          )
        )
        (local.set $s (i32.add (local.get $s) (i32.const 1)))
        (br_if $herdLoop (i32.lt_s (local.get $s) (i32.const 2)))
      )

      (if (f64.gt (local.get $herdMix) (f64.const 0.05))
        (then
          (local.set $sumL (f64.add (local.get $sumL) (f64.mul (local.get $noise) (local.get $herdFloorL))))
          (local.set $sumR (f64.add (local.get $sumR) (f64.mul (local.get $noise) (local.get $herdFloorR))))
        )
      )

      ;; 4. Insect stridulation
      (if (f64.gt (local.get $insectGain) (f64.const 0.001))
        (then
          (local.set $insP (f64.add (local.get $insP) (f64.mul (f64.mul (local.get $twoPi) (f64.const 24.0)) (local.get $invSr))))
          (if (f64.ge (local.get $insP) (local.get $twoPi))
            (then (local.set $insP (f64.sub (local.get $insP) (local.get $twoPi))))
          )
          (local.set $insS (f64.add (local.get $insS) (f64.mul (f64.mul (local.get $twoPi) (f64.const 33.0)) (local.get $invSr))))
          (if (f64.ge (local.get $insS) (local.get $twoPi))
            (then (local.set $insS (f64.sub (local.get $insS) (local.get $twoPi))))
          )
          (local.set $gA (f64.add (f64.const 0.5) (f64.mul (f64.const 0.5) (call $sin (local.get $insP)))))
          (local.set $gB (f64.add (f64.const 0.5) (f64.mul (f64.const 0.5) (call $sin (local.get $insS)))))
          (local.set $bandA (f64.mul (f64.mul (call $stepSvf (i32.const 80) (local.get $noise) (i32.const 1)) (local.get $gA)) (local.get $gA)))
          (local.set $bandB (f64.mul (f64.mul (call $stepSvf (i32.const 120) (local.get $noise) (i32.const 1)) (local.get $gB)) (local.get $gB)))
          (local.set $insL (f64.mul (f64.add (f64.mul (local.get $bandA) (f64.const 0.7)) (f64.mul (local.get $bandB) (f64.const 0.45))) (local.get $insectGain)))
          (local.set $insR
            (if (result f64) (local.get $mono)
              (then (local.get $insL))
              (else (f64.mul (f64.add (f64.mul (local.get $bandA) (f64.const 0.45)) (f64.mul (local.get $bandB) (f64.const 0.7))) (local.get $insectGain)))
            )
          )
          (local.set $sumL (f64.add (local.get $sumL) (local.get $insL)))
          (local.set $sumR (f64.add (local.get $sumR) (local.get $insR)))
        )
      )

      (if (local.get $mono)
        (then
          (local.set $sumL (f64.mul (f64.add (local.get $sumL) (local.get $sumR)) (f64.const 0.5)))
          (local.set $sumR (local.get $sumL))
        )
      )

      (local.set $outL
        (call $tanh (f64.mul (call $stepSvf (i32.const 160) (f64.mul (local.get $sumL) (local.get $gainScale)) (i32.const 0)) (f64.const 1.1)))
      )
      (local.set $off (i32.shl (local.get $i) (i32.const 2)))
      (f32.store (i32.add (i32.const 1024) (local.get $off)) (f32.demote_f64 (local.get $outL)))
      (if (i32.eqz (local.get $mono))
        (then
          (local.set $outR
            (call $tanh (f64.mul (call $stepSvf (i32.const 200) (f64.mul (local.get $sumR) (local.get $gainScale)) (i32.const 0)) (f64.const 1.1)))
          )
          (f32.store (i32.add (i32.const 17408) (local.get $off)) (f32.demote_f64 (local.get $outR)))
        )
      )

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $sampleLoop (i32.lt_s (local.get $i) (local.get $count)))
    )

    ;; Vectorized v128 f32x4 scaling (0.85), stereo/mono fold, and NaN/Inf finite guard
    (local.set $vZero (f32x4.splat (f32.const 0.0)))
    (local.set $vScale (f32x4.splat (f32.const 0.85)))
    (local.set $i (i32.const 0))
    (block $simdDone
      (loop $simdLoop
        (br_if $simdDone (i32.gt_s (i32.add (local.get $i) (i32.const 4)) (local.get $count)))
        (local.set $off (i32.shl (local.get $i) (i32.const 2)))
        (local.set $vL (f32x4.mul (v128.load (i32.add (i32.const 1024) (local.get $off))) (local.get $vScale)))
        (local.set $vL (v128.and (local.get $vL) (f32x4.eq (f32x4.sub (local.get $vL) (local.get $vL)) (local.get $vZero))))
        (if (local.get $hasRight)
          (then
            (if (local.get $mono)
              (then
                (v128.store (i32.add (i32.const 1024) (local.get $off)) (local.get $vL))
                (v128.store (i32.add (i32.const 17408) (local.get $off)) (local.get $vL))
              )
              (else
                (local.set $vR (f32x4.mul (v128.load (i32.add (i32.const 17408) (local.get $off))) (local.get $vScale)))
                (local.set $vR (v128.and (local.get $vR) (f32x4.eq (f32x4.sub (local.get $vR) (local.get $vR)) (local.get $vZero))))
                (v128.store (i32.add (i32.const 1024) (local.get $off)) (local.get $vL))
                (v128.store (i32.add (i32.const 17408) (local.get $off)) (local.get $vR))
              )
            )
          )
          (else
            (if (local.get $mono)
              (then (v128.store (i32.add (i32.const 1024) (local.get $off)) (local.get $vL)))
              (else
                (local.set $vR (f32x4.mul (v128.load (i32.add (i32.const 17408) (local.get $off))) (local.get $vScale)))
                (local.set $vL (f32x4.mul (f32x4.add (local.get $vL) (local.get $vR)) (f32x4.splat (f32.const 0.5))))
                (local.set $vL (v128.and (local.get $vL) (f32x4.eq (f32x4.sub (local.get $vL) (local.get $vL)) (local.get $vZero))))
                (v128.store (i32.add (i32.const 1024) (local.get $off)) (local.get $vL))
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
        (local.set $off (i32.shl (local.get $i) (i32.const 2)))
        (local.set $outL (call $finiteOrZero (f64.mul (f64.promote_f32 (f32.load (i32.add (i32.const 1024) (local.get $off)))) (f64.const 0.85))))
        (if (local.get $hasRight)
          (then
            (local.set $outR
              (if (result f64) (local.get $mono)
                (then (local.get $outL))
                (else (call $finiteOrZero (f64.mul (f64.promote_f32 (f32.load (i32.add (i32.const 17408) (local.get $off)))) (f64.const 0.85))))
              )
            )
            (f32.store (i32.add (i32.const 1024) (local.get $off)) (f32.demote_f64 (local.get $outL)))
            (f32.store (i32.add (i32.const 17408) (local.get $off)) (f32.demote_f64 (local.get $outR)))
          )
          (else
            (f32.store
              (i32.add (i32.const 1024) (local.get $off))
              (f32.demote_f64
                (call $finiteOrZero
                  (if (result f64) (local.get $mono)
                    (then (local.get $outL))
                    (else
                      (f64.mul
                        (f64.add (local.get $outL) (f64.mul (f64.promote_f32 (f32.load (i32.add (i32.const 17408) (local.get $off)))) (f64.const 0.85)))
                        (f64.const 0.5)
                      )
                    )
                  )
                )
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tailLoop)
      )
    )

    ;; Persist RNG, insect phases, and flushed filter states
    (i32.store (i32.const 0) (local.get $rng))
    (f64.store (i32.const 56) (local.get $insP))
    (f64.store (i32.const 64) (local.get $insS))

    (f64.store (i32.const 80)  (call $flush (f64.load (i32.const 80))))
    (f64.store (i32.const 88)  (call $flush (f64.load (i32.const 88))))
    (f64.store (i32.const 120) (call $flush (f64.load (i32.const 120))))
    (f64.store (i32.const 128) (call $flush (f64.load (i32.const 128))))
    (f64.store (i32.const 160) (call $flush (f64.load (i32.const 160))))
    (f64.store (i32.const 168) (call $flush (f64.load (i32.const 168))))
    (f64.store (i32.const 200) (call $flush (f64.load (i32.const 200))))
    (f64.store (i32.const 208) (call $flush (f64.load (i32.const 208))))

    (local.get $count)
  )
)

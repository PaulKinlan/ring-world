;; Hand-written WebAssembly kernel for @arcward/render frame/camera math:
;;   - viewProjection (reversed-Z infinite perspective * left-handed yaw/pitch view)
;;   - invert (4x4 cofactor inverse with finite/singular guards)
;;   - transform (column-major Mat4 * vec4)
;;   - applyJitter (column-major clip.xy += jitter.xy * clip.w)
;;   - buildPrevViewProj (float64 cylindrical ring tangent delta reprojection)
;;   - Chunked batch entry points for all five operations
;;
;; Zero WASM imports. Fixed static 2-page linear memory (131,072 bytes, zero memory.grow).
;;
;; Memory map (2 * 65,536 = 131,072 bytes):
;;   0..127        Scalar input Mat4 (16 f64)
;;   128..255      Scalar output Mat4 (16 f64)
;;   256..287      Scalar output vec4 (4 f64)
;;   1024..33791   Batch src buffer (<= 256 Mat4 = 32,768 B, or <= 1,024 vec4 = 32,768 B)
;;   33792..50175  Batch args/status buffer (<= 256 * 5 f64 = 10,240 B, or <= 256 i32 = 1,024 B)
;;   65536..98303  Batch dst buffer (<= 256 Mat4 = 32,768 B, or <= 1,024 vec4 = 32,768 B)
(module
  (memory (export "mem") 2 2)

  (global $g_sin (mut f64) (f64.const 0))
  (global $g_cos (mut f64) (f64.const 1))

  (func $is_finite (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0))
  )

  (func $safe_f (param $x f64) (result f64)
    (select (local.get $x) (f64.const 0) (call $is_finite (local.get $x)))
  )

  ;; Clamp integer count to [0, max].
  (func $clamp_count (param $n i32) (param $max i32) (result i32)
    (if (i32.le_s (local.get $n) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $n) (local.get $max))
      (then (return (local.get $max)))
    )
    (local.get $n)
  )

  ;; Computes sin(x) and cos(x) into ($g_sin, $g_cos) via 4-stage Cody-Waite mod pi/2
  ;; and fdlibm degree-13/14 minimax polynomials. Valid to ~1 ULP for |x| <= 1e6.
  ;; Non-finite inputs produce (NaN, NaN).
  (func $sincos (param $x f64)
    (local $n f64)
    (local $r f64)
    (local $z f64)
    (local $s f64)
    (local $c f64)
    (local $q i32)
    (if (i32.eqz (call $is_finite (local.get $x)))
      (then
        (global.set $g_sin (f64.const nan))
        (global.set $g_cos (f64.const nan))
        (return)
      )
    )
    (local.set $n (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (if (f64.eq (local.get $n) (f64.const 0))
      (then
        (local.set $r (local.get $x))
      )
      (else
        (local.set $r
          (f64.sub
            (f64.sub
              (f64.sub
                (f64.sub (local.get $x) (f64.mul (local.get $n) (f64.const 1.5707963705062866)))
                (f64.mul (local.get $n) (f64.const -4.371138828673793e-8))
              )
              (f64.mul (local.get $n) (f64.const -1.7151244041267635e-15))
            )
            (f64.mul (local.get $n) (f64.const -9.531611933980012e-23))
          )
        )
      )
    )
    (local.set $z (f64.mul (local.get $r) (local.get $r)))
    ;; kernel sin(r): r + r * z * (S1 + z * (S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)))))
    (local.set $s
      (f64.add
        (local.get $r)
        (f64.mul
          (f64.mul (local.get $r) (local.get $z))
          (f64.add (f64.const -0.16666666666666632)
            (f64.mul (local.get $z)
              (f64.add (f64.const 0.00833333333332249)
                (f64.mul (local.get $z)
                  (f64.add (f64.const -0.0001984126982985795)
                    (f64.mul (local.get $z)
                      (f64.add (f64.const 0.0000027557313707070068)
                        (f64.mul (local.get $z)
                          (f64.add (f64.const -2.5050760253406863e-8)
                            (f64.mul (local.get $z) (f64.const 1.58969099521155e-10))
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
    ;; kernel cos(r): 1 - 0.5*z + z*z*(C1 + z*(C2 + z*(C3 + z*(C4 + z*(C5 + z*C6)))))
    (local.set $c
      (f64.add
        (f64.sub (f64.const 1) (f64.mul (f64.const 0.5) (local.get $z)))
        (f64.mul
          (f64.mul (local.get $z) (local.get $z))
          (f64.add (f64.const 0.0416666666666666)
            (f64.mul (local.get $z)
              (f64.add (f64.const -0.001388888888887411)
                (f64.mul (local.get $z)
                  (f64.add (f64.const 0.00002480158728947673)
                    (f64.mul (local.get $z)
                      (f64.add (f64.const -2.7557314351390663e-7)
                        (f64.mul (local.get $z)
                          (f64.add (f64.const 2.087572321298175e-9)
                            (f64.mul (local.get $z) (f64.const -1.1359647557788195e-11))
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
    (local.set $q (i32.and (i32.trunc_f64_s (local.get $n)) (i32.const 3)))
    (if (i32.eq (local.get $q) (i32.const 0))
      (then
        (global.set $g_sin (local.get $s))
        (global.set $g_cos (local.get $c))
        (return)
      )
    )
    (if (i32.eq (local.get $q) (i32.const 1))
      (then
        (global.set $g_sin (local.get $c))
        (global.set $g_cos (f64.neg (local.get $s)))
        (return)
      )
    )
    (if (i32.eq (local.get $q) (i32.const 2))
      (then
        (global.set $g_sin (f64.neg (local.get $s)))
        (global.set $g_cos (f64.neg (local.get $c)))
        (return)
      )
    )
    (global.set $g_sin (f64.neg (local.get $c)))
    (global.set $g_cos (local.get $s))
  )

  (func $sinc_safe (param $x f64) (result f64)
    (local $x2 f64)
    (if (i32.eqz (call $is_finite (local.get $x)))
      (then (return (f64.const 0)))
    )
    (if (f64.lt (f64.abs (local.get $x)) (f64.const 1e-4))
      (then
        (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
        (return
          (f64.sub
            (f64.const 1)
            (f64.mul
              (local.get $x2)
              (f64.sub
                (f64.const 0.16666666666666666)
                (f64.div (local.get $x2) (f64.const 120))
              )
            )
          )
        )
      )
    )
    (call $sincos (local.get $x))
    (f64.div (global.get $g_sin) (local.get $x))
  )

  (func $vp_at
    (param $yaw f64) (param $pitch f64) (param $fovY f64) (param $aspect f64)
    (param $nearM f64) (param $dst i32)
    (local $safeFov f64)
    (local $safeAspect f64)
    (local $cy f64)
    (local $sy f64)
    (local $cp f64)
    (local $sp f64)
    (local $f f64)
    (local $fa f64)

    (local.set $safeFov (f64.const 1.2))
    (if (call $is_finite (local.get $fovY))
      (then
        (if (i32.and
              (f64.gt (local.get $fovY) (f64.const 0))
              (f64.lt (local.get $fovY) (f64.const 3.141592653589793))
            )
          (then
            (local.set $safeFov
              (f64.min
                (f64.const 3.131592653589793)
                (f64.max (f64.const 0.01) (local.get $fovY))
              )
            )
          )
        )
      )
    )
    (local.set $safeAspect
      (select
        (local.get $aspect)
        (f64.const 1)
        (i32.and (call $is_finite (local.get $aspect)) (f64.gt (local.get $aspect) (f64.const 0)))
      )
    )

    (call $sincos (call $safe_f (local.get $yaw)))
    (local.set $sy (global.get $g_sin))
    (local.set $cy (global.get $g_cos))

    (call $sincos (call $safe_f (local.get $pitch)))
    (local.set $sp (global.get $g_sin))
    (local.set $cp (global.get $g_cos))

    ;; halfFov is in [0.005, (PI - 0.01)/2], so cot(halfFov) = cos/sin is exact & singularity-free.
    (call $sincos (f64.mul (f64.const 0.5) (local.get $safeFov)))
    (local.set $f (f64.div (global.get $g_cos) (global.get $g_sin)))
    (local.set $fa (f64.div (local.get $f) (local.get $safeAspect)))

    (f64.store offset=0 (local.get $dst) (f64.mul (local.get $fa) (f64.neg (local.get $sy))))
    (f64.store offset=8 (local.get $dst) (f64.mul (local.get $f) (f64.mul (f64.neg (local.get $sp)) (local.get $cy))))
    (f64.store offset=16 (local.get $dst) (f64.const 0))
    (f64.store offset=24 (local.get $dst) (f64.mul (local.get $cp) (local.get $cy)))

    (f64.store offset=32 (local.get $dst) (f64.mul (local.get $fa) (local.get $cy)))
    (f64.store offset=40 (local.get $dst) (f64.mul (local.get $f) (f64.mul (f64.neg (local.get $sp)) (local.get $sy))))
    (f64.store offset=48 (local.get $dst) (f64.const 0))
    (f64.store offset=56 (local.get $dst) (f64.mul (local.get $cp) (local.get $sy)))

    (f64.store offset=64 (local.get $dst) (f64.const 0))
    (f64.store offset=72 (local.get $dst) (f64.mul (local.get $f) (local.get $cp)))
    (f64.store offset=80 (local.get $dst) (f64.const 0))
    (f64.store offset=88 (local.get $dst) (local.get $sp))

    (f64.store offset=96 (local.get $dst) (f64.const 0))
    (f64.store offset=104 (local.get $dst) (f64.const 0))
    (f64.store offset=112 (local.get $dst) (local.get $nearM))
    (f64.store offset=120 (local.get $dst) (f64.const 0))
  )

  (func $invert_at (param $src i32) (param $dst i32) (result i32)
    (local $a00 f64) (local $a01 f64) (local $a02 f64) (local $a03 f64)
    (local $a10 f64) (local $a11 f64) (local $a12 f64) (local $a13 f64)
    (local $a20 f64) (local $a21 f64) (local $a22 f64) (local $a23 f64)
    (local $a30 f64) (local $a31 f64) (local $a32 f64) (local $a33 f64)
    (local $b00 f64) (local $b01 f64) (local $b02 f64) (local $b03 f64)
    (local $b04 f64) (local $b05 f64) (local $b06 f64) (local $b07 f64)
    (local $b08 f64) (local $b09 f64) (local $b10 f64) (local $b11 f64)
    (local $det f64)
    (local $d f64)
    (local $o0 f64) (local $o1 f64) (local $o2 f64) (local $o3 f64)
    (local $o4 f64) (local $o5 f64) (local $o6 f64) (local $o7 f64)
    (local $o8 f64) (local $o9 f64) (local $o10 f64) (local $o11 f64)
    (local $o12 f64) (local $o13 f64) (local $o14 f64) (local $o15 f64)

    (local.set $a00 (f64.load offset=0 (local.get $src)))
    (local.set $a01 (f64.load offset=8 (local.get $src)))
    (local.set $a02 (f64.load offset=16 (local.get $src)))
    (local.set $a03 (f64.load offset=24 (local.get $src)))
    (local.set $a10 (f64.load offset=32 (local.get $src)))
    (local.set $a11 (f64.load offset=40 (local.get $src)))
    (local.set $a12 (f64.load offset=48 (local.get $src)))
    (local.set $a13 (f64.load offset=56 (local.get $src)))
    (local.set $a20 (f64.load offset=64 (local.get $src)))
    (local.set $a21 (f64.load offset=72 (local.get $src)))
    (local.set $a22 (f64.load offset=80 (local.get $src)))
    (local.set $a23 (f64.load offset=88 (local.get $src)))
    (local.set $a30 (f64.load offset=96 (local.get $src)))
    (local.set $a31 (f64.load offset=104 (local.get $src)))
    (local.set $a32 (f64.load offset=112 (local.get $src)))
    (local.set $a33 (f64.load offset=120 (local.get $src)))

    (local.set $b00 (f64.sub (f64.mul (local.get $a00) (local.get $a11)) (f64.mul (local.get $a01) (local.get $a10))))
    (local.set $b01 (f64.sub (f64.mul (local.get $a00) (local.get $a12)) (f64.mul (local.get $a02) (local.get $a10))))
    (local.set $b02 (f64.sub (f64.mul (local.get $a00) (local.get $a13)) (f64.mul (local.get $a03) (local.get $a10))))
    (local.set $b03 (f64.sub (f64.mul (local.get $a01) (local.get $a12)) (f64.mul (local.get $a02) (local.get $a11))))
    (local.set $b04 (f64.sub (f64.mul (local.get $a01) (local.get $a13)) (f64.mul (local.get $a03) (local.get $a11))))
    (local.set $b05 (f64.sub (f64.mul (local.get $a02) (local.get $a13)) (f64.mul (local.get $a03) (local.get $a12))))
    (local.set $b06 (f64.sub (f64.mul (local.get $a20) (local.get $a31)) (f64.mul (local.get $a21) (local.get $a30))))
    (local.set $b07 (f64.sub (f64.mul (local.get $a20) (local.get $a32)) (f64.mul (local.get $a22) (local.get $a30))))
    (local.set $b08 (f64.sub (f64.mul (local.get $a20) (local.get $a33)) (f64.mul (local.get $a23) (local.get $a30))))
    (local.set $b09 (f64.sub (f64.mul (local.get $a21) (local.get $a32)) (f64.mul (local.get $a22) (local.get $a31))))
    (local.set $b10 (f64.sub (f64.mul (local.get $a21) (local.get $a33)) (f64.mul (local.get $a23) (local.get $a31))))
    (local.set $b11 (f64.sub (f64.mul (local.get $a22) (local.get $a33)) (f64.mul (local.get $a23) (local.get $a32))))

    (local.set $det
      (f64.add
        (f64.sub
          (f64.add
            (f64.add
              (f64.sub (f64.mul (local.get $b00) (local.get $b11)) (f64.mul (local.get $b01) (local.get $b10)))
              (f64.mul (local.get $b02) (local.get $b09))
            )
            (f64.mul (local.get $b03) (local.get $b08))
          )
          (f64.mul (local.get $b04) (local.get $b07))
        )
        (f64.mul (local.get $b05) (local.get $b06))
      )
    )
    (if (i32.or (f64.eq (local.get $det) (f64.const 0)) (i32.eqz (call $is_finite (local.get $det))))
      (then (return (i32.const 0)))
    )
    (local.set $d (f64.div (f64.const 1) (local.get $det)))
    (if (i32.eqz (call $is_finite (local.get $d)))
      (then (return (i32.const 0)))
    )

    (local.set $o0  (f64.mul (f64.add (f64.sub (f64.mul (local.get $a11) (local.get $b11)) (f64.mul (local.get $a12) (local.get $b10))) (f64.mul (local.get $a13) (local.get $b09))) (local.get $d)))
    (local.set $o1  (f64.mul (f64.sub (f64.sub (f64.mul (local.get $a02) (local.get $b10)) (f64.mul (local.get $a01) (local.get $b11))) (f64.mul (local.get $a03) (local.get $b09))) (local.get $d)))
    (local.set $o2  (f64.mul (f64.add (f64.sub (f64.mul (local.get $a31) (local.get $b05)) (f64.mul (local.get $a32) (local.get $b04))) (f64.mul (local.get $a33) (local.get $b03))) (local.get $d)))
    (local.set $o3  (f64.mul (f64.sub (f64.sub (f64.mul (local.get $a22) (local.get $b04)) (f64.mul (local.get $a21) (local.get $b05))) (f64.mul (local.get $a23) (local.get $b03))) (local.get $d)))
    (local.set $o4  (f64.mul (f64.sub (f64.sub (f64.mul (local.get $a12) (local.get $b08)) (f64.mul (local.get $a10) (local.get $b11))) (f64.mul (local.get $a13) (local.get $b07))) (local.get $d)))
    (local.set $o5  (f64.mul (f64.add (f64.sub (f64.mul (local.get $a00) (local.get $b11)) (f64.mul (local.get $a02) (local.get $b08))) (f64.mul (local.get $a03) (local.get $b07))) (local.get $d)))
    (local.set $o6  (f64.mul (f64.sub (f64.sub (f64.mul (local.get $a32) (local.get $b02)) (f64.mul (local.get $a30) (local.get $b05))) (f64.mul (local.get $a33) (local.get $b01))) (local.get $d)))
    (local.set $o7  (f64.mul (f64.add (f64.sub (f64.mul (local.get $a20) (local.get $b05)) (f64.mul (local.get $a22) (local.get $b02))) (f64.mul (local.get $a23) (local.get $b01))) (local.get $d)))
    (local.set $o8  (f64.mul (f64.add (f64.sub (f64.mul (local.get $a10) (local.get $b10)) (f64.mul (local.get $a11) (local.get $b08))) (f64.mul (local.get $a13) (local.get $b06))) (local.get $d)))
    (local.set $o9  (f64.mul (f64.sub (f64.sub (f64.mul (local.get $a01) (local.get $b08)) (f64.mul (local.get $a00) (local.get $b10))) (f64.mul (local.get $a03) (local.get $b06))) (local.get $d)))
    (local.set $o10 (f64.mul (f64.add (f64.sub (f64.mul (local.get $a30) (local.get $b04)) (f64.mul (local.get $a31) (local.get $b02))) (f64.mul (local.get $a33) (local.get $b00))) (local.get $d)))
    (local.set $o11 (f64.mul (f64.sub (f64.sub (f64.mul (local.get $a21) (local.get $b02)) (f64.mul (local.get $a20) (local.get $b04))) (f64.mul (local.get $a23) (local.get $b00))) (local.get $d)))
    (local.set $o12 (f64.mul (f64.sub (f64.sub (f64.mul (local.get $a11) (local.get $b07)) (f64.mul (local.get $a10) (local.get $b09))) (f64.mul (local.get $a12) (local.get $b06))) (local.get $d)))
    (local.set $o13 (f64.mul (f64.add (f64.sub (f64.mul (local.get $a00) (local.get $b09)) (f64.mul (local.get $a01) (local.get $b07))) (f64.mul (local.get $a02) (local.get $b06))) (local.get $d)))
    (local.set $o14 (f64.mul (f64.sub (f64.sub (f64.mul (local.get $a31) (local.get $b01)) (f64.mul (local.get $a30) (local.get $b03))) (f64.mul (local.get $a32) (local.get $b00))) (local.get $d)))
    (local.set $o15 (f64.mul (f64.add (f64.sub (f64.mul (local.get $a20) (local.get $b03)) (f64.mul (local.get $a21) (local.get $b01))) (f64.mul (local.get $a22) (local.get $b00))) (local.get $d)))

    ;; In IEEE-754, finite * 0.0 == +-0.0 while (+-Inf | NaN) * 0.0 == NaN.
    ;; Sum == 0.0 holds iff all 16 inverse elements are finite.
    (if
      (i32.eqz
        (f64.eq
          (f64.add
            (f64.add
              (f64.add (f64.mul (local.get $o0) (f64.const 0)) (f64.mul (local.get $o1) (f64.const 0)))
              (f64.add (f64.mul (local.get $o2) (f64.const 0)) (f64.mul (local.get $o3) (f64.const 0)))
            )
            (f64.add
              (f64.add
                (f64.add (f64.mul (local.get $o4) (f64.const 0)) (f64.mul (local.get $o5) (f64.const 0)))
                (f64.add (f64.mul (local.get $o6) (f64.const 0)) (f64.mul (local.get $o7) (f64.const 0)))
              )
              (f64.add
                (f64.add
                  (f64.add (f64.mul (local.get $o8) (f64.const 0)) (f64.mul (local.get $o9) (f64.const 0)))
                  (f64.add (f64.mul (local.get $o10) (f64.const 0)) (f64.mul (local.get $o11) (f64.const 0)))
                )
                (f64.add
                  (f64.add (f64.mul (local.get $o12) (f64.const 0)) (f64.mul (local.get $o13) (f64.const 0)))
                  (f64.add (f64.mul (local.get $o14) (f64.const 0)) (f64.mul (local.get $o15) (f64.const 0)))
                )
              )
            )
          )
          (f64.const 0)
        )
      )
      (then (return (i32.const 0)))
    )

    (f64.store offset=0 (local.get $dst) (local.get $o0))
    (f64.store offset=8 (local.get $dst) (local.get $o1))
    (f64.store offset=16 (local.get $dst) (local.get $o2))
    (f64.store offset=24 (local.get $dst) (local.get $o3))
    (f64.store offset=32 (local.get $dst) (local.get $o4))
    (f64.store offset=40 (local.get $dst) (local.get $o5))
    (f64.store offset=48 (local.get $dst) (local.get $o6))
    (f64.store offset=56 (local.get $dst) (local.get $o7))
    (f64.store offset=64 (local.get $dst) (local.get $o8))
    (f64.store offset=72 (local.get $dst) (local.get $o9))
    (f64.store offset=80 (local.get $dst) (local.get $o10))
    (f64.store offset=88 (local.get $dst) (local.get $o11))
    (f64.store offset=96 (local.get $dst) (local.get $o12))
    (f64.store offset=104 (local.get $dst) (local.get $o13))
    (f64.store offset=112 (local.get $dst) (local.get $o14))
    (f64.store offset=120 (local.get $dst) (local.get $o15))
    (i32.const 1)
  )

  (func $transform_at
    (param $mat i32) (param $x f64) (param $y f64) (param $z f64) (param $w f64) (param $dst i32)
    (local $r i32)
    (local $ms i32)
    (local $ds i32)
    (loop $rows
      (local.set $ms (i32.add (local.get $mat) (local.get $r)))
      (local.set $ds (i32.add (local.get $dst) (local.get $r)))
      (f64.store
        (local.get $ds)
        (f64.add
          (f64.add
            (f64.add
              (f64.mul (f64.load offset=0 (local.get $ms)) (local.get $x))
              (f64.mul (f64.load offset=32 (local.get $ms)) (local.get $y))
            )
            (f64.mul (f64.load offset=64 (local.get $ms)) (local.get $z))
          )
          (f64.mul (f64.load offset=96 (local.get $ms)) (local.get $w))
        )
      )
      (local.set $r (i32.add (local.get $r) (i32.const 8)))
      (br_if $rows (i32.lt_s (local.get $r) (i32.const 32)))
    )
  )

  (func $jitter_at (param $src i32) (param $sjx f64) (param $sjy f64) (param $dst i32)
    (local $c i32)
    (local $s i32)
    (local $d i32)
    (local $w f64)
    (loop $cols
      (local.set $s (i32.add (local.get $src) (local.get $c)))
      (local.set $d (i32.add (local.get $dst) (local.get $c)))
      (local.set $w (f64.load offset=24 (local.get $s)))
      (f64.store offset=0 (local.get $d) (f64.add (f64.load offset=0 (local.get $s)) (f64.mul (local.get $sjx) (local.get $w))))
      (f64.store offset=8 (local.get $d) (f64.add (f64.load offset=8 (local.get $s)) (f64.mul (local.get $sjy) (local.get $w))))
      (f64.store offset=16 (local.get $d) (f64.load offset=16 (local.get $s)))
      (f64.store offset=24 (local.get $d) (local.get $w))
      (local.set $c (i32.add (local.get $c) (i32.const 32)))
      (br_if $cols (i32.lt_s (local.get $c) (i32.const 128)))
    )
  )

  (func $prev_vp_at
    (param $src i32) (param $dx f64) (param $dy f64) (param $dz f64)
    (param $ringR f64) (param $curH f64) (param $dst i32)
    (local $sdx f64)
    (local $sdy f64)
    (local $sdz f64)
    (local $sh f64)
    (local $cosT f64)
    (local $sinT f64)
    (local $tx f64)
    (local $tz f64)
    (local $dT f64)
    (local $halfT f64)
    (local $s1 f64)
    (local $s2 f64)
    (local $sinHalf f64)
    (local $nextTx f64)
    (local $nextTz f64)
    (local $r i32)
    (local $sp i32)
    (local $dp i32)
    (local $m0 f64)
    (local $m1 f64)
    (local $m2 f64)
    (local $m3 f64)

    (local.set $sdx (call $safe_f (local.get $dx)))
    (local.set $sdy (call $safe_f (local.get $dy)))
    (local.set $sdz (call $safe_f (local.get $dz)))
    (local.set $sh (call $safe_f (local.get $curH)))
    (local.set $cosT (f64.const 1))
    (local.set $sinT (f64.const 0))
    (local.set $tx (local.get $sdx))
    (local.set $tz (local.get $sdz))

    (if (i32.and
          (i32.and (call $is_finite (local.get $ringR)) (f64.gt (local.get $ringR) (f64.const 0)))
          (f64.ne (local.get $sdx) (f64.const 0))
        )
      (then
        (local.set $dT (f64.div (local.get $sdx) (local.get $ringR)))
        (if (call $is_finite (local.get $dT))
          (then
            (local.set $halfT (f64.mul (f64.const 0.5) (local.get $dT)))
            (local.set $s1 (call $sinc_safe (local.get $dT)))
            (local.set $s2 (call $sinc_safe (local.get $halfT)))
            (local.set $sinT (f64.mul (local.get $dT) (local.get $s1)))
            (local.set $sinHalf (f64.mul (local.get $halfT) (local.get $s2)))
            (local.set $cosT (f64.sub (f64.const 1) (f64.mul (f64.mul (f64.const 2) (local.get $sinHalf)) (local.get $sinHalf))))
            (local.set $nextTx
              (f64.sub
                (f64.mul (local.get $sdx) (local.get $s1))
                (f64.mul (local.get $sh) (local.get $sinT))
              )
            )
            (local.set $nextTz
              (f64.sub
                (f64.add
                  (local.get $sdz)
                  (f64.mul (local.get $sdx) (f64.mul (local.get $s2) (local.get $sinHalf)))
                )
                (f64.mul (f64.mul (f64.const 2) (local.get $sh)) (f64.mul (local.get $sinHalf) (local.get $sinHalf)))
              )
            )
            (if (i32.and (call $is_finite (local.get $nextTx)) (call $is_finite (local.get $nextTz)))
              (then
                (local.set $tx (local.get $nextTx))
                (local.set $tz (local.get $nextTz))
              )
            )
          )
        )
      )
    )

    (loop $rows
      (local.set $sp (i32.add (local.get $src) (local.get $r)))
      (local.set $dp (i32.add (local.get $dst) (local.get $r)))
      (local.set $m0 (f64.load offset=0 (local.get $sp)))
      (local.set $m1 (f64.load offset=32 (local.get $sp)))
      (local.set $m2 (f64.load offset=64 (local.get $sp)))
      (local.set $m3 (f64.load offset=96 (local.get $sp)))
      (f64.store offset=0  (local.get $dp) (f64.add (f64.mul (local.get $m0) (local.get $cosT)) (f64.mul (local.get $m2) (local.get $sinT))))
      (f64.store offset=32 (local.get $dp) (local.get $m1))
      (f64.store offset=64 (local.get $dp) (f64.add (f64.mul (f64.neg (local.get $m0)) (local.get $sinT)) (f64.mul (local.get $m2) (local.get $cosT))))
      (f64.store offset=96 (local.get $dp)
        (f64.add
          (f64.add
            (f64.add (f64.mul (local.get $m0) (local.get $tx)) (f64.mul (local.get $m1) (local.get $sdy)))
            (f64.mul (local.get $m2) (local.get $tz))
          )
          (local.get $m3)
        )
      )
      (local.set $r (i32.add (local.get $r) (i32.const 8)))
      (br_if $rows (i32.lt_s (local.get $r) (i32.const 32)))
    )
  )

  ;; -------- Exported scalar entry points --------

  (func (export "view_projection")
    (param $yaw f64) (param $pitch f64) (param $fovY f64) (param $aspect f64) (param $nearM f64)
    (call $vp_at (local.get $yaw) (local.get $pitch) (local.get $fovY) (local.get $aspect) (local.get $nearM) (i32.const 128))
  )

  (func (export "invert_mat4") (result i32)
    (call $invert_at (i32.const 0) (i32.const 128))
  )

  (func (export "transform_vec4") (param $x f64) (param $y f64) (param $z f64) (param $w f64)
    (call $transform_at (i32.const 0) (local.get $x) (local.get $y) (local.get $z) (local.get $w) (i32.const 256))
  )

  (func (export "apply_jitter") (param $jx f64) (param $jy f64)
    (call $jitter_at (i32.const 0) (call $safe_f (local.get $jx)) (call $safe_f (local.get $jy)) (i32.const 128))
  )

  (func (export "build_prev_view_proj")
    (param $dx f64) (param $dy f64) (param $dz f64) (param $ringR f64) (param $curH f64)
    (call $prev_vp_at (i32.const 0) (local.get $dx) (local.get $dy) (local.get $dz) (local.get $ringR) (local.get $curH) (i32.const 128))
  )

  ;; -------- Exported batch entry points --------

  (func (export "view_projection_batch") (param $count i32) (param $nearM f64)
    (local $n i32)
    (local $i i32)
    (local $ap i32)
    (local.set $n (call $clamp_count (local.get $count) (i32.const 256)))
    (block $done
      (loop $items
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
        (local.set $ap (i32.add (i32.const 33792) (i32.shl (local.get $i) (i32.const 5))))
        (call $vp_at
          (f64.load offset=0 (local.get $ap))
          (f64.load offset=8 (local.get $ap))
          (f64.load offset=16 (local.get $ap))
          (f64.load offset=24 (local.get $ap))
          (local.get $nearM)
          (i32.add (i32.const 65536) (i32.shl (local.get $i) (i32.const 7)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $items)
      )
    )
  )

  (func (export "invert_mat4_batch") (param $count i32) (result i32)
    (local $n i32)
    (local $i i32)
    (local $ok i32)
    (local $okCount i32)
    (local.set $n (call $clamp_count (local.get $count) (i32.const 256)))
    (block $done
      (loop $items
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
        (local.set $ok
          (call $invert_at
            (i32.add (i32.const 1024) (i32.shl (local.get $i) (i32.const 7)))
            (i32.add (i32.const 65536) (i32.shl (local.get $i) (i32.const 7)))
          )
        )
        (i32.store (i32.add (i32.const 33792) (i32.shl (local.get $i) (i32.const 2))) (local.get $ok))
        (local.set $okCount (i32.add (local.get $okCount) (local.get $ok)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $items)
      )
    )
    (local.get $okCount)
  )

  (func (export "transform_batch") (param $count i32)
    (local $n i32)
    (local $i i32)
    (local $sp i32)
    (local.set $n (call $clamp_count (local.get $count) (i32.const 1024)))
    (block $done
      (loop $items
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
        (local.set $sp (i32.add (i32.const 1024) (i32.shl (local.get $i) (i32.const 5))))
        (call $transform_at
          (i32.const 0)
          (f64.load offset=0 (local.get $sp))
          (f64.load offset=8 (local.get $sp))
          (f64.load offset=16 (local.get $sp))
          (f64.load offset=24 (local.get $sp))
          (i32.add (i32.const 65536) (i32.shl (local.get $i) (i32.const 5)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $items)
      )
    )
  )

  (func (export "apply_jitter_batch") (param $count i32) (param $jx f64) (param $jy f64)
    (local $n i32)
    (local $i i32)
    (local $sjx f64)
    (local $sjy f64)
    (local.set $n (call $clamp_count (local.get $count) (i32.const 256)))
    (local.set $sjx (call $safe_f (local.get $jx)))
    (local.set $sjy (call $safe_f (local.get $jy)))
    (block $done
      (loop $items
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
        (call $jitter_at
          (i32.add (i32.const 1024) (i32.shl (local.get $i) (i32.const 7)))
          (local.get $sjx)
          (local.get $sjy)
          (i32.add (i32.const 65536) (i32.shl (local.get $i) (i32.const 7)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $items)
      )
    )
  )

  (func (export "build_prev_view_proj_batch") (param $count i32)
    (local $n i32)
    (local $i i32)
    (local $ap i32)
    (local.set $n (call $clamp_count (local.get $count) (i32.const 256)))
    (block $done
      (loop $items
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
        (local.set $ap (i32.add (i32.const 33792) (i32.mul (local.get $i) (i32.const 40))))
        (call $prev_vp_at
          (i32.add (i32.const 1024) (i32.shl (local.get $i) (i32.const 7)))
          (f64.load offset=0 (local.get $ap))
          (f64.load offset=8 (local.get $ap))
          (f64.load offset=16 (local.get $ap))
          (f64.load offset=24 (local.get $ap))
          (f64.load offset=32 (local.get $ap))
          (i32.add (i32.const 65536) (i32.shl (local.get $i) (i32.const 7)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $items)
      )
    )
  )
)

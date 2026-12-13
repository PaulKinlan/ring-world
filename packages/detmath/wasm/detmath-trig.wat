;; @arcward/detmath trigonometric WebAssembly module: dsin, dcos, dtan
;; plus bulk Float64Array entry points in shared linear memory from detmath-rempio2.wasm.
;;
;; Bit-for-bit translation of packages/detmath/src/trig.ts
;; (FreeBSD msun / fdlibm s_sin.c, s_cos.c, s_tan.c, k_sin.c, k_cos.c, k_tan.c,
;; Sun Microsystems notice preserved).
;; Strictly <= 4,096 bytes when compiled so synchronous `new WebAssembly.Module` succeeds
;; on browser main threads, Web Workers, and Node without async init.

(module
  (import "rem" "mem" (memory 2 2))
  (import "rem" "rempio2" (func $rempio2 (param f64) (result i32)))

  (func $high_word (param $x f64) (result i32)
    (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32)))
  )

  (func $clear_low_word (param $x f64) (result f64)
    (f64.reinterpret_i64
      (i64.and (i64.reinterpret_f64 (local.get $x)) (i64.const 0xffffffff00000000))
    )
  )

  (func $kernel_sin (param $x f64) (param $y f64) (param $iy i32) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $v f64)

    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.add
          (f64.const 0x1.111111110f8a6p-7)
          (f64.mul (local.get $z) (f64.add (f64.const -0x1.a01a019c161d5p-13) (f64.mul (local.get $z) (f64.const 0x1.71de357b1fe7dp-19))))
        )
        (f64.mul
          (f64.mul (local.get $z) (local.get $w))
          (f64.add (f64.const -0x1.ae5e68a2b9cebp-26) (f64.mul (local.get $z) (f64.const 0x1.5d93a5acfd57cp-33)))
        )
      )
    )
    (local.set $v (f64.mul (local.get $z) (local.get $x)))
    (if (i32.eqz (local.get $iy))
      (then
        (return
          (f64.add
            (local.get $x)
            (f64.mul (local.get $v) (f64.add (f64.const -0x1.5555555555549p-3) (f64.mul (local.get $z) (local.get $r))))
          )
        )
      )
    )
    (f64.sub
      (local.get $x)
      (f64.sub
        (f64.sub
          (f64.mul (local.get $z) (f64.sub (f64.mul (f64.const 0.5) (local.get $y)) (f64.mul (local.get $v) (local.get $r))))
          (local.get $y)
        )
        (f64.mul (local.get $v) (f64.const -0x1.5555555555549p-3))
      )
    )
  )

  (func $kernel_cos (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $hz f64)

    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.mul
          (local.get $z)
          (f64.add (f64.const 0x1.555555555554cp-5)
            (f64.mul (local.get $z) (f64.add (f64.const -0x1.6c16c16c15177p-10) (f64.mul (local.get $z) (f64.const 0x1.a01a019cb1590p-16))))
          )
        )
        (f64.mul
          (f64.mul (local.get $w) (local.get $w))
          (f64.add (f64.const -0x1.27e4f809c52adp-22)
            (f64.mul (local.get $z) (f64.add (f64.const 0x1.1ee9ebdb4b1c4p-29) (f64.mul (local.get $z) (f64.const -0x1.8fae9be8838d4p-37))))
          )
        )
      )
    )
    (local.set $hz (f64.mul (f64.const 0.5) (local.get $z)))
    (local.set $w (f64.sub (f64.const 1.0) (local.get $hz)))
    (f64.add
      (local.get $w)
      (f64.add
        (f64.sub (f64.sub (f64.const 1.0) (local.get $w)) (local.get $hz))
        (f64.sub (f64.mul (local.get $z) (local.get $r)) (f64.mul (local.get $x) (local.get $y)))
      )
    )
  )

  (func $kernel_tan (param $x f64) (param $y f64) (param $k i32) (result f64)
    (local $hx i32)
    (local $big i32)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $v f64)
    (local $s f64)
    (local $zz f64)
    (local $a f64)
    (local $t f64)

    (local.set $hx (call $high_word (local.get $x)))
    (local.set $big (i32.ge_s (i32.and (local.get $hx) (i32.const 0x7fffffff)) (i32.const 0x3fe59428)))
    (if (local.get $big)
      (then
        (if (f64.lt (local.get $x) (f64.const 0.0))
          (then
            (local.set $x (f64.neg (local.get $x)))
            (local.set $y (f64.neg (local.get $y)))
          )
        )
        (local.set $x
          (f64.add
            (f64.sub (f64.const 0x1.921fb54442d18p-1) (local.get $x))
            (f64.sub (f64.const 0x1.1a62633145c07p-55) (local.get $y))
          )
        )
        (local.set $y (f64.const 0.0))
      )
    )
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add (f64.const 0x1.111111110fe7ap-3)
        (f64.mul (local.get $w)
          (f64.add (f64.const 0x1.664f48406d637p-6)
            (f64.mul (local.get $w)
              (f64.add (f64.const 0x1.d6d22c9560328p-9)
                (f64.mul (local.get $w)
                  (f64.add (f64.const 0x1.344d8f2f26501p-11)
                    (f64.mul (local.get $w)
                      (f64.add (f64.const 0x1.47e88a03792a6p-14)
                        (f64.mul (local.get $w) (f64.const -0x1.375cbdb605373p-16))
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
    (local.set $v
      (f64.mul (local.get $z)
        (f64.add (f64.const 0x1.ba1ba1bb341fep-5)
          (f64.mul (local.get $w)
            (f64.add (f64.const 0x1.226e3e96e8493p-7)
              (f64.mul (local.get $w)
                (f64.add (f64.const 0x1.7dbc8fee08315p-10)
                  (f64.mul (local.get $w)
                    (f64.add (f64.const 0x1.026f71a8d1068p-12)
                      (f64.mul (local.get $w)
                        (f64.add (f64.const 0x1.2b80f32f0a7e9p-14)
                          (f64.mul (local.get $w) (f64.const 0x1.b2a7074bf7ad4p-16))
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
    (local.set $s (f64.mul (local.get $z) (local.get $x)))
    (local.set $r (f64.add (local.get $y) (f64.mul (local.get $z) (f64.add (f64.mul (local.get $s) (f64.add (local.get $r) (local.get $v))) (local.get $y)))))
    (local.set $r (f64.add (local.get $r) (f64.mul (f64.const 0x1.5555555555563p-2) (local.get $s))))
    (local.set $w (f64.add (local.get $x) (local.get $r)))
    (if (local.get $big)
      (then
        (local.set $v (f64.convert_i32_s (local.get $k)))
        (return
          (f64.mul
            (f64.convert_i32_s (i32.sub (i32.const 1) (i32.and (i32.shr_s (local.get $hx) (i32.const 30)) (i32.const 2))))
            (f64.sub
              (local.get $v)
              (f64.mul
                (f64.const 2.0)
                (f64.sub
                  (local.get $x)
                  (f64.sub
                    (f64.div (f64.mul (local.get $w) (local.get $w)) (f64.add (local.get $w) (local.get $v)))
                    (local.get $r)
                  )
                )
              )
            )
          )
        )
      )
    )
    (if (i32.eq (local.get $k) (i32.const 1)) (then (return (local.get $w))))
    (local.set $zz (call $clear_low_word (local.get $w)))
    (local.set $v (f64.sub (local.get $r) (f64.sub (local.get $zz) (local.get $x))))
    (local.set $a (f64.div (f64.const -1.0) (local.get $w)))
    (local.set $t (call $clear_low_word (local.get $a)))
    (local.set $s (f64.add (f64.const 1.0) (f64.mul (local.get $t) (local.get $zz))))
    (f64.add (local.get $t) (f64.mul (local.get $a) (f64.add (local.get $s) (f64.mul (local.get $t) (local.get $v)))))
  )

  (func $dsin (export "dsin") (param $x f64) (result f64)
    (local $ix i32)
    (local $n i32)
    (local $y0 f64)
    (local $y1 f64)

    (local.set $ix (i32.and (call $high_word (local.get $x)) (i32.const 0x7fffffff)))
    (if (i32.le_s (local.get $ix) (i32.const 0x3fe921fb))
      (then
        (if (i32.lt_s (local.get $ix) (i32.const 0x3e500000)) (then (return (local.get $x))))
        (return (call $kernel_sin (local.get $x) (f64.const 0.0) (i32.const 0)))
      )
    )
    (if (i32.ge_s (local.get $ix) (i32.const 0x7ff00000)) (then (return (f64.const nan))))
    (local.set $n (i32.and (call $rempio2 (local.get $x)) (i32.const 3)))
    (local.set $y0 (f64.load (i32.const 328)))
    (local.set $y1 (f64.load (i32.const 336)))
    (if (i32.eqz (local.get $n)) (then (return (call $kernel_sin (local.get $y0) (local.get $y1) (i32.const 1)))))
    (if (i32.eq (local.get $n) (i32.const 1)) (then (return (call $kernel_cos (local.get $y0) (local.get $y1)))))
    (if (i32.eq (local.get $n) (i32.const 2)) (then (return (f64.neg (call $kernel_sin (local.get $y0) (local.get $y1) (i32.const 1))))))
    (f64.neg (call $kernel_cos (local.get $y0) (local.get $y1)))
  )

  (func $dcos (export "dcos") (param $x f64) (result f64)
    (local $ix i32)
    (local $n i32)
    (local $y0 f64)
    (local $y1 f64)

    (local.set $ix (i32.and (call $high_word (local.get $x)) (i32.const 0x7fffffff)))
    (if (i32.le_s (local.get $ix) (i32.const 0x3fe921fb))
      (then
        (if (i32.lt_s (local.get $ix) (i32.const 0x3e46a09e)) (then (return (f64.const 1.0))))
        (return (call $kernel_cos (local.get $x) (f64.const 0.0)))
      )
    )
    (if (i32.ge_s (local.get $ix) (i32.const 0x7ff00000)) (then (return (f64.const nan))))
    (local.set $n (i32.and (call $rempio2 (local.get $x)) (i32.const 3)))
    (local.set $y0 (f64.load (i32.const 328)))
    (local.set $y1 (f64.load (i32.const 336)))
    (if (i32.eqz (local.get $n)) (then (return (call $kernel_cos (local.get $y0) (local.get $y1)))))
    (if (i32.eq (local.get $n) (i32.const 1)) (then (return (f64.neg (call $kernel_sin (local.get $y0) (local.get $y1) (i32.const 1))))))
    (if (i32.eq (local.get $n) (i32.const 2)) (then (return (f64.neg (call $kernel_cos (local.get $y0) (local.get $y1))))))
    (call $kernel_sin (local.get $y0) (local.get $y1) (i32.const 1))
  )

  (func $dtan (export "dtan") (param $x f64) (result f64)
    (local $ix i32)
    (local $n i32)

    (local.set $ix (i32.and (call $high_word (local.get $x)) (i32.const 0x7fffffff)))
    (if (i32.le_s (local.get $ix) (i32.const 0x3fe921fb))
      (then
        (if (i32.lt_s (local.get $ix) (i32.const 0x3e400000)) (then (return (local.get $x))))
        (return (call $kernel_tan (local.get $x) (f64.const 0.0) (i32.const 1)))
      )
    )
    (if (i32.ge_s (local.get $ix) (i32.const 0x7ff00000)) (then (return (f64.const nan))))
    (local.set $n (call $rempio2 (local.get $x)))
    (call $kernel_tan
      (f64.load (i32.const 328))
      (f64.load (i32.const 336))
      (i32.sub (i32.const 1) (i32.shl (i32.and (local.get $n) (i32.const 1)) (i32.const 1)))
    )
  )

  (func (export "dsin_batch") (param $in i32) (param $out i32) (param $n i32)
    (local $end i32)
    (local.set $end (i32.add (local.get $in) (i32.shl (local.get $n) (i32.const 3))))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_u (local.get $in) (local.get $end)))
        (f64.store (local.get $out) (call $dsin (f64.load (local.get $in))))
        (local.set $in (i32.add (local.get $in) (i32.const 8)))
        (local.set $out (i32.add (local.get $out) (i32.const 8)))
        (br $lp)
      )
    )
  )

  (func (export "dcos_batch") (param $in i32) (param $out i32) (param $n i32)
    (local $end i32)
    (local.set $end (i32.add (local.get $in) (i32.shl (local.get $n) (i32.const 3))))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_u (local.get $in) (local.get $end)))
        (f64.store (local.get $out) (call $dcos (f64.load (local.get $in))))
        (local.set $in (i32.add (local.get $in) (i32.const 8)))
        (local.set $out (i32.add (local.get $out) (i32.const 8)))
        (br $lp)
      )
    )
  )

  (func (export "dtan_batch") (param $in i32) (param $out i32) (param $n i32)
    (local $end i32)
    (local.set $end (i32.add (local.get $in) (i32.shl (local.get $n) (i32.const 3))))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_u (local.get $in) (local.get $end)))
        (f64.store (local.get $out) (call $dtan (f64.load (local.get $in))))
        (local.set $in (i32.add (local.get $in) (i32.const 8)))
        (local.set $out (i32.add (local.get $out) (i32.const 8)))
        (br $lp)
      )
    )
  )
)

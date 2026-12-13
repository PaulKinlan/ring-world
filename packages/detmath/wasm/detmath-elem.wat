;; @arcward/detmath elementary WebAssembly module: dexp, dlog, dhypot, datan, datan2
;; plus bulk Float64Array entry points in linear memory.
;;
;; Bit-for-bit translation of the verified fdlibm / musl algorithms in packages/detmath/src/:
;; - exp.ts, log.ts, atan.ts (FreeBSD msun / fdlibm, Sun Microsystems notice preserved)
;; - hypot.ts (musl hypot.c, MIT licence)
;; - bits.ts (musl scalbn)
;;
;; Strictly <= 4,096 bytes when compiled so synchronous `new WebAssembly.Module` succeeds
;; on browser main threads, Web Workers, and Node without async init.

(module
  ;; Bounded 2 pages (128 KiB static cap) for bulk Float64Array batches (up to 4096 f64s per buffer).
  (memory (export "mem") 2 2)

  ;; ---- IEEE 754 bit helpers ----

  (func $high_word (param $x f64) (result i32)
    (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32)))
  )

  (func $low_word (param $x f64) (result i32)
    (i32.wrap_i64 (i64.reinterpret_f64 (local.get $x)))
  )

  (func $pow2_normal (param $k i32) (result f64)
    (f64.reinterpret_i64
      (i64.shl (i64.extend_i32_u (i32.add (local.get $k) (i32.const 1023))) (i64.const 52))
    )
  )

  (func $scalbn (param $y f64) (param $n i32) (result f64)
    (if (i32.and (i32.ge_s (local.get $n) (i32.const -1022)) (i32.le_s (local.get $n) (i32.const 1023)))
      (then (return (f64.mul (local.get $y) (call $pow2_normal (local.get $n)))))
    )
    (if (i32.gt_s (local.get $n) (i32.const 1023))
      (then
        (local.set $y (f64.mul (local.get $y) (f64.const 0x1p+1023)))
        (local.set $n (i32.sub (local.get $n) (i32.const 1023)))
        (if (i32.gt_s (local.get $n) (i32.const 1023))
          (then
            (local.set $y (f64.mul (local.get $y) (f64.const 0x1p+1023)))
            (local.set $n (i32.sub (local.get $n) (i32.const 1023)))
            (if (i32.gt_s (local.get $n) (i32.const 1023))
              (then (local.set $n (i32.const 1023)))
            )
          )
        )
      )
      (else
        (local.set $y (f64.mul (local.get $y) (f64.const 0x1p-969)))
        (local.set $n (i32.add (local.get $n) (i32.const 969)))
        (if (i32.lt_s (local.get $n) (i32.const -1022))
          (then
            (local.set $y (f64.mul (local.get $y) (f64.const 0x1p-969)))
            (local.set $n (i32.add (local.get $n) (i32.const 969)))
            (if (i32.lt_s (local.get $n) (i32.const -1022))
              (then (local.set $n (i32.const -1022)))
            )
          )
        )
      )
    )
    (f64.mul (local.get $y) (call $pow2_normal (local.get $n)))
  )

  ;; ---- dexp (fdlibm e_exp.c) ----

  (func $dexp (export "dexp") (param $x f64) (result f64)
    (local $hx0 i32)
    (local $neg i32)
    (local $hx i32)
    (local $hi f64)
    (local $lo f64)
    (local $k i32)
    (local $t f64)
    (local $c f64)
    (local $y f64)

    (local.set $hx0 (call $high_word (local.get $x)))
    (local.set $neg (i32.lt_s (local.get $hx0) (i32.const 0)))
    (local.set $hx (i32.and (local.get $hx0) (i32.const 0x7fffffff)))

    (if (i32.ge_s (local.get $hx) (i32.const 0x40862e42))
      (then
        (if (i32.ge_s (local.get $hx) (i32.const 0x7ff00000))
          (then
            (if (f64.ne (local.get $x) (local.get $x)) (then (return (local.get $x))))
            (return (select (f64.const 0.0) (local.get $x) (local.get $neg)))
          )
        )
        (if (f64.gt (local.get $x) (f64.const 0x1.62e42fefa39efp+9)) (then (return (f64.const inf))))
        (if (f64.lt (local.get $x) (f64.const -0x1.74910d52d3051p+9)) (then (return (f64.const 0.0))))
      )
    )

    (if (i32.gt_s (local.get $hx) (i32.const 0x3fd62e42))
      (then
        (if (i32.lt_s (local.get $hx) (i32.const 0x3ff0a2b2))
          (then
            (if (local.get $neg)
              (then
                (local.set $hi (f64.add (local.get $x) (f64.const 0x1.62e42fee00000p-1)))
                (local.set $lo (f64.const -0x1.a39ef35793c76p-33))
                (local.set $k (i32.const -1))
              )
              (else
                (local.set $hi (f64.sub (local.get $x) (f64.const 0x1.62e42fee00000p-1)))
                (local.set $lo (f64.const 0x1.a39ef35793c76p-33))
                (local.set $k (i32.const 1))
              )
            )
          )
          (else
            (local.set $k
              (i32.trunc_f64_s
                (f64.add
                  (f64.mul (f64.const 0x1.71547652b82fep+0) (local.get $x))
                  (select (f64.const -0.5) (f64.const 0.5) (local.get $neg))
                )
              )
            )
            (local.set $hi (f64.sub (local.get $x) (f64.mul (f64.convert_i32_s (local.get $k)) (f64.const 0x1.62e42fee00000p-1))))
            (local.set $lo (f64.mul (f64.convert_i32_s (local.get $k)) (f64.const 0x1.a39ef35793c76p-33)))
          )
        )
        (local.set $x (f64.sub (local.get $hi) (local.get $lo)))
      )
      (else
        (if (i32.lt_s (local.get $hx) (i32.const 0x3e300000))
          (then (return (f64.add (f64.const 1.0) (local.get $x))))
        )
      )
    )

    (local.set $t (f64.mul (local.get $x) (local.get $x)))
    (local.set $c
      (f64.sub
        (local.get $x)
        (f64.mul
          (local.get $t)
          (f64.add (f64.const 0x1.555555555553ep-3)
            (f64.mul (local.get $t)
              (f64.add (f64.const -0x1.6c16c16bebd93p-9)
                (f64.mul (local.get $t)
                  (f64.add (f64.const 0x1.1566aaf25de2cp-14)
                    (f64.mul (local.get $t)
                      (f64.add (f64.const -0x1.bbd41c5d26bf1p-20)
                        (f64.mul (local.get $t) (f64.const 0x1.6376972bea4d0p-25))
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
    (if (i32.eqz (local.get $k))
      (then
        (return
          (f64.sub
            (f64.const 1.0)
            (f64.sub
              (f64.div (f64.mul (local.get $x) (local.get $c)) (f64.sub (local.get $c) (f64.const 2.0)))
              (local.get $x)
            )
          )
        )
      )
    )
    (local.set $y
      (f64.sub
        (f64.const 1.0)
        (f64.sub
          (f64.sub
            (local.get $lo)
            (f64.div (f64.mul (local.get $x) (local.get $c)) (f64.sub (f64.const 2.0) (local.get $c)))
          )
          (local.get $hi)
        )
      )
    )
    (call $scalbn (local.get $y) (local.get $k))
  )

  ;; ---- dlog (fdlibm e_log.c) ----

  (func $dlog (export "dlog") (param $x f64) (result f64)
    (local $hx i32)
    (local $k i32)
    (local $e i32)
    (local $i i32)
    (local $f f64)
    (local $s f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $ii i32)
    (local $j i32)
    (local $t1 f64)
    (local $t2 f64)
    (local $hfsq f64)
    (local $dk f64)

    (local.set $hx (call $high_word (local.get $x)))
    (if (i32.lt_s (local.get $hx) (i32.const 0x00100000))
      (then
        (if (f64.eq (local.get $x) (f64.const 0.0)) (then (return (f64.const -inf))))
        (if (i32.eqz (f64.gt (local.get $x) (f64.const 0.0))) (then (return (f64.const nan))))
        (local.set $k (i32.const -54))
        (local.set $x (f64.mul (local.get $x) (f64.const 0x1.0000000000000p+54)))
        (local.set $hx (call $high_word (local.get $x)))
      )
    )
    (if (i32.ge_s (local.get $hx) (i32.const 0x7ff00000))
      (then (return (f64.add (local.get $x) (local.get $x))))
    )
    (local.set $e (i32.sub (i32.shr_s (local.get $hx) (i32.const 20)) (i32.const 1023)))
    (local.set $hx (i32.and (local.get $hx) (i32.const 0x000fffff)))
    (local.set $i (i32.and (i32.add (local.get $hx) (i32.const 0x95f64)) (i32.const 0x100000)))
    (local.set $e (i32.add (local.get $e) (i32.shr_s (local.get $i) (i32.const 20))))
    (local.set $x (call $scalbn (local.get $x) (i32.sub (i32.const 0) (local.get $e))))
    (local.set $k (i32.add (local.get $k) (local.get $e)))
    (local.set $f (f64.sub (local.get $x) (f64.const 1.0)))
    (local.set $dk (f64.convert_i32_s (local.get $k)))

    (if (i32.lt_s (i32.and (i32.const 0x000fffff) (i32.add (i32.const 2) (local.get $hx))) (i32.const 3))
      (then
        (if (f64.eq (local.get $f) (f64.const 0.0))
          (then
            (if (i32.eqz (local.get $k)) (then (return (f64.const 0.0))))
            (return
              (f64.add
                (f64.mul (local.get $dk) (f64.const 0x1.62e42fee00000p-1))
                (f64.mul (local.get $dk) (f64.const 0x1.a39ef35793c76p-33))
              )
            )
          )
        )
        (local.set $r
          (f64.mul
            (f64.mul (local.get $f) (local.get $f))
            (f64.sub (f64.const 0.5) (f64.mul (f64.const 0x1.5555555555555p-2) (local.get $f)))
          )
        )
        (if (i32.eqz (local.get $k)) (then (return (f64.sub (local.get $f) (local.get $r)))))
        (return
          (f64.sub
            (f64.mul (local.get $dk) (f64.const 0x1.62e42fee00000p-1))
            (f64.sub
              (f64.sub (local.get $r) (f64.mul (local.get $dk) (f64.const 0x1.a39ef35793c76p-33)))
              (local.get $f)
            )
          )
        )
      )
    )

    (local.set $s (f64.div (local.get $f) (f64.add (f64.const 2.0) (local.get $f))))
    (local.set $z (f64.mul (local.get $s) (local.get $s)))
    (local.set $ii (i32.sub (local.get $hx) (i32.const 0x6147a)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $j (i32.sub (i32.const 0x6b851) (local.get $hx)))
    (local.set $t1
      (f64.mul (local.get $w)
        (f64.add (f64.const 0x1.999999997fa04p-2)
          (f64.mul (local.get $w)
            (f64.add (f64.const 0x1.c71c51d8e78afp-3)
              (f64.mul (local.get $w) (f64.const 0x1.39a09d078c69fp-3))
            )
          )
        )
      )
    )
    (local.set $t2
      (f64.mul (local.get $z)
        (f64.add (f64.const 0x1.5555555555593p-1)
          (f64.mul (local.get $w)
            (f64.add (f64.const 0x1.2492494229359p-2)
              (f64.mul (local.get $w)
                (f64.add (f64.const 0x1.7466496cb03dep-3)
                  (f64.mul (local.get $w) (f64.const 0x1.2f112df3e5244p-3))
                )
              )
            )
          )
        )
      )
    )
    (local.set $ii (i32.or (local.get $ii) (local.get $j)))
    (local.set $r (f64.add (local.get $t2) (local.get $t1)))
    (if (i32.gt_s (local.get $ii) (i32.const 0))
      (then
        (local.set $hfsq (f64.mul (f64.mul (f64.const 0.5) (local.get $f)) (local.get $f)))
        (if (i32.eqz (local.get $k))
          (then
            (return
              (f64.sub
                (local.get $f)
                (f64.sub (local.get $hfsq) (f64.mul (local.get $s) (f64.add (local.get $hfsq) (local.get $r))))
              )
            )
          )
        )
        (return
          (f64.sub
            (f64.mul (local.get $dk) (f64.const 0x1.62e42fee00000p-1))
            (f64.sub
              (f64.sub
                (local.get $hfsq)
                (f64.add
                  (f64.mul (local.get $s) (f64.add (local.get $hfsq) (local.get $r)))
                  (f64.mul (local.get $dk) (f64.const 0x1.a39ef35793c76p-33))
                )
              )
              (local.get $f)
            )
          )
        )
      )
    )
    (if (i32.eqz (local.get $k))
      (then (return (f64.sub (local.get $f) (f64.mul (local.get $s) (f64.sub (local.get $f) (local.get $r))))))
    )
    (f64.sub
      (f64.mul (local.get $dk) (f64.const 0x1.62e42fee00000p-1))
      (f64.sub
        (f64.sub
          (f64.mul (local.get $s) (f64.sub (local.get $f) (local.get $r)))
          (f64.mul (local.get $dk) (f64.const 0x1.a39ef35793c76p-33))
        )
        (local.get $f)
      )
    )
  )

  ;; ---- dhypot (musl hypot.c) ----

  (func $dhypot (export "dhypot") (param $xIn f64) (param $yIn f64) (result f64)
    (local $x f64)
    (local $y f64)
    (local $t f64)
    (local $ex i32)
    (local $ey i32)
    (local $z f64)
    (local $c f64)
    (local $h f64)
    (local $l f64)
    (local $hx f64)
    (local $lx f64)
    (local $hy f64)
    (local $ly f64)

    (local.set $x (f64.abs (local.get $xIn)))
    (local.set $y (f64.abs (local.get $yIn)))
    (if (i32.or (f64.eq (local.get $x) (f64.const inf)) (f64.eq (local.get $y) (f64.const inf)))
      (then (return (f64.const inf)))
    )
    (if (i32.or (f64.ne (local.get $x) (local.get $x)) (f64.ne (local.get $y) (local.get $y)))
      (then (return (f64.const nan)))
    )
    (if (f64.lt (local.get $x) (local.get $y))
      (then
        (local.set $t (local.get $x))
        (local.set $x (local.get $y))
        (local.set $y (local.get $t))
      )
    )
    (if (f64.eq (local.get $y) (f64.const 0.0)) (then (return (local.get $x))))
    (local.set $ex (i32.shr_s (call $high_word (local.get $x)) (i32.const 20)))
    (local.set $ey (i32.shr_s (call $high_word (local.get $y)) (i32.const 20)))
    (if (i32.gt_s (i32.sub (local.get $ex) (local.get $ey)) (i32.const 64))
      (then (return (f64.add (local.get $x) (local.get $y))))
    )
    (local.set $z (f64.const 1.0))
    (if (i32.gt_s (local.get $ex) (i32.const 1533))
      (then
        (local.set $z (f64.const 0x1.0000000000000p+700))
        (local.set $x (f64.mul (local.get $x) (f64.const 0x1.0000000000000p-700)))
        (local.set $y (f64.mul (local.get $y) (f64.const 0x1.0000000000000p-700)))
      )
      (else
        (if (i32.lt_s (local.get $ey) (i32.const 573))
          (then
            (local.set $z (f64.const 0x1.0000000000000p-700))
            (local.set $x (f64.mul (local.get $x) (f64.const 0x1.0000000000000p+700)))
            (local.set $y (f64.mul (local.get $y) (f64.const 0x1.0000000000000p+700)))
          )
        )
      )
    )
    (local.set $c (f64.mul (local.get $x) (f64.const 134217729.0)))
    (local.set $h (f64.add (f64.sub (local.get $x) (local.get $c)) (local.get $c)))
    (local.set $l (f64.sub (local.get $x) (local.get $h)))
    (local.set $hx (f64.mul (local.get $x) (local.get $x)))
    (local.set $lx
      (f64.add
        (f64.add
          (f64.sub (f64.mul (local.get $h) (local.get $h)) (local.get $hx))
          (f64.mul (f64.mul (f64.const 2.0) (local.get $h)) (local.get $l))
        )
        (f64.mul (local.get $l) (local.get $l))
      )
    )
    (local.set $c (f64.mul (local.get $y) (f64.const 134217729.0)))
    (local.set $h (f64.add (f64.sub (local.get $y) (local.get $c)) (local.get $c)))
    (local.set $l (f64.sub (local.get $y) (local.get $h)))
    (local.set $hy (f64.mul (local.get $y) (local.get $y)))
    (local.set $ly
      (f64.add
        (f64.add
          (f64.sub (f64.mul (local.get $h) (local.get $h)) (local.get $hy))
          (f64.mul (f64.mul (f64.const 2.0) (local.get $h)) (local.get $l))
        )
        (f64.mul (local.get $l) (local.get $l))
      )
    )
    (f64.mul
      (local.get $z)
      (f64.sqrt
        (f64.add
          (f64.add (f64.add (local.get $ly) (local.get $lx)) (local.get $hy))
          (local.get $hx)
        )
      )
    )
  )

  ;; ---- datan & datan2 (fdlibm s_atan.c, e_atan2.c) ----

  (func $datan (export "datan") (param $x f64) (result f64)
    (local $hx i32)
    (local $ix i32)
    (local $id i32)
    (local $z f64)
    (local $w f64)
    (local $s1 f64)
    (local $s2 f64)
    (local $hi f64)
    (local $lo f64)
    (local $r f64)

    (local.set $hx (call $high_word (local.get $x)))
    (local.set $ix (i32.and (local.get $hx) (i32.const 0x7fffffff)))
    (if (i32.ge_s (local.get $ix) (i32.const 0x44100000))
      (then
        (if (f64.ne (local.get $x) (local.get $x)) (then (return (local.get $x))))
        (if (i32.gt_s (local.get $hx) (i32.const 0))
          (then (return (f64.add (f64.const 0x1.921fb54442d18p+0) (f64.const 0x1.1a62633145c07p-54))))
          (else (return (f64.sub (f64.const -0x1.921fb54442d18p+0) (f64.const 0x1.1a62633145c07p-54))))
        )
      )
    )
    (if (i32.lt_s (local.get $ix) (i32.const 0x3fdc0000))
      (then
        (if (i32.lt_s (local.get $ix) (i32.const 0x3e400000)) (then (return (local.get $x))))
        (local.set $id (i32.const -1))
      )
      (else
        (local.set $x (f64.abs (local.get $x)))
        (if (i32.lt_s (local.get $ix) (i32.const 0x3ff30000))
          (then
            (if (i32.lt_s (local.get $ix) (i32.const 0x3fe60000))
              (then
                (local.set $id (i32.const 0))
                (local.set $x
                  (f64.div
                    (f64.sub (f64.mul (f64.const 2.0) (local.get $x)) (f64.const 1.0))
                    (f64.add (f64.const 2.0) (local.get $x))
                  )
                )
              )
              (else
                (local.set $id (i32.const 1))
                (local.set $x
                  (f64.div
                    (f64.sub (local.get $x) (f64.const 1.0))
                    (f64.add (local.get $x) (f64.const 1.0))
                  )
                )
              )
            )
          )
          (else
            (if (i32.lt_s (local.get $ix) (i32.const 0x40038000))
              (then
                (local.set $id (i32.const 2))
                (local.set $x
                  (f64.div
                    (f64.sub (local.get $x) (f64.const 1.5))
                    (f64.add (f64.const 1.0) (f64.mul (f64.const 1.5) (local.get $x)))
                  )
                )
              )
              (else
                (local.set $id (i32.const 3))
                (local.set $x (f64.div (f64.const -1.0) (local.get $x)))
              )
            )
          )
        )
      )
    )
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $s1
      (f64.mul (local.get $z)
        (f64.add (f64.const 0x1.555555555550dp-2)
          (f64.mul (local.get $w)
            (f64.add (f64.const 0x1.24924920083ffp-3)
              (f64.mul (local.get $w)
                (f64.add (f64.const 0x1.745cdc54c206ep-4)
                  (f64.mul (local.get $w)
                    (f64.add (f64.const 0x1.10d66a0d03d51p-4)
                      (f64.mul (local.get $w)
                        (f64.add (f64.const 0x1.97b4b24760debp-5)
                          (f64.mul (local.get $w) (f64.const 0x1.0ad3ae322da11p-6))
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
    (local.set $s2
      (f64.mul (local.get $w)
        (f64.add (f64.const -0x1.999999998ebc4p-3)
          (f64.mul (local.get $w)
            (f64.add (f64.const -0x1.c71c6fe231671p-4)
              (f64.mul (local.get $w)
                (f64.add (f64.const -0x1.3b0f2af749a6dp-4)
                  (f64.mul (local.get $w)
                    (f64.add (f64.const -0x1.dde2d52defd9ap-5)
                      (f64.mul (local.get $w) (f64.const -0x1.2b4442c6a6c2fp-5))
                    )
                  )
                )
              )
            )
          )
        )
      )
    )
    (if (i32.lt_s (local.get $id) (i32.const 0))
      (then (return (f64.sub (local.get $x) (f64.mul (local.get $x) (f64.add (local.get $s1) (local.get $s2))))))
    )
    (if (i32.eqz (local.get $id))
      (then
        (local.set $hi (f64.const 0x1.dac670561bb4fp-2))
        (local.set $lo (f64.const 0x1.a2b7f222f65e2p-56))
      )
      (else
        (if (i32.eq (local.get $id) (i32.const 1))
          (then
            (local.set $hi (f64.const 0x1.921fb54442d18p-1))
            (local.set $lo (f64.const 0x1.1a62633145c07p-55))
          )
          (else
            (if (i32.eq (local.get $id) (i32.const 2))
              (then
                (local.set $hi (f64.const 0x1.f730bd281f69bp-1))
                (local.set $lo (f64.const 0x1.007887af0cbbdp-56))
              )
              (else
                (local.set $hi (f64.const 0x1.921fb54442d18p+0))
                (local.set $lo (f64.const 0x1.1a62633145c07p-54))
              )
            )
          )
        )
      )
    )
    (local.set $r
      (f64.sub
        (local.get $hi)
        (f64.sub
          (f64.sub (f64.mul (local.get $x) (f64.add (local.get $s1) (local.get $s2))) (local.get $lo))
          (local.get $x)
        )
      )
    )
    (select (f64.neg (local.get $r)) (local.get $r) (i32.lt_s (local.get $hx) (i32.const 0)))
  )

  (func $datan2 (export "datan2") (param $y f64) (param $x f64) (result f64)
    (local $hx i32)
    (local $lx i32)
    (local $hy i32)
    (local $ix i32)
    (local $iy i32)
    (local $m i32)
    (local $k i32)
    (local $z f64)

    (if (i32.or (f64.ne (local.get $x) (local.get $x)) (f64.ne (local.get $y) (local.get $y)))
      (then (return (f64.add (local.get $x) (local.get $y))))
    )
    (local.set $hx (call $high_word (local.get $x)))
    (local.set $lx (call $low_word (local.get $x)))
    (local.set $hy (call $high_word (local.get $y)))
    (local.set $ix (i32.and (local.get $hx) (i32.const 0x7fffffff)))
    (local.set $iy (i32.and (local.get $hy) (i32.const 0x7fffffff)))
    (if (i32.eqz (i32.or (i32.sub (local.get $hx) (i32.const 0x3ff00000)) (local.get $lx)))
      (then (return (call $datan (local.get $y))))
    )
    (local.set $m
      (i32.or
        (i32.and (i32.shr_u (local.get $hy) (i32.const 31)) (i32.const 1))
        (i32.and (i32.shr_u (local.get $hx) (i32.const 30)) (i32.const 2))
      )
    )
    (if (f64.eq (local.get $y) (f64.const 0.0))
      (then
        (if (i32.lt_u (local.get $m) (i32.const 2)) (then (return (local.get $y))))
        (if (i32.eq (local.get $m) (i32.const 2)) (then (return (f64.const 0x1.921fb54442d18p+1))))
        (return (f64.const -0x1.921fb54442d18p+1))
      )
    )
    (if (f64.eq (local.get $x) (f64.const 0.0))
      (then
        (return
          (select
            (f64.const -0x1.921fb54442d18p+0)
            (f64.const 0x1.921fb54442d18p+0)
            (i32.lt_s (local.get $hy) (i32.const 0))
          )
        )
      )
    )
    (if (i32.eq (local.get $ix) (i32.const 0x7ff00000))
      (then
        (if (i32.eq (local.get $iy) (i32.const 0x7ff00000))
          (then
            (if (i32.eqz (local.get $m)) (then (return (f64.const 0x1.921fb54442d18p-1))))
            (if (i32.eq (local.get $m) (i32.const 1)) (then (return (f64.const -0x1.921fb54442d18p-1))))
            (if (i32.eq (local.get $m) (i32.const 2)) (then (return (f64.mul (f64.const 3.0) (f64.const 0x1.921fb54442d18p-1)))))
            (return (f64.mul (f64.const -3.0) (f64.const 0x1.921fb54442d18p-1)))
          )
        )
        (if (i32.eqz (local.get $m)) (then (return (f64.const 0.0))))
        (if (i32.eq (local.get $m) (i32.const 1)) (then (return (f64.const -0.0))))
        (if (i32.eq (local.get $m) (i32.const 2)) (then (return (f64.const 0x1.921fb54442d18p+1))))
        (return (f64.const -0x1.921fb54442d18p+1))
      )
    )
    (if (i32.eq (local.get $iy) (i32.const 0x7ff00000))
      (then
        (return
          (select
            (f64.const -0x1.921fb54442d18p+0)
            (f64.const 0x1.921fb54442d18p+0)
            (i32.lt_s (local.get $hy) (i32.const 0))
          )
        )
      )
    )
    (local.set $k (i32.shr_s (i32.sub (local.get $iy) (local.get $ix)) (i32.const 20)))
    (if (i32.gt_s (local.get $k) (i32.const 60))
      (then
        (local.set $z (f64.add (f64.const 0x1.921fb54442d18p+0) (f64.mul (f64.const 0.5) (f64.const 0x1.1a62633145c07p-53))))
      )
      (else
        (if (i32.and (i32.lt_s (local.get $hx) (i32.const 0)) (i32.lt_s (local.get $k) (i32.const -60)))
          (then (local.set $z (f64.const 0.0)))
          (else (local.set $z (call $datan (f64.abs (f64.div (local.get $y) (local.get $x))))))
        )
      )
    )
    (if (i32.eqz (local.get $m)) (then (return (local.get $z))))
    (if (i32.eq (local.get $m) (i32.const 1)) (then (return (f64.neg (local.get $z)))))
    (if (i32.eq (local.get $m) (i32.const 2))
      (then (return (f64.sub (f64.const 0x1.921fb54442d18p+1) (f64.sub (local.get $z) (f64.const 0x1.1a62633145c07p-53)))))
    )
    (f64.sub (f64.sub (local.get $z) (f64.const 0x1.1a62633145c07p-53)) (f64.const 0x1.921fb54442d18p+1))
  )

  ;; ---- Bulk loops ----

  (func (export "dexp_batch") (param $in i32) (param $out i32) (param $n i32)
    (local $end i32)
    (local.set $end (i32.add (local.get $in) (i32.shl (local.get $n) (i32.const 3))))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_u (local.get $in) (local.get $end)))
        (f64.store (local.get $out) (call $dexp (f64.load (local.get $in))))
        (local.set $in (i32.add (local.get $in) (i32.const 8)))
        (local.set $out (i32.add (local.get $out) (i32.const 8)))
        (br $lp)
      )
    )
  )

  (func (export "dlog_batch") (param $in i32) (param $out i32) (param $n i32)
    (local $end i32)
    (local.set $end (i32.add (local.get $in) (i32.shl (local.get $n) (i32.const 3))))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_u (local.get $in) (local.get $end)))
        (f64.store (local.get $out) (call $dlog (f64.load (local.get $in))))
        (local.set $in (i32.add (local.get $in) (i32.const 8)))
        (local.set $out (i32.add (local.get $out) (i32.const 8)))
        (br $lp)
      )
    )
  )

  (func (export "datan2_batch") (param $inY i32) (param $inX i32) (param $out i32) (param $n i32)
    (local $end i32)
    (local.set $end (i32.add (local.get $inY) (i32.shl (local.get $n) (i32.const 3))))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_u (local.get $inY) (local.get $end)))
        (f64.store (local.get $out) (call $datan2 (f64.load (local.get $inY)) (f64.load (local.get $inX))))
        (local.set $inY (i32.add (local.get $inY) (i32.const 8)))
        (local.set $inX (i32.add (local.get $inX) (i32.const 8)))
        (local.set $out (i32.add (local.get $out) (i32.const 8)))
        (br $lp)
      )
    )
  )
)

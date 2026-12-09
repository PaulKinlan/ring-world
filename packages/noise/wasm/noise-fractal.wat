;; Hand-written WebAssembly (WAT) core fractal & batch kernel for @arcward/noise (#1093).
;; Strictly <= 4,096 bytes for synchronous `new WebAssembly.Module` compilation.
;;
;; Exports shared linear memory (`mem`, 3 pages = 196,608 B), shared deterministic
;; helpers (`hash_lane`, `to_i32_slow`, `wrap`, `setup_octaves`), and fully-inlined
;; scalar-register `eval_fractal` and `eval_batch` kernels (zero GPR<->SIMD domain
;; crossings, native `i32.rotl` xxHash32, inline fast-path `ToInt32`).

(module
  (memory (export "mem") 3)

  ;; ---------------------------------------------------------------------------
  ;; Shared helpers exported to noise-tile.wasm (zero code duplication)
  ;; ---------------------------------------------------------------------------
  (func $hash_lane (export "hash_lane") (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d)))
        (i32.const 17))
      (i32.const 0x27d4eb2f))
  )

  (func $hash_y (param $h i32) (param $y i32) (result i32)
    (local $x i32)
    (local.set $x
      (i32.mul
        (i32.rotl
          (i32.add (local.get $h) (i32.mul (local.get $y) (i32.const 0xc2b2ae3d)))
          (i32.const 17))
        (i32.const 0x27d4eb2f)))
    (local.set $x (i32.mul (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))) (i32.const 0x85ebca77)))
    (local.set $x (i32.mul (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 13))) (i32.const 0xc2b2ae3d)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16)))
  )

  (func $seed_starts_ptr (param $seed32 i32) (result i32)
    (local $slot i32) (local $slot4 i32) (local $base i32)
    (local $i i32) (local $h0 i32) (local $oct_seed i32)

    (local.set $slot (i32.shr_u (i32.mul (local.get $seed32) (i32.const 0x9e3779b1)) (i32.const 24)))
    (local.set $slot4 (i32.shl (local.get $slot) (i32.const 2)))
    (local.set $base (i32.add (i32.const 8192) (i32.shl (local.get $slot) (i32.const 7))))

    (if (i32.and
          (i32.eq (i32.load8_u offset=5120 (local.get $slot)) (i32.const 1))
          (i32.eq (i32.load offset=4096 (local.get $slot4)) (local.get $seed32)))
      (then (return (local.get $base))))

    (local.set $h0 (i32.add (local.get $seed32) (i32.const 0x165667b9)))
    (local.set $i (i32.const 0))
    (loop $fill
      (local.set $oct_seed
        (call $hash_y (call $hash_lane (local.get $h0) (local.get $i)) (i32.const 0x6f637476)))
      (i32.store
        (i32.add (local.get $base) (i32.shl (local.get $i) (i32.const 2)))
        (i32.add (local.get $oct_seed) (i32.const 0x165667b9)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $fill (i32.lt_u (local.get $i) (i32.const 32)))
    )
    (i32.store offset=4096 (local.get $slot4) (local.get $seed32))
    (i32.store8 offset=5120 (local.get $slot) (i32.const 1))
    (local.get $base)
  )

  ;; Cold ToInt32 slow path for |f| >= 2^31, NaN, or +/-Inf.
  (func $to_i32_slow (export "to_i32_slow") (param $f f64) (result i32)
    (local $bits i64) (local $exp i32) (local $m i64)
    (if (i32.and
          (f64.ge (local.get $f) (f64.const -9223372036854775808.0))
          (f64.lt (local.get $f) (f64.const 9223372036854775808.0)))
      (then (return (i32.wrap_i64 (i64.trunc_f64_s (local.get $f))))))
    (local.set $bits (i64.reinterpret_f64 (local.get $f)))
    (local.set $exp (i32.sub (i32.and (i32.wrap_i64 (i64.shr_u (local.get $bits) (i64.const 52))) (i32.const 0x7ff)) (i32.const 1023)))
    (if (i32.ge_s (local.get $exp) (i32.const 84)) (then (return (i32.const 0))))
    (local.set $m
      (i64.shl
        (i64.or (i64.and (local.get $bits) (i64.const 0x000fffffffffffff)) (i64.const 0x0010000000000000))
        (i64.extend_i32_u (i32.sub (local.get $exp) (i32.const 52)))))
    (if (i64.lt_s (local.get $bits) (i64.const 0))
      (then (return (i32.sub (i32.const 0) (i32.wrap_i64 (local.get $m))))))
    (i32.wrap_i64 (local.get $m))
  )

  ;; Exact wrap(x, period) matching packages/noise/src/lattice.ts & floorMod.
  (func $wrap (export "wrap") (param $x f64) (param $period f64) (result f64)
    (local $k f64) (local $r f64) (local $bits i64)
    (local $shift i32) (local $p i64) (local $rem i64)

    (if (f64.eq (local.get $period) (f64.const 0.0)) (then (return (local.get $x))))
    (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $period)))
      (then (return (f64.add (local.get $x) (f64.const 0.0)))))

    (if (i32.and
          (i32.and
            (f64.gt (local.get $x) (f64.const -4503599627370496.0))
            (f64.lt (local.get $x) (f64.const 4503599627370496.0)))
          (f64.le (local.get $period) (f64.const 2147483648.0)))
      (then
        (local.set $k (f64.floor (f64.div (local.get $x) (local.get $period))))
        (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $k) (local.get $period))))
        (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $period)))))
        (if (f64.ge (local.get $r) (local.get $period)) (then (local.set $r (f64.sub (local.get $r) (local.get $period)))))
        (return (f64.add (local.get $r) (f64.const 0.0)))))

    (if (i32.or (f64.ne (local.get $x) (local.get $x)) (f64.eq (f64.abs (local.get $x)) (f64.const inf)))
      (then (return (f64.const nan))))

    (if (i32.and
          (f64.gt (local.get $x) (f64.const -4503599627370496.0))
          (f64.lt (local.get $x) (f64.const 4503599627370496.0)))
      (then
        (local.set $r (local.get $x))
        (if (f64.lt (local.get $r) (f64.const 0.0))
          (then
            (local.set $k (f64.ceil (f64.div (f64.neg (local.get $r)) (local.get $period))))
            (local.set $r (f64.add (local.get $r) (f64.mul (local.get $k) (local.get $period))))
            (if (f64.ge (local.get $r) (local.get $period)) (then (local.set $r (f64.const 0.0)))))
          (else
            (local.set $k (f64.floor (f64.div (local.get $r) (local.get $period))))
            (local.set $r (f64.sub (local.get $r) (f64.mul (local.get $k) (local.get $period))))
            (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $period)))))
            (if (f64.ge (local.get $r) (local.get $period)) (then (local.set $r (f64.sub (local.get $r) (local.get $period)))))))
        (return (f64.add (local.get $r) (f64.const 0.0)))))

    (local.set $bits (i64.reinterpret_f64 (local.get $x)))
    (local.set $shift (i32.sub (i32.and (i32.wrap_i64 (i64.shr_u (local.get $bits) (i64.const 52))) (i32.const 0x7ff)) (i32.const 1075)))
    (local.set $p (i64.trunc_f64_u (local.get $period)))
    (local.set $rem
      (i64.rem_u
        (i64.or (i64.and (local.get $bits) (i64.const 0x000fffffffffffff)) (i64.const 0x0010000000000000))
        (local.get $p)))
    (loop $mod_loop
      (if (i32.gt_s (local.get $shift) (i32.const 0))
        (then
          (local.set $rem (i64.shl (local.get $rem) (i64.const 1)))
          (if (i64.ge_u (local.get $rem) (local.get $p)) (then (local.set $rem (i64.sub (local.get $rem) (local.get $p)))))
          (local.set $shift (i32.sub (local.get $shift) (i32.const 1)))
          (br $mod_loop)))
    )
    (if (i32.and (i64.lt_s (local.get $bits) (i64.const 0)) (i64.ne (local.get $rem) (i64.const 0)))
      (then (local.set $rem (i64.sub (local.get $p) (local.get $rem)))))
    (f64.convert_i64_u (local.get $rem))
  )

  (func $setup_octaves (export "setup_octaves")
    (param $seed32 i32) (param $octaves i32) (param $gain f64) (param $px f64) (param $py f64)
    (result f64)
    (local $starts_ptr i32) (local $i i32) (local $off8 i32) (local $off4 i32)
    (local $amp f64) (local $norm f64)
    (local.set $starts_ptr (call $seed_starts_ptr (local.get $seed32)))
    (local.set $amp (f64.const 1.0))
    (local.set $norm (f64.const 0.0))
    (local.set $i (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $i) (local.get $octaves)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (f64.store offset=5376 (local.get $off8) (local.get $amp))
        (f64.store offset=5632 (local.get $off8) (local.get $px))
        (f64.store offset=5888 (local.get $off8) (local.get $py))
        (i32.store offset=7168 (local.get $off4) (i32.load (i32.add (local.get $starts_ptr) (local.get $off4))))
        (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $py (f64.mul (local.get $py) (f64.const 2.0)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $norm)
  )

  ;; ---------------------------------------------------------------------------
  ;; Export 1: Scalar fbm2 (ridged=0) / ridged2 (ridged=1) — pure inline scalar
  ;; ---------------------------------------------------------------------------
  (func (export "eval_fractal")
    (param $seed32 i32) (param $x f64) (param $y f64)
    (param $octaves i32) (param $gain f64) (param $px f64) (param $py f64)
    (param $start i32) (param $end i32) (param $ridged i32)
    (result f64)

    (local $norm f64) (local $amp f64) (local $s f64)
    (local $i i32) (local $starts_ptr i32)
    (local $fx f64) (local $fy f64) (local $tx f64) (local $ty f64) (local $x1 f64) (local $y1 f64)
    (local $h0 i32) (local $hx0 i32) (local $hx1 i32) (local $iy0 i32) (local $iy1 i32)
    (local $a00 i32) (local $a10 i32) (local $a01 i32) (local $a11 i32)
    (local $sx f64) (local $sy f64)
    (local $d00 f64) (local $d10 f64) (local $d01 f64) (local $d11 f64)
    (local $u f64) (local $v f64) (local $a f64) (local $b f64) (local $n f64) (local $r f64)

    (local.set $x (call $wrap (local.get $x) (local.get $px)))
    (local.set $y (call $wrap (local.get $y) (local.get $py)))
    (local.set $norm (f64.const 0.0))
    (local.set $amp (f64.const 1.0))
    (local.set $i (i32.const 0))
    (block $done_pre
      (loop $pre
        (br_if $done_pre (i32.ge_s (local.get $i) (local.get $start)))
        (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $x (f64.mul (local.get $x) (f64.const 2.0)))
        (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $py (f64.mul (local.get $py) (f64.const 2.0)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $pre)
      )
    )

    (local.set $starts_ptr (call $seed_starts_ptr (local.get $seed32)))
    (local.set $s (f64.const 0.0))
    (block $done_oct
      (loop $oct
        (br_if $done_oct (i32.ge_s (local.get $i) (local.get $end)))
        (local.set $fx (f64.floor (local.get $x)))
        (local.set $fy (f64.floor (local.get $y)))
        (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
        (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
        (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
        (local.set $y1 (f64.add (local.get $fy) (f64.const 1.0)))
        (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
        (if (f64.eq (local.get $y1) (local.get $py)) (then (local.set $y1 (f64.const 0.0))))

        (local.set $h0 (i32.load (i32.add (local.get $starts_ptr) (i32.shl (local.get $i) (i32.const 2)))))
        (local.set $hx0
          (i32.mul (i32.rotl (i32.add (local.get $h0)
            (i32.mul
              (if (result i32)
                (i32.and (f64.ge (local.get $fx) (f64.const -2147483648.0)) (f64.lt (local.get $fx) (f64.const 2147483648.0)))
                (then (i32.trunc_f64_s (local.get $fx)))
                (else (call $to_i32_slow (local.get $fx))))
              (i32.const 0xc2b2ae3d))) (i32.const 17)) (i32.const 0x27d4eb2f)))
        (local.set $hx1
          (i32.mul (i32.rotl (i32.add (local.get $h0)
            (i32.mul
              (if (result i32)
                (i32.and (f64.ge (local.get $x1) (f64.const -2147483648.0)) (f64.lt (local.get $x1) (f64.const 2147483648.0)))
                (then (i32.trunc_f64_s (local.get $x1)))
                (else (call $to_i32_slow (local.get $x1))))
              (i32.const 0xc2b2ae3d))) (i32.const 17)) (i32.const 0x27d4eb2f)))
        (local.set $iy0
          (if (result i32)
            (i32.and (f64.ge (local.get $fy) (f64.const -2147483648.0)) (f64.lt (local.get $fy) (f64.const 2147483648.0)))
            (then (i32.trunc_f64_s (local.get $fy)))
            (else (call $to_i32_slow (local.get $fy)))))
        (local.set $iy1
          (if (result i32)
            (i32.and (f64.ge (local.get $y1) (f64.const -2147483648.0)) (f64.lt (local.get $y1) (f64.const 2147483648.0)))
            (then (i32.trunc_f64_s (local.get $y1)))
            (else (call $to_i32_slow (local.get $y1)))))

        (local.set $a00 (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $iy0)) (i32.const 24)) (i32.const 4)))
        (local.set $a10 (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $iy0)) (i32.const 24)) (i32.const 4)))
        (local.set $a01 (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $iy1)) (i32.const 24)) (i32.const 4)))
        (local.set $a11 (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $iy1)) (i32.const 24)) (i32.const 4)))

        (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
        (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
        (local.set $d00 (f64.add (f64.mul (f64.load (local.get $a00)) (local.get $tx)) (f64.mul (f64.load offset=8 (local.get $a00)) (local.get $ty))))
        (local.set $d10 (f64.add (f64.mul (f64.load (local.get $a10)) (local.get $sx)) (f64.mul (f64.load offset=8 (local.get $a10)) (local.get $ty))))
        (local.set $d01 (f64.add (f64.mul (f64.load (local.get $a01)) (local.get $tx)) (f64.mul (f64.load offset=8 (local.get $a01)) (local.get $sy))))
        (local.set $d11 (f64.add (f64.mul (f64.load (local.get $a11)) (local.get $sx)) (f64.mul (f64.load offset=8 (local.get $a11)) (local.get $sy))))

        (local.set $u (f64.mul (f64.mul (f64.mul (local.get $tx) (local.get $tx)) (local.get $tx)) (f64.add (f64.mul (local.get $tx) (f64.sub (f64.mul (local.get $tx) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
        (local.set $v (f64.mul (f64.mul (f64.mul (local.get $ty) (local.get $ty)) (local.get $ty)) (f64.add (f64.mul (local.get $ty) (f64.sub (f64.mul (local.get $ty) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
        (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
        (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
        (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))

        (if (local.get $ridged)
          (then
            (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
            (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))))
        (local.set $s (f64.add (local.get $s) (f64.mul (local.get $amp) (local.get $n))))
        (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $x (f64.mul (local.get $x) (f64.const 2.0)))
        (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $py (f64.mul (local.get $py) (f64.const 2.0)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $oct)
      )
    )

    (block $done_post
      (loop $post
        (br_if $done_post (i32.ge_s (local.get $i) (local.get $octaves)))
        (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $post)
      )
    )
    (local.set $n (f64.div (local.get $s) (local.get $norm)))
    (if (f64.lt (local.get $n) (f64.const -1.0)) (then (return (f64.const -1.0))))
    (if (f64.gt (local.get $n) (f64.const 1.0)) (then (return (f64.const 1.0))))
    (local.get $n)
  )

  ;; ---------------------------------------------------------------------------
  ;; Export 2: Arbitrary-coordinate bulk batch kernel — pure inline scalar
  ;; ---------------------------------------------------------------------------
  (func (export "eval_batch")
    (param $seed32 i32) (param $x_ptr i32) (param $y_ptr i32) (param $out_ptr i32) (param $n i32)
    (param $octaves i32) (param $gain f64) (param $first_px f64) (param $first_py f64)
    (param $start i32) (param $end i32) (param $ridged i32)
    (local $norm f64) (local $k i32) (local $off i32) (local $i i32)
    (local $off8 i32) (local $off4 i32)
    (local $x f64) (local $y f64) (local $s f64)
    (local $fx f64) (local $fy f64) (local $tx f64) (local $ty f64) (local $x1 f64) (local $y1 f64)
    (local $h0 i32) (local $hx0 i32) (local $hx1 i32) (local $iy0 i32) (local $iy1 i32)
    (local $a00 i32) (local $a10 i32) (local $a01 i32) (local $a11 i32)
    (local $t i32)
    (local $sx f64) (local $sy f64)
    (local $d00 f64) (local $d10 f64) (local $d01 f64) (local $d11 f64)
    (local $u f64) (local $v f64) (local $a f64) (local $b f64) (local $val f64) (local $r f64)

    (local.set $norm
      (call $setup_octaves (local.get $seed32) (local.get $octaves) (local.get $gain) (local.get $first_px) (local.get $first_py)))
    (local.set $k (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $k) (local.get $n)))
        (local.set $off (i32.shl (local.get $k) (i32.const 3)))
        (local.set $x (f64.load (i32.add (local.get $x_ptr) (local.get $off))))
        (if (f64.ne (local.get $first_px) (f64.const 0.0))
          (then
            (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $first_px)))
              (then (local.set $x (f64.add (local.get $x) (f64.const 0.0))))
              (else (local.set $x (call $wrap (local.get $x) (local.get $first_px)))))))
        (local.set $y (f64.load (i32.add (local.get $y_ptr) (local.get $off))))
        (if (f64.ne (local.get $first_py) (f64.const 0.0))
          (then
            (if (i32.and (f64.ge (local.get $y) (f64.const 0.0)) (f64.lt (local.get $y) (local.get $first_py)))
              (then (local.set $y (f64.add (local.get $y) (f64.const 0.0))))
              (else (local.set $y (call $wrap (local.get $y) (local.get $first_py)))))))
        (local.set $i (i32.const 0))
        (block $done_pre
          (loop $pre
            (br_if $done_pre (i32.ge_s (local.get $i) (local.get $start)))
            (local.set $x (f64.mul (local.get $x) (f64.const 2.0)))
            (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $pre)
          )
        )
        (local.set $s (f64.const 0.0))
        (block $done_oct
          (loop $oct
            (br_if $done_oct (i32.ge_s (local.get $i) (local.get $end)))
            (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
            (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (local.set $y1 (f64.add (local.get $fy) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (f64.load offset=5632 (local.get $off8))) (then (local.set $x1 (f64.const 0.0))))
            (if (f64.eq (local.get $y1) (f64.load offset=5888 (local.get $off8))) (then (local.set $y1 (f64.const 0.0))))

            (local.set $h0 (i32.load offset=7168 (local.get $off4)))
            (local.set $hx0
              (i32.mul (i32.rotl (i32.add (local.get $h0)
                (i32.mul
                  (if (result i32)
                    (i32.and (f64.ge (local.get $fx) (f64.const -2147483648.0)) (f64.lt (local.get $fx) (f64.const 2147483648.0)))
                    (then (i32.trunc_f64_s (local.get $fx)))
                    (else (call $to_i32_slow (local.get $fx))))
                  (i32.const 0xc2b2ae3d))) (i32.const 17)) (i32.const 0x27d4eb2f)))
            (local.set $hx1
              (i32.mul (i32.rotl (i32.add (local.get $h0)
                (i32.mul
                  (if (result i32)
                    (i32.and (f64.ge (local.get $x1) (f64.const -2147483648.0)) (f64.lt (local.get $x1) (f64.const 2147483648.0)))
                    (then (i32.trunc_f64_s (local.get $x1)))
                    (else (call $to_i32_slow (local.get $x1))))
                  (i32.const 0xc2b2ae3d))) (i32.const 17)) (i32.const 0x27d4eb2f)))
            (local.set $iy0
              (i32.mul
                (if (result i32)
                  (i32.and (f64.ge (local.get $fy) (f64.const -2147483648.0)) (f64.lt (local.get $fy) (f64.const 2147483648.0)))
                  (then (i32.trunc_f64_s (local.get $fy)))
                  (else (call $to_i32_slow (local.get $fy))))
                (i32.const 0xc2b2ae3d)))
            (local.set $iy1
              (i32.mul
                (if (result i32)
                  (i32.and (f64.ge (local.get $y1) (f64.const -2147483648.0)) (f64.lt (local.get $y1) (f64.const 2147483648.0)))
                  (then (i32.trunc_f64_s (local.get $y1)))
                  (else (call $to_i32_slow (local.get $y1))))
                (i32.const 0xc2b2ae3d)))

            ;; Inline all 4 hash_y finalisers (zero calls in the hot inner octave loop!).
            (local.set $t (i32.mul (i32.rotl (i32.add (local.get $hx0) (local.get $iy0)) (i32.const 17)) (i32.const 0x27d4eb2f)))
            (local.set $t (i32.mul (i32.xor (local.get $t) (i32.shr_u (local.get $t) (i32.const 15))) (i32.const 0x85ebca77)))
            (local.set $t (i32.mul (i32.xor (local.get $t) (i32.shr_u (local.get $t) (i32.const 13))) (i32.const 0xc2b2ae3d)))
            (local.set $a00 (i32.shl (i32.shr_u (i32.xor (local.get $t) (i32.shr_u (local.get $t) (i32.const 16))) (i32.const 24)) (i32.const 4)))

            (local.set $t (i32.mul (i32.rotl (i32.add (local.get $hx1) (local.get $iy0)) (i32.const 17)) (i32.const 0x27d4eb2f)))
            (local.set $t (i32.mul (i32.xor (local.get $t) (i32.shr_u (local.get $t) (i32.const 15))) (i32.const 0x85ebca77)))
            (local.set $t (i32.mul (i32.xor (local.get $t) (i32.shr_u (local.get $t) (i32.const 13))) (i32.const 0xc2b2ae3d)))
            (local.set $a10 (i32.shl (i32.shr_u (i32.xor (local.get $t) (i32.shr_u (local.get $t) (i32.const 16))) (i32.const 24)) (i32.const 4)))

            (local.set $t (i32.mul (i32.rotl (i32.add (local.get $hx0) (local.get $iy1)) (i32.const 17)) (i32.const 0x27d4eb2f)))
            (local.set $t (i32.mul (i32.xor (local.get $t) (i32.shr_u (local.get $t) (i32.const 15))) (i32.const 0x85ebca77)))
            (local.set $t (i32.mul (i32.xor (local.get $t) (i32.shr_u (local.get $t) (i32.const 13))) (i32.const 0xc2b2ae3d)))
            (local.set $a01 (i32.shl (i32.shr_u (i32.xor (local.get $t) (i32.shr_u (local.get $t) (i32.const 16))) (i32.const 24)) (i32.const 4)))

            (local.set $t (i32.mul (i32.rotl (i32.add (local.get $hx1) (local.get $iy1)) (i32.const 17)) (i32.const 0x27d4eb2f)))
            (local.set $t (i32.mul (i32.xor (local.get $t) (i32.shr_u (local.get $t) (i32.const 15))) (i32.const 0x85ebca77)))
            (local.set $t (i32.mul (i32.xor (local.get $t) (i32.shr_u (local.get $t) (i32.const 13))) (i32.const 0xc2b2ae3d)))
            (local.set $a11 (i32.shl (i32.shr_u (i32.xor (local.get $t) (i32.shr_u (local.get $t) (i32.const 16))) (i32.const 24)) (i32.const 4)))

            (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $d00 (f64.add (f64.mul (f64.load (local.get $a00)) (local.get $tx)) (f64.mul (f64.load offset=8 (local.get $a00)) (local.get $ty))))
            (local.set $d10 (f64.add (f64.mul (f64.load (local.get $a10)) (local.get $sx)) (f64.mul (f64.load offset=8 (local.get $a10)) (local.get $ty))))
            (local.set $d01 (f64.add (f64.mul (f64.load (local.get $a01)) (local.get $tx)) (f64.mul (f64.load offset=8 (local.get $a01)) (local.get $sy))))
            (local.set $d11 (f64.add (f64.mul (f64.load (local.get $a11)) (local.get $sx)) (f64.mul (f64.load offset=8 (local.get $a11)) (local.get $sy))))

            (local.set $u (f64.mul (f64.mul (f64.mul (local.get $tx) (local.get $tx)) (local.get $tx)) (f64.add (f64.mul (local.get $tx) (f64.sub (f64.mul (local.get $tx) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
            (local.set $v (f64.mul (f64.mul (f64.mul (local.get $ty) (local.get $ty)) (local.get $ty)) (f64.add (f64.mul (local.get $ty) (f64.sub (f64.mul (local.get $ty) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
            (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
            (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
            (local.set $val (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))

            (if (local.get $ridged)
              (then
                (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $val))))
                (local.set $val (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))))
            (local.set $s (f64.add (local.get $s) (f64.mul (f64.load offset=5376 (local.get $off8)) (local.get $val))))
            (local.set $x (f64.mul (local.get $x) (f64.const 2.0)))
            (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $oct)
          )
        )
        (local.set $val (f64.div (local.get $s) (local.get $norm)))
        (if (f64.lt (local.get $val) (f64.const -1.0)) (then (local.set $val (f64.const -1.0))))
        (if (f64.gt (local.get $val) (f64.const 1.0)) (then (local.set $val (f64.const 1.0))))
        (f64.store (i32.add (local.get $out_ptr) (local.get $off)) (local.get $val))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $loop)
      )
    )
  )
)

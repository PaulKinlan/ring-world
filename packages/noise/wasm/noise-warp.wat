;; Zero-import <= 4,096 B WAT/WASM domain-warp kernel for @arcward/noise (#1093 / #736).
;; Fixed 5-page memory (327,680 B, fixed max pages), 0 imports, synchronous compilation.
;; - $eval_fbm_batch: single pure inline GPR/FPR FBM batch kernel shared by eval_warp,
;;   eval_warp_batch (3 passes), and fill_warp_tile final displaced octave pass.
;; - $fill_tile_one: SIMD column-hoisted row-coherent tile fill for dual displacement fields.
;;
;; Memory map (327,680 B):
;;   0..4095        GXY[256] (f64 gx, f64 gy)
;;   4096..4863     amp[32], px[32], py[32] (256 B each)
;;   5120..5503     starts0[32] (5120), startsX[32] (5248), startsY[32] (5376) (128 B each)
;;   5632..5679     scalar out [val, wx, wy] (5632..5655), seed cache [last_seed, has_seed] (5656..5663)
;;   8192..16383    axis_x[256] (8192), axis_y[256] (10240), wrap_x[256] (12288), wrap_y[256] (14336)
;;   16384..24575   col_tx[256] (16384), col_sx[256] (18432), col_u[256] (20480), col_hx0 (22528), col_hx1 (23552)
;;   24576..40959   col_g[256 * 8 f64] (64 B per column)
;;   65536..131071  bufX[8192]   (f64: input x -> warped wx)
;;   131072..196607 bufY[8192]   (f64: input y -> warped wy)
;;   196608..262143 bufOut[8192] (f64: final fbm2(seed32, wx, wy))
;;   262144..327679 bufTmp[8192] (f64: scratch displacement dy)

(module
  (memory (export "mem") 5 5)

  (func $hash_lane (param $h i32) (param $v i32) (result i32)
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

  (func $to_i32_slow (param $f f64) (result i32)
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

  (func $wrap (param $x f64) (param $period f64) (result f64)
    (local $k f64) (local $r f64) (local $bits i64)
    (local $shift i32) (local $p i64) (local $rem i64)
    (if (f64.eq (local.get $period) (f64.const 0.0))
      (then (return (f64.add (local.get $x) (f64.const 0.0)))))
    (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $period)))
      (then (return (f64.add (local.get $x) (f64.const 0.0)))))
    (if (i32.or (f64.ne (local.get $x) (local.get $x)) (f64.eq (f64.abs (local.get $x)) (f64.const inf)))
      (then (return (f64.const nan))))
    (if (i32.and
          (f64.gt (local.get $x) (f64.const -4503599627370496.0))
          (f64.lt (local.get $x) (f64.const 4503599627370496.0)))
      (then
        (if (f64.lt (local.get $x) (f64.const 0.0))
          (then
            (local.set $k (f64.ceil (f64.div (f64.neg (local.get $x)) (local.get $period))))
            (local.set $r (f64.add (local.get $x) (f64.mul (local.get $k) (local.get $period))))
            (if (f64.ge (local.get $r) (local.get $period)) (then (local.set $r (f64.const 0.0)))))
          (else
            (local.set $k (f64.floor (f64.div (local.get $x) (local.get $period))))
            (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $k) (local.get $period))))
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

  (func $clamp_unit (param $v f64) (result f64)
    (if (f64.lt (local.get $v) (f64.const -1.0)) (then (return (f64.const -1.0))))
    (if (f64.gt (local.get $v) (f64.const 1.0)) (then (return (f64.const 1.0))))
    (local.get $v)
  )

  (func $fill_starts (param $seed32 i32) (param $dst_ptr i32)
    (local $h0 i32) (local $i i32)
    (local.set $h0 (i32.add (local.get $seed32) (i32.const 0x165667b9)))
    (local.set $i (i32.const 0))
    (loop $L
      (i32.store
        (i32.add (local.get $dst_ptr) (i32.shl (local.get $i) (i32.const 2)))
        (i32.add (call $hash_y (call $hash_lane (local.get $h0) (local.get $i)) (i32.const 0x6f637476)) (i32.const 0x165667b9)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $L (i32.lt_u (local.get $i) (i32.const 32)))
    )
  )

  (func $setup_warp
    (param $seed32 i32) (param $octaves i32) (param $gain f64) (param $px f64) (param $py f64)
    (result f64)
    (local $hBase i32) (local $i i32) (local $off8 i32)
    (local $amp f64) (local $norm f64)

    (if (i32.or (i32.eqz (i32.load offset=5660 (i32.const 0))) (i32.ne (i32.load offset=5656 (i32.const 0)) (local.get $seed32)))
      (then
        (call $fill_starts (local.get $seed32) (i32.const 5120))
        (local.set $hBase (i32.add (local.get $seed32) (i32.const 0x165667b9)))
        (call $fill_starts (call $hash_y (call $hash_lane (local.get $hBase) (i32.const 0x77727078)) (i32.const 0x6f637476)) (i32.const 5248))
        (call $fill_starts (call $hash_y (call $hash_lane (local.get $hBase) (i32.const 0x77727079)) (i32.const 0x6f637476)) (i32.const 5376))
        (i32.store offset=5656 (i32.const 0) (local.get $seed32))
        (i32.store offset=5660 (i32.const 0) (i32.const 1))
      )
    )

    (local.set $amp (f64.const 1.0))
    (local.set $norm (f64.const 0.0))
    (local.set $i (i32.const 0))
    (loop $L
      (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
      (f64.store offset=4096 (local.get $off8) (local.get $amp))
      (f64.store offset=4352 (local.get $off8) (local.get $px))
      (f64.store offset=4608 (local.get $off8) (local.get $py))
      (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
      (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
      (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
      (local.set $py (f64.mul (local.get $py) (f64.const 2.0)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $L (i32.lt_s (local.get $i) (local.get $octaves)))
    )
    (local.get $norm)
  )

  ;; Pure inline scalar fbm2 batch: reads bufX[0..n-1] & bufY[0..n-1] (preserved unwrapped),
  ;; wraps inputs per point if outside [0, period), evaluates starts_ptr octaves, writes out_ptr[0..n-1].
  (func $eval_fbm_batch
    (param $starts_ptr i32) (param $out_ptr i32) (param $n i32)
    (param $octaves i32) (param $firstPx f64) (param $firstPy f64) (param $norm f64)
    (local $k i32) (local $off i32) (local $i i32) (local $off8 i32) (local $off4 i32)
    (local $x f64) (local $y f64) (local $s f64)
    (local $fx f64) (local $fy f64) (local $tx f64) (local $ty f64) (local $x1 f64) (local $y1 f64)
    (local $h0 i32) (local $hx0 i32) (local $hx1 i32) (local $iy0 i32) (local $iy1 i32)
    (local $a00 i32) (local $a10 i32) (local $a01 i32) (local $a11 i32) (local $t i32)
    (local $sx f64) (local $sy f64)
    (local $d00 f64) (local $d10 f64) (local $d01 f64) (local $d11 f64)
    (local $u f64) (local $v f64) (local $a f64) (local $b f64) (local $val f64)

    (local.set $k (i32.const 0))
    (loop $pt
      (local.set $off (i32.shl (local.get $k) (i32.const 3)))
      (local.set $x (f64.load offset=65536 (local.get $off)))
      (if (f64.ne (local.get $firstPx) (f64.const 0.0))
        (then
          (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $firstPx)))
            (then (local.set $x (f64.add (local.get $x) (f64.const 0.0))))
            (else (local.set $x (call $wrap (local.get $x) (local.get $firstPx)))))))
      (local.set $y (f64.load offset=131072 (local.get $off)))
      (if (f64.ne (local.get $firstPy) (f64.const 0.0))
        (then
          (if (i32.and (f64.ge (local.get $y) (f64.const 0.0)) (f64.lt (local.get $y) (local.get $firstPy)))
            (then (local.set $y (f64.add (local.get $y) (f64.const 0.0))))
            (else (local.set $y (call $wrap (local.get $y) (local.get $firstPy)))))))

      (local.set $s (f64.const 0.0))
      (local.set $i (i32.const 0))
      (loop $oct
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $fx (f64.floor (local.get $x)))
        (local.set $fy (f64.floor (local.get $y)))
        (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
        (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
        (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
        (local.set $y1 (f64.add (local.get $fy) (f64.const 1.0)))
        (if (f64.eq (local.get $x1) (f64.load offset=4352 (local.get $off8))) (then (local.set $x1 (f64.const 0.0))))
        (if (f64.eq (local.get $y1) (f64.load offset=4608 (local.get $off8))) (then (local.set $y1 (f64.const 0.0))))

        (local.set $h0 (i32.load (i32.add (local.get $starts_ptr) (local.get $off4))))
        (local.set $hx0
          (i32.mul (i32.rotl (i32.add (local.get $h0)
            (i32.mul
              (if (result i32) (i32.and (f64.ge (local.get $fx) (f64.const -2147483648.0)) (f64.lt (local.get $fx) (f64.const 2147483648.0)))
                (then (i32.trunc_f64_s (local.get $fx))) (else (call $to_i32_slow (local.get $fx))))
              (i32.const 0xc2b2ae3d))) (i32.const 17)) (i32.const 0x27d4eb2f)))
        (local.set $hx1
          (i32.mul (i32.rotl (i32.add (local.get $h0)
            (i32.mul
              (if (result i32) (i32.and (f64.ge (local.get $x1) (f64.const -2147483648.0)) (f64.lt (local.get $x1) (f64.const 2147483648.0)))
                (then (i32.trunc_f64_s (local.get $x1))) (else (call $to_i32_slow (local.get $x1))))
              (i32.const 0xc2b2ae3d))) (i32.const 17)) (i32.const 0x27d4eb2f)))
        (local.set $iy0
          (i32.mul
            (if (result i32) (i32.and (f64.ge (local.get $fy) (f64.const -2147483648.0)) (f64.lt (local.get $fy) (f64.const 2147483648.0)))
              (then (i32.trunc_f64_s (local.get $fy))) (else (call $to_i32_slow (local.get $fy))))
            (i32.const 0xc2b2ae3d)))
        (local.set $iy1
          (i32.mul
            (if (result i32) (i32.and (f64.ge (local.get $y1) (f64.const -2147483648.0)) (f64.lt (local.get $y1) (f64.const 2147483648.0)))
              (then (i32.trunc_f64_s (local.get $y1))) (else (call $to_i32_slow (local.get $y1))))
            (i32.const 0xc2b2ae3d)))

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

        (local.set $s (f64.add (local.get $s) (f64.mul (f64.load offset=4096 (local.get $off8)) (local.get $val))))
        (local.set $x (f64.add (local.get $x) (local.get $x)))
        (local.set $y (f64.add (local.get $y) (local.get $y)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $oct (i32.lt_s (local.get $i) (local.get $octaves)))
      )
      (f64.store (i32.add (local.get $out_ptr) (local.get $off)) (call $clamp_unit (f64.div (local.get $s) (local.get $norm))))
      (local.set $k (i32.add (local.get $k) (i32.const 1)))
      (br_if $pt (i32.lt_s (local.get $k) (local.get $n)))
    )
  )

  (func $eval_warp_batch_impl
    (param $seed32 i32) (param $n i32)
    (param $octaves i32) (param $gain f64) (param $firstPx f64) (param $firstPy f64) (param $strength f64)
    (local $norm f64) (local $k i32) (local $off i32)
    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (local.set $norm (call $setup_warp (local.get $seed32) (local.get $octaves) (local.get $gain) (local.get $firstPx) (local.get $firstPy)))

    (local.set $k (i32.const 0))
    (loop $wrap_loop
      (local.set $off (i32.shl (local.get $k) (i32.const 3)))
      (f64.store offset=65536 (local.get $off) (call $wrap (f64.load offset=65536 (local.get $off)) (local.get $firstPx)))
      (f64.store offset=131072 (local.get $off) (call $wrap (f64.load offset=131072 (local.get $off)) (local.get $firstPy)))
      (local.set $k (i32.add (local.get $k) (i32.const 1)))
      (br_if $wrap_loop (i32.lt_s (local.get $k) (local.get $n)))
    )

    (call $eval_fbm_batch (i32.const 5248) (i32.const 196608) (local.get $n) (local.get $octaves) (local.get $firstPx) (local.get $firstPy) (local.get $norm))
    (call $eval_fbm_batch (i32.const 5376) (i32.const 262144) (local.get $n) (local.get $octaves) (local.get $firstPx) (local.get $firstPy) (local.get $norm))

    (local.set $k (i32.const 0))
    (loop $disp_loop
      (local.set $off (i32.shl (local.get $k) (i32.const 3)))
      (f64.store offset=65536 (local.get $off)
        (f64.add (f64.load offset=65536 (local.get $off)) (f64.mul (local.get $strength) (f64.load offset=196608 (local.get $off)))))
      (f64.store offset=131072 (local.get $off)
        (f64.add (f64.load offset=131072 (local.get $off)) (f64.mul (local.get $strength) (f64.load offset=262144 (local.get $off)))))
      (local.set $k (i32.add (local.get $k) (i32.const 1)))
      (br_if $disp_loop (i32.lt_s (local.get $k) (local.get $n)))
    )
    (call $eval_fbm_batch (i32.const 5120) (i32.const 196608) (local.get $n) (local.get $octaves) (local.get $firstPx) (local.get $firstPy) (local.get $norm))
  )

  ;; Export 1: Scalar domain-warped fbm; writes [val, wx, wy] at 5632, 5640, 5648.
  (func (export "eval_warp")
    (param $seed32 i32) (param $x f64) (param $y f64)
    (param $octaves i32) (param $gain f64) (param $firstPx f64) (param $firstPy f64) (param $strength f64)
    (f64.store offset=65536 (i32.const 0) (local.get $x))
    (f64.store offset=131072 (i32.const 0) (local.get $y))
    (call $eval_warp_batch_impl (local.get $seed32) (i32.const 1) (local.get $octaves) (local.get $gain) (local.get $firstPx) (local.get $firstPy) (local.get $strength))
    (f64.store offset=5632 (i32.const 0) (f64.load offset=196608 (i32.const 0)))
    (f64.store offset=5640 (i32.const 0) (f64.load offset=65536 (i32.const 0)))
    (f64.store offset=5648 (i32.const 0) (f64.load offset=131072 (i32.const 0)))
  )

  ;; Export 2: Bulk domain-warped batch (reads bufX/bufY[0..n-1], writes wx->bufX, wy->bufY, val->bufOut).
  (func (export "eval_warp_batch")
    (param $seed32 i32) (param $n i32)
    (param $octaves i32) (param $gain f64) (param $firstPx f64) (param $firstPy f64) (param $strength f64)
    (call $eval_warp_batch_impl (local.get $seed32) (local.get $n) (local.get $octaves) (local.get $gain) (local.get $firstPx) (local.get $firstPy) (local.get $strength))
  )

  (func $init_axis
    (param $dst i32) (param $wrap_copy i32) (param $origin f64) (param $step f64)
    (param $idx_off i32) (param $count i32) (param $period f64)
    (local $i i32) (local $off8 i32) (local $c f64)
    (local.set $i (i32.const 0))
    (loop $L
      (local.set $c (call $wrap (f64.add (local.get $origin) (f64.mul (f64.convert_i32_s (i32.add (local.get $idx_off) (local.get $i))) (local.get $step))) (local.get $period)))
      (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
      (f64.store (i32.add (local.get $dst) (local.get $off8)) (local.get $c))
      (f64.store (i32.add (local.get $wrap_copy) (local.get $off8)) (local.get $c))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $L (i32.lt_s (local.get $i) (local.get $count)))
    )
  )

  (func $fill_tile_one
    (param $starts_ptr i32) (param $w i32) (param $h i32) (param $octaves i32) (param $out_ptr i32) (param $norm f64)
    (local $total i32) (local $k i32) (local $i i32) (local $ix i32) (local $iy i32)
    (local $off8 i32) (local $off4 i32) (local $gptr i32) (local $optr i32)
    (local $amp f64) (local $px f64) (local $py f64) (local $h0 i32)
    (local $x f64) (local $y f64)
    (local $fx f64) (local $tx f64) (local $x1 f64)
    (local $fy f64) (local $ty f64) (local $y1 f64) (local $v f64)
    (local $prev_fy f64) (local $prev_y1 f64) (local $has_row i32)
    (local $iy0 i32) (local $iy1 i32)
    (local $vp2 v128) (local $vp3 v128) (local $vp4 v128)
    (local $yv v128) (local $hv v128)
    (local $hx0 i32) (local $hx1 i32) (local $prev_hx0 i32) (local $prev_hx1 i32) (local $has_col i32)
    (local $g00 v128) (local $g10 v128) (local $g01 v128) (local $g11 v128)
    (local $gx0 v128) (local $gy0 v128) (local $gx1 v128) (local $gy1 v128)
    (local $tysy v128) (local $d0 v128) (local $d1 v128) (local $ab v128)
    (local $n f64)

    (local.set $total (i32.mul (local.get $w) (local.get $h)))
    (memory.fill (local.get $out_ptr) (i32.const 0) (i32.shl (local.get $total) (i32.const 3)))
    (local.set $vp2 (i32x4.splat (i32.const 0x85ebca77)))
    (local.set $vp3 (i32x4.splat (i32.const 0xc2b2ae3d)))
    (local.set $vp4 (i32x4.splat (i32.const 0x27d4eb2f)))

    (local.set $i (i32.const 0))
    (loop $oct_loop
      (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
      (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
      (local.set $amp (f64.load offset=4096 (local.get $off8)))
      (local.set $px (f64.load offset=4352 (local.get $off8)))
      (local.set $py (f64.load offset=4608 (local.get $off8)))
      (local.set $h0 (i32.load (i32.add (local.get $starts_ptr) (local.get $off4))))

      (local.set $ix (i32.const 0))
      (loop $colprep
        (local.set $off8 (i32.shl (local.get $ix) (i32.const 3)))
        (local.set $off4 (i32.shl (local.get $ix) (i32.const 2)))
        (local.set $x (f64.load offset=8192 (local.get $off8)))
        (f64.store offset=8192 (local.get $off8) (f64.add (local.get $x) (local.get $x)))
        (local.set $fx (f64.floor (local.get $x)))
        (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
        (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
        (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
        (f64.store offset=16384 (local.get $off8) (local.get $tx))
        (f64.store offset=18432 (local.get $off8) (f64.sub (local.get $tx) (f64.const 1.0)))
        (f64.store offset=20480 (local.get $off8)
          (f64.mul (f64.mul (f64.mul (local.get $tx) (local.get $tx)) (local.get $tx)) (f64.add (f64.mul (local.get $tx) (f64.sub (f64.mul (local.get $tx) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
        (i32.store offset=22528 (local.get $off4) (call $hash_lane (local.get $h0) (call $to_i32_slow (local.get $fx))))
        (i32.store offset=23552 (local.get $off4) (call $hash_lane (local.get $h0) (call $to_i32_slow (local.get $x1))))
        (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
        (br_if $colprep (i32.lt_s (local.get $ix) (local.get $w)))
      )

      (local.set $has_row (i32.const 0))
      (local.set $optr (local.get $out_ptr))
      (local.set $iy (i32.const 0))
      (loop $row_loop
        (local.set $off8 (i32.shl (local.get $iy) (i32.const 3)))
        (local.set $y (f64.load offset=10240 (local.get $off8)))
        (f64.store offset=10240 (local.get $off8) (f64.add (local.get $y) (local.get $y)))
        (local.set $fy (f64.floor (local.get $y)))
        (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
        (local.set $tysy (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (f64.sub (local.get $ty) (f64.const 1.0))))
        (local.set $v (f64.mul (f64.mul (f64.mul (local.get $ty) (local.get $ty)) (local.get $ty)) (f64.add (f64.mul (local.get $ty) (f64.sub (f64.mul (local.get $ty) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
        (local.set $y1 (f64.add (local.get $fy) (f64.const 1.0)))
        (if (f64.eq (local.get $y1) (local.get $py)) (then (local.set $y1 (f64.const 0.0))))

        (if (i32.eqz (i32.and (local.get $has_row)
              (i32.and (f64.eq (local.get $fy) (local.get $prev_fy)) (f64.eq (local.get $y1) (local.get $prev_y1)))))
          (then
            (local.set $iy0 (call $to_i32_slow (local.get $fy)))
            (local.set $iy1 (call $to_i32_slow (local.get $y1)))
            (local.set $yv (i32x4.replace_lane 3 (i32x4.replace_lane 2 (i32x4.splat (local.get $iy0)) (local.get $iy1)) (local.get $iy1)))
            (local.set $has_col (i32.const 0))
            (local.set $gptr (i32.const 24576))
            (local.set $ix (i32.const 0))
            (loop $gfill
              (local.set $off4 (i32.shl (local.get $ix) (i32.const 2)))
              (local.set $off8 (i32.shl (local.get $ix) (i32.const 3)))
              (local.set $hx0 (i32.load offset=22528 (local.get $off4)))
              (local.set $hx1 (i32.load offset=23552 (local.get $off4)))
              (if (i32.eqz (i32.and (local.get $has_col)
                    (i32.and (i32.eq (local.get $hx0) (local.get $prev_hx0)) (i32.eq (local.get $hx1) (local.get $prev_hx1)))))
                (then
                  (local.set $hv (i32x4.replace_lane 3 (i32x4.replace_lane 2 (i32x4.replace_lane 1 (i32x4.splat (local.get $hx0)) (local.get $hx1)) (local.get $hx0)) (local.get $hx1)))
                  (local.set $hv (i32x4.add (local.get $hv) (i32x4.mul (local.get $yv) (local.get $vp3))))
                  (local.set $hv (i32x4.mul (v128.or (i32x4.shl (local.get $hv) (i32.const 17)) (i32x4.shr_u (local.get $hv) (i32.const 15))) (local.get $vp4)))
                  (local.set $hv (i32x4.mul (v128.xor (local.get $hv) (i32x4.shr_u (local.get $hv) (i32.const 15))) (local.get $vp2)))
                  (local.set $hv (i32x4.mul (v128.xor (local.get $hv) (i32x4.shr_u (local.get $hv) (i32.const 13))) (local.get $vp3)))
                  (local.set $hv (i32x4.shl (i32x4.shr_u (v128.xor (local.get $hv) (i32x4.shr_u (local.get $hv) (i32.const 16))) (i32.const 24)) (i32.const 4)))
                  (local.set $g00 (v128.load (i32x4.extract_lane 0 (local.get $hv))))
                  (local.set $g10 (v128.load (i32x4.extract_lane 1 (local.get $hv))))
                  (local.set $g01 (v128.load (i32x4.extract_lane 2 (local.get $hv))))
                  (local.set $g11 (v128.load (i32x4.extract_lane 3 (local.get $hv))))
                  (local.set $gx0 (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $g00) (local.get $g01)))
                  (local.set $gy0 (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $g00) (local.get $g01)))
                  (local.set $gx1 (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $g10) (local.get $g11)))
                  (local.set $gy1 (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $g10) (local.get $g11)))
                  (local.set $prev_hx0 (local.get $hx0))
                  (local.set $prev_hx1 (local.get $hx1))
                  (local.set $has_col (i32.const 1))))
              (v128.store offset=0 (local.get $gptr) (f64x2.mul (local.get $gx0) (f64x2.splat (f64.load offset=16384 (local.get $off8)))))
              (v128.store offset=16 (local.get $gptr) (local.get $gy0))
              (v128.store offset=32 (local.get $gptr) (f64x2.mul (local.get $gx1) (f64x2.splat (f64.load offset=18432 (local.get $off8)))))
              (v128.store offset=48 (local.get $gptr) (local.get $gy1))
              (local.set $gptr (i32.add (local.get $gptr) (i32.const 64)))
              (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
              (br_if $gfill (i32.lt_s (local.get $ix) (local.get $w)))
            )
            (local.set $prev_fy (local.get $fy))
            (local.set $prev_y1 (local.get $y1))
            (local.set $has_row (i32.const 1))
          )
        )

        (local.set $gptr (i32.const 24576))
        (local.set $ix (i32.const 0))
        (loop $fcol
          (local.set $d0 (f64x2.add (v128.load offset=0 (local.get $gptr)) (f64x2.mul (v128.load offset=16 (local.get $gptr)) (local.get $tysy))))
          (local.set $d1 (f64x2.add (v128.load offset=32 (local.get $gptr)) (f64x2.mul (v128.load offset=48 (local.get $gptr)) (local.get $tysy))))
          (local.set $ab (f64x2.add (local.get $d0) (f64x2.mul (f64x2.splat (f64.load offset=20480 (i32.shl (local.get $ix) (i32.const 3)))) (f64x2.sub (local.get $d1) (local.get $d0)))))
          (local.set $n (f64.add (f64x2.extract_lane 0 (local.get $ab)) (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (f64x2.extract_lane 0 (local.get $ab))))))
          (f64.store (local.get $optr) (f64.add (f64.load (local.get $optr)) (f64.mul (local.get $amp) (local.get $n))))
          (local.set $gptr (i32.add (local.get $gptr) (i32.const 64)))
          (local.set $optr (i32.add (local.get $optr) (i32.const 8)))
          (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
          (br_if $fcol (i32.lt_s (local.get $ix) (local.get $w)))
        )
        (local.set $iy (i32.add (local.get $iy) (i32.const 1)))
        (br_if $row_loop (i32.lt_s (local.get $iy) (local.get $h)))
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $oct_loop (i32.lt_s (local.get $i) (local.get $octaves)))
    )

    (local.set $optr (local.get $out_ptr))
    (local.set $k (i32.const 0))
    (loop $norm_loop
      (f64.store (local.get $optr) (call $clamp_unit (f64.div (f64.load (local.get $optr)) (local.get $norm))))
      (local.set $optr (i32.add (local.get $optr) (i32.const 8)))
      (local.set $k (i32.add (local.get $k) (i32.const 1)))
      (br_if $norm_loop (i32.lt_s (local.get $k) (local.get $total)))
    )
  )

  ;; Export 3: SIMD regular-grid domain-warped fill_warp_tile (`w, h <= 256, w*h <= 8192`).
  (func (export "fill_warp_tile")
    (param $seed32 i32) (param $x0 f64) (param $y0 f64) (param $dx f64) (param $dy f64)
    (param $ix0 i32) (param $iy0 i32) (param $w i32) (param $h i32)
    (param $octaves i32) (param $gain f64) (param $firstPx f64) (param $firstPy f64) (param $strength f64)
    (local $norm f64) (local $ix i32) (local $iy i32) (local $k i32) (local $off8 i32) (local $wyBase f64)

    (if (i32.or (i32.le_s (local.get $w) (i32.const 0)) (i32.le_s (local.get $h) (i32.const 0))) (then (return)))
    (local.set $norm (call $setup_warp (local.get $seed32) (local.get $octaves) (local.get $gain) (local.get $firstPx) (local.get $firstPy)))
    (call $init_axis (i32.const 8192) (i32.const 12288) (local.get $x0) (local.get $dx) (local.get $ix0) (local.get $w) (local.get $firstPx))
    (call $init_axis (i32.const 10240) (i32.const 14336) (local.get $y0) (local.get $dy) (local.get $iy0) (local.get $h) (local.get $firstPy))

    (call $fill_tile_one (i32.const 5248) (local.get $w) (local.get $h) (local.get $octaves) (i32.const 196608) (local.get $norm))
    (memory.copy (i32.const 8192) (i32.const 12288) (i32.shl (local.get $w) (i32.const 3)))
    (memory.copy (i32.const 10240) (i32.const 14336) (i32.shl (local.get $h) (i32.const 3)))
    (call $fill_tile_one (i32.const 5376) (local.get $w) (local.get $h) (local.get $octaves) (i32.const 262144) (local.get $norm))

    (local.set $k (i32.const 0))
    (local.set $iy (i32.const 0))
    (loop $L_Y
      (local.set $wyBase (f64.load offset=14336 (i32.shl (local.get $iy) (i32.const 3))))
      (local.set $ix (i32.const 0))
      (loop $L_X
        (local.set $off8 (i32.shl (local.get $k) (i32.const 3)))
        (f64.store offset=65536 (local.get $off8)
          (f64.add (f64.load offset=12288 (i32.shl (local.get $ix) (i32.const 3))) (f64.mul (local.get $strength) (f64.load offset=196608 (local.get $off8)))))
        (f64.store offset=131072 (local.get $off8)
          (f64.add (local.get $wyBase) (f64.mul (local.get $strength) (f64.load offset=262144 (local.get $off8)))))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
        (br_if $L_X (i32.lt_s (local.get $ix) (local.get $w)))
      )
      (local.set $iy (i32.add (local.get $iy) (i32.const 1)))
      (br_if $L_Y (i32.lt_s (local.get $iy) (local.get $h)))
    )
    (call $eval_fbm_batch (i32.const 5120) (i32.const 196608) (local.get $k) (local.get $octaves) (local.get $firstPx) (local.get $firstPy) (local.get $norm))
  )
)

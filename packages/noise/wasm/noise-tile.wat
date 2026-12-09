;; Hand-written WebAssembly (WAT) SIMD (i32x4 + f64x2) octave-outer, column-hoisted,
;; row-coherent tile-fill kernel for @arcward/noise (#1093). Strictly <= 4,096 bytes.
;; Shares linear memory and cold helpers imported from `noise-fractal.wasm`.

(module
  (import "base" "mem" (memory 3))
  (import "base" "hash_lane" (func $hash_lane (param i32 i32) (result i32)))
  (import "base" "to_i32_slow" (func $to_i32_slow (param f64) (result i32)))
  (import "base" "wrap" (func $wrap (param f64 f64) (result f64)))
  (import "base" "setup_octaves" (func $setup_octaves (param i32 i32 f64 f64 f64) (result f64)))

  (func $init_axis
    (param $dst_ptr i32) (param $origin f64) (param $step f64)
    (param $idx_off i32) (param $count i32) (param $period f64) (param $start i32)
    (local $i i32) (local $k i32) (local $c f64)
    (local.set $i (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $c
          (call $wrap
            (f64.add (local.get $origin) (f64.mul (f64.convert_i32_s (i32.add (local.get $idx_off) (local.get $i))) (local.get $step)))
            (local.get $period)))
        (local.set $k (i32.const 0))
        (block $dp
          (loop $lp
            (br_if $dp (i32.ge_s (local.get $k) (local.get $start)))
            (local.set $c (f64.mul (local.get $c) (f64.const 2.0)))
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $lp)
          )
        )
        (f64.store (i32.add (local.get $dst_ptr) (i32.shl (local.get $i) (i32.const 3))) (local.get $c))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
  )

  ;; Octave-outer, column-hoisted, row-coherent SIMD tile-fill kernel.
  ;; Requires width <= 256, height <= 256, width * height <= 8192.
  (func (export "fill_tile")
    (param $seed32 i32)
    (param $x0 f64) (param $y0 f64) (param $dx f64) (param $dy f64)
    (param $ix_off i32) (param $iy_off i32)
    (param $width i32) (param $height i32)
    (param $octaves i32) (param $gain f64) (param $first_px f64) (param $first_py f64)
    (param $start i32) (param $end i32) (param $out_ptr i32) (param $ridged i32)

    (local $norm f64)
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
    (local $n f64) (local $r f64)

    (local.set $norm
      (call $setup_octaves (local.get $seed32) (local.get $octaves) (local.get $gain) (local.get $first_px) (local.get $first_py)))
    (local.set $total (i32.mul (local.get $width) (local.get $height)))

    (local.set $optr (local.get $out_ptr))
    (local.set $k (i32.const 0))
    (block $done_zero
      (loop $zero
        (br_if $done_zero (i32.ge_s (local.get $k) (local.get $total)))
        (f64.store (local.get $optr) (f64.const 0.0))
        (local.set $optr (i32.add (local.get $optr) (i32.const 8)))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $zero)
      )
    )
    (if (i32.ge_s (local.get $start) (local.get $end)) (then (return)))

    (call $init_axis (i32.const 40960) (local.get $x0) (local.get $dx) (local.get $ix_off) (local.get $width) (local.get $first_px) (local.get $start))
    (call $init_axis (i32.const 51200) (local.get $y0) (local.get $dy) (local.get $iy_off) (local.get $height) (local.get $first_py) (local.get $start))

    (local.set $vp2 (i32x4.splat (i32.const 0x85ebca77)))
    (local.set $vp3 (i32x4.splat (i32.const 0xc2b2ae3d)))
    (local.set $vp4 (i32x4.splat (i32.const 0x27d4eb2f)))

    (local.set $i (local.get $start))
    (block $done_octs
      (loop $oct_loop
        (br_if $done_octs (i32.ge_s (local.get $i) (local.get $end)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $amp (f64.load offset=5376 (local.get $off8)))
        (local.set $px (f64.load offset=5632 (local.get $off8)))
        (local.set $py (f64.load offset=5888 (local.get $off8)))
        (local.set $h0 (i32.load offset=7168 (local.get $off4)))

        ;; Precompute column tables (tx, sx, u, hx0, hx1) ONCE per octave across all rows.
        (local.set $ix (i32.const 0))
        (block $done_colprep
          (loop $colprep
            (br_if $done_colprep (i32.ge_s (local.get $ix) (local.get $width)))
            (local.set $off8 (i32.shl (local.get $ix) (i32.const 3)))
            (local.set $off4 (i32.shl (local.get $ix) (i32.const 2)))
            (local.set $x (f64.load offset=40960 (local.get $off8)))
            (f64.store offset=40960 (local.get $off8) (f64.mul (local.get $x) (f64.const 2.0)))

            (local.set $fx (f64.floor (local.get $x)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))

            (f64.store offset=43008 (local.get $off8) (local.get $tx))
            (f64.store offset=45056 (local.get $off8) (f64.sub (local.get $tx) (f64.const 1.0)))
            (f64.store offset=47104 (local.get $off8)
              (f64.mul (f64.mul (f64.mul (local.get $tx) (local.get $tx)) (local.get $tx))
                (f64.add (f64.mul (local.get $tx) (f64.sub (f64.mul (local.get $tx) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
            (i32.store offset=49152 (local.get $off4)
              (call $hash_lane (local.get $h0)
                (if (result i32)
                  (i32.and (f64.ge (local.get $fx) (f64.const -2147483648.0)) (f64.lt (local.get $fx) (f64.const 2147483648.0)))
                  (then (i32.trunc_f64_s (local.get $fx)))
                  (else (call $to_i32_slow (local.get $fx))))))
            (i32.store offset=50176 (local.get $off4)
              (call $hash_lane (local.get $h0)
                (if (result i32)
                  (i32.and (f64.ge (local.get $x1) (f64.const -2147483648.0)) (f64.lt (local.get $x1) (f64.const 2147483648.0)))
                  (then (i32.trunc_f64_s (local.get $x1)))
                  (else (call $to_i32_slow (local.get $x1))))))

            (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
            (br $colprep)
          )
        )

        (local.set $has_row (i32.const 0))
        (local.set $optr (local.get $out_ptr))
        (local.set $iy (i32.const 0))
        (block $done_rows
          (loop $row_loop
            (br_if $done_rows (i32.ge_s (local.get $iy) (local.get $height)))
            (local.set $off8 (i32.shl (local.get $iy) (i32.const 3)))
            (local.set $y (f64.load offset=51200 (local.get $off8)))
            (f64.store offset=51200 (local.get $off8) (f64.mul (local.get $y) (f64.const 2.0)))

            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $tysy (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (f64.sub (local.get $ty) (f64.const 1.0))))
            (local.set $v
              (f64.mul (f64.mul (f64.mul (local.get $ty) (local.get $ty)) (local.get $ty))
                (f64.add (f64.mul (local.get $ty) (f64.sub (f64.mul (local.get $ty) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
            (local.set $y1 (f64.add (local.get $fy) (f64.const 1.0)))
            (if (f64.eq (local.get $y1) (local.get $py)) (then (local.set $y1 (f64.const 0.0))))

            ;; Rebuild 64B/col SIMD gradient lanes only when the lattice row `(fy, y1)` changes!
            (if (i32.eqz (i32.and (local.get $has_row)
                  (i32.and (f64.eq (local.get $fy) (local.get $prev_fy))
                           (f64.eq (local.get $y1) (local.get $prev_y1)))))
              (then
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
                (local.set $yv (i32x4.replace_lane 3 (i32x4.replace_lane 2 (i32x4.splat (local.get $iy0)) (local.get $iy1)) (local.get $iy1)))
                (local.set $has_col (i32.const 0))
                (local.set $gptr (i32.const 53248))
                (local.set $ix (i32.const 0))
                (block $done_gfill
                  (loop $gfill
                    (br_if $done_gfill (i32.ge_s (local.get $ix) (local.get $width)))
                    (local.set $off4 (i32.shl (local.get $ix) (i32.const 2)))
                    (local.set $off8 (i32.shl (local.get $ix) (i32.const 3)))
                    (local.set $hx0 (i32.load offset=49152 (local.get $off4)))
                    (local.set $hx1 (i32.load offset=50176 (local.get $off4)))
                    (if (i32.eqz (i32.and (local.get $has_col)
                          (i32.and (i32.eq (local.get $hx0) (local.get $prev_hx0))
                                   (i32.eq (local.get $hx1) (local.get $prev_hx1)))))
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
                    (v128.store offset=0 (local.get $gptr) (f64x2.mul (local.get $gx0) (f64x2.splat (f64.load offset=43008 (local.get $off8)))))
                    (v128.store offset=16 (local.get $gptr) (local.get $gy0))
                    (v128.store offset=32 (local.get $gptr) (f64x2.mul (local.get $gx1) (f64x2.splat (f64.load offset=45056 (local.get $off8)))))
                    (v128.store offset=48 (local.get $gptr) (local.get $gy1))
                    (local.set $gptr (i32.add (local.get $gptr) (i32.const 64)))
                    (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
                    (br $gfill)
                  )
                )
                (local.set $prev_fy (local.get $fy))
                (local.set $prev_y1 (local.get $y1))
                (local.set $has_row (i32.const 1))))

            ;; Hot SIMD inner column loop: 4 v128 loads + 7 f64x2 ops + 1 scalar lerp!
            (local.set $gptr (i32.const 53248))
            (local.set $ix (i32.const 0))
            (if (local.get $ridged)
              (then
                (block $done_rcol
                  (loop $rcol
                    (br_if $done_rcol (i32.ge_s (local.get $ix) (local.get $width)))
                    (local.set $d0 (f64x2.add (v128.load offset=0 (local.get $gptr)) (f64x2.mul (v128.load offset=16 (local.get $gptr)) (local.get $tysy))))
                    (local.set $d1 (f64x2.add (v128.load offset=32 (local.get $gptr)) (f64x2.mul (v128.load offset=48 (local.get $gptr)) (local.get $tysy))))
                    (local.set $ab (f64x2.add (local.get $d0) (f64x2.mul (f64x2.splat (f64.load offset=47104 (i32.shl (local.get $ix) (i32.const 3)))) (f64x2.sub (local.get $d1) (local.get $d0)))))
                    (local.set $n (f64.add (f64x2.extract_lane 0 (local.get $ab)) (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (f64x2.extract_lane 0 (local.get $ab))))))
                    (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
                    (f64.store (local.get $optr) (f64.add (f64.load (local.get $optr)) (f64.mul (local.get $amp) (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))))
                    (local.set $gptr (i32.add (local.get $gptr) (i32.const 64)))
                    (local.set $optr (i32.add (local.get $optr) (i32.const 8)))
                    (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
                    (br $rcol)
                  )
                ))
              (else
                (block $done_fcol
                  (loop $fcol
                    (br_if $done_fcol (i32.ge_s (local.get $ix) (local.get $width)))
                    (local.set $d0 (f64x2.add (v128.load offset=0 (local.get $gptr)) (f64x2.mul (v128.load offset=16 (local.get $gptr)) (local.get $tysy))))
                    (local.set $d1 (f64x2.add (v128.load offset=32 (local.get $gptr)) (f64x2.mul (v128.load offset=48 (local.get $gptr)) (local.get $tysy))))
                    (local.set $ab (f64x2.add (local.get $d0) (f64x2.mul (f64x2.splat (f64.load offset=47104 (i32.shl (local.get $ix) (i32.const 3)))) (f64x2.sub (local.get $d1) (local.get $d0)))))
                    (local.set $n (f64.add (f64x2.extract_lane 0 (local.get $ab)) (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (f64x2.extract_lane 0 (local.get $ab))))))
                    (f64.store (local.get $optr) (f64.add (f64.load (local.get $optr)) (f64.mul (local.get $amp) (local.get $n))))
                    (local.set $gptr (i32.add (local.get $gptr) (i32.const 64)))
                    (local.set $optr (i32.add (local.get $optr) (i32.const 8)))
                    (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
                    (br $fcol)
                  )
                )))

            (local.set $iy (i32.add (local.get $iy) (i32.const 1)))
            (br $row_loop)
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $oct_loop)
      )
    )

    ;; Final normalisation + clampUnit across out[0..total-1].
    (local.set $optr (local.get $out_ptr))
    (local.set $k (i32.const 0))
    (block $done_norm
      (loop $norm_loop
        (br_if $done_norm (i32.ge_s (local.get $k) (local.get $total)))
        (local.set $n (f64.div (f64.load (local.get $optr)) (local.get $norm)))
        (if (f64.lt (local.get $n) (f64.const -1.0)) (then (local.set $n (f64.const -1.0))))
        (if (f64.gt (local.get $n) (f64.const 1.0)) (then (local.set $n (f64.const 1.0))))
        (f64.store (local.get $optr) (local.get $n))
        (local.set $optr (i32.add (local.get $optr) (i32.const 8)))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $norm_loop)
      )
    )
  )
)

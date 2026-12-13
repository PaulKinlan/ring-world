;; Bounded zero-import Fixed-Width v128 SIMD WAT/WASM kernel for Arcward runtime `.glb` unpacking,
;; vertex finiteness + tight f64-exact bounds, and u16/u32 index range verification (#5878).
(module
  (memory (export "memory") 16 16)

  (func $hmin_f64 (param $v v128) (param $cur f64) (result f64)
    (local.set $v (f32x4.min (local.get $v) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $v) (local.get $v))))
    (local.set $v (f32x4.min (local.get $v) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $v) (local.get $v))))
    (f64.min (local.get $cur) (f64.promote_f32 (f32x4.extract_lane 0 (local.get $v))))
  )

  (func $hmax_f64 (param $v v128) (param $cur f64) (result f64)
    (local.set $v (f32x4.max (local.get $v) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $v) (local.get $v))))
    (local.set $v (f32x4.max (local.get $v) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $v) (local.get $v))))
    (f64.max (local.get $cur) (f64.promote_f32 (f32x4.extract_lane 0 (local.get $v))))
  )

  (func $init_bounds (param $reset i32)
    (local $inf f64) (local $ninf f64)
    (if (local.get $reset)
      (then
        (local.set $inf (f64.const inf))
        (local.set $ninf (f64.neg (local.get $inf)))
        (f64.store offset=0 (i32.const 0) (local.get $inf))
        (f64.store offset=8 (i32.const 0) (local.get $inf))
        (f64.store offset=16 (i32.const 0) (local.get $inf))
        (f64.store offset=24 (i32.const 0) (local.get $ninf))
        (f64.store offset=32 (i32.const 0) (local.get $ninf))
        (f64.store offset=40 (i32.const 0) (local.get $ninf))
        (f64.store offset=48 (i32.const 0) (f64.const 0))
      )
    )
  )

  ;; Validates finite f32 vec3 components and updates [minX..maxR2] at 0x0000 via 4-vertex v128 SIMD.
  (func $scan_bounds_simd (param $basePtr i32) (param $count i32) (param $reset i32) (result i32)
    (local $i i32) (local $limit4 i32) (local $ptr i32)
    (local $bx i32) (local $by i32) (local $bz i32)
    (local $x f64) (local $y f64) (local $z f64) (local $r2 f64)
    (local $minX f64) (local $minY f64) (local $minZ f64)
    (local $maxX f64) (local $maxY f64) (local $maxZ f64) (local $maxR2 f64)
    (local $w0 v128) (local $w1 v128) (local $w2 v128)
    (local $tx v128) (local $ty v128) (local $tz v128)
    (local $vx v128) (local $vy v128) (local $vz v128)
    (local $expMask v128)
    (local $vminX v128) (local $vminY v128) (local $vminZ v128)
    (local $vmaxX v128) (local $vmaxY v128) (local $vmaxZ v128)
    (local $vmaxR2_lo v128) (local $vmaxR2_hi v128)
    (local $x64 v128) (local $y64 v128) (local $z64 v128) (local $r64 v128)

    (call $init_bounds (local.get $reset))
    (local.set $minX (f64.load offset=0 (i32.const 0)))
    (local.set $minY (f64.load offset=8 (i32.const 0)))
    (local.set $minZ (f64.load offset=16 (i32.const 0)))
    (local.set $maxX (f64.load offset=24 (i32.const 0)))
    (local.set $maxY (f64.load offset=32 (i32.const 0)))
    (local.set $maxZ (f64.load offset=40 (i32.const 0)))
    (local.set $maxR2 (f64.load offset=48 (i32.const 0)))

    (local.set $ptr (local.get $basePtr))
    (local.set $i (i32.const 0))
    (local.set $limit4 (i32.and (local.get $count) (i32.const -4)))
    (local.set $expMask (i32x4.splat (i32.const 0x7f800000)))
    (local.set $vminX (f32x4.splat (f32.const inf)))
    (local.set $vminY (local.get $vminX))
    (local.set $vminZ (local.get $vminX))
    (local.set $vmaxX (f32x4.splat (f32.const -inf)))
    (local.set $vmaxY (local.get $vmaxX))
    (local.set $vmaxZ (local.get $vmaxX))
    (local.set $vmaxR2_lo (f64x2.splat (local.get $maxR2)))
    (local.set $vmaxR2_hi (local.get $vmaxR2_lo))

    (block $done4
      (loop $loop4
        (br_if $done4 (i32.ge_u (local.get $i) (local.get $limit4)))
        (local.set $w0 (v128.load offset=0 align=1 (local.get $ptr)))
        (local.set $w1 (v128.load offset=16 align=1 (local.get $ptr)))
        (local.set $w2 (v128.load offset=32 align=1 (local.get $ptr)))

        ;; Exit SIMD loop cleanly on any NaN/Inf so scalar tail returns exact first failing index.
        (if
          (v128.any_true
            (v128.or
              (v128.or
                (i32x4.eq (v128.and (local.get $w0) (local.get $expMask)) (local.get $expMask))
                (i32x4.eq (v128.and (local.get $w1) (local.get $expMask)) (local.get $expMask))
              )
              (i32x4.eq (v128.and (local.get $w2) (local.get $expMask)) (local.get $expMask))
            )
          )
          (then (br $done4))
        )

        (local.set $tx (i8x16.shuffle 0 1 2 3 12 13 14 15 24 25 26 27 0 0 0 0 (local.get $w0) (local.get $w1)))
        (local.set $vx (i8x16.shuffle 0 1 2 3 4 5 6 7 8 9 10 11 20 21 22 23 (local.get $tx) (local.get $w2)))
        (local.set $ty (i8x16.shuffle 4 5 6 7 16 17 18 19 28 29 30 31 0 0 0 0 (local.get $w0) (local.get $w1)))
        (local.set $vy (i8x16.shuffle 0 1 2 3 4 5 6 7 8 9 10 11 24 25 26 27 (local.get $ty) (local.get $w2)))
        (local.set $tz (i8x16.shuffle 8 9 10 11 20 21 22 23 0 0 0 0 0 0 0 0 (local.get $w0) (local.get $w1)))
        (local.set $vz (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 28 29 30 31 (local.get $tz) (local.get $w2)))

        (local.set $vminX (f32x4.min (local.get $vminX) (local.get $vx)))
        (local.set $vminY (f32x4.min (local.get $vminY) (local.get $vy)))
        (local.set $vminZ (f32x4.min (local.get $vminZ) (local.get $vz)))
        (local.set $vmaxX (f32x4.max (local.get $vmaxX) (local.get $vx)))
        (local.set $vmaxY (f32x4.max (local.get $vmaxY) (local.get $vy)))
        (local.set $vmaxZ (f32x4.max (local.get $vmaxZ) (local.get $vz)))

        ;; Promote to f64x2 so maxR2 matches TS Float64 reduction bit-for-bit.
        (local.set $x64 (f64x2.promote_low_f32x4 (local.get $vx)))
        (local.set $y64 (f64x2.promote_low_f32x4 (local.get $vy)))
        (local.set $z64 (f64x2.promote_low_f32x4 (local.get $vz)))
        (local.set $r64
          (f64x2.add (f64x2.add (f64x2.mul (local.get $x64) (local.get $x64)) (f64x2.mul (local.get $y64) (local.get $y64))) (f64x2.mul (local.get $z64) (local.get $z64)))
        )
        (local.set $vmaxR2_lo (f64x2.max (local.get $vmaxR2_lo) (local.get $r64)))

        (local.set $x64 (f64x2.promote_low_f32x4 (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 0 1 2 3 (local.get $vx) (local.get $vx))))
        (local.set $y64 (f64x2.promote_low_f32x4 (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 0 1 2 3 (local.get $vy) (local.get $vy))))
        (local.set $z64 (f64x2.promote_low_f32x4 (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 0 1 2 3 (local.get $vz) (local.get $vz))))
        (local.set $r64
          (f64x2.add (f64x2.add (f64x2.mul (local.get $x64) (local.get $x64)) (f64x2.mul (local.get $y64) (local.get $y64))) (f64x2.mul (local.get $z64) (local.get $z64)))
        )
        (local.set $vmaxR2_hi (f64x2.max (local.get $vmaxR2_hi) (local.get $r64)))

        (local.set $ptr (i32.add (local.get $ptr) (i32.const 48)))
        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $loop4)
      )
    )

    (if (i32.gt_u (local.get $i) (i32.const 0))
      (then
        (local.set $minX (call $hmin_f64 (local.get $vminX) (local.get $minX)))
        (local.set $minY (call $hmin_f64 (local.get $vminY) (local.get $minY)))
        (local.set $minZ (call $hmin_f64 (local.get $vminZ) (local.get $minZ)))
        (local.set $maxX (call $hmax_f64 (local.get $vmaxX) (local.get $maxX)))
        (local.set $maxY (call $hmax_f64 (local.get $vmaxY) (local.get $maxY)))
        (local.set $maxZ (call $hmax_f64 (local.get $vmaxZ) (local.get $maxZ)))
        (local.set $vmaxR2_lo (f64x2.max (local.get $vmaxR2_lo) (local.get $vmaxR2_hi)))
        (local.set $maxR2
          (f64.max (f64x2.extract_lane 0 (local.get $vmaxR2_lo)) (f64x2.extract_lane 1 (local.get $vmaxR2_lo)))
        )
      )
    )

    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $count)))
        (local.set $bx (i32.load offset=0 align=1 (local.get $ptr)))
        (local.set $by (i32.load offset=4 align=1 (local.get $ptr)))
        (local.set $bz (i32.load offset=8 align=1 (local.get $ptr)))
        (if
          (i32.or
            (i32.eq (i32.and (local.get $bx) (i32.const 0x7f800000)) (i32.const 0x7f800000))
            (i32.or
              (i32.eq (i32.and (local.get $by) (i32.const 0x7f800000)) (i32.const 0x7f800000))
              (i32.eq (i32.and (local.get $bz) (i32.const 0x7f800000)) (i32.const 0x7f800000))
            )
          )
          (then (return (local.get $i)))
        )
        (local.set $x (f64.promote_f32 (f32.reinterpret_i32 (local.get $bx))))
        (local.set $y (f64.promote_f32 (f32.reinterpret_i32 (local.get $by))))
        (local.set $z (f64.promote_f32 (f32.reinterpret_i32 (local.get $bz))))
        (if (f64.lt (local.get $x) (local.get $minX)) (then (local.set $minX (local.get $x))))
        (if (f64.lt (local.get $y) (local.get $minY)) (then (local.set $minY (local.get $y))))
        (if (f64.lt (local.get $z) (local.get $minZ)) (then (local.set $minZ (local.get $z))))
        (if (f64.gt (local.get $x) (local.get $maxX)) (then (local.set $maxX (local.get $x))))
        (if (f64.gt (local.get $y) (local.get $maxY)) (then (local.set $maxY (local.get $y))))
        (if (f64.gt (local.get $z) (local.get $maxZ)) (then (local.set $maxZ (local.get $z))))
        (local.set $r2 (f64.add (f64.add (f64.mul (local.get $x) (local.get $x)) (f64.mul (local.get $y) (local.get $y))) (f64.mul (local.get $z) (local.get $z))))
        (if (f64.gt (local.get $r2) (local.get $maxR2)) (then (local.set $maxR2 (local.get $r2))))
        (local.set $ptr (i32.add (local.get $ptr) (i32.const 12)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )

    (f64.store offset=0 (i32.const 0) (local.get $minX))
    (f64.store offset=8 (i32.const 0) (local.get $minY))
    (f64.store offset=16 (i32.const 0) (local.get $minZ))
    (f64.store offset=24 (i32.const 0) (local.get $maxX))
    (f64.store offset=32 (i32.const 0) (local.get $maxY))
    (f64.store offset=40 (i32.const 0) (local.get $maxZ))
    (f64.store offset=48 (i32.const 0) (local.get $maxR2))
    (i32.const -1)
  )

  ;; Single-pass v128 SIMD de-interleave + finiteness + f64-exact tight bounds on <= 16,384 vertices.
  (func (export "deinterleave_and_bounds") (param $count i32) (param $reset i32) (result i32)
    (local $i i32) (local $limit4 i32)
    (local $inPtr i32) (local $posPtr i32) (local $nrmPtr i32) (local $uvPtr i32) (local $mskPtr i32)
    (local $bx i32) (local $by i32) (local $bz i32)
    (local $x f64) (local $y f64) (local $z f64) (local $r2 f64)
    (local $minX f64) (local $minY f64) (local $minZ f64)
    (local $maxX f64) (local $maxY f64) (local $maxZ f64) (local $maxR2 f64)
    (local $w0 v128) (local $w1 v128) (local $w2 v128) (local $w3 v128) (local $w4 v128) (local $w5 v128)
    (local $p0 v128) (local $p1 v128) (local $p2 v128)
    (local $t1 v128) (local $t2 v128) (local $um01 v128) (local $um23 v128)
    (local $vx v128) (local $vy v128) (local $vz v128)
    (local $expMask v128)
    (local $vminX v128) (local $vminY v128) (local $vminZ v128)
    (local $vmaxX v128) (local $vmaxY v128) (local $vmaxZ v128)
    (local $vmaxR2_lo v128) (local $vmaxR2_hi v128)
    (local $x64 v128) (local $y64 v128) (local $z64 v128) (local $r64 v128)

    (if (i32.gt_u (local.get $count) (i32.const 16384))
      (then (return (i32.const -2)))
    )

    (call $init_bounds (local.get $reset))
    (local.set $minX (f64.load offset=0 (i32.const 0)))
    (local.set $minY (f64.load offset=8 (i32.const 0)))
    (local.set $minZ (f64.load offset=16 (i32.const 0)))
    (local.set $maxX (f64.load offset=24 (i32.const 0)))
    (local.set $maxY (f64.load offset=32 (i32.const 0)))
    (local.set $maxZ (f64.load offset=40 (i32.const 0)))
    (local.set $maxR2 (f64.load offset=48 (i32.const 0)))

    (local.set $inPtr (i32.const 64))
    (local.set $posPtr (i32.const 393280))
    (local.set $nrmPtr (i32.add (local.get $posPtr) (i32.mul (local.get $count) (i32.const 12))))
    (local.set $uvPtr (i32.add (local.get $nrmPtr) (i32.shl (local.get $count) (i32.const 2))))
    (local.set $mskPtr (i32.add (local.get $uvPtr) (i32.shl (local.get $count) (i32.const 2))))
    (local.set $i (i32.const 0))
    (local.set $limit4 (i32.and (local.get $count) (i32.const -4)))

    (local.set $expMask (i32x4.splat (i32.const 0x7f800000)))
    (local.set $vminX (f32x4.splat (f32.const inf)))
    (local.set $vminY (local.get $vminX))
    (local.set $vminZ (local.get $vminX))
    (local.set $vmaxX (f32x4.splat (f32.const -inf)))
    (local.set $vmaxY (local.get $vmaxX))
    (local.set $vmaxZ (local.get $vmaxX))
    (local.set $vmaxR2_lo (f64x2.splat (local.get $maxR2)))
    (local.set $vmaxR2_hi (local.get $vmaxR2_lo))

    (block $done4
      (loop $loop4
        (br_if $done4 (i32.ge_u (local.get $i) (local.get $limit4)))

        ;; Load 4 x 24 B interleaved vertices (6 x v128 = 96 B).
        (local.set $w0 (v128.load offset=0 align=1 (local.get $inPtr)))
        (local.set $w1 (v128.load offset=16 align=1 (local.get $inPtr)))
        (local.set $w2 (v128.load offset=32 align=1 (local.get $inPtr)))
        (local.set $w3 (v128.load offset=48 align=1 (local.get $inPtr)))
        (local.set $w4 (v128.load offset=64 align=1 (local.get $inPtr)))
        (local.set $w5 (v128.load offset=80 align=1 (local.get $inPtr)))

        ;; Pack 4 vec3<f32> positions into 3 x v128 (48 B) before finiteness check.
        (local.set $p0 (i8x16.shuffle 0 1 2 3 4 5 6 7 8 9 10 11 24 25 26 27 (local.get $w0) (local.get $w1)))
        (local.set $t1 (i8x16.shuffle 12 13 14 15 16 17 18 19 0 0 0 0 0 0 0 0 (local.get $w1) (local.get $w2)))
        (local.set $p1 (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $t1) (local.get $w3)))
        (local.set $t1 (i8x16.shuffle 8 9 10 11 24 25 26 27 0 0 0 0 0 0 0 0 (local.get $w3) (local.get $w4)))
        (local.set $t2 (i8x16.shuffle 12 13 14 15 16 17 18 19 0 0 0 0 0 0 0 0 (local.get $w4) (local.get $w5)))
        (local.set $p2 (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $t1) (local.get $t2)))

        (if
          (v128.any_true
            (v128.or
              (v128.or
                (i32x4.eq (v128.and (local.get $p0) (local.get $expMask)) (local.get $expMask))
                (i32x4.eq (v128.and (local.get $p1) (local.get $expMask)) (local.get $expMask))
              )
              (i32x4.eq (v128.and (local.get $p2) (local.get $expMask)) (local.get $expMask))
            )
          )
          (then (br $done4))
        )

        (v128.store offset=0 align=1 (local.get $posPtr) (local.get $p0))
        (v128.store offset=16 align=1 (local.get $posPtr) (local.get $p1))
        (v128.store offset=32 align=1 (local.get $posPtr) (local.get $p2))

        (local.set $t1 (i8x16.shuffle 12 13 14 15 20 21 22 23 0 0 0 0 0 0 0 0 (local.get $w0) (local.get $w2)))
        (local.set $t2 (i8x16.shuffle 12 13 14 15 20 21 22 23 0 0 0 0 0 0 0 0 (local.get $w3) (local.get $w5)))
        (v128.store align=1 (local.get $nrmPtr) (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $t1) (local.get $t2)))

        (local.set $um01 (i8x16.shuffle 0 1 2 3 4 5 6 7 24 25 26 27 28 29 30 31 (local.get $w1) (local.get $w2)))
        (local.set $um23 (i8x16.shuffle 0 1 2 3 4 5 6 7 24 25 26 27 28 29 30 31 (local.get $w4) (local.get $w5)))
        (v128.store align=1 (local.get $uvPtr) (i8x16.shuffle 0 1 2 3 8 9 10 11 16 17 18 19 24 25 26 27 (local.get $um01) (local.get $um23)))
        (v128.store align=1 (local.get $mskPtr) (i8x16.shuffle 4 5 6 7 12 13 14 15 20 21 22 23 28 29 30 31 (local.get $um01) (local.get $um23)))

        (local.set $t1 (i8x16.shuffle 0 1 2 3 12 13 14 15 24 25 26 27 0 0 0 0 (local.get $p0) (local.get $p1)))
        (local.set $vx (i8x16.shuffle 0 1 2 3 4 5 6 7 8 9 10 11 20 21 22 23 (local.get $t1) (local.get $p2)))
        (local.set $t1 (i8x16.shuffle 4 5 6 7 16 17 18 19 28 29 30 31 0 0 0 0 (local.get $p0) (local.get $p1)))
        (local.set $vy (i8x16.shuffle 0 1 2 3 4 5 6 7 8 9 10 11 24 25 26 27 (local.get $t1) (local.get $p2)))
        (local.set $t1 (i8x16.shuffle 8 9 10 11 20 21 22 23 0 0 0 0 0 0 0 0 (local.get $p0) (local.get $p1)))
        (local.set $vz (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 28 29 30 31 (local.get $t1) (local.get $p2)))

        (local.set $vminX (f32x4.min (local.get $vminX) (local.get $vx)))
        (local.set $vminY (f32x4.min (local.get $vminY) (local.get $vy)))
        (local.set $vminZ (f32x4.min (local.get $vminZ) (local.get $vz)))
        (local.set $vmaxX (f32x4.max (local.get $vmaxX) (local.get $vx)))
        (local.set $vmaxY (f32x4.max (local.get $vmaxY) (local.get $vy)))
        (local.set $vmaxZ (f32x4.max (local.get $vmaxZ) (local.get $vz)))

        (local.set $x64 (f64x2.promote_low_f32x4 (local.get $vx)))
        (local.set $y64 (f64x2.promote_low_f32x4 (local.get $vy)))
        (local.set $z64 (f64x2.promote_low_f32x4 (local.get $vz)))
        (local.set $r64
          (f64x2.add (f64x2.add (f64x2.mul (local.get $x64) (local.get $x64)) (f64x2.mul (local.get $y64) (local.get $y64))) (f64x2.mul (local.get $z64) (local.get $z64)))
        )
        (local.set $vmaxR2_lo (f64x2.max (local.get $vmaxR2_lo) (local.get $r64)))

        (local.set $x64 (f64x2.promote_low_f32x4 (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 0 1 2 3 (local.get $vx) (local.get $vx))))
        (local.set $y64 (f64x2.promote_low_f32x4 (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 0 1 2 3 (local.get $vy) (local.get $vy))))
        (local.set $z64 (f64x2.promote_low_f32x4 (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 0 1 2 3 (local.get $vz) (local.get $vz))))
        (local.set $r64
          (f64x2.add (f64x2.add (f64x2.mul (local.get $x64) (local.get $x64)) (f64x2.mul (local.get $y64) (local.get $y64))) (f64x2.mul (local.get $z64) (local.get $z64)))
        )
        (local.set $vmaxR2_hi (f64x2.max (local.get $vmaxR2_hi) (local.get $r64)))

        (local.set $inPtr (i32.add (local.get $inPtr) (i32.const 96)))
        (local.set $posPtr (i32.add (local.get $posPtr) (i32.const 48)))
        (local.set $nrmPtr (i32.add (local.get $nrmPtr) (i32.const 16)))
        (local.set $uvPtr (i32.add (local.get $uvPtr) (i32.const 16)))
        (local.set $mskPtr (i32.add (local.get $mskPtr) (i32.const 16)))
        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $loop4)
      )
    )

    (if (i32.gt_u (local.get $i) (i32.const 0))
      (then
        (local.set $minX (call $hmin_f64 (local.get $vminX) (local.get $minX)))
        (local.set $minY (call $hmin_f64 (local.get $vminY) (local.get $minY)))
        (local.set $minZ (call $hmin_f64 (local.get $vminZ) (local.get $minZ)))
        (local.set $maxX (call $hmax_f64 (local.get $vmaxX) (local.get $maxX)))
        (local.set $maxY (call $hmax_f64 (local.get $vmaxY) (local.get $maxY)))
        (local.set $maxZ (call $hmax_f64 (local.get $vmaxZ) (local.get $maxZ)))
        (local.set $vmaxR2_lo (f64x2.max (local.get $vmaxR2_lo) (local.get $vmaxR2_hi)))
        (local.set $maxR2
          (f64.max (f64x2.extract_lane 0 (local.get $vmaxR2_lo)) (f64x2.extract_lane 1 (local.get $vmaxR2_lo)))
        )
      )
    )

    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $count)))
        (local.set $bx (i32.load offset=0 align=1 (local.get $inPtr)))
        (local.set $by (i32.load offset=4 align=1 (local.get $inPtr)))
        (local.set $bz (i32.load offset=8 align=1 (local.get $inPtr)))
        (if
          (i32.or
            (i32.eq (i32.and (local.get $bx) (i32.const 0x7f800000)) (i32.const 0x7f800000))
            (i32.or
              (i32.eq (i32.and (local.get $by) (i32.const 0x7f800000)) (i32.const 0x7f800000))
              (i32.eq (i32.and (local.get $bz) (i32.const 0x7f800000)) (i32.const 0x7f800000))
            )
          )
          (then (return (local.get $i)))
        )
        (i32.store offset=0 (local.get $posPtr) (local.get $bx))
        (i32.store offset=4 (local.get $posPtr) (local.get $by))
        (i32.store offset=8 (local.get $posPtr) (local.get $bz))
        (i32.store (local.get $nrmPtr) (i32.load offset=12 align=1 (local.get $inPtr)))
        (i32.store (local.get $uvPtr) (i32.load offset=16 align=1 (local.get $inPtr)))
        (i32.store (local.get $mskPtr) (i32.load offset=20 align=1 (local.get $inPtr)))

        (local.set $x (f64.promote_f32 (f32.reinterpret_i32 (local.get $bx))))
        (local.set $y (f64.promote_f32 (f32.reinterpret_i32 (local.get $by))))
        (local.set $z (f64.promote_f32 (f32.reinterpret_i32 (local.get $bz))))
        (if (f64.lt (local.get $x) (local.get $minX)) (then (local.set $minX (local.get $x))))
        (if (f64.lt (local.get $y) (local.get $minY)) (then (local.set $minY (local.get $y))))
        (if (f64.lt (local.get $z) (local.get $minZ)) (then (local.set $minZ (local.get $z))))
        (if (f64.gt (local.get $x) (local.get $maxX)) (then (local.set $maxX (local.get $x))))
        (if (f64.gt (local.get $y) (local.get $maxY)) (then (local.set $maxY (local.get $y))))
        (if (f64.gt (local.get $z) (local.get $maxZ)) (then (local.set $maxZ (local.get $z))))
        (local.set $r2 (f64.add (f64.add (f64.mul (local.get $x) (local.get $x)) (f64.mul (local.get $y) (local.get $y))) (f64.mul (local.get $z) (local.get $z))))
        (if (f64.gt (local.get $r2) (local.get $maxR2)) (then (local.set $maxR2 (local.get $r2))))

        (local.set $inPtr (i32.add (local.get $inPtr) (i32.const 24)))
        (local.set $posPtr (i32.add (local.get $posPtr) (i32.const 12)))
        (local.set $nrmPtr (i32.add (local.get $nrmPtr) (i32.const 4)))
        (local.set $uvPtr (i32.add (local.get $uvPtr) (i32.const 4)))
        (local.set $mskPtr (i32.add (local.get $mskPtr) (i32.const 4)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )

    (f64.store offset=0 (i32.const 0) (local.get $minX))
    (f64.store offset=8 (i32.const 0) (local.get $minY))
    (f64.store offset=16 (i32.const 0) (local.get $minZ))
    (f64.store offset=24 (i32.const 0) (local.get $maxX))
    (f64.store offset=32 (i32.const 0) (local.get $maxY))
    (f64.store offset=40 (i32.const 0) (local.get $maxZ))
    (f64.store offset=48 (i32.const 0) (local.get $maxR2))
    (i32.const -1)
  )

  ;; Tight-bounds pass for split vec3<f32> vertex buffers (<= 87,376 verts).
  (func (export "scan_tight_bounds") (param $count i32) (param $reset i32) (result i32)
    (if (i32.gt_u (local.get $count) (i32.const 87376))
      (then (return (i32.const -2)))
    )
    (call $scan_bounds_simd (i32.const 64) (local.get $count) (local.get $reset))
  )

  ;; 16-lane u16 index range verification; returns -1 or exact first out-of-range index.
  (func (export "verify_u16_indices") (param $count i32) (param $vertexCount i32) (result i32)
    (local $i i32) (local $limit16 i32) (local $ptr i32)
    (local $vmax v128) (local $maxIdx i32)

    (if (i32.gt_u (local.get $count) (i32.const 524256))
      (then (return (i32.const -2)))
    )
    (if (i32.eqz (local.get $count)) (then (return (i32.const -1))))

    (local.set $vmax (i16x8.splat (i32.const 0)))
    (local.set $limit16 (i32.and (local.get $count) (i32.const -16)))
    (local.set $ptr (i32.const 64))
    (local.set $i (i32.const 0))

    (block $done16
      (loop $loop16
        (br_if $done16 (i32.ge_u (local.get $i) (local.get $limit16)))
        (local.set $vmax (i16x8.max_u (local.get $vmax) (v128.load offset=0 align=2 (local.get $ptr))))
        (local.set $vmax (i16x8.max_u (local.get $vmax) (v128.load offset=16 align=2 (local.get $ptr))))
        (local.set $ptr (i32.add (local.get $ptr) (i32.const 32)))
        (local.set $i (i32.add (local.get $i) (i32.const 16)))
        (br $loop16)
      )
    )

    (local.set $vmax (i16x8.max_u (local.get $vmax) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $vmax) (local.get $vmax))))
    (local.set $vmax (i16x8.max_u (local.get $vmax) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $vmax) (local.get $vmax))))
    (local.set $vmax (i16x8.max_u (local.get $vmax) (i8x16.shuffle 2 3 0 1 6 7 4 5 10 11 8 9 14 15 12 13 (local.get $vmax) (local.get $vmax))))
    (local.set $maxIdx (i16x8.extract_lane_u 0 (local.get $vmax)))

    (block $doneTail
      (loop $loopTail
        (br_if $doneTail (i32.ge_u (local.get $i) (local.get $count)))
        (local.set $maxIdx (select (local.get $maxIdx) (i32.load16_u align=2 (local.get $ptr)) (i32.ge_u (local.get $maxIdx) (i32.load16_u align=2 (local.get $ptr)))))
        (local.set $ptr (i32.add (local.get $ptr) (i32.const 2)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loopTail)
      )
    )

    (if (i32.lt_u (local.get $maxIdx) (local.get $vertexCount))
      (then (return (i32.const -1)))
    )

    (local.set $i (i32.const 0))
    (local.set $ptr (i32.const 64))
    (block $errDone
      (loop $errLoop
        (br_if $errDone (i32.ge_u (local.get $i) (local.get $count)))
        (if (i32.ge_u (i32.load16_u align=2 (local.get $ptr)) (local.get $vertexCount))
          (then (return (local.get $i)))
        )
        (local.set $ptr (i32.add (local.get $ptr) (i32.const 2)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $errLoop)
      )
    )
    (i32.const -1)
  )

  ;; 8-lane u32 index range verification; returns -1 or exact first out-of-range index.
  (func (export "verify_u32_indices") (param $count i32) (param $vertexCount i32) (result i32)
    (local $i i32) (local $limit8 i32) (local $ptr i32)
    (local $vmax v128) (local $v i32) (local $m0 i32)

    (if (i32.gt_u (local.get $count) (i32.const 262128))
      (then (return (i32.const -2)))
    )
    (if (i32.eqz (local.get $count)) (then (return (i32.const -1))))

    (local.set $vmax (i32x4.splat (i32.const 0)))
    (local.set $limit8 (i32.and (local.get $count) (i32.const -8)))
    (local.set $ptr (i32.const 64))
    (local.set $i (i32.const 0))

    (block $done8
      (loop $loop8
        (br_if $done8 (i32.ge_u (local.get $i) (local.get $limit8)))
        (local.set $vmax (i32x4.max_u (local.get $vmax) (v128.load offset=0 align=4 (local.get $ptr))))
        (local.set $vmax (i32x4.max_u (local.get $vmax) (v128.load offset=16 align=4 (local.get $ptr))))
        (local.set $ptr (i32.add (local.get $ptr) (i32.const 32)))
        (local.set $i (i32.add (local.get $i) (i32.const 8)))
        (br $loop8)
      )
    )

    (local.set $vmax (i32x4.max_u (local.get $vmax) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $vmax) (local.get $vmax))))
    (local.set $vmax (i32x4.max_u (local.get $vmax) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $vmax) (local.get $vmax))))
    (local.set $m0 (i32x4.extract_lane 0 (local.get $vmax)))

    (block $doneTail
      (loop $loopTail
        (br_if $doneTail (i32.ge_u (local.get $i) (local.get $count)))
        (local.set $v (i32.load align=4 (local.get $ptr)))
        (if (i32.gt_u (local.get $v) (local.get $m0)) (then (local.set $m0 (local.get $v))))
        (local.set $ptr (i32.add (local.get $ptr) (i32.const 4)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loopTail)
      )
    )

    (if (i32.lt_u (local.get $m0) (local.get $vertexCount))
      (then (return (i32.const -1)))
    )

    (local.set $i (i32.const 0))
    (local.set $ptr (i32.const 64))
    (block $errDone
      (loop $errLoop
        (br_if $errDone (i32.ge_u (local.get $i) (local.get $count)))
        (if (i32.ge_u (i32.load align=4 (local.get $ptr)) (local.get $vertexCount))
          (then (return (local.get $i)))
        )
        (local.set $ptr (i32.add (local.get $ptr) (i32.const 4)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $errLoop)
      )
    )
    (i32.const -1)
  )
)

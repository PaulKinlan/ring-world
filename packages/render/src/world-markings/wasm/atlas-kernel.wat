(module
  ;; Zero-import Fixed-Width v128 SIMD WASM SDF stamp atlas rasterizer (`buildStampAtlasTexture`).
  ;; Strictly <= 4,096 B, 0 Relaxed SIMD, bounded 6 pages (384 KiB = -72.7% vs 22 pages).
  ;;
  ;; Memory layout (6 pages = 393,216 bytes):
  ;;   0x00000..0x003FF : nxArr[256] (f32)
  ;;   0x00400..0x007FF : nyArr[256] (f32)
  ;;   0x00800..0x008FF : tileRanges[16] -> (i32 startIdx, i32 count)
  ;;   0x00900..0x01FFF : cmdStream -> 24 B/cmd: [i32 op, f32 a, f32 b, f32 c, f32 d, f32 e]
  ;;   0x02000..0x023FF : waveWy[256] (f32)
  ;;   0x02400..0x027FF : waveDxSq[256] (f32)
  ;;   0x10000..0x4FFFF : tileDist[256 * 256] (f32)
  ;;   0x50000..0x5FFFF : tileOut[256 * 256] (u8)
  (memory (export "mem") 6 6)

  (global $gSize (mut i32) (i32.const 0))
  (global $gCell (mut i32) (i32.const 0))
  (global $gCell2 (mut i32) (i32.const 0))
  (global $gPxStart (mut i32) (i32.const 0))
  (global $gPxEnd (mut i32) (i32.const 0))
  (global $gHalo (mut f32) (f32.const 0.0))
  (global $gInvAaRange (mut f32) (f32.const 0.0))
  (global $gAaEdge0 (mut f32) (f32.const 0.0))
  (global $gJitterScale (mut f32) (f32.const 0.0))

  (func $clamp01_v (param $x v128) (result v128)
    (f32x4.min (f32x4.max (local.get $x) (f32x4.splat (f32.const 0.0))) (f32x4.splat (f32.const 1.0)))
  )

  (func $max_i (param $a i32) (param $b i32) (result i32)
    (select (local.get $a) (local.get $b) (i32.gt_s (local.get $a) (local.get $b)))
  )

  (func $min_i (param $a i32) (param $b i32) (result i32)
    (select (local.get $a) (local.get $b) (i32.lt_s (local.get $a) (local.get $b)))
  )

  (func $c_to_pos (param $c f32) (param $cell i32) (result f32)
    (f32.mul
      (f32.mul (f32.add (f32.mul (local.get $c) (f32.const 0.92)) (f32.const 1.0)) (f32.const 0.5))
      (f32.convert_i32_s (local.get $cell))
    )
  )

  (func $px_min (param $c f32) (param $cell i32) (result i32)
    (call $max_i (i32.const 0) (i32.trunc_sat_f32_s (f32.floor (call $c_to_pos (local.get $c) (local.get $cell)))))
  )

  (func $px_max (param $c f32) (param $cell i32) (result i32)
    (call $min_i (i32.sub (local.get $cell) (i32.const 1)) (i32.trunc_sat_f32_s (f32.ceil (call $c_to_pos (local.get $c) (local.get $cell)))))
  )

  (func $next_span_px (param $px i32) (param $rx1 i32) (param $cell i32) (result i32)
    (if (i32.le_s (i32.add (local.get $px) (i32.const 3)) (local.get $rx1))
      (then (return (local.get $px)))
    )
    (if (i32.le_s (local.get $px) (local.get $rx1))
      (then
        (return (call $max_i (i32.const 0) (call $min_i (i32.sub (local.get $rx1) (i32.const 3)) (i32.sub (local.get $cell) (i32.const 4)))))
      )
    )
    (i32.const -1)
  )

  (func $store_min4 (param $row i32) (param $px i32) (param $d v128)
    (local $addr i32)
    (local.set $addr (i32.add (i32.const 0x10000) (i32.shl (i32.add (local.get $row) (local.get $px)) (i32.const 2))))
    (v128.store align=4 (local.get $addr) (f32x4.min (v128.load align=4 (local.get $addr)) (local.get $d)))
  )

  (func $store_min4_m (param $row i32) (param $px i32) (param $d v128) (param $mask v128)
    (local $addr i32)
    (if (v128.any_true (local.get $mask))
      (then
        (local.set $addr (i32.add (i32.const 0x10000) (i32.shl (i32.add (local.get $row) (local.get $px)) (i32.const 2))))
        (v128.store align=4 (local.get $addr)
          (f32x4.min
            (v128.load align=4 (local.get $addr))
            (v128.bitselect (local.get $d) (f32x4.splat (f32.const 10.0)) (local.get $mask))
          )
        )
      )
    )
  )

  (func $sd_box_v (param $px v128) (param $py v128) (param $cx f32) (param $cy f32) (param $hx f32) (param $hy f32) (result v128)
    (local $dx v128)
    (local $dy v128)
    (local $ox v128)
    (local $oy v128)
    (local $z v128)
    (local.set $z (f32x4.splat (f32.const 0.0)))
    (local.set $dx (f32x4.sub (f32x4.abs (f32x4.sub (local.get $px) (f32x4.splat (local.get $cx)))) (f32x4.splat (local.get $hx))))
    (local.set $dy (f32x4.sub (f32x4.abs (f32x4.sub (local.get $py) (f32x4.splat (local.get $cy)))) (f32x4.splat (local.get $hy))))
    (local.set $ox (f32x4.max (local.get $dx) (local.get $z)))
    (local.set $oy (f32x4.max (local.get $dy) (local.get $z)))
    (f32x4.add
      (f32x4.sqrt (f32x4.add (f32x4.mul (local.get $ox) (local.get $ox)) (f32x4.mul (local.get $oy) (local.get $oy))))
      (f32x4.min (f32x4.max (local.get $dx) (local.get $dy)) (local.get $z))
    )
  )

  (func $sin_fast (param $x f32) (result f32)
    (local $u f32)
    (local $u2 f32)
    (local.set $u
      (f32.sub
        (local.get $x)
        (f32.mul
          (f32.const 6.283185307179586)
          (f32.floor (f32.add (f32.mul (local.get $x) (f32.const 0.15915494309189535)) (f32.const 0.5)))
        )
      )
    )
    (if (f32.gt (local.get $u) (f32.const 1.5707963267948966))
      (then (local.set $u (f32.sub (f32.const 3.141592653589793) (local.get $u))))
    )
    (if (f32.lt (local.get $u) (f32.const -1.5707963267948966))
      (then (local.set $u (f32.sub (f32.const -3.141592653589793) (local.get $u))))
    )
    (local.set $u2 (f32.mul (local.get $u) (local.get $u)))
    (f32.mul
      (local.get $u)
      (f32.sub
        (f32.const 1.0)
        (f32.mul
          (local.get $u2)
          (f32.sub
            (f32.const 0.16666667)
            (f32.mul
              (local.get $u2)
              (f32.sub
                (f32.const 0.008333334)
                (f32.mul (local.get $u2) (f32.const 0.0001984127))
              )
            )
          )
        )
      )
    )
  )

  (func $grain_hash4 (param $ixVec v128) (param $rowBase i32) (param $scale f32) (result v128)
    (local $h v128)
    (local.set $h
      (i32x4.add
        (i32x4.splat (local.get $rowBase))
        (i32x4.mul (local.get $ixVec) (i32x4.splat (i32.const 374761393)))
      )
    )
    (local.set $h
      (i32x4.mul
        (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13)))
        (i32x4.splat (i32.const 1274126177))
      )
    )
    (local.set $h (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16))))
    (f32x4.mul (f32x4.convert_i32x4_u (local.get $h)) (f32x4.splat (local.get $scale)))
  )

  (func $exec_cmd (param $cmdAddr i32) (param $cell i32) (param $pad f32)
    (local $op i32)
    (local $a f32)
    (local $b f32)
    (local $c f32)
    (local $d f32)
    (local $e f32)
    (local $x0 i32)
    (local $x1 i32)
    (local $y0 i32)
    (local $y1 i32)
    (local $px i32)
    (local $curPx i32)
    (local $py i32)
    (local $row i32)
    (local $y f32)
    (local $t1 f32)
    (local $t2 f32)
    (local $t3 f32)
    (local $t4 f32)
    (local $t5 f32)
    (local $t6 f32)
    (local $v1 v128)
    (local $v2 v128)
    (local $v3 v128)
    (local $v4 v128)
    (local $vx v128)
    (local $vy v128)
    (local $vd v128)
    (local $mask v128)

    (local.set $op (i32.load (local.get $cmdAddr)))
    (local.set $a (f32.load offset=4 (local.get $cmdAddr)))
    (local.set $b (f32.load offset=8 (local.get $cmdAddr)))
    (local.set $c (f32.load offset=12 (local.get $cmdAddr)))
    (local.set $d (f32.load offset=16 (local.get $cmdAddr)))
    (local.set $e (f32.load offset=20 (local.get $cmdAddr)))

    ;; 0: segment(ax, ay, bx, by, r)
    (if (i32.eq (local.get $op) (i32.const 0))
      (then
        (local.set $t1 (f32.add (local.get $e) (local.get $pad)))
        (local.set $x0 (call $px_min (f32.sub (f32.min (local.get $a) (local.get $c)) (local.get $t1)) (local.get $cell)))
        (local.set $x1 (call $px_max (f32.add (f32.max (local.get $a) (local.get $c)) (local.get $t1)) (local.get $cell)))
        (local.set $y0 (call $px_min (f32.neg (f32.add (f32.max (local.get $b) (local.get $d)) (local.get $t1))) (local.get $cell)))
        (local.set $y1 (call $px_max (f32.neg (f32.sub (f32.min (local.get $b) (local.get $d)) (local.get $t1))) (local.get $cell)))
        (local.set $t2 (f32.sub (local.get $c) (local.get $a))) ;; bax
        (local.set $t3 (f32.sub (local.get $d) (local.get $b))) ;; bay
        (local.set $t4 (f32.add (f32.mul (local.get $t2) (local.get $t2)) (f32.mul (local.get $t3) (local.get $t3))))
        (local.set $t5
          (if (result f32) (f32.gt (local.get $t4) (f32.const 1e-12))
            (then (f32.div (f32.const 1.0) (local.get $t4)))
            (else (f32.const 0.0))
          )
        )
        (local.set $t6 (f32.mul (local.get $t1) (local.get $t1)))
        (local.set $v1 (f32x4.splat (local.get $t2))) ;; bax
        (local.set $v2 (f32x4.splat (local.get $t5))) ;; invDenom
        (local.set $v3 (f32x4.splat (local.get $t6))) ;; maxDistSq
        (local.set $v4 (f32x4.splat (local.get $e)))  ;; r
        (local.set $py (local.get $y0))
        (block $seg_y_done
          (loop $seg_y
            (br_if $seg_y_done (i32.gt_s (local.get $py) (local.get $y1)))
            (local.set $y (f32.sub (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2)))) (local.get $b)))
            (local.set $vy (f32x4.splat (local.get $y)))
            (local.set $row (i32.mul (local.get $py) (local.get $cell)))
            (local.set $px (local.get $x0))
            (block $seg_x_done
              (loop $seg_x
                (local.set $curPx (call $next_span_px (local.get $px) (local.get $x1) (local.get $cell)))
                (br_if $seg_x_done (i32.lt_s (local.get $curPx) (i32.const 0)))
                (local.set $vx (f32x4.sub (v128.load align=4 (i32.shl (local.get $curPx) (i32.const 2))) (f32x4.splat (local.get $a))))
                (local.set $vd
                  (call $clamp01_v
                    (f32x4.mul
                      (f32x4.add (f32x4.mul (local.get $vx) (local.get $v1)) (f32x4.splat (f32.mul (local.get $y) (local.get $t3))))
                      (local.get $v2)
                    )
                  )
                )
                (local.set $vx (f32x4.sub (local.get $vx) (f32x4.mul (local.get $v1) (local.get $vd))))
                (local.set $vd (f32x4.sub (local.get $vy) (f32x4.mul (f32x4.splat (local.get $t3)) (local.get $vd))))
                (local.set $vd (f32x4.add (f32x4.mul (local.get $vx) (local.get $vx)) (f32x4.mul (local.get $vd) (local.get $vd))))
                (call $store_min4_m (local.get $row) (local.get $curPx)
                  (f32x4.sub (f32x4.sqrt (local.get $vd)) (local.get $v4))
                  (f32x4.le (local.get $vd) (local.get $v3))
                )
                (local.set $px (i32.add (local.get $curPx) (i32.const 4)))
                (br $seg_x)
              )
            )
            (local.set $py (i32.add (local.get $py) (i32.const 1)))
            (br $seg_y)
          )
        )
        (return)
      )
    )

    ;; 1: circle(cx, cy, r)
    (if (i32.eq (local.get $op) (i32.const 1))
      (then
        (local.set $t1 (f32.add (local.get $c) (local.get $pad)))
        (local.set $x0 (call $px_min (f32.sub (local.get $a) (local.get $t1)) (local.get $cell)))
        (local.set $x1 (call $px_max (f32.add (local.get $a) (local.get $t1)) (local.get $cell)))
        (local.set $y0 (call $px_min (f32.neg (f32.add (local.get $b) (local.get $t1))) (local.get $cell)))
        (local.set $y1 (call $px_max (f32.neg (f32.sub (local.get $b) (local.get $t1))) (local.get $cell)))
        (local.set $t2 (f32.mul (local.get $t1) (local.get $t1)))
        (local.set $v1 (f32x4.splat (local.get $a)))
        (local.set $v2 (f32x4.splat (local.get $t2)))
        (local.set $v3 (f32x4.splat (local.get $c)))
        (local.set $py (local.get $y0))
        (block $cir_y_done
          (loop $cir_y
            (br_if $cir_y_done (i32.gt_s (local.get $py) (local.get $y1)))
            (local.set $y (f32.sub (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2)))) (local.get $b)))
            (local.set $vy (f32x4.splat (f32.mul (local.get $y) (local.get $y))))
            (local.set $row (i32.mul (local.get $py) (local.get $cell)))
            (local.set $px (local.get $x0))
            (block $cir_x_done
              (loop $cir_x
                (local.set $curPx (call $next_span_px (local.get $px) (local.get $x1) (local.get $cell)))
                (br_if $cir_x_done (i32.lt_s (local.get $curPx) (i32.const 0)))
                (local.set $vx (f32x4.sub (v128.load align=4 (i32.shl (local.get $curPx) (i32.const 2))) (local.get $v1)))
                (local.set $vd (f32x4.add (f32x4.mul (local.get $vx) (local.get $vx)) (local.get $vy)))
                (call $store_min4_m (local.get $row) (local.get $curPx)
                  (f32x4.sub (f32x4.sqrt (local.get $vd)) (local.get $v3))
                  (f32x4.le (local.get $vd) (local.get $v2))
                )
                (local.set $px (i32.add (local.get $curPx) (i32.const 4)))
                (br $cir_x)
              )
            )
            (local.set $py (i32.add (local.get $py) (i32.const 1)))
            (br $cir_y)
          )
        )
        (return)
      )
    )

    ;; 2: ellipse(cx, cy, rx, ry)
    (if (i32.eq (local.get $op) (i32.const 2))
      (then
        (local.set $x0 (call $px_min (f32.sub (f32.sub (local.get $a) (local.get $c)) (local.get $pad)) (local.get $cell)))
        (local.set $x1 (call $px_max (f32.add (f32.add (local.get $a) (local.get $c)) (local.get $pad)) (local.get $cell)))
        (local.set $y0 (call $px_min (f32.neg (f32.add (f32.add (local.get $b) (local.get $d)) (local.get $pad))) (local.get $cell)))
        (local.set $y1 (call $px_max (f32.neg (f32.sub (f32.sub (local.get $b) (local.get $d)) (local.get $pad))) (local.get $cell)))
        (local.set $t1 (f32.div (f32.const 1.0) (local.get $c)))
        (local.set $t2 (f32.div (f32.const 1.0) (local.get $d)))
        (local.set $t3 (f32.min (local.get $c) (local.get $d)))
        (local.set $v1 (f32x4.splat (local.get $a)))
        (local.set $v2 (f32x4.splat (local.get $t1)))
        (local.set $v3 (f32x4.splat (local.get $t3)))
        (local.set $py (local.get $y0))
        (block $ell_y_done
          (loop $ell_y
            (br_if $ell_y_done (i32.gt_s (local.get $py) (local.get $y1)))
            (local.set $y (f32.mul (f32.sub (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2)))) (local.get $b)) (local.get $t2)))
            (local.set $vy (f32x4.splat (f32.mul (local.get $y) (local.get $y))))
            (local.set $row (i32.mul (local.get $py) (local.get $cell)))
            (local.set $px (local.get $x0))
            (block $ell_x_done
              (loop $ell_x
                (local.set $curPx (call $next_span_px (local.get $px) (local.get $x1) (local.get $cell)))
                (br_if $ell_x_done (i32.lt_s (local.get $curPx) (i32.const 0)))
                (local.set $vx (f32x4.mul (f32x4.sub (v128.load align=4 (i32.shl (local.get $curPx) (i32.const 2))) (local.get $v1)) (local.get $v2)))
                (call $store_min4 (local.get $row) (local.get $curPx)
                  (f32x4.mul (f32x4.sub (f32x4.sqrt (f32x4.add (f32x4.mul (local.get $vx) (local.get $vx)) (local.get $vy))) (f32x4.splat (f32.const 1.0))) (local.get $v3))
                )
                (local.set $px (i32.add (local.get $curPx) (i32.const 4)))
                (br $ell_x)
              )
            )
            (local.set $py (i32.add (local.get $py) (i32.const 1)))
            (br $ell_y)
          )
        )
        (return)
      )
    )

    ;; 3: box(cx, cy, hx, hy)
    (if (i32.eq (local.get $op) (i32.const 3))
      (then
        (local.set $x0 (call $px_min (f32.sub (f32.sub (local.get $a) (local.get $c)) (local.get $pad)) (local.get $cell)))
        (local.set $x1 (call $px_max (f32.add (f32.add (local.get $a) (local.get $c)) (local.get $pad)) (local.get $cell)))
        (local.set $y0 (call $px_min (f32.neg (f32.add (f32.add (local.get $b) (local.get $d)) (local.get $pad))) (local.get $cell)))
        (local.set $y1 (call $px_max (f32.neg (f32.sub (f32.sub (local.get $b) (local.get $d)) (local.get $pad))) (local.get $cell)))
        (local.set $py (local.get $y0))
        (block $box_y_done
          (loop $box_y
            (br_if $box_y_done (i32.gt_s (local.get $py) (local.get $y1)))
            (local.set $vy (f32x4.splat (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2))))))
            (local.set $row (i32.mul (local.get $py) (local.get $cell)))
            (local.set $px (local.get $x0))
            (block $box_x_done
              (loop $box_x
                (local.set $curPx (call $next_span_px (local.get $px) (local.get $x1) (local.get $cell)))
                (br_if $box_x_done (i32.lt_s (local.get $curPx) (i32.const 0)))
                (call $store_min4 (local.get $row) (local.get $curPx)
                  (call $sd_box_v (v128.load align=4 (i32.shl (local.get $curPx) (i32.const 2))) (local.get $vy) (local.get $a) (local.get $b) (local.get $c) (local.get $d))
                )
                (local.set $px (i32.add (local.get $curPx) (i32.const 4)))
                (br $box_x)
              )
            )
            (local.set $py (i32.add (local.get $py) (i32.const 1)))
            (br $box_y)
          )
        )
        (return)
      )
    )

    ;; 4: ring(cx, cy, r, halfThick, clipYMin)
    (if (i32.eq (local.get $op) (i32.const 4))
      (then
        (local.set $t1 (f32.add (f32.add (local.get $c) (local.get $d)) (local.get $pad)))
        (local.set $t2 (f32.max (f32.const 0.0) (f32.sub (f32.sub (local.get $c) (local.get $d)) (local.get $pad))))
        (local.set $t3 (f32.mul (local.get $t1) (local.get $t1))) ;; outerSq
        (local.set $t4 (f32.mul (local.get $t2) (local.get $t2))) ;; innerSq
        (local.set $x0 (call $px_min (f32.sub (local.get $a) (local.get $t1)) (local.get $cell)))
        (local.set $x1 (call $px_max (f32.add (local.get $a) (local.get $t1)) (local.get $cell)))
        (local.set $y0 (call $px_min (f32.neg (f32.add (local.get $b) (local.get $t1))) (local.get $cell)))
        (local.set $y1 (call $px_max (f32.neg (f32.max (f32.sub (local.get $b) (local.get $t1)) (f32.sub (local.get $e) (local.get $pad)))) (local.get $cell)))
        (local.set $v1 (f32x4.splat (local.get $a)))
        (local.set $v2 (f32x4.splat (local.get $t3)))
        (local.set $v3 (f32x4.splat (local.get $t4)))
        (local.set $py (local.get $y0))
        (block $rng_y_done
          (loop $rng_y
            (br_if $rng_y_done (i32.gt_s (local.get $py) (local.get $y1)))
            (local.set $y (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2)))))
            (local.set $t5 (f32.sub (local.get $y) (local.get $b)))
            (local.set $t5 (f32.mul (local.get $t5) (local.get $t5)))
            (if (f32.le (local.get $t5) (local.get $t3))
              (then
                (local.set $t6
                  (if (result f32) (f32.gt (local.get $e) (f32.const -1.5))
                    (then (f32.sub (local.get $e) (local.get $y)))
                    (else (f32.const -10.0))
                  )
                )
                (local.set $v4 (f32x4.splat (local.get $t6)))
                (local.set $vy (f32x4.splat (local.get $t5)))
                (local.set $row (i32.mul (local.get $py) (local.get $cell)))
                (local.set $px (local.get $x0))
                (block $rng_x_done
                  (loop $rng_x
                    (local.set $curPx (call $next_span_px (local.get $px) (local.get $x1) (local.get $cell)))
                    (br_if $rng_x_done (i32.lt_s (local.get $curPx) (i32.const 0)))
                    (local.set $vx (f32x4.sub (v128.load align=4 (i32.shl (local.get $curPx) (i32.const 2))) (local.get $v1)))
                    (local.set $vd (f32x4.add (f32x4.mul (local.get $vx) (local.get $vx)) (local.get $vy)))
                    (call $store_min4_m (local.get $row) (local.get $curPx)
                      (f32x4.max
                        (f32x4.sub (f32x4.abs (f32x4.sub (f32x4.sqrt (local.get $vd)) (f32x4.splat (local.get $c)))) (f32x4.splat (local.get $d)))
                        (local.get $v4)
                      )
                      (v128.and (f32x4.le (local.get $vd) (local.get $v2)) (f32x4.ge (local.get $vd) (local.get $v3)))
                    )
                    (local.set $px (i32.add (local.get $curPx) (i32.const 4)))
                    (br $rng_x)
                  )
                )
              )
            )
            (local.set $py (i32.add (local.get $py) (i32.const 1)))
            (br $rng_y)
          )
        )
        (return)
      )
    )

    ;; 5: wave(yOff)
    (if (i32.eq (local.get $op) (i32.const 5))
      (then
        (local.set $t1 (f32.add (f32.const 0.05) (local.get $pad)))
        (local.set $x0 (call $px_min (f32.sub (f32.const -0.69) (local.get $pad)) (local.get $cell)))
        (local.set $x1 (call $px_max (f32.add (f32.const 0.69) (local.get $pad)) (local.get $cell)))
        (local.set $y0 (call $px_min (f32.neg (f32.add (f32.add (local.get $a) (f32.const 0.125)) (local.get $pad))) (local.get $cell)))
        (local.set $y1 (call $px_max (f32.neg (f32.sub (f32.sub (local.get $a) (f32.const 0.125)) (local.get $pad))) (local.get $cell)))
        (local.set $t2 (f32.mul (local.get $t1) (local.get $t1)))
        (local.set $px (local.get $x0))
        (block $wav_pre_done
          (loop $wav_pre
            (br_if $wav_pre_done (i32.gt_s (local.get $px) (local.get $x1)))
            (local.set $y (f32.load (i32.shl (local.get $px) (i32.const 2))))
            (f32.store
              (i32.add (i32.const 0x02000) (i32.shl (local.get $px) (i32.const 2)))
              (f32.add (local.get $a) (f32.mul (f32.const 0.075) (call $sin_fast (f32.mul (local.get $y) (f32.const 7.2)))))
            )
            (local.set $t3 (f32.max (f32.sub (f32.abs (local.get $y)) (f32.const 0.64)) (f32.const 0.0)))
            (f32.store
              (i32.add (i32.const 0x02400) (i32.shl (local.get $px) (i32.const 2)))
              (f32.mul (local.get $t3) (local.get $t3))
            )
            (local.set $px (i32.add (local.get $px) (i32.const 1)))
            (br $wav_pre)
          )
        )
        (local.set $v1 (f32x4.splat (local.get $t2)))
        (local.set $v2 (f32x4.splat (f32.const 0.05)))
        (local.set $py (local.get $y0))
        (block $wav_y_done
          (loop $wav_y
            (br_if $wav_y_done (i32.gt_s (local.get $py) (local.get $y1)))
            (local.set $vy (f32x4.splat (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2))))))
            (local.set $row (i32.mul (local.get $py) (local.get $cell)))
            (local.set $px (local.get $x0))
            (block $wav_x_done
              (loop $wav_x
                (local.set $curPx (call $next_span_px (local.get $px) (local.get $x1) (local.get $cell)))
                (br_if $wav_x_done (i32.lt_s (local.get $curPx) (i32.const 0)))
                (local.set $vx (f32x4.sub (local.get $vy) (v128.load align=4 (i32.add (i32.const 0x02000) (i32.shl (local.get $curPx) (i32.const 2))))))
                (local.set $vd (f32x4.add (v128.load align=4 (i32.add (i32.const 0x02400) (i32.shl (local.get $curPx) (i32.const 2)))) (f32x4.mul (local.get $vx) (local.get $vx))))
                (call $store_min4_m (local.get $row) (local.get $curPx)
                  (f32x4.sub (f32x4.sqrt (local.get $vd)) (local.get $v2))
                  (f32x4.le (local.get $vd) (local.get $v1))
                )
                (local.set $px (i32.add (local.get $curPx) (i32.const 4)))
                (br $wav_x)
              )
            )
            (local.set $py (i32.add (local.get $py) (i32.const 1)))
            (br $wav_y)
          )
        )
        (return)
      )
    )

    ;; 6: eclipseSun(r, bx, by, bhx, bhy)
    (if (i32.eq (local.get $op) (i32.const 6))
      (then
        (local.set $t1 (f32.add (local.get $a) (local.get $pad)))
        (local.set $x0 (call $px_min (f32.neg (local.get $t1)) (local.get $cell)))
        (local.set $x1 (call $px_max (local.get $t1) (local.get $cell)))
        (local.set $y0 (call $px_min (f32.neg (local.get $t1)) (local.get $cell)))
        (local.set $y1 (call $px_max (local.get $t1) (local.get $cell)))
        (local.set $v1 (f32x4.splat (local.get $a)))
        (local.set $v2 (f32x4.splat (local.get $pad)))
        (local.set $py (local.get $y0))
        (block $ecl_y_done
          (loop $ecl_y
            (br_if $ecl_y_done (i32.gt_s (local.get $py) (local.get $y1)))
            (local.set $y (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2)))))
            (local.set $vy (f32x4.splat (local.get $y)))
            (local.set $v3 (f32x4.splat (f32.mul (local.get $y) (local.get $y))))
            (local.set $row (i32.mul (local.get $py) (local.get $cell)))
            (local.set $px (local.get $x0))
            (block $ecl_x_done
              (loop $ecl_x
                (local.set $curPx (call $next_span_px (local.get $px) (local.get $x1) (local.get $cell)))
                (br_if $ecl_x_done (i32.lt_s (local.get $curPx) (i32.const 0)))
                (local.set $vx (v128.load align=4 (i32.shl (local.get $curPx) (i32.const 2))))
                (local.set $vd (f32x4.sub (f32x4.sqrt (f32x4.add (f32x4.mul (local.get $vx) (local.get $vx)) (local.get $v3))) (local.get $v1)))
                (call $store_min4_m (local.get $row) (local.get $curPx)
                  (f32x4.max (local.get $vd) (f32x4.neg (call $sd_box_v (local.get $vx) (local.get $vy) (local.get $b) (local.get $c) (local.get $d) (local.get $e))))
                  (f32x4.le (local.get $vd) (local.get $v2))
                )
                (local.set $px (i32.add (local.get $curPx) (i32.const 4)))
                (br $ecl_x)
              )
            )
            (local.set $py (i32.add (local.get $py) (i32.const 1)))
            (br $ecl_y)
          )
        )
        (return)
      )
    )

    ;; 7: diamond(size, r) | 8: octagon(size, r) | 9: hex(size, r)
    (local.set $t1
      (if (result f32) (i32.eq (local.get $op) (i32.const 7))
        (then (f32.add (local.get $a) (f32.mul (f32.add (local.get $b) (local.get $pad)) (f32.const 1.41421356))))
        (else
          (if (result f32) (i32.eq (local.get $op) (i32.const 8))
            (then (f32.add (f32.add (local.get $a) (local.get $b)) (local.get $pad)))
            (else (f32.div (f32.add (f32.add (local.get $a) (local.get $b)) (local.get $pad)) (f32.const 0.866)))
          )
        )
      )
    )
    (local.set $t2
      (if (result f32) (i32.eq (local.get $op) (i32.const 9))
        (then (f32.add (f32.add (local.get $a) (local.get $b)) (local.get $pad)))
        (else (local.get $t1))
      )
    )
    (local.set $x0 (call $px_min (f32.neg (local.get $t1)) (local.get $cell)))
    (local.set $x1 (call $px_max (local.get $t1) (local.get $cell)))
    (local.set $y0 (call $px_min (f32.neg (local.get $t2)) (local.get $cell)))
    (local.set $y1 (call $px_max (local.get $t2) (local.get $cell)))
    (local.set $v1 (f32x4.splat (local.get $a)))
    (local.set $v2 (f32x4.splat (local.get $b)))
    (local.set $v3 (f32x4.splat (local.get $pad)))
    (local.set $py (local.get $y0))
    (block $poly_y_done
      (loop $poly_y
        (br_if $poly_y_done (i32.gt_s (local.get $py) (local.get $y1)))
        (local.set $vy (f32x4.splat (f32.abs (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2)))))))
        (local.set $row (i32.mul (local.get $py) (local.get $cell)))
        (local.set $px (local.get $x0))
        (block $poly_x_done
          (loop $poly_x
            (local.set $curPx (call $next_span_px (local.get $px) (local.get $x1) (local.get $cell)))
            (br_if $poly_x_done (i32.lt_s (local.get $curPx) (i32.const 0)))
            (local.set $vx (f32x4.abs (v128.load align=4 (i32.shl (local.get $curPx) (i32.const 2)))))
            (if (i32.eq (local.get $op) (i32.const 7))
              (then
                (local.set $vd (f32x4.sub (f32x4.mul (f32x4.abs (f32x4.sub (f32x4.add (local.get $vx) (local.get $vy)) (local.get $v1))) (f32x4.splat (f32.const 0.70710678))) (local.get $v2)))
              )
              (else
                (if (i32.eq (local.get $op) (i32.const 8))
                  (then
                    (local.set $vd
                      (f32x4.sub
                        (f32x4.abs (f32x4.sub (f32x4.max (f32x4.max (local.get $vx) (local.get $vy)) (f32x4.mul (f32x4.add (local.get $vx) (local.get $vy)) (f32x4.splat (f32.const 0.70710678)))) (local.get $v1)))
                        (local.get $v2)
                      )
                    )
                  )
                  (else
                    (local.set $vd
                      (f32x4.sub
                        (f32x4.abs (f32x4.sub (f32x4.max (f32x4.add (f32x4.mul (local.get $vx) (f32x4.splat (f32.const 0.866))) (f32x4.mul (local.get $vy) (f32x4.splat (f32.const 0.5)))) (local.get $vy)) (local.get $v1)))
                        (local.get $v2)
                      )
                    )
                  )
                )
              )
            )
            (call $store_min4_m (local.get $row) (local.get $curPx) (local.get $vd) (f32x4.le (local.get $vd) (local.get $v3)))
            (local.set $px (i32.add (local.get $curPx) (i32.const 4)))
            (br $poly_x)
          )
        )
        (local.set $py (i32.add (local.get $py) (i32.const 1)))
        (br $poly_y)
      )
    )
  )

  (func $prepare (param $safeSize i32)
    (local $cell i32)
    (local $i i32)
    (local $invCell f32)
    (local $invMargin f32)
    (local $aaWidth f32)
    (local $nx f32)
    (local $pxMin i32)
    (local $pxMax i32)

    (local.set $cell (i32.shr_u (local.get $safeSize) (i32.const 2)))
    (global.set $gSize (local.get $safeSize))
    (global.set $gCell (local.get $cell))
    (global.set $gCell2 (i32.mul (local.get $cell) (local.get $cell)))

    (local.set $invCell (f32.div (f32.const 1.0) (f32.convert_i32_s (local.get $cell))))
    (local.set $invMargin (f32.div (f32.const 1.0) (f32.const 0.92)))
    (local.set $aaWidth (f32.max (f32.const 0.028) (f32.mul (f32.const 2.2) (local.get $invCell))))
    (global.set $gHalo (f32.mul (local.get $aaWidth) (f32.const 1.8)))
    (global.set $gInvAaRange (f32.div (f32.const 1.0) (f32.mul (local.get $aaWidth) (f32.const 1.3))))
    (global.set $gAaEdge0 (f32.mul (f32.neg (local.get $aaWidth)) (f32.const 0.4)))
    (global.set $gJitterScale (f32.mul (local.get $aaWidth) (f32.const 1.45)))

    (local.set $pxMin (local.get $cell))
    (local.set $pxMax (i32.const -1))
    (local.set $i (i32.const 0))
    (block $lut_done
      (loop $lut
        (br_if $lut_done (i32.ge_s (local.get $i) (local.get $cell)))
        (local.set $nx
          (f32.mul
            (f32.sub (f32.mul (f32.const 2.0) (f32.mul (f32.add (f32.convert_i32_s (local.get $i)) (f32.const 0.5)) (local.get $invCell))) (f32.const 1.0))
            (local.get $invMargin)
          )
        )
        (f32.store (i32.shl (local.get $i) (i32.const 2)) (local.get $nx))
        (f32.store (i32.add (i32.const 0x0400) (i32.shl (local.get $i) (i32.const 2))) (f32.neg (local.get $nx)))
        (if (i32.and (f32.gt (local.get $nx) (f32.const -1.0)) (f32.lt (local.get $nx) (f32.const 1.0)))
          (then
            (if (i32.lt_s (local.get $i) (local.get $pxMin)) (then (local.set $pxMin (local.get $i))))
            (local.set $pxMax (local.get $i))
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lut)
      )
    )
    (global.set $gPxStart (local.get $pxMin))
    (global.set $gPxEnd (local.get $pxMax))
  )

  ;; Bakes one tile (`0..15`) into `tileOut` (`0x50000..`, `cell * cell` u8 bytes).
  (func (export "bakeStampAtlas") (param $safeSize i32) (param $tileIdx i32)
    (local $cell i32)
    (local $i i32)
    (local $end i32)
    (local $cmdIdx i32)
    (local $cmdEnd i32)
    (local $py i32)
    (local $px i32)
    (local $curPx i32)
    (local $pxStart i32)
    (local $pxEnd i32)
    (local $row i32)
    (local $outRow i32)
    (local $rowBase0 i32)
    (local $rowBase1 i32)
    (local $tileBase0 i32)
    (local $tileBase1 i32)
    (local $haloV v128)
    (local $distV v128)
    (local $grainV v128)
    (local $tV v128)
    (local $alphaV v128)
    (local $mask v128)
    (local $pxVec v128)
    (local $qVec v128)

    (if (i32.ne (local.get $safeSize) (global.get $gSize))
      (then (call $prepare (local.get $safeSize)))
    )
    (local.set $cell (global.get $gCell))

    ;; Zero tileOut (`cell * cell` bytes at 0x50000) via v128.store.
    (local.set $i (i32.const 0x50000))
    (local.set $end (i32.add (i32.const 0x50000) (global.get $gCell2)))
    (local.set $tV (v128.const i32x4 0 0 0 0))
    (block $clr_done
      (loop $clr
        (br_if $clr_done (i32.ge_u (local.get $i) (local.get $end)))
        (v128.store (local.get $i) (local.get $tV))
        (local.set $i (i32.add (local.get $i) (i32.const 16)))
        (br $clr)
      )
    )

    ;; Fill tileDist (`cell * cell` floats at 0x10000) with 10.0 via v128.store.
    (local.set $i (i32.const 0x10000))
    (local.set $end (i32.add (i32.const 0x10000) (i32.shl (global.get $gCell2) (i32.const 2))))
    (local.set $haloV (f32x4.splat (f32.const 10.0)))
    (block $fill_done
      (loop $fill_loop
        (br_if $fill_done (i32.ge_u (local.get $i) (local.get $end)))
        (v128.store (local.get $i) (local.get $haloV))
        (local.set $i (i32.add (local.get $i) (i32.const 16)))
        (br $fill_loop)
      )
    )

    ;; Execute tile commands
    (local.set $i (i32.add (i32.const 0x0800) (i32.shl (local.get $tileIdx) (i32.const 3))))
    (local.set $cmdIdx (i32.load (local.get $i)))
    (local.set $cmdEnd (i32.add (local.get $cmdIdx) (i32.load offset=4 (local.get $i))))
    (block $cmd_done
      (loop $cmd_loop
        (br_if $cmd_done (i32.ge_s (local.get $cmdIdx) (local.get $cmdEnd)))
        (call $exec_cmd
          (i32.add (i32.const 0x0900) (i32.mul (local.get $cmdIdx) (i32.const 24)))
          (local.get $cell)
          (global.get $gHalo)
        )
        (local.set $cmdIdx (i32.add (local.get $cmdIdx) (i32.const 1)))
        (br $cmd_loop)
      )
    )

    ;; Vectorized mineral-grain edge stipple finalize into tileOut (0x50000..)
    (local.set $haloV (f32x4.splat (global.get $gHalo)))
    (local.set $pxStart (global.get $gPxStart))
    (local.set $pxEnd (global.get $gPxEnd))
    (local.set $tileBase0 (i32.mul (local.get $tileIdx) (i32.const 2147483647)))
    (local.set $tileBase1 (i32.mul (i32.add (local.get $tileIdx) (i32.const 31)) (i32.const 2147483647)))
    (local.set $py (local.get $pxStart))
    (block $fin_y_done
      (loop $fin_y
        (br_if $fin_y_done (i32.gt_s (local.get $py) (local.get $pxEnd)))
        (local.set $row (i32.mul (local.get $py) (local.get $cell)))
        (local.set $outRow (i32.add (i32.const 0x50000) (local.get $row)))
        (local.set $rowBase0 (i32.add (i32.mul (local.get $py) (i32.const 668265263)) (local.get $tileBase0)))
        (local.set $rowBase1 (i32.add (i32.mul (i32.shr_s (local.get $py) (i32.const 1)) (i32.const 668265263)) (local.get $tileBase1)))
        (local.set $px (local.get $pxStart))
        (block $fin_x_done
          (loop $fin_x
            (local.set $curPx (call $next_span_px (local.get $px) (local.get $pxEnd) (local.get $cell)))
            (br_if $fin_x_done (i32.lt_s (local.get $curPx) (i32.const 0)))
            (local.set $distV (v128.load align=4 (i32.add (i32.const 0x10000) (i32.shl (i32.add (local.get $row) (local.get $curPx)) (i32.const 2)))))
            (local.set $mask (f32x4.le (local.get $distV) (local.get $haloV)))
            (if (v128.any_true (local.get $mask))
              (then
                (local.set $pxVec (i32x4.add (i32x4.splat (local.get $curPx)) (v128.const i32x4 0 1 2 3)))
                (local.set $grainV
                  (f32x4.add
                    (call $grain_hash4 (local.get $pxVec) (local.get $rowBase0) (f32.const 1.2805684e-10)) ;; 0.55 / 4294967295
                    (call $grain_hash4 (i32x4.shr_s (local.get $pxVec) (i32.const 1)) (local.get $rowBase1) (f32.const 1.0477379e-10)) ;; 0.45 / 4294967295
                  )
                )
                (local.set $tV
                  (call $clamp01_v
                    (f32x4.mul
                      (f32x4.sub
                        (f32x4.add
                          (local.get $distV)
                          (f32x4.mul (f32x4.sub (local.get $grainV) (f32x4.splat (f32.const 0.5))) (f32x4.splat (global.get $gJitterScale)))
                        )
                        (f32x4.splat (global.get $gAaEdge0))
                      )
                      (f32x4.splat (global.get $gInvAaRange))
                    )
                  )
                )
                (local.set $alphaV
                  (f32x4.sub
                    (f32x4.splat (f32.const 1.0))
                    (f32x4.mul (f32x4.mul (local.get $tV) (local.get $tV)) (f32x4.sub (f32x4.splat (f32.const 3.0)) (f32x4.mul (f32x4.splat (f32.const 2.0)) (local.get $tV))))
                  )
                )
                (local.set $mask (v128.and (local.get $mask) (f32x4.gt (local.get $alphaV) (f32x4.splat (f32.const 0.004)))))
                (local.set $alphaV
                  (call $clamp01_v
                    (f32x4.mul (local.get $alphaV) (f32x4.add (f32x4.splat (f32.const 0.84)) (f32x4.mul (f32x4.splat (f32.const 0.16)) (local.get $grainV))))
                  )
                )
                (local.set $qVec
                  (v128.and
                    (i32x4.trunc_sat_f32x4_s (f32x4.floor (f32x4.add (f32x4.mul (local.get $alphaV) (f32x4.splat (f32.const 255.0))) (f32x4.splat (f32.const 0.5)))))
                    (local.get $mask)
                  )
                )
                (local.set $qVec (i16x8.narrow_i32x4_s (local.get $qVec) (local.get $qVec)))
                (local.set $qVec (i8x16.narrow_i16x8_u (local.get $qVec) (local.get $qVec)))
                (i32.store align=1 (i32.add (local.get $outRow) (local.get $curPx)) (i32x4.extract_lane 0 (local.get $qVec)))
              )
            )
            (local.set $px (i32.add (local.get $curPx) (i32.const 4)))
            (br $fin_x)
          )
        )
        (local.set $py (i32.add (local.get $py) (i32.const 1)))
        (br $fin_y)
      )
    )
  )
)

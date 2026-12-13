(module
  ;; Zero-import synchronous WASM SDF stamp atlas rasterizer (`buildStampAtlasTexture`, #1860).
  ;; Strictly <= 4,096 B; evaluates primitive stream + mineral-grain edge stipple into `mem`.
  ;;
  ;; Memory layout (22 pages = 1,441,792 bytes):
  ;;   0x00000..0x003FF : nxArr[256] (f32)
  ;;   0x00400..0x007FF : nyArr[256] (f32)
  ;;   0x00800..0x008FF : tileRanges[16] -> (i32 startIdx, i32 count)
  ;;   0x00900..0x01FFF : cmdStream -> 24 B/cmd: [i32 op, f32 a, f32 b, f32 c, f32 d, f32 e]
  ;;   0x10000..0x4FFFF : tileDist[256 * 256] (f32)
  ;;   0x50000..0x14FFFF: atlasOut[1024 * 1024] (u8)
  (memory (export "mem") 22 22)

  (func $clamp01 (param $x f64) (result f64)
    (if (result f64) (f64.le (local.get $x) (f64.const 0.0))
      (then (f64.const 0.0))
      (else (f64.min (local.get $x) (f64.const 1.0)))
    )
  )

  (func $max_i (param $a i32) (param $b i32) (result i32)
    (if (result i32) (i32.gt_s (local.get $a) (local.get $b))
      (then (local.get $a))
      (else (local.get $b))
    )
  )

  (func $min_i (param $a i32) (param $b i32) (result i32)
    (if (result i32) (i32.lt_s (local.get $a) (local.get $b))
      (then (local.get $a))
      (else (local.get $b))
    )
  )

  (func $px_min (param $c f64) (param $cell i32) (result i32)
    (call $max_i
      (i32.const 0)
      (i32.trunc_f64_s
        (f64.floor
          (f64.mul
            (f64.mul (f64.add (f64.mul (local.get $c) (f64.const 0.92)) (f64.const 1.0)) (f64.const 0.5))
            (f64.convert_i32_s (local.get $cell))
          )
        )
      )
    )
  )

  (func $px_max (param $c f64) (param $cell i32) (result i32)
    (call $min_i
      (i32.sub (local.get $cell) (i32.const 1))
      (i32.trunc_f64_s
        (f64.ceil
          (f64.mul
            (f64.mul (f64.add (f64.mul (local.get $c) (f64.const 0.92)) (f64.const 1.0)) (f64.const 0.5))
            (f64.convert_i32_s (local.get $cell))
          )
        )
      )
    )
  )

  (func $py_min (param $yTop f64) (param $cell i32) (result i32)
    (call $max_i
      (i32.const 0)
      (i32.trunc_f64_s
        (f64.floor
          (f64.mul
            (f64.mul (f64.sub (f64.const 1.0) (f64.mul (local.get $yTop) (f64.const 0.92))) (f64.const 0.5))
            (f64.convert_i32_s (local.get $cell))
          )
        )
      )
    )
  )

  (func $py_max (param $yBot f64) (param $cell i32) (result i32)
    (call $min_i
      (i32.sub (local.get $cell) (i32.const 1))
      (i32.trunc_f64_s
        (f64.ceil
          (f64.mul
            (f64.mul (f64.sub (f64.const 1.0) (f64.mul (local.get $yBot) (f64.const 0.92))) (f64.const 0.5))
            (f64.convert_i32_s (local.get $cell))
          )
        )
      )
    )
  )

  (func $store_min_dist (param $idx i32) (param $d f64)
    (local $addr i32)
    (local $df f32)
    (local.set $addr (i32.add (i32.const 0x10000) (i32.shl (local.get $idx) (i32.const 2))))
    (local.set $df (f32.demote_f64 (local.get $d)))
    (if (f32.lt (local.get $df) (f32.load (local.get $addr)))
      (then (f32.store (local.get $addr) (local.get $df)))
    )
  )

  (func $sd_box (param $px f64) (param $py f64) (param $cx f64) (param $cy f64) (param $hx f64) (param $hy f64) (result f64)
    (local $dx f64)
    (local $dy f64)
    (local $ox f64)
    (local $oy f64)
    (local.set $dx (f64.sub (f64.abs (f64.sub (local.get $px) (local.get $cx))) (local.get $hx)))
    (local.set $dy (f64.sub (f64.abs (f64.sub (local.get $py) (local.get $cy))) (local.get $hy)))
    (local.set $ox (f64.max (local.get $dx) (f64.const 0.0)))
    (local.set $oy (f64.max (local.get $dy) (f64.const 0.0)))
    (f64.add
      (f64.sqrt (f64.add (f64.mul (local.get $ox) (local.get $ox)) (f64.mul (local.get $oy) (local.get $oy))))
      (f64.min (f64.max (local.get $dx) (local.get $dy)) (f64.const 0.0))
    )
  )

  (func $sin_fast (param $x f64) (result f64)
    (local $u f64)
    (local $u2 f64)
    ;; Range reduce to [-pi, pi]
    (local.set $u
      (f64.sub
        (local.get $x)
        (f64.mul
          (f64.const 6.283185307179586)
          (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 0.15915494309189535)) (f64.const 0.5)))
        )
      )
    )
    ;; Fold to [-pi/2, pi/2]
    (if (f64.gt (local.get $u) (f64.const 1.5707963267948966))
      (then (local.set $u (f64.sub (f64.const 3.141592653589793) (local.get $u))))
    )
    (if (f64.lt (local.get $u) (f64.const -1.5707963267948966))
      (then (local.set $u (f64.sub (f64.const -3.141592653589793) (local.get $u))))
    )
    (local.set $u2 (f64.mul (local.get $u) (local.get $u)))
    (f64.mul
      (local.get $u)
      (f64.sub
        (f64.const 1.0)
        (f64.mul
          (local.get $u2)
          (f64.sub
            (f64.const 0.16666666666666666)
            (f64.mul
              (local.get $u2)
              (f64.sub
                (f64.const 0.008333333333333333)
                (f64.mul
                  (local.get $u2)
                  (f64.sub
                    (f64.const 0.0001984126984126984)
                    (f64.mul (local.get $u2) (f64.const 2.7557319223985893e-6))
                  )
                )
              )
            )
          )
        )
      )
    )
  )

  (func $grain_hash (param $ix i32) (param $iy i32) (param $tile i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.add
        (i32.add
          (i32.mul (local.get $ix) (i32.const 374761393))
          (i32.mul (local.get $iy) (i32.const 668265263))
        )
        (i32.mul (local.get $tile) (i32.const 2147483647))
      )
    )
    (local.set $h
      (i32.mul
        (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13)))
        (i32.const 1274126177)
      )
    )
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (f64.div (f64.convert_i32_u (local.get $h)) (f64.const 4294967295.0))
  )

  (func $exec_cmd (param $cmdAddr i32) (param $cell i32) (param $pad f64)
    (local $op i32)
    (local $a f64)
    (local $b f64)
    (local $c f64)
    (local $d f64)
    (local $e f64)
    (local $x0 i32)
    (local $x1 i32)
    (local $y0 i32)
    (local $y1 i32)
    (local $px i32)
    (local $py i32)
    (local $row i32)
    (local $x f64)
    (local $y f64)
    (local $t1 f64)
    (local $t2 f64)
    (local $t3 f64)
    (local $t4 f64)
    (local $t5 f64)
    (local $t6 f64)
    (local $t7 f64)

    (local.set $op (i32.load (local.get $cmdAddr)))
    (local.set $a (f64.promote_f32 (f32.load offset=4 (local.get $cmdAddr))))
    (local.set $b (f64.promote_f32 (f32.load offset=8 (local.get $cmdAddr))))
    (local.set $c (f64.promote_f32 (f32.load offset=12 (local.get $cmdAddr))))
    (local.set $d (f64.promote_f32 (f32.load offset=16 (local.get $cmdAddr))))
    (local.set $e (f64.promote_f32 (f32.load offset=20 (local.get $cmdAddr))))

    ;; 0: segment(ax, ay, bx, by, r)
    (if (i32.eq (local.get $op) (i32.const 0))
      (then
        (local.set $t1 (f64.add (local.get $e) (local.get $pad))) ;; expand
        (local.set $x0 (call $px_min (f64.sub (f64.min (local.get $a) (local.get $c)) (local.get $t1)) (local.get $cell)))
        (local.set $x1 (call $px_max (f64.add (f64.max (local.get $a) (local.get $c)) (local.get $t1)) (local.get $cell)))
        (local.set $y0 (call $py_min (f64.add (f64.max (local.get $b) (local.get $d)) (local.get $t1)) (local.get $cell)))
        (local.set $y1 (call $py_max (f64.sub (f64.min (local.get $b) (local.get $d)) (local.get $t1)) (local.get $cell)))
        (local.set $t2 (f64.sub (local.get $c) (local.get $a))) ;; bax
        (local.set $t3 (f64.sub (local.get $d) (local.get $b))) ;; bay
        (local.set $t4 (f64.add (f64.mul (local.get $t2) (local.get $t2)) (f64.mul (local.get $t3) (local.get $t3))))
        (local.set $t5
          (if (result f64) (f64.gt (local.get $t4) (f64.const 1e-12))
            (then (f64.div (f64.const 1.0) (local.get $t4)))
            (else (f64.const 0.0))
          )
        )
        (local.set $t6 (f64.mul (local.get $t1) (local.get $t1))) ;; maxDistSq
        (local.set $py (local.get $y0))
        (block $seg_y_done
          (loop $seg_y
            (br_if $seg_y_done (i32.gt_s (local.get $py) (local.get $y1)))
            (local.set $y (f64.sub (f64.promote_f32 (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2))))) (local.get $b)))
            (local.set $row (i32.mul (local.get $py) (local.get $cell)))
            (local.set $px (local.get $x0))
            (block $seg_x_done
              (loop $seg_x
                (br_if $seg_x_done (i32.gt_s (local.get $px) (local.get $x1)))
                (local.set $x (f64.sub (f64.promote_f32 (f32.load (i32.shl (local.get $px) (i32.const 2)))) (local.get $a)))
                (local.set $t7
                  (call $clamp01
                    (f64.mul
                      (f64.add (f64.mul (local.get $x) (local.get $t2)) (f64.mul (local.get $y) (local.get $t3)))
                      (local.get $t5)
                    )
                  )
                )
                (local.set $t1 (f64.sub (local.get $x) (f64.mul (local.get $t2) (local.get $t7))))
                (local.set $t4 (f64.sub (local.get $y) (f64.mul (local.get $t3) (local.get $t7))))
                (local.set $t1 (f64.add (f64.mul (local.get $t1) (local.get $t1)) (f64.mul (local.get $t4) (local.get $t4))))
                (if (f64.le (local.get $t1) (local.get $t6))
                  (then
                    (call $store_min_dist (i32.add (local.get $row) (local.get $px)) (f64.sub (f64.sqrt (local.get $t1)) (local.get $e)))
                  )
                )
                (local.set $px (i32.add (local.get $px) (i32.const 1)))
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
        (local.set $t1 (f64.add (local.get $c) (local.get $pad)))
        (local.set $x0 (call $px_min (f64.sub (local.get $a) (local.get $t1)) (local.get $cell)))
        (local.set $x1 (call $px_max (f64.add (local.get $a) (local.get $t1)) (local.get $cell)))
        (local.set $y0 (call $py_min (f64.add (local.get $b) (local.get $t1)) (local.get $cell)))
        (local.set $y1 (call $py_max (f64.sub (local.get $b) (local.get $t1)) (local.get $cell)))
        (local.set $t2 (f64.mul (local.get $t1) (local.get $t1)))
        (local.set $py (local.get $y0))
        (block $cir_y_done
          (loop $cir_y
            (br_if $cir_y_done (i32.gt_s (local.get $py) (local.get $y1)))
            (local.set $y (f64.sub (f64.promote_f32 (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2))))) (local.get $b)))
            (local.set $t3 (f64.mul (local.get $y) (local.get $y)))
            (local.set $row (i32.mul (local.get $py) (local.get $cell)))
            (local.set $px (local.get $x0))
            (block $cir_x_done
              (loop $cir_x
                (br_if $cir_x_done (i32.gt_s (local.get $px) (local.get $x1)))
                (local.set $x (f64.sub (f64.promote_f32 (f32.load (i32.shl (local.get $px) (i32.const 2)))) (local.get $a)))
                (local.set $t4 (f64.add (f64.mul (local.get $x) (local.get $x)) (local.get $t3)))
                (if (f64.le (local.get $t4) (local.get $t2))
                  (then
                    (call $store_min_dist (i32.add (local.get $row) (local.get $px)) (f64.sub (f64.sqrt (local.get $t4)) (local.get $c)))
                  )
                )
                (local.set $px (i32.add (local.get $px) (i32.const 1)))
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
        (local.set $x0 (call $px_min (f64.sub (f64.sub (local.get $a) (local.get $c)) (local.get $pad)) (local.get $cell)))
        (local.set $x1 (call $px_max (f64.add (f64.add (local.get $a) (local.get $c)) (local.get $pad)) (local.get $cell)))
        (local.set $y0 (call $py_min (f64.add (f64.add (local.get $b) (local.get $d)) (local.get $pad)) (local.get $cell)))
        (local.set $y1 (call $py_max (f64.sub (f64.sub (local.get $b) (local.get $d)) (local.get $pad)) (local.get $cell)))
        (local.set $t1 (f64.div (f64.const 1.0) (local.get $c)))
        (local.set $t2 (f64.div (f64.const 1.0) (local.get $d)))
        (local.set $t3 (f64.min (local.get $c) (local.get $d)))
        (local.set $py (local.get $y0))
        (block $ell_y_done
          (loop $ell_y
            (br_if $ell_y_done (i32.gt_s (local.get $py) (local.get $y1)))
            (local.set $y (f64.mul (f64.sub (f64.promote_f32 (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2))))) (local.get $b)) (local.get $t2)))
            (local.set $t4 (f64.mul (local.get $y) (local.get $y)))
            (local.set $row (i32.mul (local.get $py) (local.get $cell)))
            (local.set $px (local.get $x0))
            (block $ell_x_done
              (loop $ell_x
                (br_if $ell_x_done (i32.gt_s (local.get $px) (local.get $x1)))
                (local.set $x (f64.mul (f64.sub (f64.promote_f32 (f32.load (i32.shl (local.get $px) (i32.const 2)))) (local.get $a)) (local.get $t1)))
                (call $store_min_dist
                  (i32.add (local.get $row) (local.get $px))
                  (f64.mul (f64.sub (f64.sqrt (f64.add (f64.mul (local.get $x) (local.get $x)) (local.get $t4))) (f64.const 1.0)) (local.get $t3))
                )
                (local.set $px (i32.add (local.get $px) (i32.const 1)))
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
        (local.set $x0 (call $px_min (f64.sub (f64.sub (local.get $a) (local.get $c)) (local.get $pad)) (local.get $cell)))
        (local.set $x1 (call $px_max (f64.add (f64.add (local.get $a) (local.get $c)) (local.get $pad)) (local.get $cell)))
        (local.set $y0 (call $py_min (f64.add (f64.add (local.get $b) (local.get $d)) (local.get $pad)) (local.get $cell)))
        (local.set $y1 (call $py_max (f64.sub (f64.sub (local.get $b) (local.get $d)) (local.get $pad)) (local.get $cell)))
        (local.set $py (local.get $y0))
        (block $box_y_done
          (loop $box_y
            (br_if $box_y_done (i32.gt_s (local.get $py) (local.get $y1)))
            (local.set $y (f64.promote_f32 (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2))))))
            (local.set $row (i32.mul (local.get $py) (local.get $cell)))
            (local.set $px (local.get $x0))
            (block $box_x_done
              (loop $box_x
                (br_if $box_x_done (i32.gt_s (local.get $px) (local.get $x1)))
                (local.set $x (f64.promote_f32 (f32.load (i32.shl (local.get $px) (i32.const 2)))))
                (call $store_min_dist
                  (i32.add (local.get $row) (local.get $px))
                  (call $sd_box (local.get $x) (local.get $y) (local.get $a) (local.get $b) (local.get $c) (local.get $d))
                )
                (local.set $px (i32.add (local.get $px) (i32.const 1)))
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
        (local.set $t1 (f64.add (f64.add (local.get $c) (local.get $d)) (local.get $pad))) ;; outer
        (local.set $t2 (f64.max (f64.const 0.0) (f64.sub (f64.sub (local.get $c) (local.get $d)) (local.get $pad)))) ;; inner
        (local.set $t3 (f64.mul (local.get $t1) (local.get $t1))) ;; outerSq
        (local.set $t4 (f64.mul (local.get $t2) (local.get $t2))) ;; innerSq
        (local.set $x0 (call $px_min (f64.sub (local.get $a) (local.get $t1)) (local.get $cell)))
        (local.set $x1 (call $px_max (f64.add (local.get $a) (local.get $t1)) (local.get $cell)))
        (local.set $y0 (call $py_min (f64.add (local.get $b) (local.get $t1)) (local.get $cell)))
        (local.set $y1 (call $py_max (f64.max (f64.sub (local.get $b) (local.get $t1)) (f64.sub (local.get $e) (local.get $pad))) (local.get $cell)))
        (local.set $py (local.get $y0))
        (block $rng_y_done
          (loop $rng_y
            (br_if $rng_y_done (i32.gt_s (local.get $py) (local.get $y1)))
            (local.set $y (f64.promote_f32 (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2))))))
            (local.set $t5 (f64.sub (local.get $y) (local.get $b)))
            (local.set $t5 (f64.mul (local.get $t5) (local.get $t5))) ;; dySq
            (local.set $t6
              (if (result f64) (f64.gt (local.get $e) (f64.const -1.5))
                (then (f64.sub (local.get $e) (local.get $y)))
                (else (f64.const -10.0))
              )
            )
            (local.set $row (i32.mul (local.get $py) (local.get $cell)))
            (local.set $px (local.get $x0))
            (block $rng_x_done
              (loop $rng_x
                (br_if $rng_x_done (i32.gt_s (local.get $px) (local.get $x1)))
                (local.set $x (f64.sub (f64.promote_f32 (f32.load (i32.shl (local.get $px) (i32.const 2)))) (local.get $a)))
                (local.set $t7 (f64.add (f64.mul (local.get $x) (local.get $x)) (local.get $t5)))
                (if (i32.and (f64.le (local.get $t7) (local.get $t3)) (f64.ge (local.get $t7) (local.get $t4)))
                  (then
                    (call $store_min_dist
                      (i32.add (local.get $row) (local.get $px))
                      (f64.max (f64.sub (f64.abs (f64.sub (f64.sqrt (local.get $t7)) (local.get $c))) (local.get $d)) (local.get $t6))
                    )
                  )
                )
                (local.set $px (i32.add (local.get $px) (i32.const 1)))
                (br $rng_x)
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
        (local.set $t1 (f64.add (f64.const 0.05) (local.get $pad))) ;; expand
        (local.set $x0 (call $px_min (f64.sub (f64.const -0.69) (local.get $pad)) (local.get $cell)))
        (local.set $x1 (call $px_max (f64.add (f64.const 0.69) (local.get $pad)) (local.get $cell)))
        (local.set $y0 (call $py_min (f64.add (f64.add (local.get $a) (f64.const 0.125)) (local.get $pad)) (local.get $cell)))
        (local.set $y1 (call $py_max (f64.sub (f64.sub (local.get $a) (f64.const 0.125)) (local.get $pad)) (local.get $cell)))
        (local.set $t2 (f64.mul (local.get $t1) (local.get $t1)))
        (local.set $px (local.get $x0))
        (block $wav_x_done
          (loop $wav_x
            (br_if $wav_x_done (i32.gt_s (local.get $px) (local.get $x1)))
            (local.set $x (f64.promote_f32 (f32.load (i32.shl (local.get $px) (i32.const 2)))))
            (local.set $t3 (f64.add (local.get $a) (f64.mul (f64.const 0.075) (call $sin_fast (f64.mul (local.get $x) (f64.const 7.2))))))
            (local.set $t4 (f64.max (f64.sub (f64.abs (local.get $x)) (f64.const 0.64)) (f64.const 0.0)))
            (local.set $t4 (f64.mul (local.get $t4) (local.get $t4)))
            (local.set $py (local.get $y0))
            (block $wav_y_done
              (loop $wav_y
                (br_if $wav_y_done (i32.gt_s (local.get $py) (local.get $y1)))
                (local.set $y (f64.sub (f64.promote_f32 (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2))))) (local.get $t3)))
                (local.set $t5 (f64.add (local.get $t4) (f64.mul (local.get $y) (local.get $y))))
                (if (f64.le (local.get $t5) (local.get $t2))
                  (then
                    (call $store_min_dist
                      (i32.add (i32.mul (local.get $py) (local.get $cell)) (local.get $px))
                      (f64.sub (f64.sqrt (local.get $t5)) (f64.const 0.05))
                    )
                  )
                )
                (local.set $py (i32.add (local.get $py) (i32.const 1)))
                (br $wav_y)
              )
            )
            (local.set $px (i32.add (local.get $px) (i32.const 1)))
            (br $wav_x)
          )
        )
        (return)
      )
    )

    ;; 6: eclipseSun(r, bx, by, bhx, bhy)
    (if (i32.eq (local.get $op) (i32.const 6))
      (then
        (local.set $t1 (f64.add (local.get $a) (local.get $pad)))
        (local.set $x0 (call $px_min (f64.neg (local.get $t1)) (local.get $cell)))
        (local.set $x1 (call $px_max (local.get $t1) (local.get $cell)))
        (local.set $y0 (call $py_min (local.get $t1) (local.get $cell)))
        (local.set $y1 (call $py_max (f64.neg (local.get $t1)) (local.get $cell)))
        (local.set $py (local.get $y0))
        (block $ecl_y_done
          (loop $ecl_y
            (br_if $ecl_y_done (i32.gt_s (local.get $py) (local.get $y1)))
            (local.set $y (f64.promote_f32 (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2))))))
            (local.set $row (i32.mul (local.get $py) (local.get $cell)))
            (local.set $px (local.get $x0))
            (block $ecl_x_done
              (loop $ecl_x
                (br_if $ecl_x_done (i32.gt_s (local.get $px) (local.get $x1)))
                (local.set $x (f64.promote_f32 (f32.load (i32.shl (local.get $px) (i32.const 2)))))
                (local.set $t2 (f64.sub (f64.sqrt (f64.add (f64.mul (local.get $x) (local.get $x)) (f64.mul (local.get $y) (local.get $y)))) (local.get $a)))
                (if (f64.le (local.get $t2) (local.get $pad))
                  (then
                    (call $store_min_dist
                      (i32.add (local.get $row) (local.get $px))
                      (f64.max (local.get $t2) (f64.neg (call $sd_box (local.get $x) (local.get $y) (local.get $b) (local.get $c) (local.get $d) (local.get $e))))
                    )
                  )
                )
                (local.set $px (i32.add (local.get $px) (i32.const 1)))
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
      (if (result f64) (i32.eq (local.get $op) (i32.const 7))
        (then (f64.add (local.get $a) (f64.mul (f64.add (local.get $b) (local.get $pad)) (f64.const 1.4142135623730951))))
        (else
          (if (result f64) (i32.eq (local.get $op) (i32.const 8))
            (then (f64.add (f64.add (local.get $a) (local.get $b)) (local.get $pad)))
            (else (f64.div (f64.add (f64.add (local.get $a) (local.get $b)) (local.get $pad)) (f64.const 0.866)))
          )
        )
      )
    )
    (local.set $t2
      (if (result f64) (i32.eq (local.get $op) (i32.const 9))
        (then (f64.add (f64.add (local.get $a) (local.get $b)) (local.get $pad)))
        (else (local.get $t1))
      )
    )
    (local.set $x0 (call $px_min (f64.neg (local.get $t1)) (local.get $cell)))
    (local.set $x1 (call $px_max (local.get $t1) (local.get $cell)))
    (local.set $y0 (call $py_min (local.get $t2) (local.get $cell)))
    (local.set $y1 (call $py_max (f64.neg (local.get $t2)) (local.get $cell)))
    (local.set $py (local.get $y0))
    (block $poly_y_done
      (loop $poly_y
        (br_if $poly_y_done (i32.gt_s (local.get $py) (local.get $y1)))
        (local.set $y (f64.abs (f64.promote_f32 (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2)))))))
        (local.set $row (i32.mul (local.get $py) (local.get $cell)))
        (local.set $px (local.get $x0))
        (block $poly_x_done
          (loop $poly_x
            (br_if $poly_x_done (i32.gt_s (local.get $px) (local.get $x1)))
            (local.set $x (f64.abs (f64.promote_f32 (f32.load (i32.shl (local.get $px) (i32.const 2))))))
            (if (i32.eq (local.get $op) (i32.const 7))
              (then
                (local.set $t3 (f64.sub (f64.mul (f64.abs (f64.sub (f64.add (local.get $x) (local.get $y)) (local.get $a))) (f64.const 0.7071067811865476)) (local.get $b)))
              )
              (else
                (if (i32.eq (local.get $op) (i32.const 8))
                  (then
                    (local.set $t3
                      (f64.sub
                        (f64.abs (f64.sub (f64.max (f64.max (local.get $x) (local.get $y)) (f64.mul (f64.add (local.get $x) (local.get $y)) (f64.const 0.7071067811865476))) (local.get $a)))
                        (local.get $b)
                      )
                    )
                  )
                  (else
                    (local.set $t3
                      (f64.sub
                        (f64.abs (f64.sub (f64.max (f64.add (f64.mul (local.get $x) (f64.const 0.866)) (f64.mul (local.get $y) (f64.const 0.5))) (local.get $y)) (local.get $a)))
                        (local.get $b)
                      )
                    )
                  )
                )
              )
            )
            (if (f64.le (local.get $t3) (local.get $pad))
              (then (call $store_min_dist (i32.add (local.get $row) (local.get $px)) (local.get $t3)))
            )
            (local.set $px (i32.add (local.get $px) (i32.const 1)))
            (br $poly_x)
          )
        )
        (local.set $py (i32.add (local.get $py) (i32.const 1)))
        (br $poly_y)
      )
    )
  )

  (func (export "bakeStampAtlas") (param $safeSize i32)
    (local $cell i32)
    (local $cell2 i32)
    (local $i i32)
    (local $end i32)
    (local $invCell f64)
    (local $invMargin f64)
    (local $aaWidth f64)
    (local $halo f64)
    (local $invAaRange f64)
    (local $aaEdge0 f64)
    (local $jitterScale f64)
    (local $row i32)
    (local $col i32)
    (local $tileIdx i32)
    (local $cmdIdx i32)
    (local $cmdEnd i32)
    (local $py i32)
    (local $px i32)
    (local $baseY i32)
    (local $baseX i32)
    (local $ny f64)
    (local $nx f64)
    (local $dist f64)
    (local $grain f64)
    (local $t f64)
    (local $alpha f64)

    (local.set $cell (i32.shr_u (local.get $safeSize) (i32.const 2)))
    (local.set $cell2 (i32.mul (local.get $cell) (local.get $cell)))

    ;; Zero atlas output buffer (`safeSize * safeSize` bytes at 0x50000).
    (local.set $i (i32.const 0x50000))
    (local.set $end (i32.add (i32.const 0x50000) (i32.mul (local.get $safeSize) (local.get $safeSize))))
    (block $clr_done
      (loop $clr
        (br_if $clr_done (i32.ge_u (local.get $i) (local.get $end)))
        (i64.store (local.get $i) (i64.const 0))
        (local.set $i (i32.add (local.get $i) (i32.const 8)))
        (br $clr)
      )
    )

    (local.set $invCell (f64.div (f64.const 1.0) (f64.convert_i32_s (local.get $cell))))
    (local.set $invMargin (f64.div (f64.const 1.0) (f64.const 0.92)))
    (local.set $aaWidth (f64.max (f64.const 0.028) (f64.mul (f64.const 2.2) (local.get $invCell))))
    (local.set $halo (f64.mul (local.get $aaWidth) (f64.const 1.8)))
    (local.set $invAaRange (f64.div (f64.const 1.0) (f64.mul (local.get $aaWidth) (f64.const 1.3))))
    (local.set $aaEdge0 (f64.mul (f64.neg (local.get $aaWidth)) (f64.const 0.4)))
    (local.set $jitterScale (f64.mul (local.get $aaWidth) (f64.const 1.45)))

    ;; Precompute nxArr (0x0000) and nyArr (0x0400).
    (local.set $i (i32.const 0))
    (block $lut_done
      (loop $lut
        (br_if $lut_done (i32.ge_s (local.get $i) (local.get $cell)))
        (local.set $t (f64.mul (f64.add (f64.convert_i32_s (local.get $i)) (f64.const 0.5)) (local.get $invCell)))
        (f32.store
          (i32.shl (local.get $i) (i32.const 2))
          (f32.demote_f64 (f64.mul (f64.sub (f64.mul (f64.const 2.0) (local.get $t)) (f64.const 1.0)) (local.get $invMargin)))
        )
        (f32.store
          (i32.add (i32.const 0x0400) (i32.shl (local.get $i) (i32.const 2)))
          (f32.demote_f64 (f64.mul (f64.sub (f64.const 1.0) (f64.mul (f64.const 2.0) (local.get $t))) (local.get $invMargin)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lut)
      )
    )

    ;; Rasterize all 16 tiles (row 0..3, col 0..3).
    (local.set $row (i32.const 0))
    (block $row_done
      (loop $row_loop
        (br_if $row_done (i32.ge_s (local.get $row) (i32.const 4)))
        (local.set $baseY (i32.mul (local.get $row) (local.get $cell)))
        (local.set $col (i32.const 0))
        (block $col_done
          (loop $col_loop
            (br_if $col_done (i32.ge_s (local.get $col) (i32.const 4)))
            (local.set $baseX (i32.mul (local.get $col) (local.get $cell)))
            (local.set $tileIdx (i32.add (i32.shl (local.get $row) (i32.const 2)) (local.get $col)))

            ;; Fill tileDist with 10.0
            (local.set $i (i32.const 0x10000))
            (local.set $end (i32.add (i32.const 0x10000) (i32.shl (local.get $cell2) (i32.const 2))))
            (block $fill_done
              (loop $fill_loop
                (br_if $fill_done (i32.ge_u (local.get $i) (local.get $end)))
                (f32.store (local.get $i) (f32.const 10.0))
                (local.set $i (i32.add (local.get $i) (i32.const 4)))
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
                  (local.get $halo)
                )
                (local.set $cmdIdx (i32.add (local.get $cmdIdx) (i32.const 1)))
                (br $cmd_loop)
              )
            )

            ;; Mineral-grain edge stipple finalize
            (local.set $py (i32.const 0))
            (block $fin_y_done
              (loop $fin_y
                (br_if $fin_y_done (i32.ge_s (local.get $py) (local.get $cell)))
                (local.set $ny (f64.promote_f32 (f32.load (i32.add (i32.const 0x0400) (i32.shl (local.get $py) (i32.const 2))))))
                (if (i32.and (f64.gt (local.get $ny) (f64.const -1.0)) (f64.lt (local.get $ny) (f64.const 1.0)))
                  (then
                    (local.set $i (i32.mul (local.get $py) (local.get $cell)))
                    (local.set $end
                      (i32.add
                        (i32.const 0x50000)
                        (i32.add (i32.mul (i32.add (local.get $baseY) (local.get $py)) (local.get $safeSize)) (local.get $baseX))
                      )
                    )
                    (local.set $px (i32.const 0))
                    (block $fin_x_done
                      (loop $fin_x
                        (br_if $fin_x_done (i32.ge_s (local.get $px) (local.get $cell)))
                        (local.set $dist
                          (f64.promote_f32
                            (f32.load (i32.add (i32.const 0x10000) (i32.shl (i32.add (local.get $i) (local.get $px)) (i32.const 2))))
                          )
                        )
                        (if (f64.le (local.get $dist) (local.get $halo))
                          (then
                            (local.set $nx (f64.promote_f32 (f32.load (i32.shl (local.get $px) (i32.const 2)))))
                            (if (i32.and (f64.gt (local.get $nx) (f64.const -1.0)) (f64.lt (local.get $nx) (f64.const 1.0)))
                              (then
                                (local.set $grain
                                  (f64.add
                                    (f64.mul (f64.const 0.55) (call $grain_hash (local.get $px) (local.get $py) (local.get $tileIdx)))
                                    (f64.mul
                                      (f64.const 0.45)
                                      (call $grain_hash
                                        (i32.shr_s (local.get $px) (i32.const 1))
                                        (i32.shr_s (local.get $py) (i32.const 1))
                                        (i32.add (local.get $tileIdx) (i32.const 31))
                                      )
                                    )
                                  )
                                )
                                (local.set $t
                                  (call $clamp01
                                    (f64.mul
                                      (f64.sub
                                        (f64.add (local.get $dist) (f64.mul (f64.sub (local.get $grain) (f64.const 0.5)) (local.get $jitterScale)))
                                        (local.get $aaEdge0)
                                      )
                                      (local.get $invAaRange)
                                    )
                                  )
                                )
                                (local.set $alpha
                                  (f64.sub
                                    (f64.const 1.0)
                                    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
                                  )
                                )
                                (if (f64.gt (local.get $alpha) (f64.const 0.004))
                                  (then
                                    (local.set $alpha
                                      (call $clamp01
                                        (f64.mul (local.get $alpha) (f64.add (f64.const 0.84) (f64.mul (f64.const 0.16) (local.get $grain))))
                                      )
                                    )
                                    (i32.store8
                                      (i32.add (local.get $end) (local.get $px))
                                      (i32.trunc_f64_s (f64.floor (f64.add (f64.mul (local.get $alpha) (f64.const 255.0)) (f64.const 0.5))))
                                    )
                                  )
                                )
                              )
                            )
                          )
                        )
                        (local.set $px (i32.add (local.get $px) (i32.const 1)))
                        (br $fin_x)
                      )
                    )
                  )
                )
                (local.set $py (i32.add (local.get $py) (i32.const 1)))
                (br $fin_y)
              )
            )

            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $col_loop)
          )
        )
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $row_loop)
      )
    )
  )
)

;; Hand-written WebAssembly Pass-2 terrain stencil noise kernel (`#1087`, `Refs #1039`).
;; Bit-exact with `@arcward/noise` (`fbm2` / `ridged2`, `firstPeriodY = 0`, `lacunarity = 2`):
;; - Zero nested channel/fade helper calls in inner octave loops so V8 compiles tight machine code.
;; - `eval_center`: caches all 27 octave slots (3 builder + 12 fbm + 12 ridged), reusing cached
;;   lattice gradients across candidates whenever `(fx, fy)` matches (~100% of builder & coarse
;;   local octaves).
;; - `eval_dx_pair` & `eval_dy_pair`: reuse cached gradients & axis-invariant dot products on cell
;;   hit (~75% of local octaves) AND reuse center's shared edge column/row gradients on `+-1`
;;   adjacent cell misses (50% fewer hashes on fine octaves 8..11).
;; - Strictly <= 4,096 bytes so `new WebAssembly.Module` compiles synchronously everywhere.
;;
;; Memory layout (1 page = 65,536 bytes):
;;   0..2047      GX[256] (f64, populated from @arcward/detmath dcos * SQRT2)
;;   2048..4095   GY[256] (f64, populated from @arcward/detmath dsin * SQRT2)
;;   4096..4159   fbmStarts[12] (i32)
;;   4160..4223   ridgedStarts[12] (i32)
;;   4224..4255   builderStarts[3] (i32)
;;   4352..4479   OUT[16] (f64)
;;   8192..13807  Center octave cache: 27 slots x 208 bytes (3 builder + 12 fbm + 12 ridged)
;;                builder: 8192 (3*208=624), fbm: 8816 (12*208=2496), ridged: 11312 (12*208=2496)
;;
;; Per-octave 208-byte column-major slot layout (`v128`-aligned):
;;   0..15:   [fx, fy]
;;   16..31:  [gx00, gx01]   32..47:  [gx10, gx11]
;;   48..63:  [gy00, gy01]   64..79:  [gy10, gy11]
;;   80..95:  [gyt00, gys01] 96..111: [gyt10, gys11]
;;   112: v   120: u
;;   128..143:[gxt00, gxt01] 144..159:[gxs10, gxs11]
;;   160: ty  168: tx
;;   176: hx0(i32)  180: hx1(i32)  184: fy32(i32)  188: y1_32(i32)  192: x1(f64)

(module
  (memory (export "mem") 1 1)

  ;; ---- xxHash32 lattice hash (bit-exact with @arcward/noise hash.ts) ----

  (func $hash_seed (param $seed i32) (result i32)
    (i32.add (i32.add (local.get $seed) (i32.const 0x165667b1)) (i32.const 8))
  )

  (func $hash_lane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d)))
        (i32.const 17)
      )
      (i32.const 0x27d4eb2f)
    )
  )

  (func $hash_y (param $h i32) (param $y i32) (result i32)
    (local.set $h
      (i32.mul
        (i32.rotl
          (i32.add (local.get $h) (i32.mul (local.get $y) (i32.const 0xc2b2ae3d)))
          (i32.const 17)
        )
        (i32.const 0x27d4eb2f)
      )
    )
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x85ebca77)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0xc2b2ae3d)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  ;; 4-wide i32x4 corner hash -> 24-bit shifted gradient table byte offsets.
  (func $hash_y4 (param $hVec v128) (param $yVec v128) (result v128)
    (local $t v128)
    (local.set $t (i32x4.add (local.get $hVec) (i32x4.mul (local.get $yVec) (i32x4.splat (i32.const 0xc2b2ae3d)))))
    (local.set $t
      (i32x4.mul
        (v128.or (i32x4.shl (local.get $t) (i32.const 17)) (i32x4.shr_u (local.get $t) (i32.const 15)))
        (i32x4.splat (i32.const 0x27d4eb2f))
      )
    )
    (local.set $t (i32x4.mul (v128.xor (local.get $t) (i32x4.shr_u (local.get $t) (i32.const 15))) (i32x4.splat (i32.const 0x85ebca77))))
    (local.set $t (i32x4.mul (v128.xor (local.get $t) (i32x4.shr_u (local.get $t) (i32.const 13))) (i32x4.splat (i32.const 0xc2b2ae3d))))
    (i32x4.shl (i32x4.shr_u (v128.xor (local.get $t) (i32x4.shr_u (local.get $t) (i32.const 16))) (i32.const 24)) (i32.const 3))
  )

  ;; Fixed-width f64x2 bilinear Perlin gradient helper kept only for comments — inlined in hot loops.

  (func $fill_starts (param $dst i32) (param $seed i32) (param $count i32)
    (local $i i32) (local $base_h i32)
    (local.set $base_h (call $hash_seed (local.get $seed)))
    (loop $lp
      (if (i32.lt_u (local.get $i) (local.get $count))
        (then
          (i32.store
            (i32.add (local.get $dst) (i32.shl (local.get $i) (i32.const 2)))
            (call $hash_seed
              (call $hash_y
                (call $hash_lane (local.get $base_h) (local.get $i))
                (i32.const 0x6f637476)
              )
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp)
        )
      )
    )
  )

  (func $wrap_x (param $x f64) (param $px f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $px) (f64.const 0.0)) (then (return (local.get $x))))
    (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $px)))
      (then (return (f64.add (local.get $x) (f64.const 0.0))))
    )
    (local.set $r (f64.sub (local.get $x) (f64.mul (f64.floor (f64.div (local.get $x) (local.get $px))) (local.get $px))))
    (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $px)))))
    (if (f64.ge (local.get $r) (local.get $px)) (then (local.set $r (f64.sub (local.get $r) (local.get $px)))))
    (f64.add (local.get $r) (f64.const 0.0))
  )

  (func $clamp_unit (param $v f64) (result f64)
    (if (f64.lt (local.get $v) (f64.const -1.0)) (then (return (f64.const -1.0))))
    (if (f64.gt (local.get $v) (f64.const 1.0)) (then (return (f64.const 1.0))))
    (local.get $v)
  )

  ;; Evaluate center octave series with cross-candidate `(fx, fy)` column-major f64x2 SIMD reuse.
  (func $eval_series_center
    (param $starts_ptr i32) (param $cache_ptr i32)
    (param $x f64) (param $y f64) (param $octaves i32) (param $px f64) (param $gain f64)
    (param $ridged i32) (param $terrace i32) (param $out0_ptr i32) (param $out1_ptr i32)
    (local $i i32) (local $slot i32)
    (local $fx f64) (local $fy f64) (local $x1 f64)
    (local $tx f64) (local $ty f64)
    (local $h0 i32) (local $hx0 i32) (local $hx1 i32) (local $fy32 i32) (local $y1_32 i32)
    (local $o00 i32) (local $o01 i32) (local $o10 i32) (local $o11 i32)
    (local $fxyVec v128) (local $oVec v128)
    (local $gx0v v128) (local $gx1v v128) (local $gy0v v128) (local $gy1v v128)
    (local $gxt0v v128) (local $gxt1v v128) (local $gyt0v v128) (local $gyt1v v128)
    (local $tysyVec v128) (local $dCol0 v128) (local $dCol1 v128) (local $ab v128)
    (local $u f64) (local $v f64) (local $n f64) (local $r f64)
    (local $s0 f64) (local $s f64) (local $norm f64) (local $amp f64)

    (local.set $x (call $wrap_x (local.get $x) (local.get $px)))
    (local.set $amp (f64.const 1.0))
    (local.set $slot (local.get $cache_ptr))

    (loop $lp
      (if (i32.lt_u (local.get $i) (local.get $octaves))
        (then
          (local.set $fx (f64.floor (local.get $x)))
          (local.set $fy (f64.floor (local.get $y)))
          (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
          (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
          (local.set $fxyVec (f64x2.replace_lane 1 (f64x2.splat (local.get $fx)) (local.get $fy)))

          (if (i64x2.all_true (f64x2.eq (local.get $fxyVec) (v128.load offset=0 align=8 (local.get $slot))))
            (then
              (local.set $gx0v (v128.load offset=16 align=8 (local.get $slot)))
              (local.set $gx1v (v128.load offset=32 align=8 (local.get $slot)))
              (local.set $gy0v (v128.load offset=48 align=8 (local.get $slot)))
              (local.set $gy1v (v128.load offset=64 align=8 (local.get $slot)))
            )
            (else
              (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
              (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
              (local.set $h0 (i32.load (i32.add (local.get $starts_ptr) (i32.shl (local.get $i) (i32.const 2)))))
              (local.set $hx0 (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx)))))
              (local.set $hx1 (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))))
              (local.set $fy32 (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
              (local.set $y1_32 (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
              ;; Column-major order: [o00, o01, o10, o11]
              (local.set $oVec
                (call $hash_y4
                  (i32x4.replace_lane 3 (i32x4.replace_lane 2 (i32x4.splat (local.get $hx0)) (local.get $hx1)) (local.get $hx1))
                  (i32x4.replace_lane 3 (i32x4.replace_lane 1 (i32x4.splat (local.get $fy32)) (local.get $y1_32)) (local.get $y1_32))
                )
              )
              (local.set $o00 (i32x4.extract_lane 0 (local.get $oVec)))
              (local.set $o01 (i32x4.extract_lane 1 (local.get $oVec)))
              (local.set $o10 (i32x4.extract_lane 2 (local.get $oVec)))
              (local.set $o11 (i32x4.extract_lane 3 (local.get $oVec)))

              (local.set $gx0v (f64x2.replace_lane 1 (f64x2.splat (f64.load (local.get $o00))) (f64.load (local.get $o01))))
              (local.set $gx1v (f64x2.replace_lane 1 (f64x2.splat (f64.load (local.get $o10))) (f64.load (local.get $o11))))
              (local.set $gy0v (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (local.get $o00))) (f64.load offset=2048 (local.get $o01))))
              (local.set $gy1v (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (local.get $o10))) (f64.load offset=2048 (local.get $o11))))

              (v128.store offset=0 align=8 (local.get $slot) (local.get $fxyVec))
              (v128.store offset=16 align=8 (local.get $slot) (local.get $gx0v))
              (v128.store offset=32 align=8 (local.get $slot) (local.get $gx1v))
              (v128.store offset=48 align=8 (local.get $slot) (local.get $gy0v))
              (v128.store offset=64 align=8 (local.get $slot) (local.get $gy1v))
              (i32.store offset=176 (local.get $slot) (local.get $hx0))
              (i32.store offset=180 (local.get $slot) (local.get $hx1))
              (i32.store offset=184 (local.get $slot) (local.get $fy32))
              (i32.store offset=188 (local.get $slot) (local.get $y1_32))
              (f64.store offset=192 (local.get $slot) (local.get $x1))
            )
          )

          (local.set $tysyVec (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (f64.sub (local.get $ty) (f64.const 1.0))))
          (local.set $gxt0v (f64x2.mul (local.get $gx0v) (f64x2.splat (local.get $tx))))
          (local.set $gxt1v (f64x2.mul (local.get $gx1v) (f64x2.splat (f64.sub (local.get $tx) (f64.const 1.0)))))
          (local.set $gyt0v (f64x2.mul (local.get $gy0v) (local.get $tysyVec)))
          (local.set $gyt1v (f64x2.mul (local.get $gy1v) (local.get $tysyVec)))

          (local.set $u (f64.mul (f64.mul (f64.mul (local.get $tx) (local.get $tx)) (local.get $tx))
            (f64.add (f64.mul (local.get $tx) (f64.sub (f64.mul (local.get $tx) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
          (local.set $v (f64.mul (f64.mul (f64.mul (local.get $ty) (local.get $ty)) (local.get $ty))
            (f64.add (f64.mul (local.get $ty) (f64.sub (f64.mul (local.get $ty) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))

          (v128.store offset=80 align=8 (local.get $slot) (local.get $gyt0v))
          (v128.store offset=96 align=8 (local.get $slot) (local.get $gyt1v))
          (f64.store offset=112 (local.get $slot) (local.get $v))
          (f64.store offset=120 (local.get $slot) (local.get $u))
          (v128.store offset=128 align=8 (local.get $slot) (local.get $gxt0v))
          (v128.store offset=144 align=8 (local.get $slot) (local.get $gxt1v))
          (f64.store offset=160 (local.get $slot) (local.get $ty))
          (f64.store offset=168 (local.get $slot) (local.get $tx))

          (local.set $dCol0 (f64x2.add (local.get $gxt0v) (local.get $gyt0v)))
          (local.set $dCol1 (f64x2.add (local.get $gxt1v) (local.get $gyt1v)))
          (local.set $ab (f64x2.add (local.get $dCol0) (f64x2.mul (f64x2.splat (local.get $u)) (f64x2.sub (local.get $dCol1) (local.get $dCol0)))))
          (local.set $n (f64.add (f64x2.extract_lane 0 (local.get $ab)) (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (f64x2.extract_lane 0 (local.get $ab))))))
          (if (local.get $ridged)
            (then
              (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
              (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))
            )
          )
          (if (i32.and (local.get $terrace) (i32.eqz (local.get $i)))
            (then (local.set $s0 (local.get $n)))
            (else (local.set $s (f64.add (local.get $s) (f64.mul (local.get $amp) (local.get $n)))))
          )

          (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
          (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
          (local.set $x (f64.mul (local.get $x) (f64.const 2.0)))
          (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
          (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
          (local.set $slot (i32.add (local.get $slot) (i32.const 208)))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp)
        )
      )
    )
    (if (local.get $terrace)
      (then
        (f64.store (local.get $out0_ptr) (call $clamp_unit (f64.div (local.get $s0) (local.get $norm))))
        (f64.store (local.get $out1_ptr) (call $clamp_unit (f64.div (local.get $s) (local.get $norm))))
      )
      (else
        (f64.store (local.get $out0_ptr) (call $clamp_unit (f64.div (local.get $s) (local.get $norm))))
      )
    )
  )

  ;; Evaluate an x-shifted neighbour (`s+-1`, identical `y`) with column-major f64x2 SIMD reuse.
  (func $eval_series_dx
    (param $starts_ptr i32) (param $cache_ptr i32)
    (param $x f64) (param $octaves i32) (param $px f64) (param $gain f64)
    (param $ridged i32) (param $terrace i32) (param $out0_ptr i32) (param $out1_ptr i32)
    (local $i i32) (local $slot i32)
    (local $fx f64) (local $x1 f64) (local $cFx f64) (local $tx f64) (local $sx f64) (local $ty f64)
    (local $h0 i32) (local $hx i32) (local $fy32 i32) (local $y1_32 i32)
    (local $o0 i32) (local $o1 i32)
    (local $tysyVec v128) (local $dCol0 v128) (local $dCol1 v128) (local $ab v128)
    (local $u f64) (local $v f64) (local $n f64) (local $r f64)
    (local $s0 f64) (local $s f64) (local $norm f64) (local $amp f64)

    (local.set $x (call $wrap_x (local.get $x) (local.get $px)))
    (local.set $amp (f64.const 1.0))
    (local.set $slot (local.get $cache_ptr))

    (loop $lp
      (if (i32.lt_u (local.get $i) (local.get $octaves))
        (then
          (local.set $fx (f64.floor (local.get $x)))
          (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
          (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
          (local.set $u (f64.mul (f64.mul (f64.mul (local.get $tx) (local.get $tx)) (local.get $tx))
            (f64.add (f64.mul (local.get $tx) (f64.sub (f64.mul (local.get $tx) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
          (local.set $v (f64.load offset=112 (local.get $slot)))
          (local.set $cFx (f64.load offset=0 (local.get $slot)))

          (if (f64.eq (local.get $fx) (local.get $cFx))
            (then
              (local.set $dCol0 (f64x2.add (f64x2.mul (v128.load offset=16 align=8 (local.get $slot)) (f64x2.splat (local.get $tx))) (v128.load offset=80 align=8 (local.get $slot))))
              (local.set $dCol1 (f64x2.add (f64x2.mul (v128.load offset=32 align=8 (local.get $slot)) (f64x2.splat (local.get $sx))) (v128.load offset=96 align=8 (local.get $slot))))
            )
            (else
              (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
              (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
              (local.set $h0 (i32.load (i32.add (local.get $starts_ptr) (i32.shl (local.get $i) (i32.const 2)))))
              (local.set $fy32 (i32.load offset=184 (local.get $slot)))
              (local.set $y1_32 (i32.load offset=188 (local.get $slot)))
              (local.set $ty (f64.load offset=160 (local.get $slot)))
              (local.set $tysyVec (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (f64.sub (local.get $ty) (f64.const 1.0))))
              ;; Left column: reuse center right column when fx == cached x1
              (if (f64.eq (local.get $fx) (f64.load offset=192 (local.get $slot)))
                (then
                  (local.set $dCol0 (f64x2.add (f64x2.mul (v128.load offset=32 align=8 (local.get $slot)) (f64x2.splat (local.get $tx))) (v128.load offset=96 align=8 (local.get $slot))))
                )
                (else
                  (local.set $hx (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx)))))
                  (local.set $o0 (i32.shl (i32.shr_u (call $hash_y (local.get $hx) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
                  (local.set $o1 (i32.shl (i32.shr_u (call $hash_y (local.get $hx) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
                  (local.set $dCol0
                    (f64x2.add
                      (f64x2.mul (f64x2.replace_lane 1 (f64x2.splat (f64.load (local.get $o0))) (f64.load (local.get $o1))) (f64x2.splat (local.get $tx)))
                      (f64x2.mul (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (local.get $o0))) (f64.load offset=2048 (local.get $o1))) (local.get $tysyVec))
                    )
                  )
                )
              )
              ;; Right column: reuse center left column when x1 == cached fx
              (if (f64.eq (local.get $x1) (local.get $cFx))
                (then
                  (local.set $dCol1 (f64x2.add (f64x2.mul (v128.load offset=16 align=8 (local.get $slot)) (f64x2.splat (local.get $sx))) (v128.load offset=80 align=8 (local.get $slot))))
                )
                (else
                  (local.set $hx (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))))
                  (local.set $o0 (i32.shl (i32.shr_u (call $hash_y (local.get $hx) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
                  (local.set $o1 (i32.shl (i32.shr_u (call $hash_y (local.get $hx) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
                  (local.set $dCol1
                    (f64x2.add
                      (f64x2.mul (f64x2.replace_lane 1 (f64x2.splat (f64.load (local.get $o0))) (f64.load (local.get $o1))) (f64x2.splat (local.get $sx)))
                      (f64x2.mul (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (local.get $o0))) (f64.load offset=2048 (local.get $o1))) (local.get $tysyVec))
                    )
                  )
                )
              )
            )
          )

          (local.set $ab (f64x2.add (local.get $dCol0) (f64x2.mul (f64x2.splat (local.get $u)) (f64x2.sub (local.get $dCol1) (local.get $dCol0)))))
          (local.set $n (f64.add (f64x2.extract_lane 0 (local.get $ab)) (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (f64x2.extract_lane 0 (local.get $ab))))))
          (if (local.get $ridged)
            (then
              (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
              (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))
            )
          )
          (if (i32.and (local.get $terrace) (i32.eqz (local.get $i)))
            (then (local.set $s0 (local.get $n)))
            (else (local.set $s (f64.add (local.get $s) (f64.mul (local.get $amp) (local.get $n)))))
          )

          (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
          (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
          (local.set $x (f64.mul (local.get $x) (f64.const 2.0)))
          (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
          (local.set $slot (i32.add (local.get $slot) (i32.const 208)))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp)
        )
      )
    )
    (if (local.get $terrace)
      (then
        (f64.store (local.get $out0_ptr) (call $clamp_unit (f64.div (local.get $s0) (local.get $norm))))
        (f64.store (local.get $out1_ptr) (call $clamp_unit (f64.div (local.get $s) (local.get $norm))))
      )
      (else
        (f64.store (local.get $out0_ptr) (call $clamp_unit (f64.div (local.get $s) (local.get $norm))))
      )
    )
  )

  ;; Evaluate a y-shifted neighbour (`u+-1`, identical `x`) with column-major f64x2 SIMD reuse.
  (func $eval_series_dy
    (param $cache_ptr i32)
    (param $y f64) (param $octaves i32) (param $gain f64)
    (param $ridged i32) (param $terrace i32) (param $out0_ptr i32) (param $out1_ptr i32)
    (local $i i32) (local $slot i32)
    (local $fy f64) (local $cFy f64) (local $tx f64) (local $sx f64) (local $ty f64) (local $sy f64)
    (local $hx0 i32) (local $hx1 i32) (local $fy32 i32) (local $y1_32 i32)
    (local $o0 i32) (local $o1 i32)
    (local $d00 f64) (local $d10 f64) (local $d01 f64) (local $d11 f64)
    (local $tysyVec v128) (local $dCol0 v128) (local $dCol1 v128) (local $ab v128)
    (local $u f64) (local $v f64) (local $n f64) (local $r f64)
    (local $s0 f64) (local $s f64) (local $norm f64) (local $amp f64)

    (local.set $amp (f64.const 1.0))
    (local.set $slot (local.get $cache_ptr))

    (loop $lp
      (if (i32.lt_u (local.get $i) (local.get $octaves))
        (then
          (local.set $fy (f64.floor (local.get $y)))
          (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
          (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
          (local.set $v (f64.mul (f64.mul (f64.mul (local.get $ty) (local.get $ty)) (local.get $ty))
            (f64.add (f64.mul (local.get $ty) (f64.sub (f64.mul (local.get $ty) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
          (local.set $u (f64.load offset=120 (local.get $slot)))
          (local.set $cFy (f64.load offset=8 (local.get $slot)))
          (local.set $tysyVec (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (local.get $sy)))

          (if (f64.eq (local.get $fy) (local.get $cFy))
            (then
              (local.set $dCol0 (f64x2.add (v128.load offset=128 align=8 (local.get $slot)) (f64x2.mul (v128.load offset=48 align=8 (local.get $slot)) (local.get $tysyVec))))
              (local.set $dCol1 (f64x2.add (v128.load offset=144 align=8 (local.get $slot)) (f64x2.mul (v128.load offset=64 align=8 (local.get $slot)) (local.get $tysyVec))))
            )
            (else
              (local.set $hx0 (i32.load offset=176 (local.get $slot)))
              (local.set $hx1 (i32.load offset=180 (local.get $slot)))
              (local.set $tx (f64.load offset=168 (local.get $slot)))
              (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
              ;; Top row: reuse center bottom row when fy == cached fy + 1
              (if (f64.eq (local.get $fy) (f64.add (local.get $cFy) (f64.const 1.0)))
                (then
                  (local.set $d00 (f64.add (f64.load offset=136 (local.get $slot)) (f64.mul (f64.load offset=56 (local.get $slot)) (local.get $ty))))
                  (local.set $d10 (f64.add (f64.load offset=152 (local.get $slot)) (f64.mul (f64.load offset=72 (local.get $slot)) (local.get $ty))))
                )
                (else
                  (local.set $fy32 (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
                  (local.set $o0 (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
                  (local.set $o1 (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
                  (local.set $d00 (f64.add (f64.mul (f64.load (local.get $o0)) (local.get $tx)) (f64.mul (f64.load offset=2048 (local.get $o0)) (local.get $ty))))
                  (local.set $d10 (f64.add (f64.mul (f64.load (local.get $o1)) (local.get $sx)) (f64.mul (f64.load offset=2048 (local.get $o1)) (local.get $ty))))
                )
              )
              ;; Bottom row: reuse center top row when fy + 1 == cached fy
              (if (f64.eq (f64.add (local.get $fy) (f64.const 1.0)) (local.get $cFy))
                (then
                  (local.set $d01 (f64.add (f64.load offset=128 (local.get $slot)) (f64.mul (f64.load offset=48 (local.get $slot)) (local.get $sy))))
                  (local.set $d11 (f64.add (f64.load offset=144 (local.get $slot)) (f64.mul (f64.load offset=64 (local.get $slot)) (local.get $sy))))
                )
                (else
                  (local.set $y1_32 (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
                  (local.set $o0 (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
                  (local.set $o1 (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
                  (local.set $d01 (f64.add (f64.mul (f64.load (local.get $o0)) (local.get $tx)) (f64.mul (f64.load offset=2048 (local.get $o0)) (local.get $sy))))
                  (local.set $d11 (f64.add (f64.mul (f64.load (local.get $o1)) (local.get $sx)) (f64.mul (f64.load offset=2048 (local.get $o1)) (local.get $sy))))
                )
              )
              (local.set $dCol0 (f64x2.replace_lane 1 (f64x2.splat (local.get $d00)) (local.get $d01)))
              (local.set $dCol1 (f64x2.replace_lane 1 (f64x2.splat (local.get $d10)) (local.get $d11)))
            )
          )

          (local.set $ab (f64x2.add (local.get $dCol0) (f64x2.mul (f64x2.splat (local.get $u)) (f64x2.sub (local.get $dCol1) (local.get $dCol0)))))
          (local.set $n (f64.add (f64x2.extract_lane 0 (local.get $ab)) (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (f64x2.extract_lane 0 (local.get $ab))))))
          (if (local.get $ridged)
            (then
              (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
              (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))
            )
          )
          (if (i32.and (local.get $terrace) (i32.eqz (local.get $i)))
            (then (local.set $s0 (local.get $n)))
            (else (local.set $s (f64.add (local.get $s) (f64.mul (local.get $amp) (local.get $n)))))
          )

          (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
          (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
          (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
          (local.set $slot (i32.add (local.get $slot) (i32.const 208)))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp)
        )
      )
    )
    (if (local.get $terrace)
      (then
        (f64.store (local.get $out0_ptr) (call $clamp_unit (f64.div (local.get $s0) (local.get $norm))))
        (f64.store (local.get $out1_ptr) (call $clamp_unit (f64.div (local.get $s) (local.get $norm))))
      )
      (else
        (f64.store (local.get $out0_ptr) (call $clamp_unit (f64.div (local.get $s) (local.get $norm))))
      )
    )
  )

  ;; ---- Exported entry points ----

  (func (export "set_ring_seeds")
    (param $builder i32) (param $fbm i32) (param $ridged i32)
    (local $k i32) (local $slot i32)
    (call $fill_starts (i32.const 4224) (local.get $builder) (i32.const 3))
    (call $fill_starts (i32.const 4096) (local.get $fbm) (i32.const 12))
    (call $fill_starts (i32.const 4160) (local.get $ridged) (i32.const 12))
    (local.set $slot (i32.const 8192))
    (loop $inv
      (if (i32.lt_u (local.get $k) (i32.const 27))
        (then
          (f64.store offset=0 (local.get $slot) (f64.const nan))
          (local.set $slot (i32.add (local.get $slot) (i32.const 208)))
          (local.set $k (i32.add (local.get $k) (i32.const 1)))
          (br $inv)
        )
      )
    )
  )

  (func (export "eval_center")
    (param $xL f64) (param $yL f64) (param $xB f64) (param $yB f64)
    (param $localPx f64) (param $builderPx f64) (param $doRidged i32) (param $terrace i32)
    (call $eval_series_center
      (i32.const 4224) (i32.const 8192)
      (local.get $xB) (local.get $yB) (i32.const 3) (local.get $builderPx) (f64.const 0.5)
      (i32.const 0) (i32.const 0) (i32.const 4352) (i32.const 4352)
    )
    (call $eval_series_center
      (i32.const 4096) (i32.const 8816)
      (local.get $xL) (local.get $yL) (i32.const 12) (local.get $localPx) (f64.const 0.54)
      (i32.const 0) (local.get $terrace) (i32.const 4360) (i32.const 4376)
    )
    (if (local.get $doRidged)
      (then
        (call $eval_series_center
          (i32.const 4160) (i32.const 11312)
          (local.get $xL) (local.get $yL) (i32.const 12) (local.get $localPx) (f64.const 0.54)
          (i32.const 1) (local.get $terrace) (i32.const 4368) (i32.const 4384)
        )
      )
      (else
        (f64.store (i32.const 4368) (f64.const 0.0))
        (f64.store (i32.const 4384) (f64.const 0.0))
      )
    )
  )

  (func (export "eval_dx_pair")
    (param $xLP f64) (param $xLM f64) (param $xBP f64) (param $xBM f64)
    (param $localPx f64) (param $builderPx f64) (param $doRidged i32) (param $terrace i32)
    (call $eval_series_dx
      (i32.const 4224) (i32.const 8192)
      (local.get $xBP) (i32.const 3) (local.get $builderPx) (f64.const 0.5)
      (i32.const 0) (i32.const 0) (i32.const 4352) (i32.const 4352)
    )
    (call $eval_series_dx
      (i32.const 4096) (i32.const 8816)
      (local.get $xLP) (i32.const 12) (local.get $localPx) (f64.const 0.54)
      (i32.const 0) (local.get $terrace) (i32.const 4360) (i32.const 4376)
    )
    (call $eval_series_dx
      (i32.const 4224) (i32.const 8192)
      (local.get $xBM) (i32.const 3) (local.get $builderPx) (f64.const 0.5)
      (i32.const 0) (i32.const 0) (i32.const 4392) (i32.const 4392)
    )
    (call $eval_series_dx
      (i32.const 4096) (i32.const 8816)
      (local.get $xLM) (i32.const 12) (local.get $localPx) (f64.const 0.54)
      (i32.const 0) (local.get $terrace) (i32.const 4400) (i32.const 4416)
    )
    (if (local.get $doRidged)
      (then
        (call $eval_series_dx
          (i32.const 4160) (i32.const 11312)
          (local.get $xLP) (i32.const 12) (local.get $localPx) (f64.const 0.54)
          (i32.const 1) (local.get $terrace) (i32.const 4368) (i32.const 4384)
        )
        (call $eval_series_dx
          (i32.const 4160) (i32.const 11312)
          (local.get $xLM) (i32.const 12) (local.get $localPx) (f64.const 0.54)
          (i32.const 1) (local.get $terrace) (i32.const 4408) (i32.const 4424)
        )
      )
      (else
        (f64.store (i32.const 4368) (f64.const 0.0))
        (f64.store (i32.const 4384) (f64.const 0.0))
        (f64.store (i32.const 4408) (f64.const 0.0))
        (f64.store (i32.const 4424) (f64.const 0.0))
      )
    )
  )

  (func (export "eval_dy_pair")
    (param $yLP f64) (param $yLM f64) (param $yBP f64) (param $yBM f64)
    (param $doRidged i32) (param $terrace i32)
    (call $eval_series_dy
      (i32.const 8192)
      (local.get $yBP) (i32.const 3) (f64.const 0.5)
      (i32.const 0) (i32.const 0) (i32.const 4352) (i32.const 4352)
    )
    (call $eval_series_dy
      (i32.const 8816)
      (local.get $yLP) (i32.const 12) (f64.const 0.54)
      (i32.const 0) (local.get $terrace) (i32.const 4360) (i32.const 4376)
    )
    (call $eval_series_dy
      (i32.const 8192)
      (local.get $yBM) (i32.const 3) (f64.const 0.5)
      (i32.const 0) (i32.const 0) (i32.const 4392) (i32.const 4392)
    )
    (call $eval_series_dy
      (i32.const 8816)
      (local.get $yLM) (i32.const 12) (f64.const 0.54)
      (i32.const 0) (local.get $terrace) (i32.const 4400) (i32.const 4416)
    )
    (if (local.get $doRidged)
      (then
        (call $eval_series_dy
          (i32.const 11312)
          (local.get $yLP) (i32.const 12) (f64.const 0.54)
          (i32.const 1) (local.get $terrace) (i32.const 4368) (i32.const 4384)
        )
        (call $eval_series_dy
          (i32.const 11312)
          (local.get $yLM) (i32.const 12) (f64.const 0.54)
          (i32.const 1) (local.get $terrace) (i32.const 4408) (i32.const 4424)
        )
      )
      (else
        (f64.store (i32.const 4368) (f64.const 0.0))
        (f64.store (i32.const 4384) (f64.const 0.0))
        (f64.store (i32.const 4408) (f64.const 0.0))
        (f64.store (i32.const 4424) (f64.const 0.0))
      )
    )
  )
)

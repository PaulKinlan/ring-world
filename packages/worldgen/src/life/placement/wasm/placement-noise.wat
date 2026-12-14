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
;; Per-octave 208-byte slot layout:
;;   0: fx  8: fy  16: gx00  24: gx10  32: gx01  40: gx11  48: gy00  56: gy10  64: gy01  72: gy11
;;   80: gyt00  88: gyt10  96: gys01  104: gys11  112: v  120: u
;;   128: gxt00  136: gxs10  144: gxt01  152: gxs11  160: ty  168: tx
;;   176: hx0(i32)  180: hx1(i32)  184: fy32(i32)  188: y1_32(i32)  192: cx1(f64)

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

  ;; Evaluate center octave series with cross-candidate `(fx, fy)` gradient reuse.
  (func $eval_series_center
    (param $starts_ptr i32) (param $cache_ptr i32)
    (param $x f64) (param $y f64) (param $octaves i32) (param $px f64) (param $gain f64)
    (param $ridged i32) (param $terrace i32) (param $out0_ptr i32) (param $out1_ptr i32)
    (local $i i32) (local $slot i32)
    (local $fx f64) (local $fy f64) (local $x1 f64)
    (local $tx f64) (local $ty f64) (local $sx f64) (local $sy f64)
    (local $h0 i32) (local $hx0 i32) (local $hx1 i32) (local $fy32 i32) (local $y1_32 i32)
    (local $o00 i32) (local $o10 i32) (local $o01 i32) (local $o11 i32)
    (local $gx00 f64) (local $gx10 f64) (local $gx01 f64) (local $gx11 f64)
    (local $gy00 f64) (local $gy10 f64) (local $gy01 f64) (local $gy11 f64)
    (local $gxt00 f64) (local $gxs10 f64) (local $gxt01 f64) (local $gxs11 f64)
    (local $gyt00 f64) (local $gyt10 f64) (local $gys01 f64) (local $gys11 f64)
    (local $d00 f64) (local $d10 f64) (local $d01 f64) (local $d11 f64)
    (local $u f64) (local $v f64) (local $a f64) (local $b f64) (local $n f64) (local $r f64)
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

          (if (i32.and
                (f64.eq (local.get $fx) (f64.load offset=0 (local.get $slot)))
                (f64.eq (local.get $fy) (f64.load offset=8 (local.get $slot))))
            (then
              ;; Cross-candidate cell hit (~100% of builder + coarse local octaves): 0 hashes!
              (local.set $gx00 (f64.load offset=16 (local.get $slot)))
              (local.set $gx10 (f64.load offset=24 (local.get $slot)))
              (local.set $gx01 (f64.load offset=32 (local.get $slot)))
              (local.set $gx11 (f64.load offset=40 (local.get $slot)))
              (local.set $gy00 (f64.load offset=48 (local.get $slot)))
              (local.set $gy10 (f64.load offset=56 (local.get $slot)))
              (local.set $gy01 (f64.load offset=64 (local.get $slot)))
              (local.set $gy11 (f64.load offset=72 (local.get $slot)))
            )
            (else
              (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
              (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
              (local.set $h0 (i32.load (i32.add (local.get $starts_ptr) (i32.shl (local.get $i) (i32.const 2)))))
              (local.set $hx0 (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx)))))
              (local.set $hx1 (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))))
              (local.set $fy32 (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
              (local.set $y1_32 (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
              (local.set $o00 (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
              (local.set $o10 (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
              (local.set $o01 (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
              (local.set $o11 (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))

              (local.set $gx00 (f64.load (local.get $o00)))
              (local.set $gx10 (f64.load (local.get $o10)))
              (local.set $gx01 (f64.load (local.get $o01)))
              (local.set $gx11 (f64.load (local.get $o11)))
              (local.set $gy00 (f64.load offset=2048 (local.get $o00)))
              (local.set $gy10 (f64.load offset=2048 (local.get $o10)))
              (local.set $gy01 (f64.load offset=2048 (local.get $o01)))
              (local.set $gy11 (f64.load offset=2048 (local.get $o11)))

              (f64.store offset=0 (local.get $slot) (local.get $fx))
              (f64.store offset=8 (local.get $slot) (local.get $fy))
              (f64.store offset=16 (local.get $slot) (local.get $gx00))
              (f64.store offset=24 (local.get $slot) (local.get $gx10))
              (f64.store offset=32 (local.get $slot) (local.get $gx01))
              (f64.store offset=40 (local.get $slot) (local.get $gx11))
              (f64.store offset=48 (local.get $slot) (local.get $gy00))
              (f64.store offset=56 (local.get $slot) (local.get $gy10))
              (f64.store offset=64 (local.get $slot) (local.get $gy01))
              (f64.store offset=72 (local.get $slot) (local.get $gy11))
              (i32.store offset=176 (local.get $slot) (local.get $hx0))
              (i32.store offset=180 (local.get $slot) (local.get $hx1))
              (i32.store offset=184 (local.get $slot) (local.get $fy32))
              (i32.store offset=188 (local.get $slot) (local.get $y1_32))
              (f64.store offset=192 (local.get $slot) (local.get $x1))
            )
          )

          (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
          (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
          (local.set $gxt00 (f64.mul (local.get $gx00) (local.get $tx)))
          (local.set $gxs10 (f64.mul (local.get $gx10) (local.get $sx)))
          (local.set $gxt01 (f64.mul (local.get $gx01) (local.get $tx)))
          (local.set $gxs11 (f64.mul (local.get $gx11) (local.get $sx)))
          (local.set $gyt00 (f64.mul (local.get $gy00) (local.get $ty)))
          (local.set $gyt10 (f64.mul (local.get $gy10) (local.get $ty)))
          (local.set $gys01 (f64.mul (local.get $gy01) (local.get $sy)))
          (local.set $gys11 (f64.mul (local.get $gy11) (local.get $sy)))

          (local.set $u (f64.mul (f64.mul (f64.mul (local.get $tx) (local.get $tx)) (local.get $tx))
            (f64.add (f64.mul (local.get $tx) (f64.sub (f64.mul (local.get $tx) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
          (local.set $v (f64.mul (f64.mul (f64.mul (local.get $ty) (local.get $ty)) (local.get $ty))
            (f64.add (f64.mul (local.get $ty) (f64.sub (f64.mul (local.get $ty) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))

          (f64.store offset=80 (local.get $slot) (local.get $gyt00))
          (f64.store offset=88 (local.get $slot) (local.get $gyt10))
          (f64.store offset=96 (local.get $slot) (local.get $gys01))
          (f64.store offset=104 (local.get $slot) (local.get $gys11))
          (f64.store offset=112 (local.get $slot) (local.get $v))
          (f64.store offset=120 (local.get $slot) (local.get $u))
          (f64.store offset=128 (local.get $slot) (local.get $gxt00))
          (f64.store offset=136 (local.get $slot) (local.get $gxs10))
          (f64.store offset=144 (local.get $slot) (local.get $gxt01))
          (f64.store offset=152 (local.get $slot) (local.get $gxs11))
          (f64.store offset=160 (local.get $slot) (local.get $ty))
          (f64.store offset=168 (local.get $slot) (local.get $tx))

          (local.set $d00 (f64.add (local.get $gxt00) (local.get $gyt00)))
          (local.set $d10 (f64.add (local.get $gxs10) (local.get $gyt10)))
          (local.set $d01 (f64.add (local.get $gxt01) (local.get $gys01)))
          (local.set $d11 (f64.add (local.get $gxs11) (local.get $gys11)))
          (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
          (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
          (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))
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

  ;; Evaluate an x-shifted neighbour (`s+-1`, identical `y`) with full inlined cell hit AND
  ;; `+-1` adjacent-column reuse (50% fewer hashes on fine octave misses).
  (func $eval_series_dx
    (param $starts_ptr i32) (param $cache_ptr i32)
    (param $x f64) (param $octaves i32) (param $px f64) (param $gain f64)
    (param $ridged i32) (param $terrace i32) (param $out0_ptr i32) (param $out1_ptr i32)
    (local $i i32) (local $slot i32)
    (local $fx f64) (local $x1 f64) (local $cFx f64) (local $tx f64) (local $sx f64) (local $ty f64) (local $sy f64)
    (local $h0 i32) (local $hx i32) (local $fy32 i32) (local $y1_32 i32)
    (local $o0 i32) (local $o1 i32)
    (local $d00 f64) (local $d10 f64) (local $d01 f64) (local $d11 f64)
    (local $u f64) (local $v f64) (local $a f64) (local $b f64) (local $n f64) (local $r f64)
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
              (local.set $d00 (f64.add (f64.mul (f64.load offset=16 (local.get $slot)) (local.get $tx)) (f64.load offset=80 (local.get $slot))))
              (local.set $d10 (f64.add (f64.mul (f64.load offset=24 (local.get $slot)) (local.get $sx)) (f64.load offset=88 (local.get $slot))))
              (local.set $d01 (f64.add (f64.mul (f64.load offset=32 (local.get $slot)) (local.get $tx)) (f64.load offset=96 (local.get $slot))))
              (local.set $d11 (f64.add (f64.mul (f64.load offset=40 (local.get $slot)) (local.get $sx)) (f64.load offset=104 (local.get $slot))))
            )
            (else
              (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
              (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
              (local.set $h0 (i32.load (i32.add (local.get $starts_ptr) (i32.shl (local.get $i) (i32.const 2)))))
              (local.set $fy32 (i32.load offset=184 (local.get $slot)))
              (local.set $y1_32 (i32.load offset=188 (local.get $slot)))
              (local.set $ty (f64.load offset=160 (local.get $slot)))
              (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
              ;; Left column: reuse center right column when fx == cached x1
              (if (f64.eq (local.get $fx) (f64.load offset=192 (local.get $slot)))
                (then
                  (local.set $d00 (f64.add (f64.mul (f64.load offset=24 (local.get $slot)) (local.get $tx)) (f64.load offset=88 (local.get $slot))))
                  (local.set $d01 (f64.add (f64.mul (f64.load offset=40 (local.get $slot)) (local.get $tx)) (f64.load offset=104 (local.get $slot))))
                )
                (else
                  (local.set $hx (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx)))))
                  (local.set $o0 (i32.shl (i32.shr_u (call $hash_y (local.get $hx) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
                  (local.set $o1 (i32.shl (i32.shr_u (call $hash_y (local.get $hx) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
                  (local.set $d00 (f64.add (f64.mul (f64.load (local.get $o0)) (local.get $tx)) (f64.mul (f64.load offset=2048 (local.get $o0)) (local.get $ty))))
                  (local.set $d01 (f64.add (f64.mul (f64.load (local.get $o1)) (local.get $tx)) (f64.mul (f64.load offset=2048 (local.get $o1)) (local.get $sy))))
                )
              )
              ;; Right column: reuse center left column when x1 == cached fx
              (if (f64.eq (local.get $x1) (local.get $cFx))
                (then
                  (local.set $d10 (f64.add (f64.mul (f64.load offset=16 (local.get $slot)) (local.get $sx)) (f64.load offset=80 (local.get $slot))))
                  (local.set $d11 (f64.add (f64.mul (f64.load offset=32 (local.get $slot)) (local.get $sx)) (f64.load offset=96 (local.get $slot))))
                )
                (else
                  (local.set $hx (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))))
                  (local.set $o0 (i32.shl (i32.shr_u (call $hash_y (local.get $hx) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
                  (local.set $o1 (i32.shl (i32.shr_u (call $hash_y (local.get $hx) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
                  (local.set $d10 (f64.add (f64.mul (f64.load (local.get $o0)) (local.get $sx)) (f64.mul (f64.load offset=2048 (local.get $o0)) (local.get $ty))))
                  (local.set $d11 (f64.add (f64.mul (f64.load (local.get $o1)) (local.get $sx)) (f64.mul (f64.load offset=2048 (local.get $o1)) (local.get $sy))))
                )
              )
            )
          )

          (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
          (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
          (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))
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

  ;; Evaluate a y-shifted neighbour (`u+-1`, identical `x`) with full inlined cell hit AND
  ;; `+-1` adjacent-row reuse (50% fewer hashes on fine octave misses).
  (func $eval_series_dy
    (param $cache_ptr i32)
    (param $y f64) (param $octaves i32) (param $gain f64)
    (param $ridged i32) (param $terrace i32) (param $out0_ptr i32) (param $out1_ptr i32)
    (local $i i32) (local $slot i32)
    (local $fy f64) (local $cFy f64) (local $tx f64) (local $sx f64) (local $ty f64) (local $sy f64)
    (local $hx0 i32) (local $hx1 i32) (local $fy32 i32) (local $y1_32 i32)
    (local $o0 i32) (local $o1 i32)
    (local $d00 f64) (local $d10 f64) (local $d01 f64) (local $d11 f64)
    (local $u f64) (local $v f64) (local $a f64) (local $b f64) (local $n f64) (local $r f64)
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

          (if (f64.eq (local.get $fy) (local.get $cFy))
            (then
              (local.set $d00 (f64.add (f64.load offset=128 (local.get $slot)) (f64.mul (f64.load offset=48 (local.get $slot)) (local.get $ty))))
              (local.set $d10 (f64.add (f64.load offset=136 (local.get $slot)) (f64.mul (f64.load offset=56 (local.get $slot)) (local.get $ty))))
              (local.set $d01 (f64.add (f64.load offset=144 (local.get $slot)) (f64.mul (f64.load offset=64 (local.get $slot)) (local.get $sy))))
              (local.set $d11 (f64.add (f64.load offset=152 (local.get $slot)) (f64.mul (f64.load offset=72 (local.get $slot)) (local.get $sy))))
            )
            (else
              (local.set $hx0 (i32.load offset=176 (local.get $slot)))
              (local.set $hx1 (i32.load offset=180 (local.get $slot)))
              (local.set $tx (f64.load offset=168 (local.get $slot)))
              (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
              ;; Top row: reuse center bottom row when fy == cached fy + 1
              (if (f64.eq (local.get $fy) (f64.add (local.get $cFy) (f64.const 1.0)))
                (then
                  (local.set $d00 (f64.add (f64.load offset=144 (local.get $slot)) (f64.mul (f64.load offset=64 (local.get $slot)) (local.get $ty))))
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
                  (local.set $d11 (f64.add (f64.load offset=136 (local.get $slot)) (f64.mul (f64.load offset=56 (local.get $slot)) (local.get $sy))))
                )
                (else
                  (local.set $y1_32 (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
                  (local.set $o0 (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
                  (local.set $o1 (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
                  (local.set $d01 (f64.add (f64.mul (f64.load (local.get $o0)) (local.get $tx)) (f64.mul (f64.load offset=2048 (local.get $o0)) (local.get $sy))))
                  (local.set $d11 (f64.add (f64.mul (f64.load (local.get $o1)) (local.get $sx)) (f64.mul (f64.load offset=2048 (local.get $o1)) (local.get $sy))))
                )
              )
            )
          )

          (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
          (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
          (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))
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

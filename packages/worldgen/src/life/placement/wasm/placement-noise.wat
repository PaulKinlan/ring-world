;; Hand-written WebAssembly kernel for deterministic plant placement noise (`#1087`, `Refs #1039`).
;; Bit-exact with `@arcward/noise` (`fbm2` / `ridged2`, `firstPeriodY = 0`, `lacunarity = 2`):
;; - Evaluates center `(builder, fbm[0..12), ridged[0..12))` and caches all 27 octaves' lattice
;;   cell coordinates, gradient vectors, and axis-invariant terms in linear memory.
;; - Evaluates `s+-1` (`eval_dx_pair`) and `u+-1` (`eval_dy_pair`) in single calls, reusing the
;;   cached cell gradients and axis-invariant dot products on every octave whose lattice cell
;;   matches center (~75% of local octaves, ~100% of builder octaves).
;; - Strictly <= 4,096 bytes so `new WebAssembly.Module` compiles synchronously everywhere.
;;
;; Memory layout (1 page = 65,536 bytes):
;;   0..2047      GX[256] (f64, populated from @arcward/detmath dcos * SQRT2)
;;   2048..4095   GY[256] (f64, populated from @arcward/detmath dsin * SQRT2)
;;   4096..4159   fbmStarts[12] (i32)
;;   4160..4223   ridgedStarts[12] (i32)
;;   4224..4255   builderStarts[3] (i32)
;;   4256..4287   coverStarts[3] (i32)
;;   4288..4319   clumpStarts[2] (i32)
;;   4352..4479   OUT[16] (f64)
;;   8192..13375  Center octave cache: 27 slots x 192 bytes (3 builder + 12 fbm + 12 ridged)

(module
  (memory (export "mem") 1)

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

  ;; Fill `count` octave hash start states for `seed` at byte offset `dst`.
  (func $fill_starts (param $dst i32) (param $seed i32) (param $count i32)
    (local $i i32)
    (local $base_h i32)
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

  ;; Exact periodic wrap matching `@arcward/noise` `wrap(x, px)` for `|x| < 2^52, 1 <= px <= 2^31`.
  (func $wrap_x (param $x f64) (param $px f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $px) (f64.const 0.0))
      (then (return (local.get $x)))
    )
    (if (i32.and
          (f64.ge (local.get $x) (f64.const 0.0))
          (f64.lt (local.get $x) (local.get $px)))
      (then (return (f64.add (local.get $x) (f64.const 0.0))))
    )
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $px))) (local.get $px))
      )
    )
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then (local.set $r (f64.add (local.get $r) (local.get $px))))
    )
    (if (f64.ge (local.get $r) (local.get $px))
      (then (local.set $r (f64.sub (local.get $r) (local.get $px))))
    )
    (f64.add (local.get $r) (f64.const 0.0))
  )

  (func $clamp_unit (param $v f64) (result f64)
    (if (f64.lt (local.get $v) (f64.const -1.0))
      (then (return (f64.const -1.0)))
    )
    (if (f64.gt (local.get $v) (f64.const 1.0))
      (then (return (f64.const 1.0)))
    )
    (local.get $v)
  )

  ;; Simple fbm2 (py = 0) for cover (3 octaves) and clump (2 octaves).
  (func $fbm_simple
    (param $starts_ptr i32) (param $x f64) (param $y f64)
    (param $octaves i32) (param $px f64) (param $gain f64)
    (result f64)
    (local $i i32)
    (local $fx f64) (local $fy f64) (local $x1 f64)
    (local $tx f64) (local $ty f64) (local $sx f64) (local $sy f64)
    (local $h0 i32) (local $hx0 i32) (local $hx1 i32) (local $fy32 i32) (local $y1_32 i32)
    (local $o00 i32) (local $o10 i32) (local $o01 i32) (local $o11 i32)
    (local $d00 f64) (local $d10 f64) (local $d01 f64) (local $d11 f64)
    (local $u f64) (local $v f64) (local $a f64) (local $b f64)
    (local $s f64) (local $norm f64) (local $amp f64)

    (local.set $x (call $wrap_x (local.get $x) (local.get $px)))
    (local.set $amp (f64.const 1.0))

    (loop $lp
      (if (i32.lt_u (local.get $i) (local.get $octaves))
        (then
          (local.set $fx (f64.floor (local.get $x)))
          (local.set $fy (f64.floor (local.get $y)))
          (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
          (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
          (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
          (if (f64.eq (local.get $x1) (local.get $px))
            (then (local.set $x1 (f64.const 0.0)))
          )
          (local.set $h0 (i32.load (i32.add (local.get $starts_ptr) (i32.shl (local.get $i) (i32.const 2)))))
          (local.set $hx0 (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx)))))
          (local.set $hx1 (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))))
          (local.set $fy32 (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
          (local.set $y1_32 (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
          (local.set $o00 (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
          (local.set $o10 (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
          (local.set $o01 (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
          (local.set $o11 (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
          (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
          (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
          (local.set $d00 (f64.add (f64.mul (f64.load (local.get $o00)) (local.get $tx)) (f64.mul (f64.load offset=2048 (local.get $o00)) (local.get $ty))))
          (local.set $d10 (f64.add (f64.mul (f64.load (local.get $o10)) (local.get $sx)) (f64.mul (f64.load offset=2048 (local.get $o10)) (local.get $ty))))
          (local.set $d01 (f64.add (f64.mul (f64.load (local.get $o01)) (local.get $tx)) (f64.mul (f64.load offset=2048 (local.get $o01)) (local.get $sy))))
          (local.set $d11 (f64.add (f64.mul (f64.load (local.get $o11)) (local.get $sx)) (f64.mul (f64.load offset=2048 (local.get $o11)) (local.get $sy))))
          (local.set $u (f64.mul (f64.mul (f64.mul (local.get $tx) (local.get $tx)) (local.get $tx))
            (f64.add (f64.mul (local.get $tx) (f64.sub (f64.mul (local.get $tx) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
          (local.set $v (f64.mul (f64.mul (f64.mul (local.get $ty) (local.get $ty)) (local.get $ty))
            (f64.add (f64.mul (local.get $ty) (f64.sub (f64.mul (local.get $ty) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
          (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
          (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
          (local.set $s (f64.add (local.get $s) (f64.mul (local.get $amp) (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))))
          (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
          (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
          (local.set $x (f64.mul (local.get $x) (f64.const 2.0)))
          (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
          (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp)
        )
      )
    )
    (call $clamp_unit (f64.div (local.get $s) (local.get $norm)))
  )

  ;; Evaluate center octave series and populate 192-byte per-octave cache starting at `cache_ptr`.
  ;; Writes full value to `out0_ptr` (when `terrace == 0`), or octave-0 to `out0_ptr` and
  ;; octaves `[1..octaves)` to `out1_ptr` (when `terrace != 0`).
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
          (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
          (if (f64.eq (local.get $x1) (local.get $px))
            (then (local.set $x1 (f64.const 0.0)))
          )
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

          ;; Save slot for dx/dy reuse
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
          (i32.store offset=176 (local.get $slot) (local.get $hx0))
          (i32.store offset=180 (local.get $slot) (local.get $hx1))
          (i32.store offset=184 (local.get $slot) (local.get $fy32))
          (i32.store offset=188 (local.get $slot) (local.get $y1_32))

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
          (local.set $slot (i32.add (local.get $slot) (i32.const 192)))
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

  ;; Evaluate an x-shifted neighbour (`s+-1`, identical `y`) reusing cached gradients/y-terms whenever
  ;; `floor(x) == cached_fx`.
  (func $eval_series_dx
    (param $starts_ptr i32) (param $cache_ptr i32)
    (param $x f64) (param $octaves i32) (param $px f64) (param $gain f64)
    (param $ridged i32) (param $terrace i32) (param $out0_ptr i32) (param $out1_ptr i32)
    (local $i i32) (local $slot i32)
    (local $fx f64) (local $x1 f64) (local $tx f64) (local $sx f64) (local $ty f64) (local $sy f64)
    (local $h0 i32) (local $hx0 i32) (local $hx1 i32) (local $fy32 i32) (local $y1_32 i32)
    (local $o00 i32) (local $o10 i32) (local $o01 i32) (local $o11 i32)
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

          (if (f64.eq (local.get $fx) (f64.load offset=0 (local.get $slot)))
            (then
              ;; Fast path (~75% of local octaves, ~100% of builder octaves): 0 hashes, 0 GX/GY lookups!
              (local.set $d00 (f64.add (f64.mul (f64.load offset=16 (local.get $slot)) (local.get $tx)) (f64.load offset=80 (local.get $slot))))
              (local.set $d10 (f64.add (f64.mul (f64.load offset=24 (local.get $slot)) (local.get $sx)) (f64.load offset=88 (local.get $slot))))
              (local.set $d01 (f64.add (f64.mul (f64.load offset=32 (local.get $slot)) (local.get $tx)) (f64.load offset=96 (local.get $slot))))
              (local.set $d11 (f64.add (f64.mul (f64.load offset=40 (local.get $slot)) (local.get $sx)) (f64.load offset=104 (local.get $slot))))
            )
            (else
              ;; Cell-boundary miss: re-hash x0/x1 using cached fy32/y1_32/ty/v
              (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
              (if (f64.eq (local.get $x1) (local.get $px))
                (then (local.set $x1 (f64.const 0.0)))
              )
              (local.set $h0 (i32.load (i32.add (local.get $starts_ptr) (i32.shl (local.get $i) (i32.const 2)))))
              (local.set $hx0 (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx)))))
              (local.set $hx1 (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))))
              (local.set $fy32 (i32.load offset=184 (local.get $slot)))
              (local.set $y1_32 (i32.load offset=188 (local.get $slot)))
              (local.set $o00 (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
              (local.set $o10 (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
              (local.set $o01 (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
              (local.set $o11 (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
              (local.set $ty (f64.load offset=160 (local.get $slot)))
              (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
              (local.set $d00 (f64.add (f64.mul (f64.load (local.get $o00)) (local.get $tx)) (f64.mul (f64.load offset=2048 (local.get $o00)) (local.get $ty))))
              (local.set $d10 (f64.add (f64.mul (f64.load (local.get $o10)) (local.get $sx)) (f64.mul (f64.load offset=2048 (local.get $o10)) (local.get $ty))))
              (local.set $d01 (f64.add (f64.mul (f64.load (local.get $o01)) (local.get $tx)) (f64.mul (f64.load offset=2048 (local.get $o01)) (local.get $sy))))
              (local.set $d11 (f64.add (f64.mul (f64.load (local.get $o11)) (local.get $sx)) (f64.mul (f64.load offset=2048 (local.get $o11)) (local.get $sy))))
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
          (local.set $slot (i32.add (local.get $slot) (i32.const 192)))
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

  ;; Evaluate a y-shifted neighbour (`u+-1`, identical `x`) reusing cached gradients/x-terms whenever
  ;; `floor(y) == cached_fy` (and reusing cached `hx0`/`hx1`/`tx`/`u` on y cell-boundary misses).
  (func $eval_series_dy
    (param $cache_ptr i32)
    (param $y f64) (param $octaves i32) (param $gain f64)
    (param $ridged i32) (param $terrace i32) (param $out0_ptr i32) (param $out1_ptr i32)
    (local $i i32) (local $slot i32)
    (local $fy f64) (local $tx f64) (local $sx f64) (local $ty f64) (local $sy f64)
    (local $hx0 i32) (local $hx1 i32) (local $fy32 i32) (local $y1_32 i32)
    (local $o00 i32) (local $o10 i32) (local $o01 i32) (local $o11 i32)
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

          (if (f64.eq (local.get $fy) (f64.load offset=8 (local.get $slot)))
            (then
              ;; Fast path (~75% of local octaves, ~100% of builder octaves): 0 hashes, 0 GX/GY lookups!
              (local.set $d00 (f64.add (f64.load offset=128 (local.get $slot)) (f64.mul (f64.load offset=48 (local.get $slot)) (local.get $ty))))
              (local.set $d10 (f64.add (f64.load offset=136 (local.get $slot)) (f64.mul (f64.load offset=56 (local.get $slot)) (local.get $ty))))
              (local.set $d01 (f64.add (f64.load offset=144 (local.get $slot)) (f64.mul (f64.load offset=64 (local.get $slot)) (local.get $sy))))
              (local.set $d11 (f64.add (f64.load offset=152 (local.get $slot)) (f64.mul (f64.load offset=72 (local.get $slot)) (local.get $sy))))
            )
            (else
              ;; Cell-boundary miss: reuse cached hx0/hx1/tx/u, only re-run 4 hash_y
              (local.set $hx0 (i32.load offset=176 (local.get $slot)))
              (local.set $hx1 (i32.load offset=180 (local.get $slot)))
              (local.set $fy32 (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
              (local.set $y1_32 (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
              (local.set $o00 (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
              (local.set $o10 (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $fy32)) (i32.const 24)) (i32.const 3)))
              (local.set $o01 (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
              (local.set $o11 (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $y1_32)) (i32.const 24)) (i32.const 3)))
              (local.set $tx (f64.load offset=168 (local.get $slot)))
              (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
              (local.set $d00 (f64.add (f64.mul (f64.load (local.get $o00)) (local.get $tx)) (f64.mul (f64.load offset=2048 (local.get $o00)) (local.get $ty))))
              (local.set $d10 (f64.add (f64.mul (f64.load (local.get $o10)) (local.get $sx)) (f64.mul (f64.load offset=2048 (local.get $o10)) (local.get $ty))))
              (local.set $d01 (f64.add (f64.mul (f64.load (local.get $o01)) (local.get $tx)) (f64.mul (f64.load offset=2048 (local.get $o01)) (local.get $sy))))
              (local.set $d11 (f64.add (f64.mul (f64.load (local.get $o11)) (local.get $sx)) (f64.mul (f64.load offset=2048 (local.get $o11)) (local.get $sy))))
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
          (local.set $slot (i32.add (local.get $slot) (i32.const 192)))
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
    (param $builder i32) (param $fbm i32) (param $ridged i32) (param $cover i32)
    (call $fill_starts (i32.const 4224) (local.get $builder) (i32.const 3))
    (call $fill_starts (i32.const 4096) (local.get $fbm) (i32.const 12))
    (call $fill_starts (i32.const 4160) (local.get $ridged) (i32.const 12))
    (call $fill_starts (i32.const 4256) (local.get $cover) (i32.const 3))
  )

  (func (export "set_clump_seed") (param $clump i32)
    (call $fill_starts (i32.const 4288) (local.get $clump) (i32.const 2))
  )

  (func (export "eval_cover") (param $x f64) (param $y f64) (param $px f64) (result f64)
    (call $fbm_simple (i32.const 4256) (local.get $x) (local.get $y) (i32.const 3) (local.get $px) (f64.const 0.5))
  )

  (func (export "eval_clump") (param $x f64) (param $y f64) (param $px f64) (result f64)
    (call $fbm_simple (i32.const 4288) (local.get $x) (local.get $y) (i32.const 2) (local.get $px) (f64.const 0.5))
  )

  ;; Evaluates center `(xL, yL)` and `(xB, yB)` -> writes OUT[0..4] (4352..4384).
  (func (export "eval_center")
    (param $xL f64) (param $yL f64) (param $xB f64) (param $yB f64)
    (param $localPx f64) (param $builderPx f64) (param $doRidged i32) (param $terrace i32)
    (call $eval_series_center
      (i32.const 4224) (i32.const 8192)
      (local.get $xB) (local.get $yB) (i32.const 3) (local.get $builderPx) (f64.const 0.5)
      (i32.const 0) (i32.const 0) (i32.const 4352) (i32.const 4352)
    )
    (call $eval_series_center
      (i32.const 4096) (i32.const 8768)
      (local.get $xL) (local.get $yL) (i32.const 12) (local.get $localPx) (f64.const 0.54)
      (i32.const 0) (local.get $terrace) (i32.const 4360) (i32.const 4376)
    )
    (if (local.get $doRidged)
      (then
        (call $eval_series_center
          (i32.const 4160) (i32.const 11072)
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

  ;; Evaluates s+1 (OUT[0..4] = 4352..4384) and s-1 (OUT[5..9] = 4392..4424) reusing center cache.
  (func (export "eval_dx_pair")
    (param $xLP f64) (param $xLM f64) (param $xBP f64) (param $xBM f64)
    (param $localPx f64) (param $builderPx f64) (param $doRidged i32) (param $terrace i32)
    (call $eval_series_dx
      (i32.const 4224) (i32.const 8192)
      (local.get $xBP) (i32.const 3) (local.get $builderPx) (f64.const 0.5)
      (i32.const 0) (i32.const 0) (i32.const 4352) (i32.const 4352)
    )
    (call $eval_series_dx
      (i32.const 4096) (i32.const 8768)
      (local.get $xLP) (i32.const 12) (local.get $localPx) (f64.const 0.54)
      (i32.const 0) (local.get $terrace) (i32.const 4360) (i32.const 4376)
    )
    (call $eval_series_dx
      (i32.const 4224) (i32.const 8192)
      (local.get $xBM) (i32.const 3) (local.get $builderPx) (f64.const 0.5)
      (i32.const 0) (i32.const 0) (i32.const 4392) (i32.const 4392)
    )
    (call $eval_series_dx
      (i32.const 4096) (i32.const 8768)
      (local.get $xLM) (i32.const 12) (local.get $localPx) (f64.const 0.54)
      (i32.const 0) (local.get $terrace) (i32.const 4400) (i32.const 4416)
    )
    (if (local.get $doRidged)
      (then
        (call $eval_series_dx
          (i32.const 4160) (i32.const 11072)
          (local.get $xLP) (i32.const 12) (local.get $localPx) (f64.const 0.54)
          (i32.const 1) (local.get $terrace) (i32.const 4368) (i32.const 4384)
        )
        (call $eval_series_dx
          (i32.const 4160) (i32.const 11072)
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

  ;; Evaluates u+1 (OUT[0..4] = 4352..4384) and u-1 (OUT[5..9] = 4392..4424) reusing center cache.
  (func (export "eval_dy_pair")
    (param $yLP f64) (param $yLM f64) (param $yBP f64) (param $yBM f64)
    (param $doRidged i32) (param $terrace i32)
    (call $eval_series_dy
      (i32.const 8192)
      (local.get $yBP) (i32.const 3) (f64.const 0.5)
      (i32.const 0) (i32.const 0) (i32.const 4352) (i32.const 4352)
    )
    (call $eval_series_dy
      (i32.const 8768)
      (local.get $yLP) (i32.const 12) (f64.const 0.54)
      (i32.const 0) (local.get $terrace) (i32.const 4360) (i32.const 4376)
    )
    (call $eval_series_dy
      (i32.const 8192)
      (local.get $yBM) (i32.const 3) (f64.const 0.5)
      (i32.const 0) (i32.const 0) (i32.const 4392) (i32.const 4392)
    )
    (call $eval_series_dy
      (i32.const 8768)
      (local.get $yLM) (i32.const 12) (f64.const 0.54)
      (i32.const 0) (local.get $terrace) (i32.const 4400) (i32.const 4416)
    )
    (if (local.get $doRidged)
      (then
        (call $eval_series_dy
          (i32.const 11072)
          (local.get $yLP) (i32.const 12) (f64.const 0.54)
          (i32.const 1) (local.get $terrace) (i32.const 4368) (i32.const 4384)
        )
        (call $eval_series_dy
          (i32.const 11072)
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

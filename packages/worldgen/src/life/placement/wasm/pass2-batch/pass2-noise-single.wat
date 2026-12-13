;; Hand-written zero-import WebAssembly 2-point packed v128 f64x2 SIMD single-series noise
;; (`builder` + `fbm` + optional sparse `ridged` + base-height combiner + `finish_terrace`)
;; (`Refs #1203`, `packages/worldgen/src/life/placement/wasm/pass2-batch/`).
;;
;; Bit-exact (0-ULP IEEE-754 f64) parity with `@arcward/noise` and `density.ts`.
;; Zero function calls in the hot 2-wide inner accumulation loop; generation-tagged `u16`
;; lazy vertex cache (`o = 7..11`) shared across `center` -> `dx` -> `dy`.
;; Strictly <= 4,096 bytes, 0 imports, static 13-page linear memory (0 `memory.grow`).
;;
;; Memory layout (13 pages = 851,968 bytes, MAX_POINTS = 4,096):
;;   0      ..   2047 : GX[256] (f64)
;;   2048   ..   4095 : GY[256] (f64)
;;   4096   ..   4159 : STARTS_FBM[12] (i32)
;;   4160   ..   4223 : STARTS_RIDGED[12] (i32)
;;   4224   ..   4255 : STARTS_BUILDER[3] (i32)
;;   4256   ..   4287 : SCR_OFFS[8] (i32)
;;   4352   ..   4607 : VCACHE_META[12] x 16 B (off:i32, str:i32, xBase:i32, yBase:i32)
;;   8192   ..  40959 : IN_X[4096] (f64)
;;   40960  ..  73727 : IN_Y[4096] (f64)
;;   73728  .. 106495 : IN_XB[4096] (f64)
;;   106496 .. 139263 : IN_YB[4096] (f64)
;;   139264 .. 172031 : CUR_X[4096] (f64)
;;   172032 .. 204799 : CUR_Y[4096] (f64)
;;   204800 .. 237567 : OUT_BUILDER[4096] (f64)
;;   237568 .. 270335 : OUT_FBM0[4096] (f64)
;;   270336 .. 303103 : OUT_FBM_REST[4096] (f64)
;;   303104 .. 335871 : OUT_RIDGED0[4096] (f64)
;;   335872 .. 368639 : OUT_RIDGED_REST[4096] (f64)
;;   368640 .. 372735 : PT_TERRACE[4096] (u8)
;;   372736 .. 376831 : SUB_TERRACE[4096] (u8)
;;   376832 .. 393215 : RIDGED_IDX[4096] (i32)
;;   393216 .. 425983 : SUB_X[4096] (f64)
;;   425984 .. 458751 : SUB_Y[4096] (f64)
;;   458752 .. 491519 : SUB_OUT0[4096] (f64)
;;   491520 .. 524287 : SUB_OUT1[4096] (f64)
;;   524288 .. 557055 : IN_BANDS[4096] (f64)
;;   557056 .. 589823 : IN_RIM[4096] (f64)
;;   589824 .. 622591 : IN_AMP[4096] (f64)
;;   622592 .. 655359 : IN_RIDGEW[4096] (f64)
;;   655360 .. 688127 : OUT_BASE_H[4096] (f64)
;;   688128 .. 720895 : IN_TER_DELTA[4096] (f64)
;;   720896 .. 768671 : VCACHE_FBM (o=7..11: 47,776 B)
;;   770048 .. 817823 : VCACHE_RIDGED (o=7..11: 47,776 B)

(module
  (memory (export "mem") 13 13)
  (global $tileGen (mut i32) (i32.const 0))

  (func $hash_seed (param $seed i32) (result i32)
    (i32.add (i32.add (local.get $seed) (i32.const 0x165667b1)) (i32.const 8)))

  (func $hash_lane (param $h i32) (param $v i32) (result i32)
    (i32.mul (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d))) (i32.const 17)) (i32.const 0x27d4eb2f)))

  (func $hash_y (param $h i32) (param $y i32) (result i32)
    (local.set $h (i32.mul (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $y) (i32.const 0xc2b2ae3d))) (i32.const 17)) (i32.const 0x27d4eb2f)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x85ebca77)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0xc2b2ae3d)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))

  (func $fill_starts (param $dst i32) (param $seed i32) (param $count i32)
    (local $i i32) (local $base_h i32)
    (local.set $base_h (call $hash_seed (local.get $seed)))
    (loop $lp
      (if (i32.lt_u (local.get $i) (local.get $count))
        (then
          (i32.store (i32.add (local.get $dst) (i32.shl (local.get $i) (i32.const 2)))
            (call $hash_seed (call $hash_y (call $hash_lane (local.get $base_h) (local.get $i)) (i32.const 0x6f637476))))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp)))))

  (func (export "set_seeds") (param $sBuilder i32) (param $sFbm i32) (param $sRidged i32)
    (call $fill_starts (i32.const 4224) (local.get $sBuilder) (i32.const 3))
    (call $fill_starts (i32.const 4096) (local.get $sFbm) (i32.const 12))
    (call $fill_starts (i32.const 4160) (local.get $sRidged) (i32.const 12))
    (global.set $tileGen (i32.const 255)))

  (func (export "begin_tile") (param $x0 f64) (param $y0 f64)
    (local $g i32) (local $o i32) (local $off i32) (local $str i32) (local $m i32)
    (local.set $g (i32.add (global.get $tileGen) (i32.const 1)))
    (if (i32.gt_u (local.get $g) (i32.const 255))
      (then
        (memory.fill (i32.const 720896) (i32.const 0) (i32.const 48000))
        (memory.fill (i32.const 770048) (i32.const 0) (i32.const 48000))
        (local.set $g (i32.const 1))))
    (global.set $tileGen (local.get $g))
    (local.set $x0 (f64.mul (local.get $x0) (f64.const 128.0)))
    (local.set $y0 (f64.mul (local.get $y0) (f64.const 128.0)))
    (local.set $off (i32.const 0))
    (local.set $str (i32.const 12))
    (local.set $o (i32.const 7))
    (loop $lp
      (if (i32.lt_u (local.get $o) (i32.const 12))
        (then
          (local.set $m (i32.add (i32.const 4352) (i32.shl (local.get $o) (i32.const 4))))
          (i32.store offset=0 (local.get $m) (local.get $off))
          (i32.store offset=4 (local.get $m) (local.get $str))
          (i32.store offset=8 (local.get $m) (i32.sub (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $x0)))) (i32.const 1)))
          (i32.store offset=12 (local.get $m) (i32.sub (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $y0)))) (i32.const 1)))
          (local.set $off (i32.add (local.get $off) (i32.shl (i32.mul (local.get $str) (local.get $str)) (i32.const 1))))
          (local.set $str (i32.add (i32.shl (i32.sub (local.get $str) (i32.const 4)) (i32.const 1)) (i32.const 4)))
          (local.set $x0 (f64.add (local.get $x0) (local.get $x0)))
          (local.set $y0 (f64.add (local.get $y0) (local.get $y0)))
          (local.set $o (i32.add (local.get $o) (i32.const 1)))
          (br $lp)))))

  (func $wrap_x (param $x f64) (param $px f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $px) (f64.const 0.0)) (then (return (local.get $x))))
    (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $px)))
      (then (return (f64.add (local.get $x) (f64.const 0.0)))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (f64.floor (f64.div (local.get $x) (local.get $px))) (local.get $px))))
    (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $px)))))
    (if (f64.ge (local.get $r) (local.get $px)) (then (local.set $r (f64.sub (local.get $r) (local.get $px)))))
    (f64.add (local.get $r) (f64.const 0.0)))

  (func $cell_4grads
    (param $cachePtr i32) (param $str i32) (param $xBase i32) (param $yBase i32)
    (param $h0 i32) (param $fx f64) (param $fy f64) (param $px f64) (param $dst i32)
    (local $x1 f64) (local $ix0 i32) (local $ix1 i32) (local $iy0 i32) (local $iy1 i32)
    (local $dx i32) (local $dy i32) (local $row i32) (local $g i32) (local $gSh i32)
    (local $v i32) (local $idx i32) (local $hx0 i32) (local $hx1 i32) (local $r i32) (local $iy i32) (local $dp i32)

    (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
    (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
    (local.set $ix0 (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
    (local.set $ix1 (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
    (local.set $iy0 (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
    (local.set $iy1 (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))

    (if (i32.and (i32.ne (local.get $cachePtr) (i32.const 0)) (i32.eq (local.get $ix1) (i32.add (local.get $ix0) (i32.const 1))))
      (then
        (local.set $dx (i32.sub (local.get $ix0) (local.get $xBase)))
        (local.set $dy (i32.sub (local.get $iy0) (local.get $yBase)))
        (if (i32.and (i32.lt_u (local.get $dx) (i32.sub (local.get $str) (i32.const 1)))
                     (i32.lt_u (local.get $dy) (i32.sub (local.get $str) (i32.const 1))))
          (then
            (local.set $row (i32.add (local.get $cachePtr) (i32.shl (i32.add (i32.mul (local.get $dy) (local.get $str)) (local.get $dx)) (i32.const 1))))
            (local.set $g (global.get $tileGen))
            (local.set $gSh (i32.shl (local.get $g) (i32.const 8)))
            (local.set $r (i32.const 0))
            (loop $rows
              (local.set $iy (if (result i32) (local.get $r) (then (local.get $iy1)) (else (local.get $iy0))))
              (local.set $dp (i32.add (local.get $dst) (i32.shl (local.get $r) (i32.const 3))))
              (local.set $v (i32.load16_u offset=0 (local.get $row)))
              (if (i32.eq (i32.shr_u (local.get $v) (i32.const 8)) (local.get $g))
                (then (local.set $idx (i32.and (local.get $v) (i32.const 255))))
                (else
                  (if (i32.eqz (local.get $hx0)) (then (local.set $hx0 (call $hash_lane (local.get $h0) (local.get $ix0)))))
                  (local.set $idx (i32.shr_u (call $hash_y (local.get $hx0) (local.get $iy)) (i32.const 24)))
                  (i32.store16 offset=0 (local.get $row) (i32.or (local.get $gSh) (local.get $idx)))))
              (i32.store offset=0 (local.get $dp) (i32.shl (local.get $idx) (i32.const 3)))
              (local.set $v (i32.load16_u offset=2 (local.get $row)))
              (if (i32.eq (i32.shr_u (local.get $v) (i32.const 8)) (local.get $g))
                (then (local.set $idx (i32.and (local.get $v) (i32.const 255))))
                (else
                  (if (i32.eqz (local.get $hx1)) (then (local.set $hx1 (call $hash_lane (local.get $h0) (local.get $ix1)))))
                  (local.set $idx (i32.shr_u (call $hash_y (local.get $hx1) (local.get $iy)) (i32.const 24)))
                  (i32.store16 offset=2 (local.get $row) (i32.or (local.get $gSh) (local.get $idx)))))
              (i32.store offset=4 (local.get $dp) (i32.shl (local.get $idx) (i32.const 3)))
              (local.set $row (i32.add (local.get $row) (i32.shl (local.get $str) (i32.const 1))))
              (local.set $r (i32.add (local.get $r) (i32.const 1)))
              (br_if $rows (i32.lt_u (local.get $r) (i32.const 2))))
            (return)))))

    (local.set $hx0 (call $hash_lane (local.get $h0) (local.get $ix0)))
    (local.set $hx1 (call $hash_lane (local.get $h0) (local.get $ix1)))
    (i32.store offset=0 (local.get $dst) (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $iy0)) (i32.const 24)) (i32.const 3)))
    (i32.store offset=4 (local.get $dst) (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $iy0)) (i32.const 24)) (i32.const 3)))
    (i32.store offset=8 (local.get $dst) (i32.shl (i32.shr_u (call $hash_y (local.get $hx0) (local.get $iy1)) (i32.const 24)) (i32.const 3)))
    (i32.store offset=12 (local.get $dst) (i32.shl (i32.shr_u (call $hash_y (local.get $hx1) (local.get $iy1)) (i32.const 24)) (i32.const 3))))

  (func $acc_mixed (param $k i32) (param $tp i32) (param $out0 i32) (param $out1 i32) (param $amp f64) (param $vnv v128)
    (local $p0 i32) (local $p1 i32)
    (local.set $p0 (i32.add (if (result i32) (i32.and (local.get $tp) (i32.const 1)) (then (local.get $out1)) (else (local.get $out0))) (local.get $k)))
    (f64.store (local.get $p0) (f64.add (f64.load (local.get $p0)) (f64.mul (local.get $amp) (f64x2.extract_lane 0 (local.get $vnv)))))
    (local.set $p1 (i32.add (if (result i32) (i32.shr_u (local.get $tp) (i32.const 8)) (then (local.get $out1)) (else (local.get $out0))) (i32.add (local.get $k) (i32.const 8))))
    (f64.store (local.get $p1) (f64.add (f64.load (local.get $p1)) (f64.mul (local.get $amp) (f64x2.extract_lane 1 (local.get $vnv))))))

  (func $norm_2wide (param $end2 i32) (param $out i32) (param $norm f64)
    (local $k i32) (local $vn v128) (local $c1 v128) (local $cm1 v128) (local $v v128)
    (local.set $vn (f64x2.splat (local.get $norm)))
    (local.set $c1 (v128.const f64x2 1.0 1.0))
    (local.set $cm1 (v128.const f64x2 -1.0 -1.0))
    (local.set $k (i32.const 0))
    (loop $lp
      (if (i32.lt_u (local.get $k) (local.get $end2))
        (then
          (local.set $v (f64x2.div (v128.load (i32.add (local.get $out) (local.get $k))) (local.get $vn)))
          (v128.store (i32.add (local.get $out) (local.get $k)) (f64x2.pmin (local.get $c1) (f64x2.pmax (local.get $cm1) (local.get $v))))
          (local.set $k (i32.add (local.get $k) (i32.const 16)))
          (br $lp)))))

  ;; Single-series 2-point packed f64x2 SIMD with zero inner-loop function calls on hits/acc!
  (func $eval_single
    (param $n i32) (param $inX i32) (param $inY i32)
    (param $startsPtr i32) (param $cacheBase i32) (param $octaves i32) (param $px f64) (param $gain f64)
    (param $ridged i32) (param $anyTer i32) (param $terPtr i32) (param $out0 i32) (param $out1 i32) (param $noWrap i32)
    (local $end i32) (local $end2 i32) (local $k i32) (local $o i32) (local $h0 i32) (local $lastO i32)
    (local $amp f64) (local $norm f64) (local $vamp v128)
    (local $vx v128) (local $vy v128) (local $vfx v128) (local $vfy v128) (local $vcurFx v128) (local $vcurFy v128)
    (local $vtx v128) (local $vty v128) (local $vsx v128) (local $vsy v128) (local $vu v128) (local $vv v128)
    (local $c6 v128) (local $c15 v128) (local $c10 v128) (local $c1 v128) (local $c2 v128)
    (local $gx00 v128) (local $gx10 v128) (local $gx01 v128) (local $gx11 v128)
    (local $gy00 v128) (local $gy10 v128) (local $gy01 v128) (local $gy11 v128)
    (local $d00 v128) (local $d10 v128) (local $d01 v128) (local $d11 v128) (local $a v128) (local $b v128) (local $nv v128) (local $r v128)
    (local $fx0 f64) (local $fy0 f64) (local $fx1 f64) (local $fy1 f64)
    (local $cPtr i32) (local $cStr i32) (local $cXB i32) (local $cYB i32) (local $mp i32) (local $tp i32)

    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (local.set $end (i32.shl (local.get $n) (i32.const 3)))
    (local.set $end2 (i32.and (local.get $end) (i32.const -16)))
    (if (local.get $noWrap)
      (then
        (memory.copy (i32.const 139264) (local.get $inX) (local.get $end))
        (memory.copy (i32.const 172032) (local.get $inY) (local.get $end)))
      (else
        (local.set $k (i32.const 0))
        (loop $init
          (if (i32.lt_u (local.get $k) (local.get $end))
            (then
              (f64.store (i32.add (i32.const 139264) (local.get $k))
                (call $wrap_x (f64.load (i32.add (local.get $inX) (local.get $k))) (local.get $px)))
              (f64.store (i32.add (i32.const 172032) (local.get $k))
                (f64.load (i32.add (local.get $inY) (local.get $k))))
              (local.set $k (i32.add (local.get $k) (i32.const 8)))
              (br $init))))))
    (if (i32.ne (local.get $end) (local.get $end2))
      (then
        (f64.store (i32.add (i32.const 139264) (local.get $end)) (f64.load (i32.add (i32.const 139264) (local.get $end2))))
        (f64.store (i32.add (i32.const 172032) (local.get $end)) (f64.load (i32.add (i32.const 172032) (local.get $end2))))
        (if (local.get $anyTer) (then (i32.store8 (i32.add (local.get $terPtr) (local.get $n)) (i32.const 0))))
        (local.set $end2 (i32.add (local.get $end2) (i32.const 16)))))

    (local.set $c6 (v128.const f64x2 6.0 6.0))
    (local.set $c15 (v128.const f64x2 15.0 15.0))
    (local.set $c10 (v128.const f64x2 10.0 10.0))
    (local.set $c1 (v128.const f64x2 1.0 1.0))
    (local.set $c2 (v128.const f64x2 2.0 2.0))
    (local.set $lastO (i32.sub (local.get $octaves) (i32.const 1)))
    (local.set $amp (f64.const 1.0))
    (local.set $norm (f64.const 0.0))
    (local.set $o (i32.const 0))

    (loop $oct
      (if (i32.lt_u (local.get $o) (local.get $octaves))
        (then
          (local.set $h0 (i32.load (i32.add (local.get $startsPtr) (i32.shl (local.get $o) (i32.const 2)))))
          (local.set $vamp (f64x2.splat (local.get $amp)))
          (local.set $vcurFx (f64x2.splat (f64.const nan)))
          (local.set $vcurFy (f64x2.splat (f64.const nan)))
          (local.set $cPtr (i32.const 0))
          (if (i32.and (i32.ne (local.get $cacheBase) (i32.const 0)) (i32.ge_u (local.get $o) (i32.const 7)))
            (then
              (local.set $mp (i32.add (i32.const 4352) (i32.shl (local.get $o) (i32.const 4))))
              (local.set $cPtr (i32.add (local.get $cacheBase) (i32.load offset=0 (local.get $mp))))
              (local.set $cStr (i32.load offset=4 (local.get $mp)))
              (local.set $cXB (i32.load offset=8 (local.get $mp)))
              (local.set $cYB (i32.load offset=12 (local.get $mp)))))

          (local.set $k (i32.const 0))
          (loop $pts
            (if (i32.lt_u (local.get $k) (local.get $end2))
              (then
                (local.set $vx (v128.load (i32.add (i32.const 139264) (local.get $k))))
                (local.set $vy (v128.load (i32.add (i32.const 172032) (local.get $k))))
                (local.set $vfx (f64x2.floor (local.get $vx)))
                (local.set $vfy (f64x2.floor (local.get $vy)))

                (if (i32.eqz (i64x2.all_true (v128.and (f64x2.eq (local.get $vfx) (local.get $vcurFx)) (f64x2.eq (local.get $vfy) (local.get $vcurFy)))))
                  (then
                    (local.set $fx0 (f64x2.extract_lane 0 (local.get $vfx)))
                    (local.set $fy0 (f64x2.extract_lane 0 (local.get $vfy)))
                    (local.set $fx1 (f64x2.extract_lane 1 (local.get $vfx)))
                    (local.set $fy1 (f64x2.extract_lane 1 (local.get $vfy)))
                    (call $cell_4grads (local.get $cPtr) (local.get $cStr) (local.get $cXB) (local.get $cYB) (local.get $h0) (local.get $fx0) (local.get $fy0) (local.get $px) (i32.const 4256))
                    (if (i32.and (f64.eq (local.get $fx0) (local.get $fx1)) (f64.eq (local.get $fy0) (local.get $fy1)))
                      (then
                        (local.set $vcurFx (f64x2.splat (local.get $fx0)))
                        (local.set $vcurFy (f64x2.splat (local.get $fy0)))
                        (local.set $gx00 (f64x2.splat (f64.load (i32.load (i32.const 4256)))))
                        (local.set $gx10 (f64x2.splat (f64.load (i32.load (i32.const 4260)))))
                        (local.set $gx01 (f64x2.splat (f64.load (i32.load (i32.const 4264)))))
                        (local.set $gx11 (f64x2.splat (f64.load (i32.load (i32.const 4268)))))
                        (local.set $gy00 (f64x2.splat (f64.load offset=2048 (i32.load (i32.const 4256)))))
                        (local.set $gy10 (f64x2.splat (f64.load offset=2048 (i32.load (i32.const 4260)))))
                        (local.set $gy01 (f64x2.splat (f64.load offset=2048 (i32.load (i32.const 4264)))))
                        (local.set $gy11 (f64x2.splat (f64.load offset=2048 (i32.load (i32.const 4268))))))
                      (else
                        (local.set $vcurFx (f64x2.splat (f64.const nan)))
                        (local.set $vcurFy (f64x2.splat (f64.const nan)))
                        (call $cell_4grads (local.get $cPtr) (local.get $cStr) (local.get $cXB) (local.get $cYB) (local.get $h0) (local.get $fx1) (local.get $fy1) (local.get $px) (i32.const 4272))
                        (local.set $gx00 (f64x2.replace_lane 1 (f64x2.splat (f64.load (i32.load (i32.const 4256)))) (f64.load (i32.load (i32.const 4272)))))
                        (local.set $gx10 (f64x2.replace_lane 1 (f64x2.splat (f64.load (i32.load (i32.const 4260)))) (f64.load (i32.load (i32.const 4276)))))
                        (local.set $gx01 (f64x2.replace_lane 1 (f64x2.splat (f64.load (i32.load (i32.const 4264)))) (f64.load (i32.load (i32.const 4280)))))
                        (local.set $gx11 (f64x2.replace_lane 1 (f64x2.splat (f64.load (i32.load (i32.const 4268)))) (f64.load (i32.load (i32.const 4284)))))
                        (local.set $gy00 (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (i32.load (i32.const 4256)))) (f64.load offset=2048 (i32.load (i32.const 4272)))))
                        (local.set $gy10 (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (i32.load (i32.const 4260)))) (f64.load offset=2048 (i32.load (i32.const 4276)))))
                        (local.set $gy01 (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (i32.load (i32.const 4264)))) (f64.load offset=2048 (i32.load (i32.const 4280)))))
                        (local.set $gy11 (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (i32.load (i32.const 4268)))) (f64.load offset=2048 (i32.load (i32.const 4284)))))))))

                (local.set $vtx (f64x2.sub (local.get $vx) (local.get $vfx)))
                (local.set $vty (f64x2.sub (local.get $vy) (local.get $vfy)))
                (local.set $vsx (f64x2.sub (local.get $vtx) (local.get $c1)))
                (local.set $vsy (f64x2.sub (local.get $vty) (local.get $c1)))
                (local.set $vu (f64x2.mul (f64x2.mul (f64x2.mul (local.get $vtx) (local.get $vtx)) (local.get $vtx))
                  (f64x2.add (f64x2.mul (local.get $vtx) (f64x2.sub (f64x2.mul (local.get $vtx) (local.get $c6)) (local.get $c15))) (local.get $c10))))
                (local.set $vv (f64x2.mul (f64x2.mul (f64x2.mul (local.get $vty) (local.get $vty)) (local.get $vty))
                  (f64x2.add (f64x2.mul (local.get $vty) (f64x2.sub (f64x2.mul (local.get $vty) (local.get $c6)) (local.get $c15))) (local.get $c10))))
                (local.set $d00 (f64x2.add (f64x2.mul (local.get $gx00) (local.get $vtx)) (f64x2.mul (local.get $gy00) (local.get $vty))))
                (local.set $d10 (f64x2.add (f64x2.mul (local.get $gx10) (local.get $vsx)) (f64x2.mul (local.get $gy10) (local.get $vty))))
                (local.set $d01 (f64x2.add (f64x2.mul (local.get $gx01) (local.get $vtx)) (f64x2.mul (local.get $gy01) (local.get $vsy))))
                (local.set $d11 (f64x2.add (f64x2.mul (local.get $gx11) (local.get $vsx)) (f64x2.mul (local.get $gy11) (local.get $vsy))))
                (local.set $a (f64x2.add (local.get $d00) (f64x2.mul (local.get $vu) (f64x2.sub (local.get $d10) (local.get $d00)))))
                (local.set $b (f64x2.add (local.get $d01) (f64x2.mul (local.get $vu) (f64x2.sub (local.get $d11) (local.get $d01)))))
                (local.set $nv (f64x2.add (local.get $a) (f64x2.mul (local.get $vv) (f64x2.sub (local.get $b) (local.get $a)))))
                (if (local.get $ridged)
                  (then
                    (local.set $r (f64x2.sub (local.get $c1) (f64x2.abs (local.get $nv))))
                    (local.set $nv (f64x2.sub (f64x2.mul (f64x2.mul (local.get $c2) (local.get $r)) (local.get $r)) (local.get $c1)))))

                ;; Fully inlined 2-wide accumulation (0 function calls in hot path)
                (if (i32.eqz (local.get $o))
                  (then
                    (v128.store (i32.add (local.get $out0) (local.get $k)) (local.get $nv))
                    (if (local.get $anyTer) (then (v128.store (i32.add (local.get $out1) (local.get $k)) (v128.const f64x2 0.0 0.0)))))
                  (else
                    (if (i32.eqz (local.get $anyTer))
                      (then
                        (v128.store (i32.add (local.get $out0) (local.get $k))
                          (f64x2.add (v128.load (i32.add (local.get $out0) (local.get $k))) (f64x2.mul (local.get $vamp) (local.get $nv)))))
                      (else
                        (local.set $tp (i32.load16_u (i32.add (local.get $terPtr) (i32.shr_u (local.get $k) (i32.const 3)))))
                        (if (i32.eqz (local.get $tp))
                          (then
                            (v128.store (i32.add (local.get $out0) (local.get $k))
                              (f64x2.add (v128.load (i32.add (local.get $out0) (local.get $k))) (f64x2.mul (local.get $vamp) (local.get $nv)))))
                          (else
                            (if (i32.eq (local.get $tp) (i32.const 0x0101))
                              (then
                                (v128.store (i32.add (local.get $out1) (local.get $k))
                                  (f64x2.add (v128.load (i32.add (local.get $out1) (local.get $k))) (f64x2.mul (local.get $vamp) (local.get $nv)))))
                              (else
                                (call $acc_mixed (local.get $k) (local.get $tp) (local.get $out0) (local.get $out1) (local.get $amp) (local.get $nv))))))))))

                (if (i32.lt_u (local.get $o) (local.get $lastO))
                  (then
                    (v128.store (i32.add (i32.const 139264) (local.get $k)) (f64x2.add (local.get $vx) (local.get $vx)))
                    (v128.store (i32.add (i32.const 172032) (local.get $k)) (f64x2.add (local.get $vy) (local.get $vy)))))
                (local.set $k (i32.add (local.get $k) (i32.const 16)))
                (br $pts))))

          (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
          (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
          (local.set $px (f64.add (local.get $px) (local.get $px)))
          (local.set $o (i32.add (local.get $o) (i32.const 1)))
          (br $oct))))

    (call $norm_2wide (local.get $end2) (local.get $out0) (local.get $norm))
    (if (local.get $anyTer) (then (call $norm_2wide (local.get $end2) (local.get $out1) (local.get $norm)))))

  (func (export "eval_builder") (param $n i32) (param $pxBuilder f64) (param $noWrap i32)
    (call $eval_single
      (local.get $n) (i32.const 73728) (i32.const 106496)
      (i32.const 4224) (i32.const 0) (i32.const 3) (local.get $pxBuilder) (f64.const 0.5)
      (i32.const 0) (i32.const 0) (i32.const 368640) (i32.const 204800) (i32.const 204800) (local.get $noWrap)))

  (func (export "eval_and_combine")
    (param $n i32) (param $pxLocal f64) (param $pxBuilder f64) (param $builderSeaOffset f64)
    (param $nRidged i32) (param $anyTerrace i32) (param $noWrap i32)
    (local $i i32) (local $end i32) (local $src i32) (local $src8 i32) (local $dst8 i32)
    (local $b f64) (local $rimS f64) (local $bH f64) (local $amp f64) (local $rw f64) (local $f0 f64) (local $r0 f64)

    (call $eval_single
      (local.get $n) (i32.const 73728) (i32.const 106496)
      (i32.const 4224) (i32.const 0) (i32.const 3) (local.get $pxBuilder) (f64.const 0.5)
      (i32.const 0) (i32.const 0) (i32.const 368640) (i32.const 204800) (i32.const 204800) (local.get $noWrap))

    (call $eval_single
      (local.get $n) (i32.const 8192) (i32.const 40960)
      (i32.const 4096) (i32.const 720896) (i32.const 12) (local.get $pxLocal) (f64.const 0.54)
      (i32.const 0) (local.get $anyTerrace) (i32.const 368640) (i32.const 237568) (i32.const 270336) (local.get $noWrap))

    (if (i32.gt_s (local.get $nRidged) (i32.const 0))
      (then
        (local.set $i (i32.const 0))
        (loop $gath
          (if (i32.lt_u (local.get $i) (local.get $nRidged))
            (then
              (local.set $src (i32.load (i32.add (i32.const 376832) (i32.shl (local.get $i) (i32.const 2)))))
              (local.set $src8 (i32.shl (local.get $src) (i32.const 3)))
              (local.set $dst8 (i32.shl (local.get $i) (i32.const 3)))
              (f64.store (i32.add (i32.const 393216) (local.get $dst8)) (f64.load (i32.add (i32.const 8192) (local.get $src8))))
              (f64.store (i32.add (i32.const 425984) (local.get $dst8)) (f64.load (i32.add (i32.const 40960) (local.get $src8))))
              (i32.store8 (i32.add (i32.const 372736) (local.get $i)) (i32.load8_u (i32.add (i32.const 368640) (local.get $src))))
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (br $gath))))
        (call $eval_single
          (local.get $nRidged) (i32.const 393216) (i32.const 425984)
          (i32.const 4160) (i32.const 770048) (i32.const 12) (local.get $pxLocal) (f64.const 0.54)
          (i32.const 1) (local.get $anyTerrace) (i32.const 372736) (i32.const 458752) (i32.const 491520) (local.get $noWrap))
        (local.set $i (i32.const 0))
        (loop $scat
          (if (i32.lt_u (local.get $i) (local.get $nRidged))
            (then
              (local.set $src8 (i32.shl (i32.load (i32.add (i32.const 376832) (i32.shl (local.get $i) (i32.const 2)))) (i32.const 3)))
              (local.set $dst8 (i32.shl (local.get $i) (i32.const 3)))
              (f64.store (i32.add (i32.const 303104) (local.get $src8)) (f64.load (i32.add (i32.const 458752) (local.get $dst8))))
              (if (local.get $anyTerrace)
                (then (f64.store (i32.add (i32.const 335872) (local.get $src8)) (f64.load (i32.add (i32.const 491520) (local.get $dst8))))))
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (br $scat))))))

    (local.set $end (i32.shl (local.get $n) (i32.const 3)))
    (local.set $i (i32.const 0))
    (loop $comb
      (if (i32.lt_u (local.get $i) (local.get $end))
        (then
          (local.set $b (f64.add (f64.load (i32.add (i32.const 204800) (local.get $i))) (f64.load (i32.add (i32.const 524288) (local.get $i)))))
          (local.set $bH (f64.mul (f64.sub (local.get $b) (local.get $builderSeaOffset)) (f64.const 900.0)))
          (local.set $rimS (f64.load (i32.add (i32.const 557056) (local.get $i))))
          (if (f64.gt (local.get $rimS) (f64.const 0.0))
            (then
              (if (f64.lt (local.get $b) (f64.const -1.0)) (then (local.set $b (f64.const -1.0))))
              (if (f64.gt (local.get $b) (f64.const 1.0)) (then (local.set $b (f64.const 1.0))))
              (local.set $bH (f64.add (local.get $bH) (f64.mul (local.get $rimS) (f64.add (f64.const 2600.0) (f64.mul (f64.const 600.0) (local.get $b))))))))
          (local.set $amp (f64.load (i32.add (i32.const 589824) (local.get $i))))
          (local.set $rw (f64.load (i32.add (i32.const 622592) (local.get $i))))
          (local.set $f0 (f64.load (i32.add (i32.const 237568) (local.get $i))))
          (local.set $r0
            (if (result f64) (f64.gt (local.get $rw) (f64.const 0.0))
              (then (f64.load (i32.add (i32.const 303104) (local.get $i))))
              (else (f64.const 0.0))))
          (f64.store (i32.add (i32.const 655360) (local.get $i))
            (f64.add (local.get $bH)
              (f64.mul (local.get $amp)
                (f64.add (f64.mul (f64.sub (f64.const 1.0) (local.get $rw)) (local.get $f0))
                         (f64.mul (local.get $rw) (local.get $r0))))))
          (local.set $i (i32.add (local.get $i) (i32.const 8)))
          (br $comb)))))

  (func (export "finish_terrace") (param $n i32)
    (local $i i32) (local $i8 i32) (local $amp f64) (local $rw f64) (local $fR f64) (local $rR f64)
    (local.set $i (i32.const 0))
    (loop $lp
      (if (i32.lt_u (local.get $i) (local.get $n))
        (then
          (if (i32.load8_u (i32.add (i32.const 368640) (local.get $i)))
            (then
              (local.set $i8 (i32.shl (local.get $i) (i32.const 3)))
              (local.set $amp (f64.load (i32.add (i32.const 589824) (local.get $i8))))
              (local.set $rw (f64.load (i32.add (i32.const 622592) (local.get $i8))))
              (local.set $fR (f64.load (i32.add (i32.const 270336) (local.get $i8))))
              (local.set $rR
                (if (result f64) (f64.gt (local.get $rw) (f64.const 0.0))
                  (then (f64.load (i32.add (i32.const 335872) (local.get $i8))))
                  (else (f64.const 0.0))))
              (f64.store (i32.add (i32.const 655360) (local.get $i8))
                (f64.add
                  (f64.add (f64.load (i32.add (i32.const 655360) (local.get $i8)))
                           (f64.load (i32.add (i32.const 688128) (local.get $i8))))
                  (f64.mul (local.get $amp)
                    (f64.add (f64.mul (f64.sub (f64.const 1.0) (local.get $rw)) (local.get $fR))
                             (f64.mul (local.get $rw) (local.get $rR))))))))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp)))))
)

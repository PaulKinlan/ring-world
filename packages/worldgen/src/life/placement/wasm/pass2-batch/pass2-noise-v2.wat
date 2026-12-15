;; Hand-written zero-import WebAssembly 2-point packed v128 f64x2 SIMD Terrain-V2 noise kernel
;; (domain warp + octave 0/1 smoothRidged + multifractal envelope + fine octaves 2..11)
;; (`#6666`, `Refs #5376`, `packages/worldgen/src/life/placement/wasm/pass2-batch/`).
;;
;; Bit-exact (0-ULP IEEE-754 f64) parity with `terrain/v2.ts:evalBaseHeightV2Normalised` and
;; `@arcward/noise` `fbm2` / `smoothRidged2` (`SMOOTH_RIDGE_K = 0.14`).
;; Strictly <= 4,096 bytes, 0 imports, Fixed-Width v128 SIMD only (0 Relaxed SIMD),
;; static 13-page bounded linear memory (0 `memory.grow`).
;;
;; Memory layout (13 pages = 851,968 bytes, matching `pass2-noise-dual.wat` input offsets):
;;   0       ..   2047 : GX[256] (f64)
;;   2048    ..   4095 : GY[256] (f64)
;;   4096    ..   4143 : FBM_STARTS[12] (i32)
;;   4160    ..   4207 : RIDGED_STARTS[12] (i32)
;;   4224    ..   4231 : WARP_H0[2] (warpHx=4224, warpHy=4228) (i32)
;;   4256    ..   4287 : SCR_G0[4] (4256..4271) & SCR_G1[4] (4272..4287) (i32)
;;   4352    ..   4543 : OCT_META[12] x 16 B (o=7..11: off, str, xBase, yBase)
;;   4608    ..   4863 : VEC_A[8] (4608..4735) & VEC_B[8] (4736..4863) (v128 scratch)
;;   8192    ..  40959 : IN_X[4096] (f64)
;;   40960   ..  73727 : IN_Y[4096] (f64)
;;   139264  .. 172031 : CUR_X[4096] (f64)
;;   172032  .. 204799 : CUR_Y[4096] (f64)
;;   204800  .. 237567 : IN_BUILDER[4096] (f64)
;;   237568  .. 270335 : ACC_F[4096] (f64)
;;   270336  .. 303103 : WARP_X[4096] (f64)
;;   303104  .. 335871 : ACC_R[4096] (f64)
;;   335872  .. 368639 : WARP_Y[4096] (f64)
;;   368640  .. 401407 : OUT_ENV[4096] (f64)
;;   524288  .. 557055 : IN_BANDS[4096] (f64)
;;   557056  .. 589823 : IN_RIM[4096] (f64)
;;   589824  .. 622591 : IN_AMP[4096] (f64)
;;   622592  .. 655359 : IN_RIDGEW[4096] (f64)
;;   655360  .. 688127 : OUT_BASE_H[4096] (f64)
;;   720896  .. 768895 : CACHE_F (48,000 B, u16 gen|idx for o=7..11)
;;   770048  .. 818047 : CACHE_R (48,000 B, u16 gen|idx for o=7..11)

(module
  (memory (export "mem") 13 13)
  (global $tileGen (mut i32) (i32.const 0))
  (global $NORM12 f64 (f64.const 0x1.1616fd043ae05p+1))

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

  (func (export "set_seeds") (param $sFbm i32) (param $sRidged i32)
    (call $fill_starts (i32.const 4096) (local.get $sFbm) (i32.const 12))
    (call $fill_starts (i32.const 4160) (local.get $sRidged) (i32.const 12))
    (call $fill_starts (i32.const 4224) (i32.xor (local.get $sFbm) (i32.const 0x57525058)) (i32.const 1))
    (call $fill_starts (i32.const 4228) (i32.xor (local.get $sRidged) (i32.const 0x57525059)) (i32.const 1))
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

    (if (i32.and (local.get $cachePtr) (i32.eq (local.get $ix1) (i32.add (local.get $ix0) (i32.const 1))))
      (then
        (local.set $dx (i32.sub (local.get $ix0) (local.get $xBase)))
        (local.set $dy (i32.sub (local.get $iy0) (local.get $yBase)))
        (if (i32.and (i32.lt_u (local.get $dx) (i32.sub (local.get $str) (i32.const 1)))
                     (i32.lt_u (local.get $dy) (i32.sub (local.get $str) (i32.const 1))))
          (then
            (local.set $row (i32.add (local.get $cachePtr) (i32.shl (i32.add (i32.mul (local.get $dy) (local.get $str)) (local.get $dx)) (i32.const 1))))
            (local.set $g (global.get $tileGen))
            (local.set $gSh (i32.shl (local.get $g) (i32.const 8)))
            (loop $rows
              (local.set $iy (select (local.get $iy1) (local.get $iy0) (local.get $r)))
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

  ;; Populate 8 v128 vectors (gx00, gx10, gx01, gx11, gy00, gy10, gy01, gy11) at `vecDst`.
  (func $fill_4grads_v128
    (param $cPtr i32) (param $cStr i32) (param $cXB i32) (param $cYB i32)
    (param $h0 i32) (param $fx0 f64) (param $fy0 f64) (param $fx1 f64) (param $fy1 f64)
    (param $px f64) (param $same i32) (param $vecDst i32)
    (local $c i32) (local $o0 i32) (local $o1 i32) (local $dp i32)
    (call $cell_4grads (local.get $cPtr) (local.get $cStr) (local.get $cXB) (local.get $cYB)
      (local.get $h0) (local.get $fx0) (local.get $fy0) (local.get $px) (i32.const 4256))
    (if (i32.eqz (local.get $same))
      (then
        (call $cell_4grads (local.get $cPtr) (local.get $cStr) (local.get $cXB) (local.get $cYB)
          (local.get $h0) (local.get $fx1) (local.get $fy1) (local.get $px) (i32.const 4272))))
    (loop $lp
      (if (i32.lt_u (local.get $c) (i32.const 16))
        (then
          (local.set $o0 (i32.load offset=4256 (local.get $c)))
          (local.set $dp (i32.add (local.get $vecDst) (i32.shl (local.get $c) (i32.const 2))))
          (if (local.get $same)
            (then
              (v128.store offset=0 (local.get $dp) (f64x2.splat (f64.load (local.get $o0))))
              (v128.store offset=64 (local.get $dp) (f64x2.splat (f64.load offset=2048 (local.get $o0)))))
            (else
              (local.set $o1 (i32.load offset=4272 (local.get $c)))
              (v128.store offset=0 (local.get $dp) (f64x2.replace_lane 1 (f64x2.splat (f64.load (local.get $o0))) (f64.load (local.get $o1))))
              (v128.store offset=64 (local.get $dp) (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (local.get $o0))) (f64.load offset=2048 (local.get $o1))))))
          (local.set $c (i32.add (local.get $c) (i32.const 4)))
          (br $lp)))))

  (func $norm_2wide (param $end2 i32) (param $out i32) (param $norm f64)
    (local $k i32) (local $vn v128) (local $c1 v128) (local $cm1 v128) (local $p i32)
    (local.set $vn (f64x2.splat (local.get $norm)))
    (local.set $c1 (f64x2.splat (f64.const 1.0)))
    (local.set $cm1 (f64x2.splat (f64.const -1.0)))
    (loop $lp
      (if (i32.lt_u (local.get $k) (local.get $end2))
        (then
          (local.set $p (i32.add (local.get $out) (local.get $k)))
          (v128.store (local.get $p) (f64x2.pmin (local.get $c1) (f64x2.pmax (local.get $cm1) (f64x2.div (v128.load (local.get $p)) (local.get $vn)))))
          (local.set $k (i32.add (local.get $k) (i32.const 16)))
          (br $lp)))))

  (func $pad_odd_cur (param $end i32) (param $end2 i32)
    (if (i32.ne (local.get $end) (local.get $end2))
      (then
        (f64.store offset=139264 (local.get $end) (f64.load offset=139256 (local.get $end)))
        (f64.store offset=172032 (local.get $end) (f64.load offset=172024 (local.get $end))))))

  (func $init_cur (param $n i32) (param $px f64) (param $noWrap i32) (result i32)
    (local $end i32) (local $end2 i32) (local $k i32)
    (local.set $end (i32.shl (local.get $n) (i32.const 3)))
    (local.set $end2 (i32.shl (i32.and (i32.add (local.get $n) (i32.const 1)) (i32.const -2)) (i32.const 3)))
    (if (local.get $noWrap)
      (then
        (memory.copy (i32.const 139264) (i32.const 8192) (local.get $end))
        (memory.copy (i32.const 172032) (i32.const 40960) (local.get $end)))
      (else
        (loop $init
          (if (i32.lt_u (local.get $k) (local.get $end))
            (then
              (f64.store offset=139264 (local.get $k) (call $wrap_x (f64.load offset=8192 (local.get $k)) (local.get $px)))
              (f64.store offset=172032 (local.get $k) (f64.load offset=40960 (local.get $k)))
              (local.set $k (i32.add (local.get $k) (i32.const 8)))
              (br $init))))))
    (call $pad_odd_cur (local.get $end) (local.get $end2))
    (local.get $end2))

  ;; Shared 2-wide f64x2 SIMD co-evaluated gradient octave pair at (CUR_X, CUR_Y).
  ;; `cacheOct` is `7..11` when using the tile vertex cache, or `0` when uncached.
  (func $eval_pair_oct
    (param $end2 i32) (param $h0A i32) (param $h0B i32) (param $px f64)
    (param $cacheOct i32) (param $smoothB i32) (param $accum i32) (param $amp f64) (param $advXY i32)
    (local $k i32) (local $same i32) (local $mp i32) (local $vp i32)
    (local $cPtrA i32) (local $cPtrB i32) (local $cStr i32) (local $cXB i32) (local $cYB i32)
    (local $vamp v128) (local $vx v128) (local $vy v128) (local $vfx v128) (local $vfy v128)
    (local $vcurFx v128) (local $vcurFy v128)
    (local $vtx v128) (local $vty v128) (local $vsx v128) (local $vsy v128) (local $vu v128) (local $vv v128)
    (local $c6 v128) (local $c15 v128) (local $c10 v128) (local $c1 v128) (local $c2 v128)
    (local $vk v128) (local $vk2 v128)
    (local $agx00 v128) (local $agx10 v128) (local $agx01 v128) (local $agx11 v128)
    (local $agy00 v128) (local $agy10 v128) (local $agy01 v128) (local $agy11 v128)
    (local $bgx00 v128) (local $bgx10 v128) (local $bgx01 v128) (local $bgx11 v128)
    (local $bgy00 v128) (local $bgy10 v128) (local $bgy01 v128) (local $bgy11 v128)
    (local $d00 v128) (local $d10 v128) (local $d01 v128) (local $d11 v128)
    (local $a v128) (local $b v128) (local $nv v128) (local $r v128)
    (local $fx0 f64) (local $fy0 f64) (local $fx1 f64) (local $fy1 f64)

    (if (i32.ge_u (local.get $cacheOct) (i32.const 7))
      (then
        (local.set $mp (i32.add (i32.const 4352) (i32.shl (local.get $cacheOct) (i32.const 4))))
        (local.set $cPtrA (i32.add (i32.const 720896) (i32.load offset=0 (local.get $mp))))
        (local.set $cPtrB (i32.add (i32.const 770048) (i32.load offset=0 (local.get $mp))))
        (local.set $cStr (i32.load offset=4 (local.get $mp)))
        (local.set $cXB (i32.load offset=8 (local.get $mp)))
        (local.set $cYB (i32.load offset=12 (local.get $mp)))))

    (local.set $c6 (f64x2.splat (f64.const 6.0)))
    (local.set $c15 (f64x2.splat (f64.const 15.0)))
    (local.set $c10 (f64x2.splat (f64.const 10.0)))
    (local.set $c1 (f64x2.splat (f64.const 1.0)))
    (local.set $c2 (f64x2.splat (f64.const 2.0)))
    (local.set $vk (f64x2.splat (f64.const 0.14)))
    (local.set $vk2 (f64x2.mul (local.get $vk) (local.get $vk)))
    (local.set $vamp (f64x2.splat (local.get $amp)))
    (local.set $vcurFx (f64x2.splat (f64.const nan)))
    (local.set $vcurFy (local.get $vcurFx))
    (local.set $vp (i32.const 4608))

    (loop $pts
      (if (i32.lt_u (local.get $k) (local.get $end2))
        (then
          (local.set $vx (v128.load offset=139264 (local.get $k)))
          (local.set $vy (v128.load offset=172032 (local.get $k)))
          (local.set $vfx (f64x2.floor (local.get $vx)))
          (local.set $vfy (f64x2.floor (local.get $vy)))

          (if (i32.eqz (i64x2.all_true (v128.and (f64x2.eq (local.get $vfx) (local.get $vcurFx)) (f64x2.eq (local.get $vfy) (local.get $vcurFy)))))
            (then
              (local.set $fx0 (f64x2.extract_lane 0 (local.get $vfx)))
              (local.set $fy0 (f64x2.extract_lane 0 (local.get $vfy)))
              (local.set $fx1 (f64x2.extract_lane 1 (local.get $vfx)))
              (local.set $fy1 (f64x2.extract_lane 1 (local.get $vfy)))
              (local.set $same (i32.and (f64.eq (local.get $fx0) (local.get $fx1)) (f64.eq (local.get $fy0) (local.get $fy1))))
              (if (local.get $same)
                (then
                  (local.set $vcurFx (f64x2.splat (local.get $fx0)))
                  (local.set $vcurFy (f64x2.splat (local.get $fy0))))
                (else
                  (local.set $vcurFx (f64x2.splat (f64.const nan)))
                  (local.set $vcurFy (local.get $vcurFx))))
              (call $fill_4grads_v128 (local.get $cPtrA) (local.get $cStr) (local.get $cXB) (local.get $cYB)
                (local.get $h0A) (local.get $fx0) (local.get $fy0) (local.get $fx1) (local.get $fy1) (local.get $px) (local.get $same) (local.get $vp))
              (call $fill_4grads_v128 (local.get $cPtrB) (local.get $cStr) (local.get $cXB) (local.get $cYB)
                (local.get $h0B) (local.get $fx0) (local.get $fy0) (local.get $fx1) (local.get $fy1) (local.get $px) (local.get $same) (i32.const 4736))
              (local.set $agx00 (v128.load offset=0 (local.get $vp)))
              (local.set $agx10 (v128.load offset=16 (local.get $vp)))
              (local.set $agx01 (v128.load offset=32 (local.get $vp)))
              (local.set $agx11 (v128.load offset=48 (local.get $vp)))
              (local.set $agy00 (v128.load offset=64 (local.get $vp)))
              (local.set $agy10 (v128.load offset=80 (local.get $vp)))
              (local.set $agy01 (v128.load offset=96 (local.get $vp)))
              (local.set $agy11 (v128.load offset=112 (local.get $vp)))
              (local.set $bgx00 (v128.load offset=128 (local.get $vp)))
              (local.set $bgx10 (v128.load offset=144 (local.get $vp)))
              (local.set $bgx01 (v128.load offset=160 (local.get $vp)))
              (local.set $bgx11 (v128.load offset=176 (local.get $vp)))
              (local.set $bgy00 (v128.load offset=192 (local.get $vp)))
              (local.set $bgy10 (v128.load offset=208 (local.get $vp)))
              (local.set $bgy01 (v128.load offset=224 (local.get $vp)))
              (local.set $bgy11 (v128.load offset=240 (local.get $vp)))))

          (local.set $vtx (f64x2.sub (local.get $vx) (local.get $vfx)))
          (local.set $vty (f64x2.sub (local.get $vy) (local.get $vfy)))
          (local.set $vsx (f64x2.sub (local.get $vtx) (local.get $c1)))
          (local.set $vsy (f64x2.sub (local.get $vty) (local.get $c1)))
          (local.set $vu (f64x2.mul (f64x2.mul (f64x2.mul (local.get $vtx) (local.get $vtx)) (local.get $vtx))
            (f64x2.add (f64x2.mul (local.get $vtx) (f64x2.sub (f64x2.mul (local.get $vtx) (local.get $c6)) (local.get $c15))) (local.get $c10))))
          (local.set $vv (f64x2.mul (f64x2.mul (f64x2.mul (local.get $vty) (local.get $vty)) (local.get $vty))
            (f64x2.add (f64x2.mul (local.get $vty) (f64x2.sub (f64x2.mul (local.get $vty) (local.get $c6)) (local.get $c15))) (local.get $c10))))

          ;; Series A (warpX or FBM)
          (local.set $d00 (f64x2.add (f64x2.mul (local.get $agx00) (local.get $vtx)) (f64x2.mul (local.get $agy00) (local.get $vty))))
          (local.set $d10 (f64x2.add (f64x2.mul (local.get $agx10) (local.get $vsx)) (f64x2.mul (local.get $agy10) (local.get $vty))))
          (local.set $d01 (f64x2.add (f64x2.mul (local.get $agx01) (local.get $vtx)) (f64x2.mul (local.get $agy01) (local.get $vsy))))
          (local.set $d11 (f64x2.add (f64x2.mul (local.get $agx11) (local.get $vsx)) (f64x2.mul (local.get $agy11) (local.get $vsy))))
          (local.set $a (f64x2.add (local.get $d00) (f64x2.mul (local.get $vu) (f64x2.sub (local.get $d10) (local.get $d00)))))
          (local.set $b (f64x2.add (local.get $d01) (f64x2.mul (local.get $vu) (f64x2.sub (local.get $d11) (local.get $d01)))))
          (local.set $nv (f64x2.add (local.get $a) (f64x2.mul (local.get $vv) (f64x2.sub (local.get $b) (local.get $a)))))

          ;; Series B (warpY or smoothRidged2)
          (local.set $d00 (f64x2.add (f64x2.mul (local.get $bgx00) (local.get $vtx)) (f64x2.mul (local.get $bgy00) (local.get $vty))))
          (local.set $d10 (f64x2.add (f64x2.mul (local.get $bgx10) (local.get $vsx)) (f64x2.mul (local.get $bgy10) (local.get $vty))))
          (local.set $d01 (f64x2.add (f64x2.mul (local.get $bgx01) (local.get $vtx)) (f64x2.mul (local.get $bgy01) (local.get $vsy))))
          (local.set $d11 (f64x2.add (f64x2.mul (local.get $bgx11) (local.get $vsx)) (f64x2.mul (local.get $bgy11) (local.get $vsy))))
          (local.set $a (f64x2.add (local.get $d00) (f64x2.mul (local.get $vu) (f64x2.sub (local.get $d10) (local.get $d00)))))
          (local.set $b (f64x2.add (local.get $d01) (f64x2.mul (local.get $vu) (f64x2.sub (local.get $d11) (local.get $d01)))))
          (local.set $r (f64x2.add (local.get $a) (f64x2.mul (local.get $vv) (f64x2.sub (local.get $b) (local.get $a)))))
          (if (local.get $smoothB)
            (then
              (local.set $r (f64x2.sub (local.get $c1)
                (f64x2.sub (f64x2.sqrt (f64x2.add (f64x2.mul (local.get $r) (local.get $r)) (local.get $vk2))) (local.get $vk))))
              (local.set $r (f64x2.sub (f64x2.mul (f64x2.mul (local.get $c2) (local.get $r)) (local.get $r)) (local.get $c1)))))

          (if (local.get $accum)
            (then
              (v128.store offset=237568 (local.get $k)
                (f64x2.add (v128.load offset=237568 (local.get $k)) (f64x2.mul (local.get $vamp) (local.get $nv))))
              (v128.store offset=303104 (local.get $k)
                (f64x2.add (v128.load offset=303104 (local.get $k)) (f64x2.mul (local.get $vamp) (local.get $r)))))
            (else
              (v128.store offset=237568 (local.get $k) (local.get $nv))
              (v128.store offset=303104 (local.get $k) (local.get $r))))

          (if (local.get $advXY)
            (then
              (v128.store offset=139264 (local.get $k) (f64x2.add (local.get $vx) (local.get $vx)))
              (v128.store offset=172032 (local.get $k) (f64x2.add (local.get $vy) (local.get $vy)))))
          (local.set $k (i32.add (local.get $k) (i32.const 16)))
          (br $pts)))))

  ;; Phase 1: domain warp + octave 0 + multifractal envelope + baseMacro -> OUT_BASE_H & OUT_ENV.
  (func (export "eval_v2_pre_terrace")
    (param $n i32) (param $pxLocal f64) (param $builderSeaOffset f64) (param $noWrap i32)
    (local $end i32) (local $end2 i32) (local $k i32)
    (local $wx f64) (local $wy f64) (local $bs f64) (local $bH f64) (local $rimS f64)
    (local $pAmp f64) (local $rw f64) (local $mix0 f64) (local $t f64) (local $env f64)

    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (local.set $end (i32.shl (local.get $n) (i32.const 3)))
    (local.set $end2 (call $init_cur (local.get $n) (local.get $pxLocal) (local.get $noWrap)))

    (call $eval_pair_oct (local.get $end2) (i32.load (i32.const 4224)) (i32.load (i32.const 4228))
      (local.get $pxLocal) (i32.const 0) (i32.const 0) (i32.const 0) (f64.const 1.0) (i32.const 0))

    (loop $wp
      (if (i32.lt_u (local.get $k) (local.get $end))
        (then
          (local.set $wx (call $wrap_x
            (f64.add (f64.load offset=8192 (local.get $k)) (f64.mul (f64.const 0.24) (f64.load offset=237568 (local.get $k))))
            (local.get $pxLocal)))
          (local.set $wy (f64.add (f64.load offset=40960 (local.get $k)) (f64.mul (f64.const 0.24) (f64.load offset=303104 (local.get $k)))))
          (f64.store offset=270336 (local.get $k) (local.get $wx))
          (f64.store offset=335872 (local.get $k) (local.get $wy))
          (f64.store offset=139264 (local.get $k) (local.get $wx))
          (f64.store offset=172032 (local.get $k) (local.get $wy))
          (local.set $k (i32.add (local.get $k) (i32.const 8)))
          (br $wp))))
    (call $pad_odd_cur (local.get $end) (local.get $end2))

    (call $eval_pair_oct (local.get $end2) (i32.load (i32.const 4096)) (i32.load (i32.const 4160))
      (local.get $pxLocal) (i32.const 0) (i32.const 1) (i32.const 0) (f64.const 1.0) (i32.const 0))

    (local.set $k (i32.const 0))
    (loop $c0
      (if (i32.lt_u (local.get $k) (local.get $end))
        (then
          (local.set $bs (f64.add (f64.load offset=204800 (local.get $k)) (f64.load offset=524288 (local.get $k))))
          (local.set $bH (f64.mul (f64.sub (local.get $bs) (local.get $builderSeaOffset)) (f64.const 900.0)))
          (local.set $rimS (f64.load offset=557056 (local.get $k)))
          (if (f64.gt (local.get $rimS) (f64.const 0.0))
            (then
              (if (f64.lt (local.get $bs) (f64.const -1.0)) (then (local.set $bs (f64.const -1.0))))
              (if (f64.gt (local.get $bs) (f64.const 1.0)) (then (local.set $bs (f64.const 1.0))))
              (local.set $bH (f64.add (local.get $bH) (f64.mul (local.get $rimS) (f64.add (f64.const 2600.0) (f64.mul (f64.const 600.0) (local.get $bs))))))))
          (local.set $pAmp (f64.load offset=589824 (local.get $k)))
          (local.set $rw (f64.load offset=622592 (local.get $k)))
          (local.set $mix0 (f64.add
            (f64.mul (f64.sub (f64.const 1.0) (local.get $rw)) (f64.load offset=237568 (local.get $k)))
            (f64.mul (local.get $rw) (f64.load offset=303104 (local.get $k)))))
          (local.set $t (f64.mul (f64.add (local.get $mix0) (f64.const 0.35)) (f64.const 0x1.1c71c71c71c72p+0)))
          (if (f64.lt (local.get $t) (f64.const 0.0)) (then (local.set $t (f64.const 0.0))))
          (if (f64.gt (local.get $t) (f64.const 1.0)) (then (local.set $t (f64.const 1.0))))
          (local.set $env (f64.add (f64.const 0.25)
            (f64.mul (f64.mul (f64.mul (f64.const 0.9) (local.get $t)) (local.get $t))
                     (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))))
          (f64.store offset=368640 (local.get $k) (local.get $env))
          (f64.store offset=655360 (local.get $k)
            (f64.add (local.get $bH) (f64.mul (local.get $pAmp) (f64.div (local.get $mix0) (global.get $NORM12)))))
          (local.set $k (i32.add (local.get $k) (i32.const 8)))
          (br $c0)))))

  ;; Phase 2 (after optional in-place JS terracing on OUT_BASE_H):
  ;; adds warped octave 1 + unwarped fine octaves 2..11 weighted by `amp * env`.
  (func (export "eval_v2_fine_and_finish")
    (param $n i32) (param $pxLocal f64) (param $noWrap i32)
    (local $end i32) (local $end2 i32) (local $k i32) (local $o i32)
    (local $px f64) (local $amp f64) (local $norm f64)
    (local $pAmp f64) (local $rw f64) (local $env f64) (local $mix1 f64) (local $srRest f64)
    (local $vx v128) (local $vy v128)

    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (local.set $end (i32.shl (local.get $n) (i32.const 3)))
    (local.set $end2 (i32.shl (i32.and (i32.add (local.get $n) (i32.const 1)) (i32.const -2)) (i32.const 3)))

    (local.set $px (f64.add (local.get $pxLocal) (local.get $pxLocal)))
    (loop $o1c
      (if (i32.lt_u (local.get $k) (local.get $end))
        (then
          (f64.store offset=139264 (local.get $k) (call $wrap_x (f64.mul (f64.load offset=270336 (local.get $k)) (f64.const 2.0)) (local.get $px)))
          (f64.store offset=172032 (local.get $k) (f64.mul (f64.load offset=335872 (local.get $k)) (f64.const 2.0)))
          (local.set $k (i32.add (local.get $k) (i32.const 8)))
          (br $o1c))))
    (call $pad_odd_cur (local.get $end) (local.get $end2))

    (call $eval_pair_oct (local.get $end2) (i32.load (i32.const 4100)) (i32.load (i32.const 4164))
      (local.get $px) (i32.const 0) (i32.const 1) (i32.const 0) (f64.const 1.0) (i32.const 0))

    (local.set $k (i32.const 0))
    (loop $a1
      (if (i32.lt_u (local.get $k) (local.get $end))
        (then
          (local.set $pAmp (f64.load offset=589824 (local.get $k)))
          (local.set $rw (f64.load offset=622592 (local.get $k)))
          (local.set $env (f64.load offset=368640 (local.get $k)))
          (local.set $mix1 (f64.add
            (f64.mul (f64.sub (f64.const 1.0) (local.get $rw)) (f64.load offset=237568 (local.get $k)))
            (f64.mul (local.get $rw) (f64.load offset=303104 (local.get $k)))))
          (f64.store offset=655360 (local.get $k)
            (f64.add (f64.load offset=655360 (local.get $k))
              (f64.mul (f64.mul (local.get $pAmp) (local.get $env))
                (f64.div (f64.mul (f64.const 0.54) (local.get $mix1)) (global.get $NORM12)))))
          (local.set $k (i32.add (local.get $k) (i32.const 8)))
          (br $a1))))

    (local.set $end2 (call $init_cur (local.get $n) (local.get $pxLocal) (local.get $noWrap)))
    (local.set $k (i32.const 0))
    (loop $sc4
      (if (i32.lt_u (local.get $k) (local.get $end2))
        (then
          (local.set $vx (v128.load offset=139264 (local.get $k)))
          (local.set $vx (f64x2.add (local.get $vx) (local.get $vx)))
          (v128.store offset=139264 (local.get $k) (f64x2.add (local.get $vx) (local.get $vx)))
          (local.set $vy (v128.load offset=172032 (local.get $k)))
          (local.set $vy (f64x2.add (local.get $vy) (local.get $vy)))
          (v128.store offset=172032 (local.get $k) (f64x2.add (local.get $vy) (local.get $vy)))
          (local.set $k (i32.add (local.get $k) (i32.const 16)))
          (br $sc4))))

    (memory.fill (i32.const 237568) (i32.const 0) (local.get $end2))
    (memory.fill (i32.const 303104) (i32.const 0) (local.get $end2))
    (local.set $norm (f64.add (f64.const 1.0) (f64.const 0.54)))
    (local.set $amp (f64.mul (f64.const 0.54) (f64.const 0.54)))
    (local.set $px (f64.add (local.get $px) (local.get $px)))
    (local.set $o (i32.const 2))
    (loop $oct
      (if (i32.lt_u (local.get $o) (i32.const 12))
        (then
          (call $eval_pair_oct (local.get $end2)
            (i32.load offset=4096 (i32.shl (local.get $o) (i32.const 2)))
            (i32.load offset=4160 (i32.shl (local.get $o) (i32.const 2)))
            (local.get $px) (local.get $o) (i32.const 1) (i32.const 1) (local.get $amp) (i32.lt_u (local.get $o) (i32.const 11)))
          (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
          (local.set $amp (f64.mul (local.get $amp) (f64.const 0.54)))
          (local.set $px (f64.add (local.get $px) (local.get $px)))
          (local.set $o (i32.add (local.get $o) (i32.const 1)))
          (br $oct))))

    (call $norm_2wide (local.get $end2) (i32.const 237568) (local.get $norm))
    (call $norm_2wide (local.get $end2) (i32.const 303104) (local.get $norm))

    (local.set $k (i32.const 0))
    (loop $fin
      (if (i32.lt_u (local.get $k) (local.get $end))
        (then
          (local.set $pAmp (f64.load offset=589824 (local.get $k)))
          (local.set $rw (f64.load offset=622592 (local.get $k)))
          (local.set $env (f64.load offset=368640 (local.get $k)))
          (local.set $srRest (select (f64.load offset=303104 (local.get $k)) (f64.const 0.0) (f64.gt (local.get $rw) (f64.const 0.0))))
          (f64.store offset=655360 (local.get $k)
            (f64.add (f64.load offset=655360 (local.get $k))
              (f64.mul (f64.mul (local.get $pAmp) (local.get $env))
                (f64.add (f64.mul (f64.sub (f64.const 1.0) (local.get $rw)) (f64.load offset=237568 (local.get $k)))
                         (f64.mul (local.get $rw) (local.get $srRest))))))
          (local.set $k (i32.add (local.get $k) (i32.const 8)))
          (br $fin)))))
)

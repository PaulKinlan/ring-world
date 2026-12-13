;; Hand-written WebAssembly Text (WAT) terrain tile heightfield & material kernel
;; for @arcward/worldgen (issue #1096; decision 2026-12-09-wat-wasm-for-hot-algorithms).
;;
;; Strictly <= 4,096 bytes compiled so `new WebAssembly.Module(bytes)` compiles synchronously
;; on main threads, Web Workers, and Node without async public APIs.
;;
;; Key bit-exact (0 ULP) accelerations over scalar TypeScript:
;;   1. Separable per-octave noise loops: column wrap/floor/hashLane/quintic-u run 67x per
;;      octave (instead of 4,489x), row floor/quintic-v run 67x per octave (instead of 4,489x),
;;      and register-cached cell gradients skip hashY + GX/GY table loads across contiguous
;;      same-cell column spans (~95% of samples in octaves 0..6 at level 0).
;;   2. Province 9-cell (ix, iy) cache: avoids re-hashing the 9 Voronoi sites when consecutive
;;      tile vertices share the same province cell (~4,488x fewer hashes on typical tiles).
;;   3. Direct WASM-to-WASM import of `@arcward/detmath`'s `dsin` for terraced provinces.
;;   4. Single-pass 65x65 central-difference slope + material classification in linear memory.
;;
;; Memory layout (4 pages = 256 KiB, maxPages = 4 bounded):
;;   0      ..  4095 : GXY[256] interleaved (gx, gy) (f64x2, 16B aligned)
;;   4096   ..  4111 : OCT_H0_BUILDER[4] (i32)
;;   4112   ..  4175 : OCT_H0_FBM[16] (i32)
;;   4176   ..  4239 : OCT_H0_RIDGED[16] (i32)
;;   4240   ..  4751 : PROV_CDF[64] (f64)
;;   4752   ..  5263 : STYLE_AMP[64] (f64)
;;   5264   ..  5775 : STYLE_RIDGE[64] (f64)
;;   5776   ..  6287 : STYLE_TERRACE[64] (f64)
;;   6400   ..  6935 : COL_SNORM[67] (f64)
;;   6944   ..  7479 : COL_XB[67] (f64)
;;   7488   ..  8023 : COL_XL[67] (f64)
;;   8032   ..  8567 : ROW_UNORM[67] (f64)
;;   8576   ..  9111 : ROW_YB[67] (f64)
;;   9120   ..  9655 : ROW_BANDS[67] (f64)
;;   9664   .. 10199 : ROW_RIM_SCALE[67] (f64)
;;   10208  .. 10743 : ROW_YL[67] (f64)
;;   10752  .. 11287 : ROW_SNOWLINE[67] (f64)
;;   11328  .. 11863 : SCR_X_CUR[67] (f64)
;;   11872  .. 12407 : SCR_TX[67] (f64)
;;   12416  .. 12951 : SCR_U[67] (f64)
;;   12960  .. 13227 : SCR_HX0[67] (i32)
;;   13248  .. 13515 : SCR_HX1[67] (i32)
;;   13568  .. 13639 : PROV_SX[9] (f64)
;;   13640  .. 13711 : PROV_SY[9] (f64)
;;   13712  .. 13783 : PROV_D2[9] (f64)
;;   13784  .. 13819 : PROV_ST[9] (i32)
;;   13824  .. 13895 : PROV_W[9] (f64)
;;   13896  .. 13931 : PROV_SI[9] (i32)
;;   16384  .. 52295 : OUT_BASE_H[4489] (f64)
;;   53248  .. 89159 : BUF_FBM[4489] (f64)
;;   90112  ..126023 : BUF_RIDGED[4489] (f64)
;;   126976 ..162887 : BUF_AMP[4489] (f64)
;;   163840 ..199751 : BUF_RIDGE_W[4489] (f64)
;;   200704 ..218659 : MAT_HEIGHTS[4489] (f32)
;;   218688 ..235587 : MAT_WATER_SURF[4225] (f32)
;;   235648 ..239872 : MAT_OUT[4225] (u8)
;;   240000 ..244488 : BUF_TERRACED[4489] (u8)
;;   244496 ..248783 : ROW_GRADS[67] (4 x f64x2 = 64B/col: gx0tx, gy0, gx1sx, gy1)

(module
  (import "env" "dsin" (func $dsin (param f64) (result f64)))
  (memory (export "mem") 4 4)

  (global $prevIx (mut i32) (i32.const -2147483648))
  (global $prevIy (mut i32) (i32.const -2147483648))
  (global $pCount (mut i32) (i32.const 0))
  (global $pInvSumW (mut f64) (f64.const 1.0))

  ;; xxHash32 lane update matching packages/noise/src/hash.ts bit-for-bit.
  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17))
      (i32.const 668265263)))

  ;; Quintic fade 6t^5 - 15t^4 + 10t^3 matching packages/noise/src/lattice.ts fade.
  (func $fade (param $t f64) (result f64)
    (f64.mul
      (f64.mul (f64.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64.add
        (f64.mul
          (local.get $t)
          (f64.sub (f64.mul (local.get $t) (f64.const 6.0)) (f64.const 15.0)))
        (f64.const 10.0))))

  ;; Clamp f64 to [-1, 1] matching packages/noise/src/lattice.ts clampUnit.
  (func $clampUnit (param $v f64) (result f64)
    (if (f64.lt (local.get $v) (f64.const -1.0))
      (then (return (f64.const -1.0))))
    (if (f64.gt (local.get $v) (f64.const 1.0))
      (then (return (f64.const 1.0))))
    (local.get $v))

  ;; Pick province style index from PROV_CDF[0..styleCount-1] for u in [0, 1).
  (func $pickStyle (param $styleCount i32) (param $u f64) (result i32)
    (local $i i32)
    (local $lim i32)
    (local.set $lim (i32.sub (local.get $styleCount) (i32.const 1)))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $lim)))
        (if (f64.lt (local.get $u) (f64.load offset=4240 (i32.shl (local.get $i) (i32.const 3))))
          (then (return (local.get $i))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)))
    (local.get $lim))

  ;; Evaluates the 9-cell jittered-grid province blend at (col, yP), caching site coords
  ;; whenever (floor(xP), floor(yP)) matches ($prevIx, $prevIy). Writes weights to PROV_W,
  ;; styles to PROV_SI, and sets $pCount and $pInvSumW.
  (func $evalProvinceBlend
    (param $col i32)
    (param $yP f64)
    (param $provincePeriodS i32)
    (param $pSeedH0 i32)
    (param $styleCount i32)

    (local $xP f64)
    (local $periodF f64)
    (local $ix i32)
    (local $iy i32)
    (local $dy i32)
    (local $dx i32)
    (local $cx i32)
    (local $cy i32)
    (local $wx i32)
    (local $k i32)
    (local $kOff i32)
    (local $h i32)
    (local $d2Min f64)
    (local $d2Sec f64)
    (local $bestK i32)
    (local $ddx f64)
    (local $ddy f64)
    (local $d2 f64)
    (local $dMin f64)
    (local $dMax f64)
    (local $d2Max f64)
    (local $d f64)
    (local $diff f64)
    (local $t f64)
    (local $w f64)
    (local $sumW f64)
    (local $count i32)
    (local $i i32)

    (local.set $periodF (f64.convert_i32_s (local.get $provincePeriodS)))
    (local.set $xP (f64.mul (f64.load offset=6400 (i32.shl (local.get $col) (i32.const 3))) (local.get $periodF)))
    (if (f64.ge (local.get $xP) (local.get $periodF))
      (then (local.set $xP (f64.const 0.0))))

    (local.set $ix (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $xP)))))
    (local.set $iy (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $yP)))))

    (if (i32.or (i32.ne (local.get $ix) (global.get $prevIx)) (i32.ne (local.get $iy) (global.get $prevIy)))
      (then
        (global.set $prevIx (local.get $ix))
        (global.set $prevIy (local.get $iy))
        (local.set $k (i32.const 0))
        (local.set $dy (i32.const -1))
        (block $dyDone
          (loop $dyLp
            (br_if $dyDone (i32.gt_s (local.get $dy) (i32.const 1)))
            (local.set $cy (i32.add (local.get $iy) (local.get $dy)))
            (local.set $dx (i32.const -1))
            (block $dxDone
              (loop $dxLp
                (br_if $dxDone (i32.gt_s (local.get $dx) (i32.const 1)))
                (local.set $cx (i32.add (local.get $ix) (local.get $dx)))
                (local.set $wx (local.get $cx))
                (if (i32.lt_s (local.get $wx) (i32.const 0))
                  (then (local.set $wx (i32.add (local.get $wx) (local.get $provincePeriodS))))
                  (else
                    (if (i32.ge_s (local.get $wx) (local.get $provincePeriodS))
                      (then (local.set $wx (i32.sub (local.get $wx) (local.get $provincePeriodS)))))))
                (local.set $h (call $hashLane (call $hashLane (local.get $pSeedH0) (local.get $wx)) (local.get $cy)))
                (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const -2048144777)))
                (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const -1028477379)))
                (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
                (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
                (f64.store offset=13568 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (f64.const 0.00048828125))))
                (f64.store offset=13640 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (f64.const 0.00048828125))))
                (i32.store offset=13784 (i32.shl (local.get $k) (i32.const 2))
                  (call $pickStyle
                    (local.get $styleCount)
                    (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 20))) (f64.const 0.000244140625))))
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
                (br $dxLp)))
            (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
            (br $dyLp)))))

    (local.set $d2Min (f64.const inf))
    (local.set $d2Sec (f64.const inf))
    (local.set $bestK (i32.const 0))
    (local.set $k (i32.const 0))
    (block $dDone
      (loop $dLp
        (br_if $dDone (i32.ge_s (local.get $k) (i32.const 9)))
        (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
        (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=13568 (local.get $kOff))))
        (local.set $ddy (f64.sub (local.get $yP) (f64.load offset=13640 (local.get $kOff))))
        (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.mul (local.get $ddy) (local.get $ddy))))
        (f64.store offset=13712 (local.get $kOff) (local.get $d2))
        (if (f64.lt (local.get $d2) (local.get $d2Min))
          (then
            (local.set $d2Sec (local.get $d2Min))
            (local.set $d2Min (local.get $d2))
            (local.set $bestK (local.get $k)))
          (else
            (if (f64.lt (local.get $d2) (local.get $d2Sec))
              (then (local.set $d2Sec (local.get $d2))))))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $dLp)))

    (local.set $dMin (f64.sqrt (local.get $d2Min)))
    (local.set $dMax (f64.add (local.get $dMin) (f64.const 0.18)))
    (local.set $d2Max (f64.mul (local.get $dMax) (local.get $dMax)))
    (if (f64.ge (local.get $d2Sec) (local.get $d2Max))
      (then
        (f64.store offset=13824 (i32.const 0) (f64.const 1.0))
        (i32.store offset=13896 (i32.const 0) (i32.load offset=13784 (i32.shl (local.get $bestK) (i32.const 2))))
        (global.set $pCount (i32.const 1))
        (global.set $pInvSumW (f64.const 1.0))
        (return)))
    (local.set $sumW (f64.const 0.0))
    (local.set $count (i32.const 0))
    (local.set $i (i32.const 0))
    (block $wDone
      (loop $wLp
        (br_if $wDone (i32.ge_s (local.get $i) (i32.const 9)))
        (local.set $d2 (f64.load offset=13712 (i32.shl (local.get $i) (i32.const 3))))
        (if (f64.lt (local.get $d2) (local.get $d2Max))
          (then
            (local.set $d (select (local.get $dMin) (f64.sqrt (local.get $d2)) (i32.eq (local.get $i) (local.get $bestK))))
            (local.set $diff (f64.sub (local.get $d) (local.get $dMin)))
            (if (f64.lt (local.get $diff) (f64.const 0.18))
              (then
                (local.set $t (f64.sub (f64.const 1.0) (f64.mul (local.get $diff) (f64.const 5.555555555555555))))
                (local.set $w (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))
                (f64.store offset=13824 (i32.shl (local.get $count) (i32.const 3)) (local.get $w))
                (i32.store offset=13896 (i32.shl (local.get $count) (i32.const 2))
                  (i32.load offset=13784 (i32.shl (local.get $i) (i32.const 2))))
                (local.set $sumW (f64.add (local.get $sumW) (local.get $w)))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $wLp)))

    (global.set $pCount (local.get $count))
    (global.set $pInvSumW (f64.div (f64.const 1.0) (local.get $sumW))))

  ;; Computes `OUT_BASE_H[idx] + amp * ((1 - ridgeW) * clamp(fbm/norm) + ridgeW * clamp(ridged/norm))`.
  (func $combineAt (param $idx i32) (param $localNorm f64) (result f64)
    (local $addr i32)
    (local $amp f64)
    (local $ridgeW f64)
    (local $fbmV f64)
    (local $ridgedV f64)
    (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
    (local.set $amp (f64.load offset=126976 (local.get $addr)))
    (local.set $ridgeW (f64.load offset=163840 (local.get $addr)))
    (local.set $fbmV (call $clampUnit (f64.div (f64.load offset=53248 (local.get $addr)) (local.get $localNorm))))
    (local.set $ridgedV
      (if (result f64) (f64.gt (local.get $ridgeW) (f64.const 0.0))
        (then (call $clampUnit (f64.div (f64.load offset=90112 (local.get $addr)) (local.get $localNorm))))
        (else (f64.const 0.0))))
    (f64.add
      (f64.load offset=16384 (local.get $addr))
      (f64.mul
        (local.get $amp)
        (f64.add
          (f64.mul (f64.sub (f64.const 1.0) (local.get $ridgeW)) (local.get $fbmV))
          (f64.mul (local.get $ridgeW) (local.get $ridgedV))))))

  ;; Separable, row-coherent Fixed-Width v128 SIMD 2D periodic gradient fBM / ridged
  ;; accumulator over a 67x67 grid (i32x4 4-corner hashY + f64x2 dot/lerp).
  (func $accumOctaves
    (param $accBase i32)
    (param $colXBase i32)
    (param $rowYBase i32)
    (param $h0Base i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $startOct i32)
    (param $endOct i32)
    (param $isRidged i32)
    (param $clearAcc i32)

    (local $oct i32)
    (local $col i32)
    (local $row i32)
    (local $amp f64)
    (local $px f64)
    (local $h0 i32)
    (local $x f64)
    (local $y f64)
    (local $fx f64)
    (local $fy f64)
    (local $tx f64)
    (local $ty f64)
    (local $x1 f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $prevFyI i32)
    (local $prevY1I i32)
    (local $hasRow i32)
    (local $v f64)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $prevHx0 i32)
    (local $prevHx1 i32)
    (local $hasCol i32)
    (local $vp2 v128)
    (local $vp3 v128)
    (local $vp4 v128)
    (local $yv v128)
    (local $hv v128)
    (local $g00 v128)
    (local $g10 v128)
    (local $g01 v128)
    (local $g11 v128)
    (local $gx0 v128)
    (local $gy0 v128)
    (local $gx1 v128)
    (local $gy1 v128)
    (local $tysy v128)
    (local $d0 v128)
    (local $d1 v128)
    (local $ab v128)
    (local $n f64)
    (local $r f64)
    (local $gptr i32)
    (local $optr i32)
    (local $uptr i32)
    (local $addr i32)
    (local $col4 i32)
    (local $scalePow f64)

    (if (i32.ge_s (local.get $startOct) (local.get $endOct))
      (then (return)))

    (if (local.get $clearAcc)
      (then
        (local.set $optr (local.get $accBase))
        (local.set $addr (i32.add (local.get $accBase) (i32.const 35920)))
        (block $zDone
          (loop $zLp
            (br_if $zDone (i32.ge_u (local.get $optr) (local.get $addr)))
            (v128.store (local.get $optr) (i32x4.splat (i32.const 0)))
            (local.set $optr (i32.add (local.get $optr) (i32.const 16)))
            (br $zLp)))))

    (local.set $amp (f64.const 1.0))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (f64.const 1.0))
    (local.set $oct (i32.const 0))
    (block $initDone
      (loop $initLp
        (br_if $initDone (i32.ge_s (local.get $oct) (local.get $startOct)))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $initLp)))

    (local.set $col (i32.const 0))
    (block $seedDone
      (loop $seedLp
        (br_if $seedDone (i32.ge_s (local.get $col) (i32.const 67)))
        (local.set $x (f64.load (i32.add (local.get $colXBase) (local.tee $addr (i32.shl (local.get $col) (i32.const 3))))))
        (if (f64.ge (local.get $x) (local.get $firstPeriodX))
          (then (local.set $x (f64.const 0.0))))
        (f64.store offset=11328 (local.get $addr) (f64.mul (local.get $x) (local.get $scalePow)))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $seedLp)))

    (local.set $vp2 (i32x4.splat (i32.const -2048144777)))
    (local.set $vp3 (i32x4.splat (i32.const -1028477379)))
    (local.set $vp4 (i32x4.splat (i32.const 668265263)))

    (local.set $oct (local.get $startOct))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $endOct)))
        (local.set $h0
          (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $oct) (i32.const 2)))))

        (local.set $col (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $x (f64.load offset=11328 (local.tee $addr (i32.shl (local.get $col) (i32.const 3)))))
            (f64.store offset=11328 (local.get $addr) (f64.mul (local.get $x) (f64.const 2.0)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px))
              (then (local.set $x1 (f64.const 0.0))))
            (f64.store offset=11872 (local.get $addr) (local.get $tx))
            (f64.store offset=12416 (local.get $addr) (call $fade (local.get $tx)))
            (i32.store offset=12960 (local.tee $col4 (i32.shl (local.get $col) (i32.const 2)))
              (call $hashLane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx)))))
            (i32.store offset=13248 (local.get $col4)
              (call $hashLane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

        (local.set $hasRow (i32.const 0))
        (local.set $optr (local.get $accBase))
        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y
              (f64.mul
                (f64.load (i32.add (local.get $rowYBase) (i32.shl (local.get $row) (i32.const 3))))
                (local.get $scalePow)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $tysy (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (f64.sub (local.get $ty) (f64.const 1.0))))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
            (local.set $v (call $fade (local.get $ty)))

            (if (i32.eqz (i32.and (local.get $hasRow)
                  (i32.and (i32.eq (local.get $fyI) (local.get $prevFyI))
                           (i32.eq (local.get $y1I) (local.get $prevY1I)))))
              (then
                (local.set $yv (i32x4.replace_lane 3 (i32x4.replace_lane 2 (i32x4.splat (local.get $fyI)) (local.get $y1I)) (local.get $y1I)))
                (local.set $hasCol (i32.const 0))
                (local.set $gptr (i32.const 244496))
                (local.set $col (i32.const 0))
                (block $gDone
                  (loop $gLp
                    (br_if $gDone (i32.ge_s (local.get $col) (i32.const 67)))
                    (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                    (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                    (local.set $hx0 (i32.load offset=12960 (local.get $col4)))
                    (local.set $hx1 (i32.load offset=13248 (local.get $col4)))
                    (if (i32.eqz (i32.and (local.get $hasCol)
                          (i32.and (i32.eq (local.get $hx0) (local.get $prevHx0))
                                   (i32.eq (local.get $hx1) (local.get $prevHx1)))))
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
                        (local.set $prevHx0 (local.get $hx0))
                        (local.set $prevHx1 (local.get $hx1))
                        (local.set $hasCol (i32.const 1))))
                    (local.set $tx (f64.load offset=11872 (local.get $addr)))
                    (v128.store offset=0 (local.get $gptr) (f64x2.mul (local.get $gx0) (f64x2.splat (local.get $tx))))
                    (v128.store offset=16 (local.get $gptr) (local.get $gy0))
                    (v128.store offset=32 (local.get $gptr) (f64x2.mul (local.get $gx1) (f64x2.splat (f64.sub (local.get $tx) (f64.const 1.0)))))
                    (v128.store offset=48 (local.get $gptr) (local.get $gy1))
                    (local.set $gptr (i32.add (local.get $gptr) (i32.const 64)))
                    (local.set $col (i32.add (local.get $col) (i32.const 1)))
                    (br $gLp)))
                (local.set $prevFyI (local.get $fyI))
                (local.set $prevY1I (local.get $y1I))
                (local.set $hasRow (i32.const 1))))

            (local.set $gptr (i32.const 244496))
            (local.set $uptr (i32.const 12416))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_u (local.get $uptr) (i32.const 12952)))
                (local.set $d0 (f64x2.add (v128.load offset=0 (local.get $gptr)) (f64x2.mul (v128.load offset=16 (local.get $gptr)) (local.get $tysy))))
                (local.set $d1 (f64x2.add (v128.load offset=32 (local.get $gptr)) (f64x2.mul (v128.load offset=48 (local.get $gptr)) (local.get $tysy))))
                (local.set $ab (f64x2.add (local.get $d0) (f64x2.mul (f64x2.splat (f64.load (local.get $uptr))) (f64x2.sub (local.get $d1) (local.get $d0)))))
                (local.set $n (f64.add (f64x2.extract_lane 0 (local.get $ab)) (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (f64x2.extract_lane 0 (local.get $ab))))))
                (if (local.get $isRidged)
                  (then
                    (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
                    (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))))
                (f64.store (local.get $optr) (f64.add (f64.load (local.get $optr)) (f64.mul (local.get $amp) (local.get $n))))
                (local.set $gptr (i32.add (local.get $gptr) (i32.const 64)))
                (local.set $optr (i32.add (local.get $optr) (i32.const 8)))
                (local.set $uptr (i32.add (local.get $uptr) (i32.const 8)))
                (br $colLp)))

            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  (func $accumLocal
    (param $localPeriodS f64)
    (param $startOct i32)
    (param $endOct i32)
    (param $clearAcc i32)
    (param $anyRidge i32)
    (call $accumOctaves
      (i32.const 53248) (i32.const 7488) (i32.const 10208) (i32.const 4112)
      (local.get $localPeriodS) (f64.const 0.54) (local.get $startOct) (local.get $endOct) (i32.const 0) (local.get $clearAcc))
    (if (local.get $anyRidge)
      (then
        (call $accumOctaves
          (i32.const 90112) (i32.const 7488) (i32.const 10208) (i32.const 4176)
          (local.get $localPeriodS) (f64.const 0.54) (local.get $startOct) (local.get $endOct) (i32.const 1) (local.get $clearAcc)))))

  ;; Fill OUT_BASE_H[0..4488] (67x67) bit-for-bit identical to evalBaseHeightNormalised.
  (func (export "fillTileBaseHeights")
    (param $builderPeriodS f64)
    (param $builderSeaOffset f64)
    (param $provincePeriodS i32)
    (param $provinceSeed i32)
    (param $styleCount i32)
    (param $localPeriodS f64)
    (param $octaveEnd i32)
    (param $localNorm f64)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $addr i32)
    (local $bands f64)
    (local $rimScale f64)
    (local $builderRaw f64)
    (local $macroH f64)
    (local $yP f64)
    (local $pSeedH0 i32)
    (local $i i32)
    (local $stOff i32)
    (local $w f64)
    (local $amp f64)
    (local $ridgeW f64)
    (local $step f64)
    (local $anyRidge i32)
    (local $anyTerrace i32)
    (local $cellTerrace i32)
    (local $baseH f64)
    (local $terraceDelta f64)

    ;; 1. Layer 1 + Layer 3: Builder layout (3-octave fbm2, gain 0.5, norm = 1.75) + bands + rim.
    (call $accumOctaves
      (i32.const 16384) (i32.const 6944) (i32.const 8576) (i32.const 4096)
      (local.get $builderPeriodS) (f64.const 0.5) (i32.const 0) (i32.const 3) (i32.const 0) (i32.const 1))

    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $bRowDone
      (loop $bRowLp
        (br_if $bRowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $addr (i32.shl (local.get $row) (i32.const 3)))
        (local.set $bands (f64.load offset=9120 (local.get $addr)))
        (local.set $rimScale (f64.load offset=9664 (local.get $addr)))
        (local.set $col (i32.const 0))
        (block $bColDone
          (loop $bColLp
            (br_if $bColDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $builderRaw
              (f64.add (call $clampUnit (f64.div (f64.load offset=16384 (local.get $idx)) (f64.const 1.75))) (local.get $bands)))
            (local.set $macroH
              (f64.mul (f64.sub (local.get $builderRaw) (local.get $builderSeaOffset)) (f64.const 900.0)))
            (if (f64.ne (local.get $rimScale) (f64.const 0.0))
              (then
                (local.set $macroH
                  (f64.add
                    (local.get $macroH)
                    (f64.mul (local.get $rimScale) (f64.add (f64.const 2600.0) (f64.mul (f64.const 600.0) (call $clampUnit (local.get $builderRaw)))))))))
            (f64.store offset=16384 (local.get $idx) (local.get $macroH))
            (local.set $idx (i32.add (local.get $idx) (i32.const 8)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $bColLp)))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $bRowLp)))

    (if (i32.le_s (local.get $octaveEnd) (i32.const 0))
      (then (return)))

    ;; 2. Layer 2: Province blend across all 67x67 vertices with 9-cell (ix, iy) cache.
    (local.set $pSeedH0 (i32.add (local.get $provinceSeed) (i32.const 374761401)))
    (global.set $prevIx (i32.const -2147483648))
    (global.set $prevIy (i32.const -2147483648))
    (local.set $anyRidge (i32.const 0))
    (local.set $anyTerrace (i32.const 0))

    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $pRowDone
      (loop $pRowLp
        (br_if $pRowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $yP (f64.load offset=8032 (i32.shl (local.get $row) (i32.const 3))))
        (local.set $col (i32.const 0))
        (block $pColDone
          (loop $pColLp
            (br_if $pColDone (i32.ge_s (local.get $col) (i32.const 67)))
            (call $evalProvinceBlend
              (local.get $col) (local.get $yP) (local.get $provincePeriodS) (local.get $pSeedH0) (local.get $styleCount))

            (local.set $amp (f64.const 0.0))
            (local.set $ridgeW (f64.const 0.0))
            (local.set $cellTerrace (i32.const 0))
            (local.set $i (i32.const 0))
            (block $bDone
              (loop $bLp
                (br_if $bDone (i32.ge_s (local.get $i) (global.get $pCount)))
                (local.set $w (f64.mul (f64.load offset=13824 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))
                (local.set $stOff (i32.shl (i32.load offset=13896 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
                (local.set $amp (f64.add (local.get $amp) (f64.mul (local.get $w) (f64.load offset=4752 (local.get $stOff)))))
                (local.set $ridgeW (f64.add (local.get $ridgeW) (f64.mul (local.get $w) (f64.load offset=5264 (local.get $stOff)))))
                (if (f64.gt (f64.load offset=5776 (local.get $stOff)) (f64.const 0.0))
                  (then (local.set $cellTerrace (i32.const 1))))
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $bLp)))

            (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
            (f64.store offset=126976 (local.get $addr) (local.get $amp))
            (f64.store offset=163840 (local.get $addr) (local.get $ridgeW))
            (i32.store8 offset=240000 (local.get $idx) (local.get $cellTerrace))
            (if (f64.gt (local.get $ridgeW) (f64.const 0.0))
              (then (local.set $anyRidge (i32.const 1))))
            (if (local.get $cellTerrace)
              (then (local.set $anyTerrace (i32.const 1))))

            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $pColLp)))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $pRowLp)))

    ;; 3. Layer 4: Local terrain (fbm + ridged, octaves 0..octaveEnd).
    (if (i32.eqz (local.get $anyTerrace))
      (then
        (call $accumLocal (local.get $localPeriodS) (i32.const 0) (local.get $octaveEnd) (i32.const 1) (local.get $anyRidge)))
      (else
        (call $accumLocal (local.get $localPeriodS) (i32.const 0) (i32.const 1) (i32.const 1) (local.get $anyRidge))

        (global.set $prevIx (i32.const -2147483648))
        (global.set $prevIy (i32.const -2147483648))
        (local.set $idx (i32.const 0))
        (local.set $row (i32.const 0))
        (block $tRowDone
          (loop $tRowLp
            (br_if $tRowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $yP (f64.load offset=8032 (i32.shl (local.get $row) (i32.const 3))))
            (local.set $col (i32.const 0))
            (block $tColDone
              (loop $tColLp
                (br_if $tColDone (i32.ge_s (local.get $col) (i32.const 67)))
                (if (i32.load8_u offset=240000 (local.get $idx))
                  (then
                    (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
                    (local.set $baseH (call $combineAt (local.get $idx) (local.get $localNorm)))
                    (call $evalProvinceBlend
                      (local.get $col) (local.get $yP) (local.get $provincePeriodS) (local.get $pSeedH0) (local.get $styleCount))

                    (local.set $terraceDelta (f64.const 0.0))
                    (local.set $i (i32.const 0))
                    (block $tsDone
                      (loop $tsLp
                        (br_if $tsDone (i32.ge_s (local.get $i) (global.get $pCount)))
                        (local.set $stOff (i32.shl (i32.load offset=13896 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
                        (local.set $step (f64.load offset=5776 (local.get $stOff)))
                        (if (f64.gt (local.get $step) (f64.const 0.0))
                          (then
                            (local.set $w (f64.mul (f64.load offset=13824 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))
                            (local.set $terraceDelta
                              (f64.add
                                (local.get $terraceDelta)
                                (f64.mul
                                  (local.get $w)
                                  (f64.mul
                                    (f64.mul (f64.const -0.75) (f64.mul (local.get $step) (f64.const 0.15915494309189535)))
                                    (call $dsin (f64.div (f64.mul (f64.const 6.283185307179586) (local.get $baseH)) (local.get $step)))))))))
                        (local.set $i (i32.add (local.get $i) (i32.const 1)))
                        (br $tsLp)))

                    (f64.store offset=16384 (local.get $addr) (f64.add (local.get $baseH) (local.get $terraceDelta)))
                    (f64.store offset=53248 (local.get $addr) (f64.const 0.0))
                    (if (local.get $anyRidge)
                      (then (f64.store offset=90112 (local.get $addr) (f64.const 0.0))))))
                (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $tColLp)))
            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $tRowLp)))

        (if (i32.gt_s (local.get $octaveEnd) (i32.const 1))
          (then
            (call $accumLocal (local.get $localPeriodS) (i32.const 1) (local.get $octaveEnd) (i32.const 0) (local.get $anyRidge))))))

    (local.set $idx (i32.const 0))
    (block $mDone
      (loop $mLp
        (br_if $mDone (i32.ge_s (local.get $idx) (i32.const 4489)))
        (if (i32.or
              (i32.eqz (local.get $anyTerrace))
              (i32.or
                (i32.gt_s (local.get $octaveEnd) (i32.const 1))
                (i32.eqz (i32.load8_u offset=240000 (local.get $idx)))))
          (then
            (f64.store offset=16384 (i32.shl (local.get $idx) (i32.const 3))
              (call $combineAt (local.get $idx) (local.get $localNorm)))))
        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
        (br $mLp))))

  ;; Classify 65x65 tile vertex materials from MAT_HEIGHTS (67x67 f32) and optional
  ;; MAT_WATER_SURF (65x65 f32, read only if hasWater != 0) into MAT_OUT (65x65 u8),
  ;; matching classifyMaterialAtSnowLine bit-for-bit.
  (func (export "classifyTileMaterials")
    (param $invTwoStep f64)
    (param $waterLevelM f64)
    (param $foundationBandM f64)
    (param $hasWater i32)
    (param $idWater i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idRock i32)
    (param $idSnow i32)
    (param $idFoundation i32)

    (local $vy i32)
    (local $vx i32)
    (local $hAddr i32)
    (local $mIdx i32)
    (local $snowLineM f64)
    (local $hCenter f64)
    (local $dhds f64)
    (local $dhdu f64)
    (local $slope f64)
    (local $mat i32)

    (local.set $vy (i32.const 0))
    (local.set $mIdx (i32.const 0))
    (block $vyDone
      (loop $vyLp
        (br_if $vyDone (i32.ge_s (local.get $vy) (i32.const 65)))
        (local.set $snowLineM (f64.load offset=10752 (i32.shl (local.get $vy) (i32.const 3))))
        ;; hAddr = ((vy + 1) * 67 + 1) * 4 = vy * 268 + 272
        (local.set $hAddr (i32.add (i32.mul (local.get $vy) (i32.const 268)) (i32.const 272)))

        (local.set $vx (i32.const 0))
        (block $vxDone
          (loop $vxLp
            (br_if $vxDone (i32.ge_s (local.get $vx) (i32.const 65)))
            (local.set $hCenter (f64.promote_f32 (f32.load offset=200704 (local.get $hAddr))))
            (if (i32.or
                  (f64.le (local.get $hCenter) (local.get $waterLevelM))
                  (i32.and
                    (local.get $hasWater)
                    (f64.lt
                      (local.get $hCenter)
                      (f64.promote_f32 (f32.load offset=218688 (i32.shl (local.get $mIdx) (i32.const 2)))))))
              (then (local.set $mat (local.get $idWater)))
              (else
                ;; Neighbor byte offsets relative to MAT_HEIGHTS (200704):
                ;; col+1 => +4 (200708), col-1 => -4 (200700),
                ;; row+1 => +268 (200972), row-1 => -268 (200436).
                (local.set $dhds
                  (f64.mul
                    (f64.sub
                      (f64.promote_f32 (f32.load offset=200708 (local.get $hAddr)))
                      (f64.promote_f32 (f32.load offset=200700 (local.get $hAddr))))
                    (local.get $invTwoStep)))
                (local.set $dhdu
                  (f64.mul
                    (f64.sub
                      (f64.promote_f32 (f32.load offset=200972 (local.get $hAddr)))
                      (f64.promote_f32 (f32.load offset=200436 (local.get $hAddr))))
                    (local.get $invTwoStep)))
                (local.set $slope (f64.sqrt (f64.add (f64.mul (local.get $dhds) (local.get $dhds)) (f64.mul (local.get $dhdu) (local.get $dhdu)))))

                (if (i32.and
                      (i32.and (f64.gt (local.get $foundationBandM) (f64.const 0.0)) (f64.le (local.get $hCenter) (local.get $foundationBandM)))
                      (i32.or (f64.lt (local.get $slope) (f64.const 0.05)) (f64.gt (local.get $slope) (f64.const 1.4))))
                  (then (local.set $mat (local.get $idFoundation)))
                  (else
                    (if (i32.and (f64.ge (local.get $hCenter) (local.get $snowLineM)) (f64.lt (local.get $slope) (f64.const 1.15)))
                      (then (local.set $mat (local.get $idSnow)))
                      (else
                        (if (i32.or (f64.ge (local.get $slope) (f64.const 0.55)) (f64.ge (local.get $hCenter) (f64.const 700.0)))
                          (then (local.set $mat (local.get $idRock)))
                          (else
                            (if (i32.and (f64.le (local.get $hCenter) (f64.const 18.0)) (f64.lt (local.get $slope) (f64.const 0.35)))
                              (then (local.set $mat (local.get $idSand)))
                              (else (local.set $mat (local.get $idGrass))))))))))))

            (i32.store8 offset=235648 (local.get $mIdx) (local.get $mat))
            (local.set $mIdx (i32.add (local.get $mIdx) (i32.const 1)))
            (local.set $hAddr (i32.add (local.get $hAddr) (i32.const 4)))
            (local.set $vx (i32.add (local.get $vx) (i32.const 1)))
            (br $vxLp)))

        (local.set $vy (i32.add (local.get $vy) (i32.const 1)))
        (br $vyLp))))
)

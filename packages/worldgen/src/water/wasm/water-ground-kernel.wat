;; Hand-written WebAssembly Text (WAT) banded masked lattice ground-height kernel
;; for @arcward/worldgen (issue #1236; decision 2026-12-09-wat-wasm-for-hot-algorithms).
;;
;; Evaluates bit-exact uncarved ground (`evalBaseHeightNormalised`) across an arbitrary
;; rectangular (nx x ny_band) grid (nx <= 256, nx * ny_band <= 4,096) respecting `BUF_MASK[idx]`
;; so water drainage trees (`water/network/tree.ts`) and fine sub-lattices (`water/fine/sublattice.ts`)
;; skip out-of-province cells while hoisting column/row lattice work and caching Voronoi sites.
;;
;; Strictly <= 4,096 bytes compiled so `new WebAssembly.Module(bytes)` compiles synchronously
;; on main threads, Web Workers, and Node without async public APIs.
;;
;; Memory layout (4 pages = 256 KiB):
;;   0      ..  2047 : GX[256] (f64)
;;   2048   ..  4095 : GY[256] (f64)
;;   4096   ..  4111 : OCT_H0_BUILDER[4] (i32)
;;   4112   ..  4175 : OCT_H0_FBM[16] (i32)
;;   4176   ..  4239 : OCT_H0_RIDGED[16] (i32)
;;   4240   ..  4751 : PROV_CDF[64] (f64)
;;   4752   ..  5263 : STYLE_AMP[64] (f64)
;;   5264   ..  5775 : STYLE_RIDGE[64] (f64)
;;   5776   ..  6287 : STYLE_TERRACE[64] (f64)
;;   6400   ..  8447 : COL_SNORM[256] (f64)
;;   8448   .. 10495 : COL_XB[256] (f64)
;;   10496  .. 12543 : COL_XL[256] (f64)
;;   12544  .. 14591 : ROW_UNORM[256] (f64)
;;   14592  .. 16639 : ROW_YB[256] (f64)
;;   16640  .. 18687 : ROW_BANDS[256] (f64)
;;   18688  .. 20735 : ROW_RIM_SCALE[256] (f64)
;;   20736  .. 22783 : ROW_YL[256] (f64)
;;   22784  .. 24831 : SCR_X_CUR[256] (f64)
;;   24832  .. 26879 : SCR_TX[256] (f64)
;;   26880  .. 28927 : SCR_U[256] (f64)
;;   28928  .. 29951 : SCR_HX0[256] (i32)
;;   29952  .. 30975 : SCR_HX1[256] (i32)
;;   31000  .. 31071 : PROV_SX[9] (f64)
;;   31072  .. 31143 : PROV_SY[9] (f64)
;;   31144  .. 31215 : PROV_D2[9] (f64)
;;   31216  .. 31251 : PROV_ST[9] (i32)
;;   31256  .. 31327 : PROV_W[9] (f64)
;;   31328  .. 31363 : PROV_SI[9] (i32)
;;   32768  .. 65535 : OUT_BASE_H[4096] (f64)
;;   65536  .. 98303 : BUF_FBM[4096] (f64)
;;   98304  ..131071 : BUF_RIDGED[4096] (f64)
;;   131072 ..163839 : BUF_AMP[4096] (f64)
;;   163840 ..196607 : BUF_RIDGE_W[4096] (f64)
;;   196608 ..200703 : BUF_MASK[4096] (u8)
;;   200704 ..204799 : BUF_TERRACED[4096] (u8)
;;   204800 ..205055 : ROW_ANY[256] (u8)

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

  ;; xxHash32 final lane + avalanche matching packages/noise/src/hash.ts bit-for-bit.
  (func $hashY (param $h i32) (param $y i32) (result i32)
    (local.set $h (call $hashLane (local.get $h) (local.get $y)))
    (local.set $h
      (i32.mul
        (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15)))
        (i32.const -2048144777)))
    (local.set $h
      (i32.mul
        (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13)))
        (i32.const -1028477379)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))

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

  ;; Exact periodic wrap into [0, period) when period > 0 (fast-path when already in range).
  (func $wrapPos (param $x f64) (param $period f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $period) (f64.const 0.0))
      (then (return (local.get $x))))
    (if (i32.and
          (f64.ge (local.get $x) (f64.const 0.0))
          (f64.lt (local.get $x) (local.get $period)))
      (then (return (f64.add (local.get $x) (f64.const 0.0)))))
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $period))) (local.get $period))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then (local.set $r (f64.add (local.get $r) (local.get $period)))))
    (if (f64.ge (local.get $r) (local.get $period))
      (then (local.set $r (f64.sub (local.get $r) (local.get $period)))))
    (f64.add (local.get $r) (f64.const 0.0)))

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
  ;; whenever (floor(xP), floor(yP)) matches ($prevIx, $prevIy).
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
                (local.set $h (call $hashY (call $hashLane (local.get $pSeedH0) (local.get $wx)) (local.get $cy)))
                (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
                (f64.store offset=31000 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (f64.const 0.00048828125))))
                (f64.store offset=31072 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (f64.const 0.00048828125))))
                (i32.store offset=31216 (i32.shl (local.get $k) (i32.const 2))
                  (call $pickStyle
                    (local.get $styleCount)
                    (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 20))) (f64.const 0.000244140625))))
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
                (br $dxLp)))
            (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
            (br $dyLp)))))

    (local.set $d2Min (f64.const inf))
    (local.set $bestK (i32.const 0))
    (local.set $k (i32.const 0))
    (block $dDone
      (loop $dLp
        (br_if $dDone (i32.ge_s (local.get $k) (i32.const 9)))
        (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
        (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=31000 (local.get $kOff))))
        (local.set $ddy (f64.sub (local.get $yP) (f64.load offset=31072 (local.get $kOff))))
        (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.mul (local.get $ddy) (local.get $ddy))))
        (f64.store offset=31144 (local.get $kOff) (local.get $d2))
        (if (f64.lt (local.get $d2) (local.get $d2Min))
          (then
            (local.set $d2Min (local.get $d2))
            (local.set $bestK (local.get $k))))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $dLp)))

    (local.set $dMin (f64.sqrt (local.get $d2Min)))
    (local.set $dMax (f64.add (local.get $dMin) (f64.const 0.18)))
    (local.set $d2Max (f64.mul (local.get $dMax) (local.get $dMax)))
    (local.set $sumW (f64.const 0.0))
    (local.set $count (i32.const 0))
    (local.set $i (i32.const 0))
    (block $wDone
      (loop $wLp
        (br_if $wDone (i32.ge_s (local.get $i) (i32.const 9)))
        (local.set $d2 (f64.load offset=31144 (i32.shl (local.get $i) (i32.const 3))))
        (if (f64.lt (local.get $d2) (local.get $d2Max))
          (then
            (local.set $d (select (local.get $dMin) (f64.sqrt (local.get $d2)) (i32.eq (local.get $i) (local.get $bestK))))
            (local.set $diff (f64.sub (local.get $d) (local.get $dMin)))
            (if (f64.lt (local.get $diff) (f64.const 0.18))
              (then
                (local.set $t (f64.sub (f64.const 1.0) (f64.mul (local.get $diff) (f64.const 5.555555555555555))))
                (local.set $w (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))
                (f64.store offset=31256 (i32.shl (local.get $count) (i32.const 3)) (local.get $w))
                (i32.store offset=31328 (i32.shl (local.get $count) (i32.const 2))
                  (i32.load offset=31216 (i32.shl (local.get $i) (i32.const 2))))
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
    (local.set $amp (f64.load offset=131072 (local.get $addr)))
    (local.set $ridgeW (f64.load offset=163840 (local.get $addr)))
    (local.set $fbmV (call $clampUnit (f64.div (f64.load offset=65536 (local.get $addr)) (local.get $localNorm))))
    (local.set $ridgedV
      (if (result f64) (f64.gt (local.get $ridgeW) (f64.const 0.0))
        (then (call $clampUnit (f64.div (f64.load offset=98304 (local.get $addr)) (local.get $localNorm))))
        (else (f64.const 0.0))))
    (f64.add
      (f64.load offset=32768 (local.get $addr))
      (f64.mul
        (local.get $amp)
        (f64.add
          (f64.mul (f64.sub (f64.const 1.0) (local.get $ridgeW)) (local.get $fbmV))
          (f64.mul (local.get $ridgeW) (local.get $ridgedV))))))

  ;; Separable per-octave 2D periodic gradient fBM / ridged accumulator over an (nx x ny)
  ;; masked band, skipping rows with ROW_ANY[row] == 0 and cells with BUF_MASK[idx] == 0.
  (func $accumOctavesBand
    (param $nx i32)
    (param $ny i32)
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
    (local $idx i32)
    (local $amp f64)
    (local $px f64)
    (local $h0 i32)
    (local $x f64)
    (local $y f64)
    (local $fx f64)
    (local $fy f64)
    (local $tx f64)
    (local $ty f64)
    (local $sy f64)
    (local $x1 f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $v f64)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $prevHx0 i32)
    (local $prevHx1 i32)
    (local $hasGrad i32)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $gx0V v128)
    (local $gx1V v128)
    (local $gy0V v128)
    (local $gy1V v128)
    (local $tySyV v128)
    (local $d0V v128)
    (local $d1V v128)
    (local $abV v128)
    (local $a f64)
    (local $n f64)
    (local $r f64)
    (local $rowOff i32)
    (local $addr i32)
    (local $col4 i32)
    (local $scalePow f64)
    (local $isFirstWrite i32)

    (if (i32.ge_s (local.get $startOct) (local.get $endOct))
      (then (return)))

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
        (br_if $seedDone (i32.ge_s (local.get $col) (local.get $nx)))
        (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
        (f64.store offset=22784 (local.get $addr)
          (f64.mul
            (call $wrapPos
              (f64.load (i32.add (local.get $colXBase) (local.get $addr)))
              (local.get $firstPeriodX))
            (local.get $scalePow)))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $seedLp)))

    (local.set $oct (local.get $startOct))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $endOct)))
        (local.set $isFirstWrite
          (i32.and (local.get $clearAcc) (i32.eq (local.get $oct) (local.get $startOct))))
        (local.set $h0
          (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $oct) (i32.const 2)))))

        (local.set $col (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_s (local.get $col) (local.get $nx)))
            (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
            (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
            (local.set $x (f64.load offset=22784 (local.get $addr)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px))
              (then (local.set $x1 (f64.const 0.0))))
            (f64.store offset=24832 (local.get $addr) (local.get $tx))
            (f64.store offset=26880 (local.get $addr) (call $fade (local.get $tx)))
            (i32.store offset=28928 (local.get $col4)
              (call $hashLane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx)))))
            (i32.store offset=29952 (local.get $col4)
              (call $hashLane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))))
            (f64.store offset=22784 (local.get $addr) (f64.mul (local.get $x) (f64.const 2.0)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (local.get $ny)))
            (if (i32.load8_u offset=204800 (local.get $row))
              (then
                (local.set $y
                  (f64.mul
                    (f64.load (i32.add (local.get $rowYBase) (i32.shl (local.get $row) (i32.const 3))))
                    (local.get $scalePow)))
                (local.set $fy (f64.floor (local.get $y)))
                (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
                (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
                (local.set $tySyV (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (local.get $sy)))
                (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
                (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
                (local.set $v (call $fade (local.get $ty)))

                (local.set $rowOff (i32.mul (local.get $row) (local.get $nx)))
                (local.set $hasGrad (i32.const 0))

                (local.set $col (i32.const 0))
                (block $colDone
                  (loop $colLp
                    (br_if $colDone (i32.ge_s (local.get $col) (local.get $nx)))
                    (local.set $idx (i32.add (local.get $rowOff) (local.get $col)))
                    (if (i32.load8_u offset=196608 (local.get $idx))
                      (then
                        (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                        (local.set $hx0 (i32.load offset=28928 (local.get $col4)))
                        (local.set $hx1 (i32.load offset=29952 (local.get $col4)))
                        (if (i32.or
                              (i32.eqz (local.get $hasGrad))
                              (i32.or
                                (i32.ne (local.get $hx0) (local.get $prevHx0))
                                (i32.ne (local.get $hx1) (local.get $prevHx1))))
                          (then
                            (local.set $hasGrad (i32.const 1))
                            (local.set $prevHx0 (local.get $hx0))
                            (local.set $prevHx1 (local.get $hx1))
                            (local.set $i00 (i32.shl (i32.shr_u (call $hashY (local.get $hx0) (local.get $fyI)) (i32.const 24)) (i32.const 3)))
                            (local.set $i10 (i32.shl (i32.shr_u (call $hashY (local.get $hx1) (local.get $fyI)) (i32.const 24)) (i32.const 3)))
                            (local.set $i01 (i32.shl (i32.shr_u (call $hashY (local.get $hx0) (local.get $y1I)) (i32.const 24)) (i32.const 3)))
                            (local.set $i11 (i32.shl (i32.shr_u (call $hashY (local.get $hx1) (local.get $y1I)) (i32.const 24)) (i32.const 3)))
                            (local.set $gx0V
                              (v128.load64_lane 1 (local.get $i01)
                                (v128.load64_zero (local.get $i00))))
                            (local.set $gx1V
                              (v128.load64_lane 1 (local.get $i11)
                                (v128.load64_zero (local.get $i10))))
                            (local.set $gy0V
                              (f64x2.mul
                                (v128.load64_lane offset=2048 1 (local.get $i01)
                                  (v128.load64_zero offset=2048 (local.get $i00)))
                                (local.get $tySyV)))
                            (local.set $gy1V
                              (f64x2.mul
                                (v128.load64_lane offset=2048 1 (local.get $i11)
                                  (v128.load64_zero offset=2048 (local.get $i10)))
                                (local.get $tySyV)))))

                        (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                        (local.set $tx (f64.load offset=24832 (local.get $addr)))
                        (local.set $d0V
                          (f64x2.add
                            (f64x2.mul (local.get $gx0V) (f64x2.splat (local.get $tx)))
                            (local.get $gy0V)))
                        (local.set $d1V
                          (f64x2.add
                            (f64x2.mul (local.get $gx1V) (f64x2.splat (f64.sub (local.get $tx) (f64.const 1.0))))
                            (local.get $gy1V)))
                        (local.set $abV
                          (f64x2.add
                            (local.get $d0V)
                            (f64x2.mul
                              (f64x2.splat (f64.load offset=26880 (local.get $addr)))
                              (f64x2.sub (local.get $d1V) (local.get $d0V)))))
                        (local.set $a (f64x2.extract_lane 0 (local.get $abV)))
                        (local.set $n
                          (f64.add
                            (local.get $a)
                            (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $abV)) (local.get $a)))))

                        (if (local.get $isRidged)
                          (then
                            (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
                            (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))))

                        (local.set $addr
                          (i32.add (local.get $accBase) (i32.shl (local.get $idx) (i32.const 3))))
                        (f64.store
                          (local.get $addr)
                          (f64.add
                            (if (result f64) (local.get $isFirstWrite)
                              (then (f64.const 0.0))
                              (else (f64.load (local.get $addr))))
                            (f64.mul (local.get $amp) (local.get $n))))))

                    (local.set $col (i32.add (local.get $col) (i32.const 1)))
                    (br $colLp)))))

            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  ;; Fill OUT_BASE_H[0..nx*ny-1] for masked cells (BUF_MASK[idx] != 0) bit-for-bit identical
  ;; to `evalBaseHeightNormalised`. Sets `ROW_ANY[row]` internally per band call.
  (func (export "fillWaterBaseGridBand")
    (param $nx i32)
    (param $ny i32)
    (param $builderPeriodS f64)
    (param $builderSeaOffset f64)
    (param $provincePeriodS i32)
    (param $provinceSeed i32)
    (param $styleCount i32)
    (param $localPeriodS f64)
    (param $octaveEnd i32)
    (param $localNorm f64)

    (local $nCells i32)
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
    (local $anyRowMask i32)
    (local $anyAnyMask i32)
    (local $anyRidge i32)
    (local $anyTerrace i32)
    (local $cellTerrace i32)
    (local $baseH f64)
    (local $terraceDelta f64)

    (local.set $nCells (i32.mul (local.get $nx) (local.get $ny)))
    (local.set $anyAnyMask (i32.const 0))
    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $mRowDone
      (loop $mRowLp
        (br_if $mRowDone (i32.ge_s (local.get $row) (local.get $ny)))
        (local.set $anyRowMask (i32.const 0))
        (local.set $col (i32.const 0))
        (block $mColDone
          (loop $mColLp
            (br_if $mColDone (i32.ge_s (local.get $col) (local.get $nx)))
            (if (i32.load8_u offset=196608 (local.get $idx))
              (then (local.set $anyRowMask (i32.const 1))))
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $mColLp)))
        (i32.store8 offset=204800 (local.get $row) (local.get $anyRowMask))
        (if (local.get $anyRowMask)
          (then (local.set $anyAnyMask (i32.const 1))))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $mRowLp)))

    (if (i32.eqz (local.get $anyAnyMask))
      (then (return)))

    ;; 1. Layer 1 + Layer 3: Builder layout (3-octave fbm2, gain 0.5, norm = 1.75) + bands + rim.
    (call $accumOctavesBand
      (local.get $nx) (local.get $ny)
      (i32.const 32768) (i32.const 8448) (i32.const 14592) (i32.const 4096)
      (local.get $builderPeriodS) (f64.const 0.5) (i32.const 0) (i32.const 3) (i32.const 0) (i32.const 1))

    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $bRowDone
      (loop $bRowLp
        (br_if $bRowDone (i32.ge_s (local.get $row) (local.get $ny)))
        (if (i32.load8_u offset=204800 (local.get $row))
          (then
            (local.set $addr (i32.shl (local.get $row) (i32.const 3)))
            (local.set $bands (f64.load offset=16640 (local.get $addr)))
            (local.set $rimScale (f64.load offset=18688 (local.get $addr)))
            (local.set $col (i32.const 0))
            (block $bColDone
              (loop $bColLp
                (br_if $bColDone (i32.ge_s (local.get $col) (local.get $nx)))
                (if (i32.load8_u offset=196608 (local.get $idx))
                  (then
                    (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
                    (local.set $builderRaw
                      (f64.add (call $clampUnit (f64.div (f64.load offset=32768 (local.get $addr)) (f64.const 1.75))) (local.get $bands)))
                    (local.set $macroH
                      (f64.mul (f64.sub (local.get $builderRaw) (local.get $builderSeaOffset)) (f64.const 900.0)))
                    (if (f64.ne (local.get $rimScale) (f64.const 0.0))
                      (then
                        (local.set $macroH
                          (f64.add
                            (local.get $macroH)
                            (f64.mul (local.get $rimScale) (f64.add (f64.const 2600.0) (f64.mul (f64.const 600.0) (call $clampUnit (local.get $builderRaw)))))))))
                    (f64.store offset=32768 (local.get $addr) (local.get $macroH))))
                (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $bColLp))))
          (else
            (local.set $idx (i32.add (local.get $idx) (local.get $nx)))))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $bRowLp)))

    (if (i32.le_s (local.get $octaveEnd) (i32.const 0))
      (then (return)))

    ;; 2. Layer 2: Province blend across masked vertices with 9-cell (ix, iy) cache.
    (local.set $pSeedH0 (i32.add (local.get $provinceSeed) (i32.const 374761401)))
    (global.set $prevIx (i32.const -2147483648))
    (global.set $prevIy (i32.const -2147483648))
    (local.set $anyRidge (i32.const 0))
    (local.set $anyTerrace (i32.const 0))

    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $pRowDone
      (loop $pRowLp
        (br_if $pRowDone (i32.ge_s (local.get $row) (local.get $ny)))
        (if (i32.load8_u offset=204800 (local.get $row))
          (then
            (local.set $yP (f64.mul (f64.load offset=12544 (i32.shl (local.get $row) (i32.const 3))) (f64.const 2.0)))
            (local.set $col (i32.const 0))
            (block $pColDone
              (loop $pColLp
                (br_if $pColDone (i32.ge_s (local.get $col) (local.get $nx)))
                (if (i32.load8_u offset=196608 (local.get $idx))
                  (then
                    (call $evalProvinceBlend
                      (local.get $col) (local.get $yP) (local.get $provincePeriodS) (local.get $pSeedH0) (local.get $styleCount))

                    (local.set $amp (f64.const 0.0))
                    (local.set $ridgeW (f64.const 0.0))
                    (local.set $cellTerrace (i32.const 0))
                    (local.set $i (i32.const 0))
                    (block $bDone
                      (loop $bLp
                        (br_if $bDone (i32.ge_s (local.get $i) (global.get $pCount)))
                        (local.set $w (f64.mul (f64.load offset=31256 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))
                        (local.set $stOff (i32.shl (i32.load offset=31328 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
                        (local.set $amp (f64.add (local.get $amp) (f64.mul (local.get $w) (f64.load offset=4752 (local.get $stOff)))))
                        (local.set $ridgeW (f64.add (local.get $ridgeW) (f64.mul (local.get $w) (f64.load offset=5264 (local.get $stOff)))))
                        (if (f64.gt (f64.load offset=5776 (local.get $stOff)) (f64.const 0.0))
                          (then (local.set $cellTerrace (i32.const 1))))
                        (local.set $i (i32.add (local.get $i) (i32.const 1)))
                        (br $bLp)))

                    (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
                    (f64.store offset=131072 (local.get $addr) (local.get $amp))
                    (f64.store offset=163840 (local.get $addr) (local.get $ridgeW))
                    (i32.store8 offset=200704 (local.get $idx) (local.get $cellTerrace))
                    (if (f64.gt (local.get $ridgeW) (f64.const 0.0))
                      (then (local.set $anyRidge (i32.const 1))))
                    (if (local.get $cellTerrace)
                      (then (local.set $anyTerrace (i32.const 1))))))
                (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $pColLp))))
          (else
            (local.set $idx (i32.add (local.get $idx) (local.get $nx)))))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $pRowLp)))

    ;; 3. Layer 4: Local terrain (fbm + ridged, octaves 0..octaveEnd).
    (if (i32.eqz (local.get $anyTerrace))
      (then
        (call $accumOctavesBand
          (local.get $nx) (local.get $ny)
          (i32.const 65536) (i32.const 10496) (i32.const 20736) (i32.const 4112)
          (local.get $localPeriodS) (f64.const 0.54) (i32.const 0) (local.get $octaveEnd) (i32.const 0) (i32.const 1))
        (if (local.get $anyRidge)
          (then
            (call $accumOctavesBand
              (local.get $nx) (local.get $ny)
              (i32.const 98304) (i32.const 10496) (i32.const 20736) (i32.const 4176)
              (local.get $localPeriodS) (f64.const 0.54) (i32.const 0) (local.get $octaveEnd) (i32.const 1) (i32.const 1))))
        (local.set $idx (i32.const 0))
        (block $fDone
          (loop $fLp
            (br_if $fDone (i32.ge_s (local.get $idx) (local.get $nCells)))
            (if (i32.load8_u offset=196608 (local.get $idx))
              (then
                (f64.store offset=32768 (i32.shl (local.get $idx) (i32.const 3))
                  (call $combineAt (local.get $idx) (local.get $localNorm)))))
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (br $fLp))))
      (else
        (call $accumOctavesBand
          (local.get $nx) (local.get $ny)
          (i32.const 65536) (i32.const 10496) (i32.const 20736) (i32.const 4112)
          (local.get $localPeriodS) (f64.const 0.54) (i32.const 0) (i32.const 1) (i32.const 0) (i32.const 1))
        (if (local.get $anyRidge)
          (then
            (call $accumOctavesBand
              (local.get $nx) (local.get $ny)
              (i32.const 98304) (i32.const 10496) (i32.const 20736) (i32.const 4176)
              (local.get $localPeriodS) (f64.const 0.54) (i32.const 0) (i32.const 1) (i32.const 1) (i32.const 1))))

        (global.set $prevIx (i32.const -2147483648))
        (global.set $prevIy (i32.const -2147483648))
        (local.set $idx (i32.const 0))
        (local.set $row (i32.const 0))
        (block $tRowDone
          (loop $tRowLp
            (br_if $tRowDone (i32.ge_s (local.get $row) (local.get $ny)))
            (if (i32.load8_u offset=204800 (local.get $row))
              (then
                (local.set $yP (f64.mul (f64.load offset=12544 (i32.shl (local.get $row) (i32.const 3))) (f64.const 2.0)))
                (local.set $col (i32.const 0))
                (block $tColDone
                  (loop $tColLp
                    (br_if $tColDone (i32.ge_s (local.get $col) (local.get $nx)))
                    (if (i32.and
                          (i32.load8_u offset=196608 (local.get $idx))
                          (i32.load8_u offset=200704 (local.get $idx)))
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
                            (local.set $stOff (i32.shl (i32.load offset=31328 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
                            (local.set $step (f64.load offset=5776 (local.get $stOff)))
                            (if (f64.gt (local.get $step) (f64.const 0.0))
                              (then
                                (local.set $w (f64.mul (f64.load offset=31256 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))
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

                        (f64.store offset=32768 (local.get $addr) (f64.add (local.get $baseH) (local.get $terraceDelta)))
                        (f64.store offset=65536 (local.get $addr) (f64.const 0.0))
                        (if (local.get $anyRidge)
                          (then (f64.store offset=98304 (local.get $addr) (f64.const 0.0))))))
                    (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
                    (local.set $col (i32.add (local.get $col) (i32.const 1)))
                    (br $tColLp))))
              (else
                (local.set $idx (i32.add (local.get $idx) (local.get $nx)))))
            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $tRowLp)))

        (if (i32.gt_s (local.get $octaveEnd) (i32.const 1))
          (then
            (call $accumOctavesBand
              (local.get $nx) (local.get $ny)
              (i32.const 65536) (i32.const 10496) (i32.const 20736) (i32.const 4112)
              (local.get $localPeriodS) (f64.const 0.54) (i32.const 1) (local.get $octaveEnd) (i32.const 0) (i32.const 0))
            (if (local.get $anyRidge)
              (then
                (call $accumOctavesBand
                  (local.get $nx) (local.get $ny)
                  (i32.const 98304) (i32.const 10496) (i32.const 20736) (i32.const 4176)
                  (local.get $localPeriodS) (f64.const 0.54) (i32.const 1) (local.get $octaveEnd) (i32.const 1) (i32.const 0))))))

        (local.set $idx (i32.const 0))
        (block $mDone
          (loop $mLp
            (br_if $mDone (i32.ge_s (local.get $idx) (local.get $nCells)))
            (if (i32.and
                  (i32.load8_u offset=196608 (local.get $idx))
                  (i32.or
                    (i32.gt_s (local.get $octaveEnd) (i32.const 1))
                    (i32.eqz (i32.load8_u offset=200704 (local.get $idx)))))
              (then
                (f64.store offset=32768 (i32.shl (local.get $idx) (i32.const 3))
                  (call $combineAt (local.get $idx) (local.get $localNorm)))))
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (br $mLp))))))
)

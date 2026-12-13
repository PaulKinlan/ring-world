;; Hand-written WebAssembly Text (WAT) separable uncarved terrain grid kernel
;; for `@arcward/worldgen` `telescopeView` / `telescopePatch` (issue #5268;
;; decision 2026-12-09-wat-wasm-for-hot-algorithms).
;;
;; Strictly <= 4,096 bytes compiled, ZERO WASM imports (`new WebAssembly.Instance(mod, {})`),
;; static 5-page (320 KiB) L2-resident linear memory (zero `memory.grow`).
;;
;; Processes strips of up to `MAX_COLS = 258`, `MAX_ROWS = 8` (`2,064` samples per call)
;; with exact 0-ULP IEEE-754 parity vs `evalBaseHeightNormalisedTs`:
;;   1. Separable `accumOctaves` hoisting column wrap/floor/fade/hashLane and row fade across the strip,
;;      plus register-cached cell corner gradients skipping repeated `hashY` + LUT loads across columns.
;;   2. Province 9-cell `(ix, iy)` cache avoiding repeated 9-site hashing on contiguous columns.
;;   3. Two-phase terrace handling (`base0` + compact active terrace item list; exact `@arcward/detmath`
;;      `dsin` runs in JS ONLY on terraced cells, then `finishTerracedRest` adds octaves `1..octaveEnd`)
;;      so non-terraced strips finish in 1 zero-import WASM call and mixed strips stay 0-ULP bit-exact.
;;
;; Memory layout (5 pages = 327,680 bytes):
;;   0      ..   2047 : GX[256] (f64)
;;   2048   ..   4095 : GY[256] (f64)
;;   4096   ..   4111 : OCT_H0_BUILDER[4] (i32)
;;   4112   ..   4175 : OCT_H0_FBM[16] (i32)
;;   4176   ..   4239 : OCT_H0_RIDGED[16] (i32)
;;   4240   ..   4751 : PROV_CDF[64] (f64)
;;   4752   ..   5263 : STYLE_AMP[64] (f64)
;;   5264   ..   5775 : STYLE_RIDGE[64] (f64)
;;   5776   ..   6287 : STYLE_TERRACE[64] (f64)
;;   6400   ..   8463 : COL_SNORM[258] (f64)
;;   8480   ..  10543 : COL_XB[258] (f64)
;;   10560  ..  12623 : COL_XL[258] (f64)
;;   12640  ..  12703 : ROW_UNORM[8] (f64)
;;   12704  ..  12767 : ROW_YB[8] (f64)
;;   12768  ..  12831 : ROW_BANDS[8] (f64)
;;   12832  ..  12895 : ROW_RIM_SCALE[8] (f64)
;;   12896  ..  12959 : ROW_YL[8] (f64)
;;   13312  ..  15375 : SCR_X_CUR[258] (f64)
;;   15376  ..  17439 : SCR_TX[258] (f64)
;;   17440  ..  19503 : SCR_U[258] (f64)
;;   19504  ..  20535 : SCR_HX0[258] (i32)
;;   20544  ..  21575 : SCR_HX1[258] (i32)
;;   21584  ..  21655 : PROV_SX[9] (f64)
;;   21656  ..  21727 : PROV_SY[9] (f64)
;;   21728  ..  21799 : PROV_D2[9] (f64)
;;   21800  ..  21835 : PROV_ST[9] (i32)
;;   21840  ..  21911 : PROV_W[9] (f64)
;;   21912  ..  21947 : PROV_SI[9] (i32)
;;   24576  ..  41215 : OUT_BASE_H[2080] (f64)
;;   41216  ..  57855 : BUF_MACRO[2080] (f64)
;;   57856  ..  74495 : BUF_FBM[2080] (f64)
;;   74496  ..  91135 : BUF_RIDGED[2080] (f64)
;;   91136  .. 107775 : BUF_AMP[2080] (f64)
;;   107776 .. 124415 : BUF_RIDGE_W[2080] (f64)
;;   124416 .. 126495 : BUF_TERRACED[2080] (u8)
;;   126976 .. 159743 : TERR_IDX[8192] (i32)
;;   159744 .. 225279 : TERR_STEP[8192] (f64)
;;   225280 .. 290815 : TERR_W[8192] (f64)

(module
  (memory (export "mem") 5 5)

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
                (f64.store offset=21584 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (f64.const 0.00048828125))))
                (f64.store offset=21656 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (f64.const 0.00048828125))))
                (i32.store offset=21800 (i32.shl (local.get $k) (i32.const 2))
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
        (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=21584 (local.get $kOff))))
        (local.set $ddy (f64.sub (local.get $yP) (f64.load offset=21656 (local.get $kOff))))
        (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.mul (local.get $ddy) (local.get $ddy))))
        (f64.store offset=21728 (local.get $kOff) (local.get $d2))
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
        (local.set $d2 (f64.load offset=21728 (i32.shl (local.get $i) (i32.const 3))))
        (if (f64.lt (local.get $d2) (local.get $d2Max))
          (then
            (local.set $d (select (local.get $dMin) (f64.sqrt (local.get $d2)) (i32.eq (local.get $i) (local.get $bestK))))
            (local.set $diff (f64.sub (local.get $d) (local.get $dMin)))
            (if (f64.lt (local.get $diff) (f64.const 0.18))
              (then
                (local.set $t (f64.sub (f64.const 1.0) (f64.mul (local.get $diff) (f64.const 5.555555555555555))))
                (local.set $w (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))
                (f64.store offset=21840 (i32.shl (local.get $count) (i32.const 3)) (local.get $w))
                (i32.store offset=21912 (i32.shl (local.get $count) (i32.const 2))
                  (i32.load offset=21800 (i32.shl (local.get $i) (i32.const 2))))
                (local.set $sumW (f64.add (local.get $sumW) (local.get $w)))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $wLp)))

    (global.set $pCount (local.get $count))
    (global.set $pInvSumW (f64.div (f64.const 1.0) (local.get $sumW))))

  ;; Computes `baseM + amp * ((1 - ridgeW) * clamp(fbm/norm) + ridgeW * clamp(ridged/norm))`.
  (func $combineAt (param $baseM f64) (param $idx i32) (param $localNorm f64) (result f64)
    (local $addr i32)
    (local $amp f64)
    (local $ridgeW f64)
    (local $fbmV f64)
    (local $ridgedV f64)
    (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
    (local.set $amp (f64.load offset=91136 (local.get $addr)))
    (local.set $ridgeW (f64.load offset=107776 (local.get $addr)))
    (local.set $fbmV (call $clampUnit (f64.div (f64.load offset=57856 (local.get $addr)) (local.get $localNorm))))
    (local.set $ridgedV
      (if (result f64) (f64.gt (local.get $ridgeW) (f64.const 0.0))
        (then (call $clampUnit (f64.div (f64.load offset=74496 (local.get $addr)) (local.get $localNorm))))
        (else (f64.const 0.0))))
    (f64.add
      (local.get $baseM)
      (f64.mul
        (local.get $amp)
        (f64.add
          (f64.mul (f64.sub (f64.const 1.0) (local.get $ridgeW)) (local.get $fbmV))
          (f64.mul (local.get $ridgeW) (local.get $ridgedV))))))

  ;; Separable per-octave 2D periodic gradient fBM / ridged accumulator over a (cols x rows) strip.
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
    (param $cols i32)
    (param $rows i32)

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
    (local $sx f64)
    (local $sy f64)
    (local $x1 f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $u f64)
    (local $v f64)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $prevHx0 i32)
    (local $prevHx1 i32)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $gx00 f64)
    (local $gx10 f64)
    (local $gx01 f64)
    (local $gx11 f64)
    (local $gy00Ty f64)
    (local $gy10Ty f64)
    (local $gy01Sy f64)
    (local $gy11Sy f64)
    (local $d00 f64)
    (local $d10 f64)
    (local $d01 f64)
    (local $d11 f64)
    (local $a f64)
    (local $b f64)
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
        (br_if $seedDone (i32.ge_s (local.get $col) (local.get $cols)))
        (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
        (f64.store offset=13312 (local.get $addr)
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
            (br_if $colPrepDone (i32.ge_s (local.get $col) (local.get $cols)))
            (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
            (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
            (local.set $x (f64.load offset=13312 (local.get $addr)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px))
              (then (local.set $x1 (f64.const 0.0))))
            (f64.store offset=15376 (local.get $addr) (local.get $tx))
            (f64.store offset=17440 (local.get $addr) (call $fade (local.get $tx)))
            (i32.store offset=19504 (local.get $col4)
              (call $hashLane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx)))))
            (i32.store offset=20544 (local.get $col4)
              (call $hashLane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))))
            (f64.store offset=13312 (local.get $addr) (f64.mul (local.get $x) (f64.const 2.0)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (local.get $rows)))
            (local.set $y
              (f64.mul
                (f64.load (i32.add (local.get $rowYBase) (i32.shl (local.get $row) (i32.const 3))))
                (local.get $scalePow)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
            (local.set $v (call $fade (local.get $ty)))

            (local.set $rowOff (i32.mul (local.get $row) (local.get $cols)))
            (local.set $prevHx0 (i32.xor (i32.load offset=19504 (i32.const 0)) (i32.const -1)))
            (local.set $prevHx1 (i32.const 0))

            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (local.get $cols)))
                (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                (local.set $hx0 (i32.load offset=19504 (local.get $col4)))
                (local.set $hx1 (i32.load offset=20544 (local.get $col4)))
                (if (i32.or
                      (i32.ne (local.get $hx0) (local.get $prevHx0))
                      (i32.ne (local.get $hx1) (local.get $prevHx1)))
                  (then
                    (local.set $prevHx0 (local.get $hx0))
                    (local.set $prevHx1 (local.get $hx1))
                    (local.set $i00 (i32.shl (i32.shr_u (call $hashY (local.get $hx0) (local.get $fyI)) (i32.const 24)) (i32.const 3)))
                    (local.set $i10 (i32.shl (i32.shr_u (call $hashY (local.get $hx1) (local.get $fyI)) (i32.const 24)) (i32.const 3)))
                    (local.set $i01 (i32.shl (i32.shr_u (call $hashY (local.get $hx0) (local.get $y1I)) (i32.const 24)) (i32.const 3)))
                    (local.set $i11 (i32.shl (i32.shr_u (call $hashY (local.get $hx1) (local.get $y1I)) (i32.const 24)) (i32.const 3)))
                    (local.set $gx00 (f64.load (local.get $i00)))
                    (local.set $gx10 (f64.load (local.get $i10)))
                    (local.set $gx01 (f64.load (local.get $i01)))
                    (local.set $gx11 (f64.load (local.get $i11)))
                    (local.set $gy00Ty (f64.mul (f64.load offset=2048 (local.get $i00)) (local.get $ty)))
                    (local.set $gy10Ty (f64.mul (f64.load offset=2048 (local.get $i10)) (local.get $ty)))
                    (local.set $gy01Sy (f64.mul (f64.load offset=2048 (local.get $i01)) (local.get $sy)))
                    (local.set $gy11Sy (f64.mul (f64.load offset=2048 (local.get $i11)) (local.get $sy)))))

                (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                (local.set $tx (f64.load offset=15376 (local.get $addr)))
                (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
                (local.set $u (f64.load offset=17440 (local.get $addr)))

                (local.set $d00 (f64.add (f64.mul (local.get $gx00) (local.get $tx)) (local.get $gy00Ty)))
                (local.set $d10 (f64.add (f64.mul (local.get $gx10) (local.get $sx)) (local.get $gy10Ty)))
                (local.set $d01 (f64.add (f64.mul (local.get $gx01) (local.get $tx)) (local.get $gy01Sy)))
                (local.set $d11 (f64.add (f64.mul (local.get $gx11) (local.get $sx)) (local.get $gy11Sy)))

                (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
                (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
                (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))

                (if (local.get $isRidged)
                  (then
                    (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
                    (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))))

                (local.set $addr
                  (i32.add (local.get $accBase) (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3))))
                (f64.store
                  (local.get $addr)
                  (f64.add
                    (if (result f64) (local.get $isFirstWrite)
                      (then (f64.const 0.0))
                      (else (f64.load (local.get $addr))))
                    (f64.mul (local.get $amp) (local.get $n))))

                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $colLp)))

            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  ;; Evaluates uncarved base heights on a strip `cols x rows` (`cols <= 258`, `rows <= 8`)
  ;; into `OUT_BASE_H[0..cols*rows-1]`.
  ;; Returns `0` if complete, `terrCount > 0` if JS must add `@arcward/detmath` `dsin` terrace
  ;; deltas (followed by `finishTerracedRest` when `octaveEnd > 1`), or `-1` on item overflow.
  (func (export "evalBaseStrip")
    (param $cols i32)
    (param $rows i32)
    (param $builderPeriodS f64)
    (param $builderSeaOffset f64)
    (param $provincePeriodS i32)
    (param $provinceSeed i32)
    (param $styleCount i32)
    (param $localPeriodS f64)
    (param $octaveEnd i32)
    (param $localNorm f64)
    (result i32)

    (local $total i32)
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
    (local $anyNonTerrace i32)
    (local $cellTerrace i32)
    (local $terrCount i32)

    (local.set $total (i32.mul (local.get $cols) (local.get $rows)))

    ;; 1. Layer 1 + Layer 3: Builder 3-octave fbm2 + bands + rim into BUF_MACRO & OUT_BASE_H.
    (call $accumOctaves
      (i32.const 41216) (i32.const 8480) (i32.const 12704) (i32.const 4096)
      (local.get $builderPeriodS) (f64.const 0.5) (i32.const 0) (i32.const 3) (i32.const 0) (i32.const 1)
      (local.get $cols) (local.get $rows))

    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $bRowDone
      (loop $bRowLp
        (br_if $bRowDone (i32.ge_s (local.get $row) (local.get $rows)))
        (local.set $addr (i32.shl (local.get $row) (i32.const 3)))
        (local.set $bands (f64.load offset=12768 (local.get $addr)))
        (local.set $rimScale (f64.load offset=12832 (local.get $addr)))
        (local.set $col (i32.const 0))
        (block $bColDone
          (loop $bColLp
            (br_if $bColDone (i32.ge_s (local.get $col) (local.get $cols)))
            (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $builderRaw
              (f64.add (call $clampUnit (f64.div (f64.load offset=41216 (local.get $addr)) (f64.const 1.75))) (local.get $bands)))
            (local.set $macroH
              (f64.mul (f64.sub (local.get $builderRaw) (local.get $builderSeaOffset)) (f64.const 900.0)))
            (if (f64.ne (local.get $rimScale) (f64.const 0.0))
              (then
                (local.set $macroH
                  (f64.add
                    (local.get $macroH)
                    (f64.mul (local.get $rimScale) (f64.add (f64.const 2600.0) (f64.mul (f64.const 600.0) (call $clampUnit (local.get $builderRaw)))))))))
            (f64.store offset=41216 (local.get $addr) (local.get $macroH))
            (f64.store offset=24576 (local.get $addr) (local.get $macroH))
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $bColLp)))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $bRowLp)))

    (if (i32.le_s (local.get $octaveEnd) (i32.const 0))
      (then (return (i32.const 0))))

    ;; 2. Layer 2: Province blend across strip with 9-cell (ix, iy) cache.
    (local.set $pSeedH0 (i32.add (local.get $provinceSeed) (i32.const 374761401)))
    (global.set $prevIx (i32.const -2147483648))
    (global.set $prevIy (i32.const -2147483648))
    (local.set $anyRidge (i32.const 0))
    (local.set $anyTerrace (i32.const 0))
    (local.set $anyNonTerrace (i32.const 0))
    (local.set $terrCount (i32.const 0))

    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $pRowDone
      (loop $pRowLp
        (br_if $pRowDone (i32.ge_s (local.get $row) (local.get $rows)))
        (local.set $yP (f64.mul (f64.load offset=12640 (i32.shl (local.get $row) (i32.const 3))) (f64.const 2.0)))
        (local.set $col (i32.const 0))
        (block $pColDone
          (loop $pColLp
            (br_if $pColDone (i32.ge_s (local.get $col) (local.get $cols)))
            (call $evalProvinceBlend
              (local.get $col) (local.get $yP) (local.get $provincePeriodS) (local.get $pSeedH0) (local.get $styleCount))

            (local.set $amp (f64.const 0.0))
            (local.set $ridgeW (f64.const 0.0))
            (local.set $cellTerrace (i32.const 0))
            (local.set $i (i32.const 0))
            (block $bDone
              (loop $bLp
                (br_if $bDone (i32.ge_s (local.get $i) (global.get $pCount)))
                (local.set $w (f64.mul (f64.load offset=21840 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))
                (local.set $stOff (i32.shl (i32.load offset=21912 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
                (local.set $amp (f64.add (local.get $amp) (f64.mul (local.get $w) (f64.load offset=4752 (local.get $stOff)))))
                (local.set $ridgeW (f64.add (local.get $ridgeW) (f64.mul (local.get $w) (f64.load offset=5264 (local.get $stOff)))))
                (local.set $step (f64.load offset=5776 (local.get $stOff)))
                (if (f64.gt (local.get $step) (f64.const 0.0))
                  (then
                    (local.set $cellTerrace (i32.const 1))
                    (if (i32.ge_s (local.get $terrCount) (i32.const 8192))
                      (then (return (i32.const -1))))
                    (i32.store offset=126976 (i32.shl (local.get $terrCount) (i32.const 2)) (local.get $idx))
                    (local.set $addr (i32.shl (local.get $terrCount) (i32.const 3)))
                    (f64.store offset=159744 (local.get $addr) (local.get $step))
                    (f64.store offset=225280 (local.get $addr) (local.get $w))
                    (local.set $terrCount (i32.add (local.get $terrCount) (i32.const 1)))))
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $bLp)))

            (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
            (f64.store offset=91136 (local.get $addr) (local.get $amp))
            (f64.store offset=107776 (local.get $addr) (local.get $ridgeW))
            (i32.store8 offset=124416 (local.get $idx) (local.get $cellTerrace))
            (if (f64.gt (local.get $ridgeW) (f64.const 0.0))
              (then (local.set $anyRidge (i32.const 1))))
            (if (local.get $cellTerrace)
              (then (local.set $anyTerrace (i32.const 1)))
              (else (local.set $anyNonTerrace (i32.const 1))))

            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $pColLp)))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $pRowLp)))

    ;; 3. Layer 4: Local terrain (fbm + ridged).
    (if (i32.eqz (local.get $anyTerrace))
      (then
        (call $accumOctaves
          (i32.const 57856) (i32.const 10560) (i32.const 12896) (i32.const 4112)
          (local.get $localPeriodS) (f64.const 0.54) (i32.const 0) (local.get $octaveEnd) (i32.const 0) (i32.const 1)
          (local.get $cols) (local.get $rows))
        (if (local.get $anyRidge)
          (then
            (call $accumOctaves
              (i32.const 74496) (i32.const 10560) (i32.const 12896) (i32.const 4176)
              (local.get $localPeriodS) (f64.const 0.54) (i32.const 0) (local.get $octaveEnd) (i32.const 1) (i32.const 1)
              (local.get $cols) (local.get $rows))))
        (local.set $idx (i32.const 0))
        (block $fDone
          (loop $fLp
            (br_if $fDone (i32.ge_s (local.get $idx) (local.get $total)))
            (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
            (f64.store offset=24576 (local.get $addr)
              (call $combineAt (f64.load offset=41216 (local.get $addr)) (local.get $idx) (local.get $localNorm)))
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (br $fLp)))
        (return (i32.const 0))))

    ;; Mixed or all terraced strip:
    ;; Evaluate octave 0..1 first to populate `baseH` in OUT_BASE_H for terraced cells.
    (call $accumOctaves
      (i32.const 57856) (i32.const 10560) (i32.const 12896) (i32.const 4112)
      (local.get $localPeriodS) (f64.const 0.54) (i32.const 0) (i32.const 1) (i32.const 0) (i32.const 1)
      (local.get $cols) (local.get $rows))
    (if (local.get $anyRidge)
      (then
        (call $accumOctaves
          (i32.const 74496) (i32.const 10560) (i32.const 12896) (i32.const 4176)
          (local.get $localPeriodS) (f64.const 0.54) (i32.const 0) (i32.const 1) (i32.const 1) (i32.const 1)
          (local.get $cols) (local.get $rows))))

    (local.set $idx (i32.const 0))
    (block $t0Done
      (loop $t0Lp
        (br_if $t0Done (i32.ge_s (local.get $idx) (local.get $total)))
        (if (i32.load8_u offset=124416 (local.get $idx))
          (then
            (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
            (f64.store offset=24576 (local.get $addr)
              (call $combineAt (f64.load offset=41216 (local.get $addr)) (local.get $idx) (local.get $localNorm)))))
        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
        (br $t0Lp)))

    ;; Complete non-terraced cells directly from continuous `0..octaveEnd` accumulation -> 0-ULP exact.
    (if (local.get $anyNonTerrace)
      (then
        (if (i32.gt_s (local.get $octaveEnd) (i32.const 1))
          (then
            (call $accumOctaves
              (i32.const 57856) (i32.const 10560) (i32.const 12896) (i32.const 4112)
              (local.get $localPeriodS) (f64.const 0.54) (i32.const 1) (local.get $octaveEnd) (i32.const 0) (i32.const 0)
              (local.get $cols) (local.get $rows))
            (if (local.get $anyRidge)
              (then
                (call $accumOctaves
                  (i32.const 74496) (i32.const 10560) (i32.const 12896) (i32.const 4176)
                  (local.get $localPeriodS) (f64.const 0.54) (i32.const 1) (local.get $octaveEnd) (i32.const 1) (i32.const 0)
                  (local.get $cols) (local.get $rows))))))
        (local.set $idx (i32.const 0))
        (block $ntDone
          (loop $ntLp
            (br_if $ntDone (i32.ge_s (local.get $idx) (local.get $total)))
            (if (i32.eqz (i32.load8_u offset=124416 (local.get $idx)))
              (then
                (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
                (f64.store offset=24576 (local.get $addr)
                  (call $combineAt (f64.load offset=41216 (local.get $addr)) (local.get $idx) (local.get $localNorm)))))
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (br $ntLp)))))

    (local.get $terrCount))

  ;; Finishes terraced cells after JS adds `terraceDelta` to `OUT_BASE_H[idx]` by adding
  ;; octaves `1..octaveEnd` (`clearAcc = 1`) bit-identical to `terrain/layers.ts` line 344.
  (func (export "finishTerracedRest")
    (param $cols i32)
    (param $rows i32)
    (param $localPeriodS f64)
    (param $octaveEnd i32)
    (param $localNorm f64)

    (local $total i32)
    (local $idx i32)
    (local $addr i32)
    (local $anyTerrRidge i32)

    (if (i32.le_s (local.get $octaveEnd) (i32.const 1))
      (then (return)))

    (local.set $total (i32.mul (local.get $cols) (local.get $rows)))
    (local.set $anyTerrRidge (i32.const 0))
    (local.set $idx (i32.const 0))
    (block $rDone
      (loop $rLp
        (br_if $rDone (i32.ge_s (local.get $idx) (local.get $total)))
        (if (i32.load8_u offset=124416 (local.get $idx))
          (then
            (if (f64.gt (f64.load offset=107776 (i32.shl (local.get $idx) (i32.const 3))) (f64.const 0.0))
              (then
                (local.set $anyTerrRidge (i32.const 1))
                (br $rDone)))))
        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
        (br $rLp)))

    (call $accumOctaves
      (i32.const 57856) (i32.const 10560) (i32.const 12896) (i32.const 4112)
      (local.get $localPeriodS) (f64.const 0.54) (i32.const 1) (local.get $octaveEnd) (i32.const 0) (i32.const 1)
      (local.get $cols) (local.get $rows))
    (if (local.get $anyTerrRidge)
      (then
        (call $accumOctaves
          (i32.const 74496) (i32.const 10560) (i32.const 12896) (i32.const 4176)
          (local.get $localPeriodS) (f64.const 0.54) (i32.const 1) (local.get $octaveEnd) (i32.const 1) (i32.const 1)
          (local.get $cols) (local.get $rows))))

    (local.set $idx (i32.const 0))
    (block $fDone
      (loop $fLp
        (br_if $fDone (i32.ge_s (local.get $idx) (local.get $total)))
        (if (i32.load8_u offset=124416 (local.get $idx))
          (then
            (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
            (f64.store offset=24576 (local.get $addr)
              (call $combineAt (f64.load offset=24576 (local.get $addr)) (local.get $idx) (local.get $localNorm)))))
        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
        (br $fLp))))
)

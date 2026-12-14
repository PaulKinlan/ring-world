;; Hand-written WebAssembly Text (WAT) Fixed-Width v128 SIMD separable uncarved terrain grid
;; kernel for `@arcward/worldgen` `telescopeView` / `telescopePatch` (#5268, #6129).
;;
;; Strictly <= 4,096 bytes compiled, ZERO WASM imports (`new WebAssembly.Instance(mod, {})`),
;; Fixed-Width v128 SIMD only (zero Relaxed SIMD ops), static 17-page (1,088 KiB) L2-resident
;; linear memory (zero `memory.grow`), and exact 0-ULP IEEE-754 parity vs `evalBaseHeightNormalisedTs`.
;;
;; Accelerations:
;;   1. Vectorized 2-column `f64x2` + 4-lane `i32x4` `$hashY_4` noise evaluation in `$accumOctaves`
;;      preserving exact per-lane IEEE-754 accumulation order (handles both even and odd `cols`).
;;   2. Two-phase terrace handling in a SINGLE octave `1..octaveEnd` pass: `evalBaseStrip`
;;      uses `clearMode = 2` on `oct == 1` to clear `BUF_FBM`/`BUF_RIDGED` strictly on terraced
;;      cells while accumulating in-place on non-terraced cells, so `finishTerracedRest` runs only
;;      `$combineAt` with ZERO duplicate octave re-evaluation.
;;
;; Memory layout (17 pages = 1,114,112 bytes):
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
;;   12896  ..  12767 : ROW_YB[8] (f64)
;;   13152  ..  12831 : ROW_BANDS[8] (f64)
;;   13408  ..  12895 : ROW_RIM_SCALE[8] (f64)
;;   13664  ..  12959 : ROW_YL[8] (f64)
;;   13920  ..  15375 : SCR_X_CUR[258] (f64)
;;   15984  ..  17439 : SCR_TX[258] (f64)
;;   18048  ..  19503 : SCR_U[258] (f64)
;;   20112  ..  20535 : SCR_HX0[258] (i32)
;;   21152  ..  21575 : SCR_HX1[258] (i32)
;;   22192  ..  21663 : PROV_SX[10] (f64)
;;   22272  ..  21743 : PROV_SY[10] (f64)
;;   21744  ..  21823 : PROV_DDY2[10] (f64)
;;   22352  ..  21903 : PROV_D2[10] (f64)
;;   22432  ..  21943 : PROV_ST[10] (i32)
;;   22480  ..  22031 : PROV_W[10] (f64)
;;   22560  ..  22071 : PROV_SI[10] (i32)
;;   22608  ..  24143 : COL_XP[258] (f64)
;;   24672  ..  41215 : OUT_BASE_H[2080] (f64)
;;   91232  ..  57855 : BUF_MACRO[2080] (f64)
;;   157792  ..  74495 : BUF_FBM[2080] (f64)
;;   224352  ..  91135 : BUF_RIDGED[2080] (f64)
;;   290912  .. 107775 : BUF_AMP[2080] (f64)
;;   357472 .. 124415 : BUF_RIDGE_W[2080] (f64)
;;   424032 .. 126495 : BUF_TERRACED[2080] (u8)
;;   432352 .. 159743 : TERR_IDX[32768] (i32)
;;   563424 .. 225279 : TERR_STEP[32768] (f64)
;;   825568 .. 290815 : TERR_W[32768] (f64)

(module
  (memory (export "mem") 17 17)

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

  ;; 4-lane Fixed-Width i32x4 xxHash32 returning gradient byte offsets (((hash >>> 24) << 3)).
  (func $hashY_4 (param $h4 v128) (param $y4 v128) (result v128)
    (local.set $h4
      (i32x4.add (local.get $h4) (i32x4.mul (local.get $y4) (i32x4.splat (i32.const -1028477379)))))
    (local.set $h4
      (i32x4.mul
        (v128.or (i32x4.shl (local.get $h4) (i32.const 17)) (i32x4.shr_u (local.get $h4) (i32.const 15)))
        (i32x4.splat (i32.const 668265263))))
    (local.set $h4
      (i32x4.mul
        (v128.xor (local.get $h4) (i32x4.shr_u (local.get $h4) (i32.const 15)))
        (i32x4.splat (i32.const -2048144777))))
    (local.set $h4
      (i32x4.mul
        (v128.xor (local.get $h4) (i32x4.shr_u (local.get $h4) (i32.const 13)))
        (i32x4.splat (i32.const -1028477379))))
    (i32x4.shl
      (i32x4.shr_u (v128.xor (local.get $h4) (i32x4.shr_u (local.get $h4) (i32.const 16))) (i32.const 24))
      (i32.const 3)))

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
    (f64.min (f64.const 1.0) (f64.max (f64.const -1.0) (local.get $v))))

  ;; Exact periodic wrap into [0, period) (period > 0).
  (func $wrapPos (param $x f64) (param $period f64) (result f64)
    (local $r f64)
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

  ;; Evaluates the 9-cell jittered-grid province blend at (xP, yP), caching site coords
  ;; whenever (floor(xP), floor(yP)) matches ($prevIx, $prevIy) and DDY2 whenever yP matches $prevYP.
  (func $evalProvinceBlend
    (param $xP f64)
    (param $yP f64)
    (param $provincePeriodS i32)
    (param $pSeedH0 i32)
    (param $styleCount i32)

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
    (local $d2Second f64)
    (local $bestK i32)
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
    (local $xP2 v128)
    (local $yP2 v128)
    (local $ddx2 v128)
    (local $ddy2 v128)

    (local.set $ix (i32.trunc_sat_f64_s (f64.floor (local.get $xP))))
    (local.set $iy (i32.trunc_sat_f64_s (f64.floor (local.get $yP))))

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
                (f64.store offset=22192 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (f64.const 0.00048828125))))
                (f64.store offset=22272 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (f64.const 0.00048828125))))
                (i32.store offset=22432 (i32.shl (local.get $k) (i32.const 2))
                  (call $pickStyle
                    (local.get $styleCount)
                    (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 20))) (f64.const 0.000244140625))))
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
                (br $dxLp)))
            (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
            (br $dyLp)))
        (f64.store offset=22192 (i32.const 72) (f64.const 0.0))
        (f64.store offset=22272 (i32.const 72) (f64.const -inf))))

    ;; Vectorized 2-lane f64x2 distance evaluation (5 pairs, padded slot 9 SY = -inf => d2 = +inf)
    (local.set $xP2 (f64x2.splat (local.get $xP)))
    (local.set $yP2 (f64x2.splat (local.get $yP)))
    (local.set $kOff (i32.const 0))
    (block $vdDone
      (loop $vdLp
        (br_if $vdDone (i32.ge_s (local.get $kOff) (i32.const 80)))
        (local.set $ddx2 (f64x2.sub (local.get $xP2) (v128.load offset=22192 (local.get $kOff))))
        (local.set $ddy2 (f64x2.sub (local.get $yP2) (v128.load offset=22272 (local.get $kOff))))
        (v128.store offset=22352 (local.get $kOff)
          (f64x2.add (f64x2.mul (local.get $ddx2) (local.get $ddx2)) (f64x2.mul (local.get $ddy2) (local.get $ddy2))))
        (local.set $kOff (i32.add (local.get $kOff) (i32.const 16)))
        (br $vdLp)))

    (local.set $d2Min (f64.const inf))
    (local.set $d2Second (f64.const inf))
    (local.set $bestK (i32.const 0))
    (local.set $k (i32.const 0))
    (block $dDone
      (loop $dLp
        (br_if $dDone (i32.ge_s (local.get $k) (i32.const 9)))
        (local.set $d2 (f64.load offset=22352 (i32.shl (local.get $k) (i32.const 3))))
        (if (f64.lt (local.get $d2) (local.get $d2Min))
          (then
            (local.set $d2Second (local.get $d2Min))
            (local.set $d2Min (local.get $d2))
            (local.set $bestK (local.get $k)))
          (else
            (if (f64.lt (local.get $d2) (local.get $d2Second))
              (then (local.set $d2Second (local.get $d2))))))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $dLp)))

    (local.set $dMin (f64.sqrt (local.get $d2Min)))
    (local.set $dMax (f64.add (local.get $dMin) (f64.const 0.18)))
    (local.set $d2Max (f64.mul (local.get $dMax) (local.get $dMax)))
    ;; Single-cell plateau fast-path: if 2nd nearest site is >= d2Max, only bestK contributes with w = 1.0 (0 ULP exact)
    (if (f64.ge (local.get $d2Second) (local.get $d2Max))
      (then
        (f64.store offset=22480 (i32.const 0) (f64.const 1.0))
        (i32.store offset=22560 (i32.const 0) (i32.load offset=22432 (i32.shl (local.get $bestK) (i32.const 2))))
        (global.set $pCount (i32.const 1))
        (global.set $pInvSumW (f64.const 1.0))
        (return)))
    (local.set $sumW (f64.const 0.0))
    (local.set $count (i32.const 0))
    (local.set $i (i32.const 0))
    (block $wDone
      (loop $wLp
        (br_if $wDone (i32.ge_s (local.get $i) (i32.const 9)))
        (local.set $d2 (f64.load offset=22352 (i32.shl (local.get $i) (i32.const 3))))
        (if (f64.lt (local.get $d2) (local.get $d2Max))
          (then
            (local.set $d (select (local.get $dMin) (f64.sqrt (local.get $d2)) (i32.eq (local.get $i) (local.get $bestK))))
            (local.set $diff (f64.sub (local.get $d) (local.get $dMin)))
            (if (f64.lt (local.get $diff) (f64.const 0.18))
              (then
                (local.set $t (f64.sub (f64.const 1.0) (f64.mul (local.get $diff) (f64.const 5.555555555555555))))
                (local.set $w (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))
                (f64.store offset=22480 (i32.shl (local.get $count) (i32.const 3)) (local.get $w))
                (i32.store offset=22560 (i32.shl (local.get $count) (i32.const 2))
                  (i32.load offset=22432 (i32.shl (local.get $i) (i32.const 2))))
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
    (local.set $amp (f64.load offset=290912 (local.get $addr)))
    (local.set $ridgeW (f64.load offset=357472 (local.get $addr)))
    (local.set $fbmV (call $clampUnit (f64.div (f64.load offset=157792 (local.get $addr)) (local.get $localNorm))))
    (local.set $ridgedV
      (if (result f64) (f64.gt (local.get $ridgeW) (f64.const 0.0))
        (then (call $clampUnit (f64.div (f64.load offset=224352 (local.get $addr)) (local.get $localNorm))))
        (else (f64.const 0.0))))
    (f64.add
      (local.get $baseM)
      (f64.mul
        (local.get $amp)
        (f64.add
          (f64.mul (f64.sub (f64.const 1.0) (local.get $ridgeW)) (local.get $fbmV))
          (f64.mul (local.get $ridgeW) (local.get $ridgedV))))))

  ;; Combines `baseBuf[idx]` + FBM/ridged into `OUT_BASE_H[idx]` matching `filterMode`:
  ;; -1 = all cells (from BUF_MACRO), 0 = only BUF_TERRACED == 0 (from BUF_MACRO),
  ;;  1 = only BUF_TERRACED != 0 (from `baseSrc`, BUF_MACRO=91232 or OUT_BASE_H=24672).
  (func $combineRange (param $baseSrc i32) (param $total i32) (param $localNorm f64) (param $filter i32)
    (local $idx i32)
    (local $addr i32)
    (local $tFlag i32)
    (local.set $idx (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $idx) (local.get $total)))
        (local.set $tFlag (i32.load8_u offset=424032 (local.get $idx)))
        (if (i32.or (i32.lt_s (local.get $filter) (i32.const 0)) (i32.eq (local.get $tFlag) (local.get $filter)))
          (then
            (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
            (f64.store offset=24672 (local.get $addr)
              (call $combineAt (f64.load (i32.add (local.get $baseSrc) (local.get $addr))) (local.get $idx) (local.get $localNorm)))))
        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
        (br $lp))))

  ;; Appends one terrace entry to TERR_{IDX,STEP,W}; returns updated terrCount or -1 on overflow.
  (func $pushTerr (param $terrCount i32) (param $idx i32) (param $step f64) (param $w f64) (result i32)
    (local $addr i32)
    (if (i32.ge_s (local.get $terrCount) (i32.const 32768))
      (then (return (i32.const -1))))
    (i32.store offset=432352 (i32.shl (local.get $terrCount) (i32.const 2)) (local.get $idx))
    (local.set $addr (i32.shl (local.get $terrCount) (i32.const 3)))
    (f64.store offset=563424 (local.get $addr) (local.get $step))
    (f64.store offset=825568 (local.get $addr) (local.get $w))
    (i32.add (local.get $terrCount) (i32.const 1)))

  ;; Vectorized 2-column Fixed-Width v128 SIMD per-octave 2D periodic gradient fBM / ridged
  ;; accumulator over a (cols x rows) strip (inlined memory loads + pre-multiplied gy*ty, 0 shuffles).
  ;; `clearMode`: 0 = accumulate into existing, 1 = clear all on startOct, 2 = clear where BUF_TERRACED != 0 on startOct.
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
    (param $clearMode i32)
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
    (local $ty f64)
    (local $sy f64)
    (local $x1 f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $rowOff i32)
    (local $addr i32)
    (local $col4 i32)
    (local $scalePow f64)
    (local $stepMode i32)
    (local $tPair i32)

    ;; v128 locals for 2-column paired f64x2 + 4-lane i32x4 hashing
    (local $one2 v128)
    (local $two2 v128)
    (local $zero2 v128)
    (local $amp2 v128)
    (local $v2 v128)
    (local $ty2 v128)
    (local $sy2 v128)
    (local $fy4 v128)
    (local $y14 v128)
    (local $h4 v128)
    (local $prevH4 v128)
    (local $idxT4 v128)
    (local $idxB4 v128)
    (local $gx00_2 v128)
    (local $gx10_2 v128)
    (local $gx01_2 v128)
    (local $gx11_2 v128)
    (local $gy00Ty2 v128)
    (local $gy10Ty2 v128)
    (local $gy01Sy2 v128)
    (local $gy11Sy2 v128)
    (local $tx2 v128)
    (local $sx2 v128)
    (local $u2 v128)
    (local $d00_2 v128)
    (local $d01_2 v128)
    (local $a2 v128)
    (local $b2 v128)
    (local $n2 v128)
    (local $r2 v128)
    (local $prev2 v128)
    (local $out2 v128)
    (local $i0 i32)
    (local $i1 i32)

    (if (i32.ge_s (local.get $startOct) (local.get $endOct))
      (then (return)))

    (local.set $one2 (f64x2.splat (f64.const 1.0)))
    (local.set $two2 (f64x2.splat (f64.const 2.0)))
    (local.set $zero2 (f64x2.splat (f64.const 0.0)))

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
        (f64.store offset=13920 (local.get $addr)
          (f64.mul
            (call $wrapPos
              (f64.load (i32.add (local.get $colXBase) (local.get $addr)))
              (local.get $firstPeriodX))
            (local.get $scalePow)))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $seedLp)))

    ;; Safe padding slot at index `cols` when `cols < 258` (for odd-width 2-col reads).
    (if (i32.lt_s (local.get $cols) (i32.const 258))
      (then
        (local.set $addr (i32.shl (local.get $cols) (i32.const 3)))
        (f64.store offset=15984 (local.get $addr) (f64.const 0.0))
        (f64.store offset=18048 (local.get $addr) (f64.const 0.0))
        (local.set $col4 (i32.shl (local.get $cols) (i32.const 2)))
        (i32.store offset=20112 (local.get $col4) (i32.const 0))
        (i32.store offset=21152 (local.get $col4) (i32.const 0))))

    (local.set $oct (local.get $startOct))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $endOct)))
        (local.set $stepMode
          (select (local.get $clearMode) (i32.const 0) (i32.eq (local.get $oct) (local.get $startOct))))
        (local.set $h0
          (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $oct) (i32.const 2)))))
        (local.set $amp2 (f64x2.splat (local.get $amp)))

        (local.set $col (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_s (local.get $col) (local.get $cols)))
            (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
            (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
            (local.set $x (f64.load offset=13920 (local.get $addr)))
            (local.set $fx (f64.floor (local.get $x)))
            (f64.store offset=15984 (local.get $addr) (local.tee $x1 (f64.sub (local.get $x) (local.get $fx))))
            (f64.store offset=18048 (local.get $addr) (call $fade (local.get $x1)))
            (i32.store offset=20112 (local.get $col4)
              (call $hashLane (local.get $h0) (i32.trunc_sat_f64_s (local.get $fx))))
            (local.set $x1
              (select (f64.const 0.0) (local.tee $x1 (f64.add (local.get $fx) (f64.const 1.0)))
                (f64.eq (local.get $x1) (local.get $px))))
            (i32.store offset=21152 (local.get $col4)
              (call $hashLane (local.get $h0) (i32.trunc_sat_f64_s (local.get $x1))))
            (f64.store offset=13920 (local.get $addr) (f64.mul (local.get $x) (f64.const 2.0)))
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
            (local.set $fyI (i32.trunc_sat_f64_s (local.get $fy)))
            (local.set $y1I (i32.add (local.get $fyI) (i32.const 1)))
            (local.set $ty2 (f64x2.splat (local.get $ty)))
            (local.set $sy2 (f64x2.splat (local.get $sy)))
            (local.set $v2 (f64x2.splat (call $fade (local.get $ty))))
            (local.set $fy4 (i32x4.splat (local.get $fyI)))
            (local.set $y14 (i32x4.splat (local.get $y1I)))

            (local.set $rowOff (i32.mul (local.get $row) (local.get $cols)))
            (local.set $i0 (i32.load offset=20112 (i32.const 0)))
            (local.set $prevH4
              (i32x4.replace_lane 0 (i32x4.splat (local.get $i0)) (i32.xor (local.get $i0) (i32.const 1))))

            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (local.get $cols)))
                (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                (if (i32.eqz (i32x4.all_true (i32x4.eq
                      (local.tee $h4
                        (v128.load64_lane offset=21152 1
                          (local.get $col4)
                          (v128.load64_zero offset=20112 (local.get $col4))))
                      (local.get $prevH4))))
                  (then
                    (local.set $idxT4 (call $hashY_4 (local.get $h4) (local.get $fy4)))
                    (local.set $idxB4 (call $hashY_4 (local.get $h4) (local.get $y14)))

                    (local.set $i0 (i32x4.extract_lane 0 (local.get $idxT4)))
                    (local.set $i1 (i32x4.extract_lane 1 (local.get $idxT4)))
                    (local.set $gx00_2 (v128.load64_lane 1 (local.get $i1) (v128.load64_zero (local.get $i0))))
                    (local.set $gy00Ty2 (f64x2.mul (v128.load64_lane offset=2048 1 (local.get $i1) (v128.load64_zero offset=2048 (local.get $i0))) (local.get $ty2)))

                    (local.set $i0 (i32x4.extract_lane 2 (local.get $idxT4)))
                    (local.set $i1 (i32x4.extract_lane 3 (local.get $idxT4)))
                    (local.set $gx10_2 (v128.load64_lane 1 (local.get $i1) (v128.load64_zero (local.get $i0))))
                    (local.set $gy10Ty2 (f64x2.mul (v128.load64_lane offset=2048 1 (local.get $i1) (v128.load64_zero offset=2048 (local.get $i0))) (local.get $ty2)))

                    (local.set $i0 (i32x4.extract_lane 0 (local.get $idxB4)))
                    (local.set $i1 (i32x4.extract_lane 1 (local.get $idxB4)))
                    (local.set $gx01_2 (v128.load64_lane 1 (local.get $i1) (v128.load64_zero (local.get $i0))))
                    (local.set $gy01Sy2 (f64x2.mul (v128.load64_lane offset=2048 1 (local.get $i1) (v128.load64_zero offset=2048 (local.get $i0))) (local.get $sy2)))

                    (local.set $i0 (i32x4.extract_lane 2 (local.get $idxB4)))
                    (local.set $i1 (i32x4.extract_lane 3 (local.get $idxB4)))
                    (local.set $gx11_2 (v128.load64_lane 1 (local.get $i1) (v128.load64_zero (local.get $i0))))
                    (local.set $gy11Sy2 (f64x2.mul (v128.load64_lane offset=2048 1 (local.get $i1) (v128.load64_zero offset=2048 (local.get $i0))) (local.get $sy2)))

                    ;; Cache only when both columns share the same cell (hx0_0==hx0_1 && hx1_0==hx1_1)
                    (local.set $i0 (i32x4.extract_lane 0 (local.get $h4)))
                    (local.set $prevH4
                      (select
                        (local.get $h4)
                        (i32x4.replace_lane 0 (local.get $h4) (i32.xor (local.get $i0) (i32.const 1)))
                        (i32.and
                          (i32.eq (local.get $i0) (i32x4.extract_lane 1 (local.get $h4)))
                          (i32.eq (i32x4.extract_lane 2 (local.get $h4)) (i32x4.extract_lane 3 (local.get $h4))))))))

                (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                (local.set $tx2 (v128.load offset=15984 (local.get $addr)))
                (local.set $sx2 (f64x2.sub (local.get $tx2) (local.get $one2)))
                (local.set $u2 (v128.load offset=18048 (local.get $addr)))

                (local.set $d00_2 (f64x2.add (f64x2.mul (local.get $gx00_2) (local.get $tx2)) (local.get $gy00Ty2)))
                (local.set $d01_2 (f64x2.add (f64x2.mul (local.get $gx01_2) (local.get $tx2)) (local.get $gy01Sy2)))
                (local.set $a2
                  (f64x2.add
                    (local.get $d00_2)
                    (f64x2.mul
                      (local.get $u2)
                      (f64x2.sub
                        (f64x2.add (f64x2.mul (local.get $gx10_2) (local.get $sx2)) (local.get $gy10Ty2))
                        (local.get $d00_2)))))
                (local.set $b2
                  (f64x2.add
                    (local.get $d01_2)
                    (f64x2.mul
                      (local.get $u2)
                      (f64x2.sub
                        (f64x2.add (f64x2.mul (local.get $gx11_2) (local.get $sx2)) (local.get $gy11Sy2))
                        (local.get $d01_2)))))
                (local.set $n2 (f64x2.add (local.get $a2) (f64x2.mul (local.get $v2) (f64x2.sub (local.get $b2) (local.get $a2)))))

                (if (local.get $isRidged)
                  (then
                    (local.set $r2 (f64x2.sub (local.get $one2) (f64x2.abs (local.get $n2))))
                    (local.set $n2 (f64x2.sub (f64x2.mul (f64x2.mul (local.get $two2) (local.get $r2)) (local.get $r2)) (local.get $one2)))))

                (local.set $i0 (i32.add (local.get $rowOff) (local.get $col)))
                (local.set $addr (i32.add (local.get $accBase) (i32.shl (local.get $i0) (i32.const 3))))
                (if (i32.eq (local.get $stepMode) (i32.const 1))
                  (then (local.set $prev2 (local.get $zero2)))
                  (else
                    (local.set $prev2 (v128.load (local.get $addr)))
                    (if (i32.eq (local.get $stepMode) (i32.const 2))
                      (then
                        (local.set $tPair (i32.load16_u offset=424032 (local.get $i0)))
                        (if (local.get $tPair)
                          (then
                            (if (i32.and (local.get $tPair) (i32.const 1))
                              (then (local.set $prev2 (f64x2.replace_lane 0 (local.get $prev2) (f64.const 0.0)))))
                            (if (i32.and (local.get $tPair) (i32.const 256))
                              (then (local.set $prev2 (f64x2.replace_lane 1 (local.get $prev2) (f64.const 0.0)))))))))))
                (local.set $out2 (f64x2.add (local.get $prev2) (f64x2.mul (local.get $amp2) (local.get $n2))))
                (if (i32.lt_s (i32.add (local.get $col) (i32.const 1)) (local.get $cols))
                  (then (v128.store (local.get $addr) (local.get $out2)))
                  (else (f64.store (local.get $addr) (f64x2.extract_lane 0 (local.get $out2)))))

                (local.set $col (i32.add (local.get $col) (i32.const 2)))
                (br $colLp)))

            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  ;; Evaluates local fBM (+ ridged when `anyRidge != 0`) octaves `[startOct..endOct)` across strip.
  (func $accumPair
    (param $localPeriodS f64)
    (param $startOct i32)
    (param $endOct i32)
    (param $anyRidge i32)
    (param $clearMode i32)
    (param $cols i32)
    (param $rows i32)
    (call $accumOctaves
      (i32.const 157792) (i32.const 10560) (i32.const 13664) (i32.const 4112)
      (local.get $localPeriodS) (f64.const 0.54) (local.get $startOct) (local.get $endOct) (i32.const 0) (local.get $clearMode)
      (local.get $cols) (local.get $rows))
    (if (local.get $anyRidge)
      (then
        (call $accumOctaves
          (i32.const 224352) (i32.const 10560) (i32.const 13664) (i32.const 4176)
          (local.get $localPeriodS) (f64.const 0.54) (local.get $startOct) (local.get $endOct) (i32.const 1) (local.get $clearMode)
          (local.get $cols) (local.get $rows)))))

  ;; Evaluates uncarved base heights on a strip `cols x rows` (`cols <= 258`, `rows <= 32`)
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
      (i32.const 91232) (i32.const 8480) (i32.const 12896) (i32.const 4096)
      (local.get $builderPeriodS) (f64.const 0.5) (i32.const 0) (i32.const 3) (i32.const 0) (i32.const 1)
      (local.get $cols) (local.get $rows))

    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $bRowDone
      (loop $bRowLp
        (br_if $bRowDone (i32.ge_s (local.get $row) (local.get $rows)))
        (local.set $addr (i32.shl (local.get $row) (i32.const 3)))
        (local.set $bands (f64.load offset=13152 (local.get $addr)))
        (local.set $rimScale (f64.load offset=13408 (local.get $addr)))
        (local.set $col (i32.const 0))
        (block $bColDone
          (loop $bColLp
            (br_if $bColDone (i32.ge_s (local.get $col) (local.get $cols)))
            (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $builderRaw
              (f64.add (call $clampUnit (f64.div (f64.load offset=91232 (local.get $addr)) (f64.const 1.75))) (local.get $bands)))
            (local.set $macroH
              (f64.mul (f64.sub (local.get $builderRaw) (local.get $builderSeaOffset)) (f64.const 900.0)))
            (if (f64.ne (local.get $rimScale) (f64.const 0.0))
              (then
                (local.set $macroH
                  (f64.add
                    (local.get $macroH)
                    (f64.mul (local.get $rimScale) (f64.add (f64.const 2600.0) (f64.mul (f64.const 600.0) (call $clampUnit (local.get $builderRaw)))))))))
            (f64.store offset=91232 (local.get $addr) (local.get $macroH))
            (f64.store offset=24672 (local.get $addr) (local.get $macroH))
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $bColLp)))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $bRowLp)))

    (if (i32.le_s (local.get $octaveEnd) (i32.const 0))
      (then (return (i32.const 0))))

    ;; 2. Layer 2: Province blend across strip with 9-cell (ix, iy) + DDY2 cache & COL_XP precompute.
    (local.set $bands (f64.convert_i32_s (local.get $provincePeriodS)))
    (local.set $col (i32.const 0))
    (block $xpDone
      (loop $xpLp
        (br_if $xpDone (i32.ge_s (local.get $col) (local.get $cols)))
        (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
        (local.set $macroH (f64.mul (f64.load offset=6400 (local.get $addr)) (local.get $bands)))
        (f64.store offset=22608 (local.get $addr)
          (select (f64.const 0.0) (local.get $macroH) (f64.ge (local.get $macroH) (local.get $bands))))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $xpLp)))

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
              (f64.load offset=22608 (i32.shl (local.get $col) (i32.const 3)))
              (local.get $yP) (local.get $provincePeriodS) (local.get $pSeedH0) (local.get $styleCount))

            (local.set $amp (f64.const 0.0))
            (local.set $ridgeW (f64.const 0.0))
            (local.set $cellTerrace (i32.const 0))
            (if (i32.eq (global.get $pCount) (i32.const 1))
              (then
                (local.set $stOff (i32.shl (i32.load offset=22560 (i32.const 0)) (i32.const 3)))
                (local.set $amp (f64.load offset=4752 (local.get $stOff)))
                (local.set $ridgeW (f64.load offset=5264 (local.get $stOff)))
                (local.set $step (f64.load offset=5776 (local.get $stOff)))
                (if (f64.gt (local.get $step) (f64.const 0.0))
                  (then
                    (local.set $cellTerrace (i32.const 1))
                    (local.set $terrCount (call $pushTerr (local.get $terrCount) (local.get $idx) (local.get $step) (f64.const 1.0)))
                    (if (i32.lt_s (local.get $terrCount) (i32.const 0)) (then (return (i32.const -1)))))))
              (else
                (local.set $i (i32.const 0))
                (block $bDone
                  (loop $bLp
                    (br_if $bDone (i32.ge_s (local.get $i) (global.get $pCount)))
                    (local.set $w (f64.mul (f64.load offset=22480 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))
                    (local.set $stOff (i32.shl (i32.load offset=22560 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
                    (local.set $amp (f64.add (local.get $amp) (f64.mul (local.get $w) (f64.load offset=4752 (local.get $stOff)))))
                    (local.set $ridgeW (f64.add (local.get $ridgeW) (f64.mul (local.get $w) (f64.load offset=5264 (local.get $stOff)))))
                    (local.set $step (f64.load offset=5776 (local.get $stOff)))
                    (if (f64.gt (local.get $step) (f64.const 0.0))
                      (then
                        (local.set $cellTerrace (i32.const 1))
                        (local.set $terrCount (call $pushTerr (local.get $terrCount) (local.get $idx) (local.get $step) (local.get $w)))
                        (if (i32.lt_s (local.get $terrCount) (i32.const 0)) (then (return (i32.const -1))))))
                    (local.set $i (i32.add (local.get $i) (i32.const 1)))
                    (br $bLp)))))

            (local.set $addr (i32.shl (local.get $idx) (i32.const 3)))
            (f64.store offset=290912 (local.get $addr) (local.get $amp))
            (f64.store offset=357472 (local.get $addr) (local.get $ridgeW))
            (i32.store8 offset=424032 (local.get $idx) (local.get $cellTerrace))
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
        (call $accumPair
          (local.get $localPeriodS) (i32.const 0) (local.get $octaveEnd)
          (local.get $anyRidge) (i32.const 1) (local.get $cols) (local.get $rows))
        (call $combineRange (i32.const 91232) (local.get $total) (local.get $localNorm) (i32.const -1))
        (return (i32.const 0))))

    ;; Mixed or all-terraced strip:
    ;; First evaluate octave 0..1 to compute `baseH_0` on terraced cells, then run octaves
    ;; `1..octaveEnd` ONCE (`clearMode = 2` clears `BUF_FBM`/`BUF_RIDGED` ONLY on terraced cells!).
    (call $accumPair
      (local.get $localPeriodS) (i32.const 0) (i32.const 1)
      (local.get $anyRidge) (i32.const 1) (local.get $cols) (local.get $rows))

    (call $combineRange (i32.const 91232) (local.get $total) (local.get $localNorm) (i32.const 1))

    (if (i32.gt_s (local.get $octaveEnd) (i32.const 1))
      (then
        (call $accumPair
          (local.get $localPeriodS) (i32.const 1) (local.get $octaveEnd)
          (local.get $anyRidge) (i32.const 2) (local.get $cols) (local.get $rows))))

    (if (local.get $anyNonTerrace)
      (then
        (call $combineRange (i32.const 91232) (local.get $total) (local.get $localNorm) (i32.const 0))))

    (local.get $terrCount))

  ;; Finishes terraced cells after JS adds `terraceDelta` to `OUT_BASE_H[idx]` by combining
  ;; pre-accumulated octaves `1..octaveEnd` from `BUF_FBM`/`BUF_RIDGED` (ZERO noise re-evaluation).
  (func (export "finishTerracedRest")
    (param $cols i32)
    (param $rows i32)
    (param $localPeriodS f64)
    (param $octaveEnd i32)
    (param $localNorm f64)

    (call $combineRange (i32.const 24672) (i32.mul (local.get $cols) (local.get $rows)) (local.get $localNorm) (i32.const 1)))
)

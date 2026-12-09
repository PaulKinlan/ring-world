;; Hand-written WebAssembly Text (WAT) Glacial-Icecap tile heightfield & material kernel
;; for @arcward/worldgen (`glacial-icecap-v1`, Paul Request #13, Refs #736, #2219).
;;
;; Strictly <= 4,096 bytes compiled with zero WASM imports and static 2-page linear memory
;; (131,072 bytes, zero memory.grow), so `new WebAssembly.Module(bytes)` and
;; `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
;; and Node without async public APIs.
;;
;; Key bit-exact (0 ULP) accelerations over pure-TS per-cell evaluation:
;;   1. Separable per-octave noise pass (`$accumField`) shared across macro (`builderSeed`),
;;      local snow drift (`fbmSeed`), and nunatak massif ridge (`ridgedSeed` 1-oct): 67x
;;      column prep + register-cached cell gradients across same-cell spans.
;;   2. Zero-hazard static 2-page buffer reuse: `OUT_HEIGHTS` (`f32`) overlays `BUF_C` at
;;      `91136 + 4*idx < 91136 + 8*idx` (strictly behind `f64` reads of `massifRidge`).
;;   3. Exact `$floorMod1` matching `@arcward/core` `floorMod(a, 1)`.
;;
;; Memory layout (2 pages = 131,072 bytes):
;;   0      ..  2047 : GX[256] (f64)
;;   2048   ..  4095 : GY[256] (f64)
;;   4096   ..  4223 : OCT_H0_BUILDER[32] (i32)
;;   4224   ..  4351 : OCT_H0_FBM[32] (i32)
;;   4352   ..  4479 : OCT_H0_NUNATAK[32] (i32)
;;   4480   ..  4495 : OUT_MINMAX[2] (f64: [0]=minH, [1]=maxH)
;;   4544   ..  5079 : COL_SNORM[67] (f64)
;;   5080   ..  5615 : COL_MACRO_X[67] (f64)
;;   5616   ..  6151 : COL_LX[67] (f64)
;;   6152   ..  6687 : COL_NX[67] (f64)
;;   6688   ..  7223 : ROW_ABSU[67] (f64)
;;   7224   ..  7759 : ROW_MACRO_Y[67] (f64)
;;   7760   ..  8295 : ROW_LY[67] (f64)
;;   8296   ..  8831 : ROW_NY[67] (f64)
;;   8832   ..  9367 : ROW_DOME_PROFILE[67] (f64)
;;   9368   ..  9903 : ROW_OUTLET_WARP[67] (f64)
;;   9904   .. 10439 : ROW_OUTLET_REACH[67] (f64)
;;   10440  .. 10975 : SCR_X_CUR[67] (f64)
;;   10976  .. 11511 : SCR_TX[67] (f64)
;;   11512  .. 12047 : SCR_U[67] (f64)
;;   12048  .. 12315 : SCR_FX[67] (i32)
;;   12316  .. 12583 : SCR_X1[67] (i32)
;;   12584  .. 12851 : SCR_HX0[67] (i32)
;;   12852  .. 13119 : SCR_HX1[67] (i32)
;;   13120  .. 17344 : OUT_MAT[4225] (u8)
;;   17408  .. 53319 : BUF_A[4489] (f64: macroFbm)
;;   54272  .. 90183 : BUF_B[4489] (f64: fbmLocal)
;;   91136  ..127047 : BUF_C[4489] (f64: massifRidge) / OUT_HEIGHTS[4489] (f32: 91136..109091)

(module
  (memory (export "mem") 2)

  ;; xxHash32 lane update matching @arcward/noise bit-for-bit.
  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17))
      (i32.const 668265263)))

  ;; xxHash32 final lane + avalanche matching @arcward/noise bit-for-bit.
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

  ;; Gradient table byte offset `(hashY(hx, y) >>> 24) * 8`.
  (func $gIdx (param $hx i32) (param $y i32) (result i32)
    (i32.shl (i32.shr_u (call $hashY (local.get $hx) (local.get $y)) (i32.const 24)) (i32.const 3)))

  ;; Quintic fade 6t^5 - 15t^4 + 10t^3 matching packages/noise/src/lattice.ts fade.
  (func $fade (param $t f64) (result f64)
    (f64.mul
      (f64.mul (f64.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64.add
        (f64.mul (local.get $t) (f64.sub (f64.mul (local.get $t) (f64.const 6.0)) (f64.const 15.0)))
        (f64.const 10.0))))

  ;; Clamp f64 to [-1, 1] matching packages/noise/src/lattice.ts clampUnit.
  (func $clampUnit (param $v f64) (result f64)
    (if (f64.lt (local.get $v) (f64.const -1.0))
      (then (return (f64.const -1.0))))
    (if (f64.gt (local.get $v) (f64.const 1.0))
      (then (return (f64.const 1.0))))
    (local.get $v))

  ;; Hermite smoothstep matching @arcward/detmath smoothstep for finite inputs.
  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0))))
    (if (f64.lt (local.get $t) (f64.const 0.0))
      (then (return (f64.const 0.0))))
    (if (f64.gt (local.get $t) (f64.const 1.0))
      (then (return (f64.const 1.0))))
    (f64.mul (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  ;; Exact floorMod(a, 1) matching @arcward/core coords.ts bit-for-bit.
  (func $floorMod1 (param $a f64) (result f64)
    (local $r f64)
    (local.set $r (f64.sub (local.get $a) (f64.trunc (local.get $a))))
    (if (f64.eq (local.get $r) (f64.const 0.0))
      (then (return (f64.const 0.0))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $r (f64.add (local.get $r) (f64.const 1.0)))
        (if (f64.ge (local.get $r) (f64.const 1.0))
          (then (return (f64.const 0.0))))))
    (local.get $r))

  ;; Exact periodic wrap into [0, period) when period > 0 matching lattice.ts wrap.
  (func $wrapPos (param $x f64) (param $period f64) (result f64)
    (local $r f64)
    (local $zero f64)
    (local.set $zero (f64.const 0.0))
    (if (i32.or
          (f64.eq (local.get $period) (local.get $zero))
          (i32.and (f64.ge (local.get $x) (local.get $zero)) (f64.lt (local.get $x) (local.get $period))))
      (then (return (f64.add (local.get $x) (local.get $zero)))))
    (local.set $r
      (f64.sub (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $period))) (local.get $period))))
    (if (f64.lt (local.get $r) (local.get $zero))
      (then (local.set $r (f64.add (local.get $r) (local.get $period)))))
    (if (f64.ge (local.get $r) (local.get $period))
      (then (local.set $r (f64.sub (local.get $r) (local.get $period)))))
    (f64.add (local.get $r) (local.get $zero)))

  ;; Separable 2D periodic gradient noise over 67x67 (`colXBase[col]`, `rowYBase[row]`).
  ;; isRidged == 0: fbm2 raw sum -> outBase; isRidged != 0: ridged2 raw sum -> outBase.
  (func $accumField
    (param $h0Base i32)
    (param $colXBase i32)
    (param $rowYBase i32)
    (param $outBase i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $octCount i32)
    (param $isRidged i32)

    (local $oct i32)
    (local $col i32)
    (local $row i32)
    (local $amp f64)
    (local $px f64)
    (local $scalePow f64)
    (local $zero f64)
    (local $one f64)
    (local $two f64)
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
    (local $fxI i32)
    (local $x1I i32)
    (local $fyI i32)
    (local $y1I i32)
    (local $hasPrev i32)
    (local $prevFxI i32)
    (local $prevX1I i32)
    (local $u f64)
    (local $v f64)
    (local $hx0 i32)
    (local $hx1 i32)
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
    (local $isFirst i32)

    (if (i32.le_s (local.get $octCount) (i32.const 0))
      (then (return)))

    (local.set $zero (f64.const 0.0))
    (local.set $one (f64.const 1.0))
    (local.set $two (f64.const 2.0))

    (local.set $col (i32.const 0))
    (block $seedDone
      (loop $seedLp
        (br_if $seedDone (i32.ge_s (local.get $col) (i32.const 67)))
        (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
        (f64.store offset=10440 (local.get $addr)
          (call $wrapPos
            (f64.load (i32.add (local.get $colXBase) (local.get $addr)))
            (local.get $firstPeriodX)))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $seedLp)))

    (local.set $amp (local.get $one))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (local.get $one))
    (local.set $oct (i32.const 0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $octCount)))
        (local.set $isFirst (i32.eqz (local.get $oct)))
        (local.set $h0 (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $oct) (i32.const 2)))))

        (local.set $col (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
            (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
            (local.set $x (f64.load offset=10440 (local.get $addr)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $x1 (f64.add (local.get $fx) (local.get $one)))
            (if (f64.eq (local.get $x1) (local.get $px))
              (then (local.set $x1 (local.get $zero))))
            (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
            (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
            (f64.store offset=10976 (local.get $addr) (local.get $tx))
            (f64.store offset=11512 (local.get $addr) (call $fade (local.get $tx)))
            (i32.store offset=12048 (local.get $col4) (local.get $fxI))
            (i32.store offset=12316 (local.get $col4) (local.get $x1I))
            (i32.store offset=12584 (local.get $col4) (call $hashLane (local.get $h0) (local.get $fxI)))
            (i32.store offset=12852 (local.get $col4) (call $hashLane (local.get $h0) (local.get $x1I)))
            (f64.store offset=10440 (local.get $addr) (f64.mul (local.get $x) (local.get $two)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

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
            (local.set $sy (f64.sub (local.get $ty) (local.get $one)))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (local.get $one)))))
            (local.set $v (call $fade (local.get $ty)))

            (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))
            (local.set $hasPrev (i32.const 0))
            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                (local.set $fxI (i32.load offset=12048 (local.get $col4)))
                (local.set $x1I (i32.load offset=12316 (local.get $col4)))
                (if (i32.or (i32.eqz (local.get $hasPrev))
                      (i32.or (i32.ne (local.get $fxI) (local.get $prevFxI))
                        (i32.ne (local.get $x1I) (local.get $prevX1I))))
                  (then
                    (local.set $hasPrev (i32.const 1))
                    (local.set $prevFxI (local.get $fxI))
                    (local.set $prevX1I (local.get $x1I))
                    (local.set $hx0 (i32.load offset=12584 (local.get $col4)))
                    (local.set $hx1 (i32.load offset=12852 (local.get $col4)))
                    (local.set $i00 (call $gIdx (local.get $hx0) (local.get $fyI)))
                    (local.set $i10 (call $gIdx (local.get $hx1) (local.get $fyI)))
                    (local.set $i01 (call $gIdx (local.get $hx0) (local.get $y1I)))
                    (local.set $i11 (call $gIdx (local.get $hx1) (local.get $y1I)))
                    (local.set $gx00 (f64.load (local.get $i00)))
                    (local.set $gx10 (f64.load (local.get $i10)))
                    (local.set $gx01 (f64.load (local.get $i01)))
                    (local.set $gx11 (f64.load (local.get $i11)))
                    (local.set $gy00Ty (f64.mul (f64.load offset=2048 (local.get $i00)) (local.get $ty)))
                    (local.set $gy10Ty (f64.mul (f64.load offset=2048 (local.get $i10)) (local.get $ty)))
                    (local.set $gy01Sy (f64.mul (f64.load offset=2048 (local.get $i01)) (local.get $sy)))
                    (local.set $gy11Sy (f64.mul (f64.load offset=2048 (local.get $i11)) (local.get $sy)))))

                (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                (local.set $tx (f64.load offset=10976 (local.get $addr)))
                (local.set $sx (f64.sub (local.get $tx) (local.get $one)))
                (local.set $u (f64.load offset=11512 (local.get $addr)))

                (local.set $d00 (f64.add (f64.mul (local.get $gx00) (local.get $tx)) (local.get $gy00Ty)))
                (local.set $d10 (f64.add (f64.mul (local.get $gx10) (local.get $sx)) (local.get $gy10Ty)))
                (local.set $d01 (f64.add (f64.mul (local.get $gx01) (local.get $tx)) (local.get $gy01Sy)))
                (local.set $d11 (f64.add (f64.mul (local.get $gx11) (local.get $sx)) (local.get $gy11Sy)))
                (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
                (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
                (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))
                (if (local.get $isRidged)
                  (then
                    (local.set $r (f64.sub (local.get $one) (f64.abs (local.get $n))))
                    (local.set $n (f64.sub (f64.mul (f64.mul (local.get $two) (local.get $r)) (local.get $r)) (local.get $one)))))

                (local.set $addr
                  (i32.add (local.get $outBase) (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3))))
                (f64.store (local.get $addr)
                  (f64.add
                    (if (result f64) (local.get $isFirst)
                      (then (local.get $zero))
                      (else (f64.load (local.get $addr))))
                    (f64.mul (local.get $amp) (local.get $n))))

                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $colLp)))

            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (local.get $two)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (local.get $two)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  ;; Evaluates a complete 67x67 glacial-icecap-v1 tile heightfield (f32 -> OUT_HEIGHTS@91136),
  ;; minH/maxH (-> OUT_MINMAX@4480), and 65x65 material grid (u8 -> OUT_MAT@13120).
  (func (export "evalGlacialIcecapTile")
    (param $builderPeriodS f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $builderNorm f64)
    (param $localPeriodS f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $localNorm f64)
    (param $nunatakPeriodS f64)
    (param $amp f64)
    (param $outlets f64)
    (param $idWater i32)
    (param $idSand i32)
    (param $idRock i32)
    (param $idSnow i32)

    (local $idx i32)
    (local $addr8 i32)
    (local $row i32)
    (local $col i32)
    (local $row8 i32)
    (local $col8 i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $mOff i32)
    (local $mat i32)
    (local $one f64)
    (local $bayFloorH f64)
    (local $absU f64)
    (local $domeProfile f64)
    (local $rowOutletWarp f64)
    (local $outletReach f64)
    (local $sNorm f64)
    (local $macroFbm f64)
    (local $coastalBay f64)
    (local $outletPhase f64)
    (local $outletDist f64)
    (local $outletMask f64)
    (local $snowDriftH f64)
    (local $massifRidge f64)
    (local $nunatakSignal f64)
    (local $nunatakMask f64)
    (local $nunatakSpireH f64)
    (local $iceDomeH f64)
    (local $outletFloorH f64)
    (local $cutA f64)
    (local $cutMask f64)
    (local $h f64)
    (local $minH f64)
    (local $maxH f64)

    ;; Phase 1: Macro builder fbm -> BUF_A@17408; local fbm -> BUF_B@54272; nunatak ridged -> BUF_C@91136.
    (call $accumField (i32.const 4096) (i32.const 5080) (i32.const 7224) (i32.const 17408)
      (local.get $builderPeriodS) (local.get $builderGain) (local.get $builderOct) (i32.const 0))
    (if (i32.gt_s (local.get $localOct) (i32.const 0))
      (then
        (call $accumField (i32.const 4224) (i32.const 5616) (i32.const 7760) (i32.const 54272)
          (local.get $localPeriodS) (local.get $localGain) (local.get $localOct) (i32.const 0))
        (call $accumField (i32.const 4352) (i32.const 6152) (i32.const 8296) (i32.const 91136)
          (local.get $nunatakPeriodS) (f64.const 0.5) (i32.const 1) (i32.const 1))))

    ;; Phase 2: Combine ice dome, nunataks, outlet valleys, bay shelf -> OUT_HEIGHTS@91136 + OUT_MAT@13120.
    (local.set $one (f64.const 1.0))
    (local.set $bayFloorH (f64.mul (f64.const -0.26) (local.get $amp)))
    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))

    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $rowDone
      (loop $rowLp
        (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $row8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $absU (f64.load offset=6688 (local.get $row8)))
        (local.set $domeProfile (f64.load offset=8832 (local.get $row8)))
        (local.set $rowOutletWarp (f64.load offset=9368 (local.get $row8)))
        (local.set $outletReach (f64.load offset=9904 (local.get $row8)))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $mOff (i32.mul (local.get $mRow) (i32.const 65)))

        (local.set $col (i32.const 0))
        (block $colDone
          (loop $colLp
            (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $addr8 (i32.shl (local.get $idx) (i32.const 3)))

            (local.set $sNorm (f64.load offset=4544 (local.get $col8)))
            (local.set $macroFbm
              (call $clampUnit (f64.div (f64.load offset=17408 (local.get $addr8)) (local.get $builderNorm))))
            (local.set $coastalBay
              (call $smoothstep (f64.const 0.76) (f64.const 0.96)
                (f64.add (local.get $absU) (f64.mul (local.get $macroFbm) (f64.const 0.14)))))
            (local.set $outletPhase
              (call $floorMod1
                (f64.add
                  (f64.add (f64.mul (local.get $sNorm) (local.get $outlets)) (local.get $rowOutletWarp))
                  (f64.mul (f64.const 0.25) (local.get $macroFbm)))))
            (local.set $outletDist (f64.mul (f64.abs (f64.sub (local.get $outletPhase) (f64.const 0.5))) (f64.const 2.0)))
            (local.set $outletMask
              (f64.mul
                (f64.sub (local.get $one) (call $smoothstep (f64.const 0.06) (f64.const 0.24) (local.get $outletDist)))
                (local.get $outletReach)))

            (if (i32.gt_s (local.get $localOct) (i32.const 0))
              (then
                (local.set $snowDriftH
                  (f64.mul
                    (f64.mul
                      (call $clampUnit (f64.div (f64.load offset=54272 (local.get $addr8)) (local.get $localNorm)))
                      (local.get $amp))
                    (f64.const 0.08)))
                (local.set $massifRidge (call $clampUnit (f64.load offset=91136 (local.get $addr8)))))
              (else
                (local.set $snowDriftH (f64.const 0.0))
                (local.set $massifRidge (f64.const 0.35))))

            (local.set $nunatakSignal
              (f64.add
                (f64.mul (local.get $massifRidge) (f64.const 0.65))
                (f64.mul (f64.add (f64.mul (local.get $macroFbm) (f64.const 0.5)) (f64.const 0.5)) (f64.const 0.35))))
            (local.set $nunatakMask
              (f64.mul
                (f64.mul
                  (call $smoothstep (f64.const 0.48) (f64.const 0.92) (local.get $nunatakSignal))
                  (f64.sub (local.get $one) (local.get $outletMask)))
                (f64.sub (local.get $one) (f64.mul (local.get $coastalBay) (f64.const 0.8)))))
            (local.set $nunatakSpireH
              (f64.add
                (f64.mul
                  (f64.mul
                    (f64.mul (local.get $nunatakMask)
                      (f64.add (f64.const 0.65) (f64.mul (f64.const 0.35) (local.get $nunatakMask))))
                    (local.get $amp))
                  (f64.const 0.44))
                (f64.mul (f64.mul (local.get $nunatakMask) (local.get $snowDriftH)) (f64.const 0.4))))

            (local.set $iceDomeH
              (f64.add
                (f64.mul
                  (f64.add
                    (f64.add (f64.const 0.18) (f64.mul (f64.const 0.44) (local.get $domeProfile)))
                    (f64.mul (local.get $macroFbm) (f64.const 0.14)))
                  (local.get $amp))
                (local.get $snowDriftH)))
            (local.set $outletFloorH
              (f64.add (f64.mul (f64.const -0.18) (local.get $amp)) (f64.mul (local.get $snowDriftH) (f64.const 0.25))))
            (local.set $cutA (f64.mul (local.get $outletMask) (f64.const 0.88)))
            (local.set $cutMask
              (if (result f64) (f64.gt (local.get $cutA) (local.get $coastalBay))
                (then (local.get $cutA))
                (else (local.get $coastalBay))))
            (local.set $h
              (f64.add
                (f64.mul (f64.add (local.get $iceDomeH) (local.get $nunatakSpireH))
                  (f64.sub (local.get $one) (local.get $cutMask)))
                (f64.mul
                  (f64.add
                    (f64.mul (local.get $outletFloorH) (f64.sub (local.get $one) (local.get $coastalBay)))
                    (f64.mul (local.get $bayFloorH) (local.get $coastalBay)))
                  (local.get $cutMask))))

            (f32.store offset=91136 (i32.shl (local.get $idx) (i32.const 2)) (f32.demote_f64 (local.get $h)))
            (if (f64.lt (local.get $h) (local.get $minH))
              (then (local.set $minH (local.get $h))))
            (if (f64.gt (local.get $h) (local.get $maxH))
              (then (local.set $maxH (local.get $h))))

            (local.set $mCol (i32.sub (local.get $col) (i32.const 1)))
            (if (i32.and (i32.lt_u (local.get $mRow) (i32.const 65)) (i32.lt_u (local.get $mCol) (i32.const 65)))
              (then
                (block $matDone
                  (if (f64.le (local.get $h) (f64.const 0.0))
                    (then (local.set $mat (local.get $idWater)) (br $matDone)))
                  (if (f64.gt (local.get $nunatakMask) (f64.const 0.32))
                    (then (local.set $mat (local.get $idRock)) (br $matDone)))
                  (if (i32.and (f64.lt (local.get $h) (f64.const 3.5)) (f64.gt (local.get $outletMask) (f64.const 0.25)))
                    (then (local.set $mat (local.get $idSand)) (br $matDone)))
                  (if (i32.and (f64.gt (local.get $outletMask) (f64.const 0.48)) (f64.lt (local.get $h) (f64.const 36.0)))
                    (then (local.set $mat (local.get $idRock)) (br $matDone)))
                  (local.set $mat (local.get $idSnow)))
                (i32.store8 offset=13120 (i32.add (local.get $mOff) (local.get $mCol)) (local.get $mat))))

            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colLp)))

        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rowLp)))

    (f64.store offset=4480 (i32.const 0) (local.get $minH))
    (f64.store offset=4488 (i32.const 0) (local.get $maxH)))
)

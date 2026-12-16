;; Hand-written WebAssembly Text (WAT) O'Neill cylinder tile heightfield & material kernel
;; for @arcward/worldgen (`oneill-habitat-v1` and `oneill-banded-v1`, issue #2562, Refs #736).
;;
;; Strictly <= 4,096 bytes compiled with zero WASM imports so `new WebAssembly.Module(bytes)`
;; and `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
;; and Node without async public APIs.
;;
;; Key bit-exact (0 ULP) accelerations over pure-TS per-cell evaluation:
;;   1. Separable per-octave noise loops: column wrap/floor/hashLane/quintic-u run 67x per
;;      octave (instead of 4,489x), row floor/quintic-v run 67x per octave (instead of 4,489x),
;;      and register-cached cell gradients skip hashY + GX/GY loads across same-cell spans.
;;   2. Fused dual-field local octave pass (`fbm2` + `ridged2`) shares coordinate prep, row
;;      floor/fade, and cell-boundary gradient cache checks across hills and ridges.
;;   3. Window-column mask (`COL_WIN`) skips all macro and local noise octaves on glazing columns.
;;   4. Single-pass height combination, f32 rounding + minH/maxH tracking, and material classification.
;;
;; Memory layout (3 pages = 196,608 bytes):
;;   0      ..  2047 : GX[256] (f64)
;;   2048   ..  4095 : GY[256] (f64)
;;   4096   ..  4223 : OCT_H0_BUILDER[32] (i32)
;;   4224   ..  4351 : OCT_H0_FBM[32] (i32)
;;   4352   ..  4479 : OCT_H0_RIDGED[32] (i32)
;;   4480   ..  4495 : OUT_MINMAX[2] (f64: [0]=minH, [1]=maxH)
;;   4544   ..  5079 : COL_MACRO_X[67] (f64)
;;   5080   ..  5615 : COL_LX[67] (f64)
;;   5616   ..  6151 : COL_STREAM_B[67] (f64)
;;   6152   ..  6687 : COL_WIN_BASE[67] (f64)
;;   6688   ..  7223 : COL_SHOULDER_T[67] (f64)
;;   7224   ..  7759 : COL_SHOULDER_SHELF[67] (f64)
;;   7760   ..  7826 : COL_WIN[67] (u8)
;;   7828   ..  7894 : COL_EDGE_CLASS[67] (u8)
;;   7936   ..  8471 : ROW_UNORM[67] (f64)
;;   8472   ..  9007 : ROW_MACRO_Y[67] (f64)
;;   9008   ..  9543 : ROW_LY[67] (f64)
;;   9544   .. 10079 : ROW_BASE_H[67] (f64)
;;   10080  .. 10615 : ROW_STREAM_A[67] (f64)
;;   10616  .. 11151 : ROW_WIN_SILL[67] (f64)
;;   11200  .. 11735 : SCR_X_CUR[67] (f64)
;;   11736  .. 12271 : SCR_TX[67] (f64)
;;   12272  .. 12807 : SCR_U[67] (f64)
;;   12808  .. 13075 : SCR_FX[67] (i32)
;;   13076  .. 13343 : SCR_X1[67] (i32)
;;   13344  .. 13611 : SCR_HX0_A[67] (i32)
;;   13612  .. 13879 : SCR_HX1_A[67] (i32)
;;   13880  .. 14147 : SCR_HX0_B[67] (i32)
;;   14148  .. 14415 : SCR_HX1_B[67] (i32)
;;   16384  .. 52295 : BUF_MACRO[4489] (f64)
;;   53248  .. 89159 : BUF_HILLS[4489] (f64)
;;   90112  ..126023 : BUF_RIDGES[4489] (f64)
;;   126976 ..144931 : OUT_HEIGHTS[4489] (f32)
;;   145408 ..149632 : OUT_MAT[4225] (u8)

(module
  (memory (export "mem") 3 3)

  ;; xxHash32 lane update matching packages/noise/src/hash.ts bit-for-bit.
  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17))
      (i32.const 668265263)))

  ;; 4-lane fixed-width SIMD xxHash32 final lane + avalanche returning 4 x (byte gradient idx) [i00, i10, i01, i11].
  (func $hashY4 (param $hx4 v128) (param $y4 v128) (result v128)
    (local $h v128)
    (local.set $h (i32x4.add (local.get $hx4) (i32x4.mul (local.get $y4) (i32x4.splat (i32.const -1028477379)))))
    (local.set $h (i32x4.mul (v128.or (i32x4.shl (local.get $h) (i32.const 17)) (i32x4.shr_u (local.get $h) (i32.const 15))) (i32x4.splat (i32.const 668265263))))
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 15))) (i32x4.splat (i32.const -2048144777))))
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13))) (i32x4.splat (i32.const -1028477379))))
    (i32x4.shl (i32x4.shr_u (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16))) (i32.const 24)) (i32.const 3)))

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

  ;; Hermite smoothstep matching @arcward/detmath smoothstep for finite inputs.
  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (f64.div
        (f64.sub (local.get $x) (local.get $e0))
        (f64.sub (local.get $e1) (local.get $e0))))
    (if (f64.lt (local.get $t) (f64.const 0.0))
      (then (local.set $t (f64.const 0.0)))
      (else
        (if (f64.gt (local.get $t) (f64.const 1.0))
          (then (local.set $t (f64.const 1.0))))))
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  ;; Exact periodic wrap into [0, period) when period > 0 matching lattice.ts wrap.
  (func $wrapPos (param $x f64) (param $period f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $period) (f64.const 0.0))
      (then (return (f64.add (local.get $x) (f64.const 0.0)))))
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

  ;; Separable macro 2D periodic gradient fBM accumulator over 67x67 (skipping COL_WIN != 0).
  (func $accumMacro
    (param $h0Base i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $octCount i32)

    (local $oct i32)
    (local $col i32)
    (local $row i32)
    (local $amp f64)
    (local $px f64)
    (local $scalePow f64)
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
    (local $n f64)
    (local $rowOff i32)
    (local $addr i32)
    (local $col4 i32)
    (local $isFirst i32)
    (local $yVec v128) (local $idxVec v128)
    (local $gx00 f64) (local $gx10 f64) (local $gx01 f64) (local $gx11 f64)
    (local $gy00Ty f64) (local $gy10Ty f64) (local $gy01Sy f64) (local $gy11Sy f64)
    (local $d00 f64) (local $d01 f64) (local $a f64) (local $b f64)
    (local $one2 v128) (local $amp2 v128) (local $v2 v128)
    (local $tx2 v128) (local $sx2 v128) (local $u2 v128) (local $n2 v128)
    (local $d00_2 v128) (local $d01_2 v128) (local $a2 v128) (local $b2 v128)
    (local $gx00_2 v128) (local $gx10_2 v128) (local $gx01_2 v128) (local $gx11_2 v128)
    (local $gy00Ty2 v128) (local $gy10Ty2 v128) (local $gy01Sy2 v128) (local $gy11Sy2 v128)

    (if (i32.le_s (local.get $octCount) (i32.const 0))
      (then (return)))
    (local.set $one2 (f64x2.splat (f64.const 1.0)))

    (local.set $col (i32.const 0))
    (block $seedDone
      (loop $seedLp
        (br_if $seedDone (i32.ge_s (local.get $col) (i32.const 67)))
        (if (i32.eqz (i32.load8_u offset=7760 (local.get $col)))
          (then
            (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
            (f64.store offset=11200 (local.get $addr)
              (call $wrapPos
                (f64.load offset=4544 (local.get $addr))
                (local.get $firstPeriodX)))))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $seedLp)))

    (local.set $amp (f64.const 1.0))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (f64.const 1.0))
    (local.set $oct (i32.const 0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $octCount)))
        (local.set $isFirst (i32.eqz (local.get $oct)))
        (local.set $amp2 (f64x2.splat (local.get $amp)))
        (local.set $h0
          (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $oct) (i32.const 2)))))

        (local.set $col (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (if (i32.eqz (i32.load8_u offset=7760 (local.get $col)))
              (then
                (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                (local.set $x (f64.load offset=11200 (local.get $addr)))
                (local.set $fx (f64.floor (local.get $x)))
                (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
                (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
                (if (f64.eq (local.get $x1) (local.get $px))
                  (then (local.set $x1 (f64.const 0.0))))
                (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
                (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
                (f64.store offset=11736 (local.get $addr) (local.get $tx))
                (f64.store offset=12272 (local.get $addr) (call $fade (local.get $tx)))
                (i32.store offset=12808 (local.get $col4) (local.get $fxI))
                (i32.store offset=13076 (local.get $col4) (local.get $x1I))
                (i32.store offset=13344 (local.get $col4) (call $hashLane (local.get $h0) (local.get $fxI)))
                (i32.store offset=13612 (local.get $col4) (call $hashLane (local.get $h0) (local.get $x1I)))
                (f64.store offset=11200 (local.get $addr) (f64.mul (local.get $x) (f64.const 2.0)))))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y
              (f64.mul
                (f64.load offset=8472 (i32.shl (local.get $row) (i32.const 3)))
                (local.get $scalePow)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
            (local.set $yVec (i32x4.replace_lane 2 (i32x4.replace_lane 3 (i32x4.splat (local.get $fyI)) (local.get $y1I)) (local.get $y1I)))
            (local.set $v (call $fade (local.get $ty)))
            (local.set $v2 (f64x2.splat (local.get $v)))

            (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))
            (local.set $hasPrev (i32.const 0))
            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (if (i32.eqz (i32.load8_u offset=7760 (local.get $col)))
                  (then
                    (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                    (local.set $fxI (i32.load offset=12808 (local.get $col4)))
                    (local.set $x1I (i32.load offset=13076 (local.get $col4)))
                    (if (i32.or
                          (i32.eqz (local.get $hasPrev))
                          (i32.or
                            (i32.ne (local.get $fxI) (local.get $prevFxI))
                            (i32.ne (local.get $x1I) (local.get $prevX1I))))
                      (then
                        (local.set $hasPrev (i32.const 1))
                        (local.set $prevFxI (local.get $fxI))
                        (local.set $prevX1I (local.get $x1I))
                        (local.set $hx0 (i32.load offset=13344 (local.get $col4)))
                        (local.set $hx1 (i32.load offset=13612 (local.get $col4)))
                        (local.set $idxVec
                          (call $hashY4
                            (i32x4.replace_lane 1 (i32x4.replace_lane 3 (i32x4.splat (local.get $hx0)) (local.get $hx1)) (local.get $hx1))
                            (local.get $yVec)))
                        (local.set $i00 (i32x4.extract_lane 0 (local.get $idxVec)))
                        (local.set $i10 (i32x4.extract_lane 1 (local.get $idxVec)))
                        (local.set $i01 (i32x4.extract_lane 2 (local.get $idxVec)))
                        (local.set $i11 (i32x4.extract_lane 3 (local.get $idxVec)))
                        (local.set $gx00 (f64.load (local.get $i00)))
                        (local.set $gx10 (f64.load (local.get $i10)))
                        (local.set $gx01 (f64.load (local.get $i01)))
                        (local.set $gx11 (f64.load (local.get $i11)))
                        (local.set $gy00Ty (f64.mul (f64.load offset=2048 (local.get $i00)) (local.get $ty)))
                        (local.set $gy10Ty (f64.mul (f64.load offset=2048 (local.get $i10)) (local.get $ty)))
                        (local.set $gy01Sy (f64.mul (f64.load offset=2048 (local.get $i01)) (local.get $sy)))
                        (local.set $gy11Sy (f64.mul (f64.load offset=2048 (local.get $i11)) (local.get $sy)))
                        (local.set $gx00_2 (f64x2.splat (local.get $gx00)))
                        (local.set $gx10_2 (f64x2.splat (local.get $gx10)))
                        (local.set $gx01_2 (f64x2.splat (local.get $gx01)))
                        (local.set $gx11_2 (f64x2.splat (local.get $gx11)))
                        (local.set $gy00Ty2 (f64x2.splat (local.get $gy00Ty)))
                        (local.set $gy10Ty2 (f64x2.splat (local.get $gy10Ty)))
                        (local.set $gy01Sy2 (f64x2.splat (local.get $gy01Sy)))
                        (local.set $gy11Sy2 (f64x2.splat (local.get $gy11Sy)))))

                    (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                    (if (i32.and
                          (i32.and (i32.lt_s (local.get $col) (i32.const 66))
                                   (i32.eqz (i32.load16_u offset=7760 (local.get $col))))
                          (i32.and
                            (i32.eq (i32.load offset=12812 (local.get $col4)) (local.get $prevFxI))
                            (i32.eq (i32.load offset=13080 (local.get $col4)) (local.get $prevX1I))))
                      (then
                        (local.set $tx2 (v128.load offset=11736 (local.get $addr)))
                        (local.set $sx2 (f64x2.sub (local.get $tx2) (local.get $one2)))
                        (local.set $u2 (v128.load offset=12272 (local.get $addr)))
                        (local.set $d00_2 (f64x2.add (f64x2.mul (local.get $gx00_2) (local.get $tx2)) (local.get $gy00Ty2)))
                        (local.set $a2 (f64x2.add (local.get $d00_2) (f64x2.mul (local.get $u2) (f64x2.sub (f64x2.add (f64x2.mul (local.get $gx10_2) (local.get $sx2)) (local.get $gy10Ty2)) (local.get $d00_2)))))
                        (local.set $d01_2 (f64x2.add (f64x2.mul (local.get $gx01_2) (local.get $tx2)) (local.get $gy01Sy2)))
                        (local.set $b2 (f64x2.add (local.get $d01_2) (f64x2.mul (local.get $u2) (f64x2.sub (f64x2.add (f64x2.mul (local.get $gx11_2) (local.get $sx2)) (local.get $gy11Sy2)) (local.get $d01_2)))))
                        (local.set $n2 (f64x2.mul (local.get $amp2) (f64x2.add (local.get $a2) (f64x2.mul (local.get $v2) (f64x2.sub (local.get $b2) (local.get $a2))))))
                        (local.set $addr (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3)))
                        (if (local.get $isFirst)
                          (then (v128.store offset=16384 (local.get $addr) (local.get $n2)))
                          (else (v128.store offset=16384 (local.get $addr) (f64x2.add (v128.load offset=16384 (local.get $addr)) (local.get $n2)))))
                        (local.set $col (i32.add (local.get $col) (i32.const 2)))
                        (br $colLp)))

                    (local.set $tx (f64.load offset=11736 (local.get $addr)))
                    (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
                    (local.set $u (f64.load offset=12272 (local.get $addr)))
                    (local.set $d00 (f64.add (f64.mul (local.get $gx00) (local.get $tx)) (local.get $gy00Ty)))
                    (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (f64.add (f64.mul (local.get $gx10) (local.get $sx)) (local.get $gy10Ty)) (local.get $d00)))))
                    (local.set $d01 (f64.add (f64.mul (local.get $gx01) (local.get $tx)) (local.get $gy01Sy)))
                    (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (f64.add (f64.mul (local.get $gx11) (local.get $sx)) (local.get $gy11Sy)) (local.get $d01)))))
                    (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))

                    (local.set $addr (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3)))
                    (f64.store offset=16384 (local.get $addr)
                      (f64.add
                        (if (result f64) (local.get $isFirst)
                          (then (f64.const 0.0))
                          (else (f64.load offset=16384 (local.get $addr))))
                        (f64.mul (local.get $amp) (local.get $n))))))

                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $colLp)))

            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  ;; Fused separable local hills (fbm2 -> BUF_HILLS) + ridges (ridged2 -> BUF_RIDGES).
  (func $accumLocalDual
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $octCount i32)

    (local $oct i32)
    (local $col i32)
    (local $row i32)
    (local $amp f64)
    (local $px f64)
    (local $scalePow f64)
    (local $h0A i32)
    (local $h0B i32)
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
    (local $i00B i32)
    (local $i10B i32)
    (local $i01B i32)
    (local $i11B i32)
    (local $n f64)
    (local $r f64)
    (local $rowOff i32)
    (local $addr i32)
    (local $col4 i32)
    (local $isFirst i32)
    (local $yVec v128) (local $idxVec v128)
    (local $one2 v128) (local $ty2 v128) (local $sy2 v128) (local $v2 v128)
    (local $tx2 v128) (local $sx2 v128) (local $u2 v128) (local $n2 v128)
    (local $d00_2 v128) (local $d01_2 v128) (local $a2 v128) (local $b2 v128)
    (local $gx00_2 v128) (local $gx10_2 v128) (local $gx01_2 v128) (local $gx11_2 v128)
    (local $gy00_2 v128) (local $gy10_2 v128) (local $gy01_2 v128) (local $gy11_2 v128)

    (if (i32.le_s (local.get $octCount) (i32.const 0))
      (then (return)))
    (local.set $one2 (f64x2.splat (f64.const 1.0)))

    (local.set $col (i32.const 0))
    (block $seedDone
      (loop $seedLp
        (br_if $seedDone (i32.ge_s (local.get $col) (i32.const 67)))
        (if (i32.eqz (i32.load8_u offset=7760 (local.get $col)))
          (then
            (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
            (f64.store offset=11200 (local.get $addr)
              (call $wrapPos
                (f64.load offset=5080 (local.get $addr))
                (local.get $firstPeriodX)))))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $seedLp)))

    (local.set $amp (f64.const 1.0))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (f64.const 1.0))
    (local.set $oct (i32.const 0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $octCount)))
        (local.set $isFirst (i32.eqz (local.get $oct)))
        (local.set $col4 (i32.shl (local.get $oct) (i32.const 2)))
        (local.set $h0A (i32.load offset=4224 (local.get $col4)))
        (local.set $h0B (i32.load offset=4352 (local.get $col4)))

        (local.set $col (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (if (i32.eqz (i32.load8_u offset=7760 (local.get $col)))
              (then
                (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                (local.set $x (f64.load offset=11200 (local.get $addr)))
                (local.set $fx (f64.floor (local.get $x)))
                (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
                (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
                (if (f64.eq (local.get $x1) (local.get $px))
                  (then (local.set $x1 (f64.const 0.0))))
                (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
                (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
                (f64.store offset=11736 (local.get $addr) (local.get $tx))
                (f64.store offset=12272 (local.get $addr) (call $fade (local.get $tx)))
                (i32.store offset=12808 (local.get $col4) (local.get $fxI))
                (i32.store offset=13076 (local.get $col4) (local.get $x1I))
                (i32.store offset=13344 (local.get $col4) (call $hashLane (local.get $h0A) (local.get $fxI)))
                (i32.store offset=13612 (local.get $col4) (call $hashLane (local.get $h0A) (local.get $x1I)))
                (i32.store offset=13880 (local.get $col4) (call $hashLane (local.get $h0B) (local.get $fxI)))
                (i32.store offset=14148 (local.get $col4) (call $hashLane (local.get $h0B) (local.get $x1I)))
                (f64.store offset=11200 (local.get $addr) (f64.mul (local.get $x) (f64.const 2.0)))))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y
              (f64.mul
                (f64.load offset=9008 (i32.shl (local.get $row) (i32.const 3)))
                (local.get $scalePow)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
            (local.set $yVec (i32x4.replace_lane 2 (i32x4.replace_lane 3 (i32x4.splat (local.get $fyI)) (local.get $y1I)) (local.get $y1I)))
            (local.set $ty2 (f64x2.splat (local.get $ty)))
            (local.set $sy2 (f64x2.splat (local.get $sy)))
            (local.set $v2 (f64x2.splat (call $fade (local.get $ty))))

            (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))
            (local.set $hasPrev (i32.const 0))
            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (if (i32.eqz (i32.load8_u offset=7760 (local.get $col)))
                  (then
                    (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                    (local.set $fxI (i32.load offset=12808 (local.get $col4)))
                    (local.set $x1I (i32.load offset=13076 (local.get $col4)))
                    (if (i32.or
                          (i32.eqz (local.get $hasPrev))
                          (i32.or
                            (i32.ne (local.get $fxI) (local.get $prevFxI))
                            (i32.ne (local.get $x1I) (local.get $prevX1I))))
                      (then
                        (local.set $hasPrev (i32.const 1))
                        (local.set $prevFxI (local.get $fxI))
                        (local.set $prevX1I (local.get $x1I))

                        ;; Field A (hills / fbmSeed)
                        (local.set $hx0 (i32.load offset=13344 (local.get $col4)))
                        (local.set $hx1 (i32.load offset=13612 (local.get $col4)))
                        (local.set $idxVec
                          (call $hashY4
                            (i32x4.replace_lane 1 (i32x4.replace_lane 3 (i32x4.splat (local.get $hx0)) (local.get $hx1)) (local.get $hx1))
                            (local.get $yVec)))
                        (local.set $i00 (i32x4.extract_lane 0 (local.get $idxVec)))
                        (local.set $i10 (i32x4.extract_lane 1 (local.get $idxVec)))
                        (local.set $i01 (i32x4.extract_lane 2 (local.get $idxVec)))
                        (local.set $i11 (i32x4.extract_lane 3 (local.get $idxVec)))

                        ;; Field B (ridges / ridgedSeed)
                        (local.set $hx0 (i32.load offset=13880 (local.get $col4)))
                        (local.set $hx1 (i32.load offset=14148 (local.get $col4)))
                        (local.set $idxVec
                          (call $hashY4
                            (i32x4.replace_lane 1 (i32x4.replace_lane 3 (i32x4.splat (local.get $hx0)) (local.get $hx1)) (local.get $hx1))
                            (local.get $yVec)))
                        (local.set $i00B (i32x4.extract_lane 0 (local.get $idxVec)))
                        (local.set $i10B (i32x4.extract_lane 1 (local.get $idxVec)))
                        (local.set $i01B (i32x4.extract_lane 2 (local.get $idxVec)))
                        (local.set $i11B (i32x4.extract_lane 3 (local.get $idxVec)))

                        (local.set $gx00_2 (f64x2.replace_lane 1 (v128.load64_splat (local.get $i00)) (f64.load (local.get $i00B))))
                        (local.set $gx10_2 (f64x2.replace_lane 1 (v128.load64_splat (local.get $i10)) (f64.load (local.get $i10B))))
                        (local.set $gx01_2 (f64x2.replace_lane 1 (v128.load64_splat (local.get $i01)) (f64.load (local.get $i01B))))
                        (local.set $gx11_2 (f64x2.replace_lane 1 (v128.load64_splat (local.get $i11)) (f64.load (local.get $i11B))))
                        (local.set $gy00_2 (f64x2.mul (local.get $ty2) (f64x2.replace_lane 1 (v128.load64_splat offset=2048 (local.get $i00)) (f64.load offset=2048 (local.get $i00B)))))
                        (local.set $gy10_2 (f64x2.mul (local.get $ty2) (f64x2.replace_lane 1 (v128.load64_splat offset=2048 (local.get $i10)) (f64.load offset=2048 (local.get $i10B)))))
                        (local.set $gy01_2 (f64x2.mul (local.get $sy2) (f64x2.replace_lane 1 (v128.load64_splat offset=2048 (local.get $i01)) (f64.load offset=2048 (local.get $i01B)))))
                        (local.set $gy11_2 (f64x2.mul (local.get $sy2) (f64x2.replace_lane 1 (v128.load64_splat offset=2048 (local.get $i11)) (f64.load offset=2048 (local.get $i11B)))))))

                    (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                    (local.set $tx2 (v128.load64_splat offset=11736 (local.get $addr)))
                    (local.set $sx2 (f64x2.sub (local.get $tx2) (local.get $one2)))
                    (local.set $u2 (v128.load64_splat offset=12272 (local.get $addr)))

                    (local.set $d00_2 (f64x2.add (f64x2.mul (local.get $gx00_2) (local.get $tx2)) (local.get $gy00_2)))
                    (local.set $a2 (f64x2.add (local.get $d00_2) (f64x2.mul (local.get $u2) (f64x2.sub (f64x2.add (f64x2.mul (local.get $gx10_2) (local.get $sx2)) (local.get $gy10_2)) (local.get $d00_2)))))
                    (local.set $d01_2 (f64x2.add (f64x2.mul (local.get $gx01_2) (local.get $tx2)) (local.get $gy01_2)))
                    (local.set $b2 (f64x2.add (local.get $d01_2) (f64x2.mul (local.get $u2) (f64x2.sub (f64x2.add (f64x2.mul (local.get $gx11_2) (local.get $sx2)) (local.get $gy11_2)) (local.get $d01_2)))))
                    (local.set $n2 (f64x2.add (local.get $a2) (f64x2.mul (local.get $v2) (f64x2.sub (local.get $b2) (local.get $a2)))))

                    (local.set $n (f64x2.extract_lane 0 (local.get $n2)))
                    (local.set $r (f64.sub (f64.const 1.0) (f64.abs (f64x2.extract_lane 1 (local.get $n2)))))
                    (local.set $r (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))

                    (local.set $addr (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3)))
                    (f64.store offset=53248 (local.get $addr)
                      (f64.add
                        (if (result f64) (local.get $isFirst)
                          (then (f64.const 0.0))
                          (else (f64.load offset=53248 (local.get $addr))))
                        (f64.mul (local.get $amp) (local.get $n))))
                    (f64.store offset=90112 (local.get $addr)
                      (f64.add
                        (if (result f64) (local.get $isFirst)
                          (then (f64.const 0.0))
                          (else (f64.load offset=90112 (local.get $addr))))
                        (f64.mul (local.get $amp) (local.get $r))))))

                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $colLp)))

            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  ;; Evaluates a complete 67x67 O'Neill tile heightfield (f32 -> OUT_HEIGHTS), minH/maxH (-> OUT_MINMAX),
  ;; and 65x65 material grid (u8 -> OUT_MAT) for both oneill-habitat-v1 and oneill-banded-v1.
  (func (export "evalOneillTile")
    (param $builderPeriodS f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $builderNorm f64)
    (param $localPeriodS f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $localNorm f64)
    (param $amp f64)
    (param $macroScale f64)
    (param $waterBias f64)
    (param $edge0 f64)
    (param $edge1 f64)
    (param $cutMul f64)
    (param $cutScale f64)
    (param $localScale f64)
    (param $rockAmpMul f64)
    (param $capRockAmpMul f64)
    (param $bandedMatOrder i32)
    (param $anyLand i32)
    (param $idWater i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idRock i32)
    (param $idSnow i32)
    (param $idFoundation i32)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $addr8 i32)
    (local $col8 i32)
    (local $row8 i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $mOff i32)
    (local $uNorm f64)
    (local $absU f64)
    (local $rowBaseH f64)
    (local $rowStreamA f64)
    (local $rowWinSill f64)
    (local $macroNoise f64)
    (local $dist f64)
    (local $cut f64)
    (local $macroH f64)
    (local $hills f64)
    (local $ridges f64)
    (local $localH f64)
    (local $h f64)
    (local $shT f64)
    (local $shShelf f64)
    (local $minH f64)
    (local $maxH f64)
    (local $snowThresh f64)
    (local $rockThresh f64)
    (local $capRockThresh f64)
    (local $edgeClass i32)
    (local $mat i32)

    (if (local.get $anyLand)
      (then
        (call $accumMacro
          (i32.const 4096)
          (local.get $builderPeriodS)
          (local.get $builderGain)
          (local.get $builderOct))
        (if (i32.gt_s (local.get $localOct) (i32.const 0))
          (then
            (call $accumLocalDual
              (local.get $localPeriodS)
              (local.get $localGain)
              (local.get $localOct))))))

    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))
    (local.set $snowThresh (f64.mul (local.get $amp) (f64.const 1.55)))
    (local.set $rockThresh (f64.mul (local.get $amp) (local.get $rockAmpMul)))
    (local.set $capRockThresh (f64.mul (local.get $amp) (local.get $capRockAmpMul)))

    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $rowDone
      (loop $rowLp
        (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $row8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $uNorm (f64.load offset=7936 (local.get $row8)))
        (local.set $absU (f64.abs (local.get $uNorm)))
        (local.set $rowBaseH (f64.load offset=9544 (local.get $row8)))
        (local.set $rowStreamA (f64.load offset=10080 (local.get $row8)))
        (local.set $rowWinSill (f64.load offset=10616 (local.get $row8)))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $mOff (i32.mul (local.get $mRow) (i32.const 65)))

        (local.set $col (i32.const 0))
        (block $colDone
          (loop $colLp
            (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))

            (if (i32.load8_u offset=7760 (local.get $col))
              (then
                (local.set $h
                  (f64.add
                    (f64.load offset=6152 (local.get $col8))
                    (local.get $rowWinSill))))
              (else
                (local.set $addr8 (i32.shl (local.get $idx) (i32.const 3)))
                (local.set $macroNoise
                  (call $clampUnit
                    (f64.div (f64.load offset=16384 (local.get $addr8)) (local.get $builderNorm))))
                (local.set $dist
                  (f64.abs
                    (f64.sub
                      (local.get $rowStreamA)
                      (f64.load offset=5616 (local.get $col8)))))
                (local.set $cut
                  (f64.mul
                    (f64.sub
                      (f64.const 1.0)
                      (call $smoothstep (local.get $edge0) (local.get $edge1) (local.get $dist)))
                    (local.get $cutMul)))
                (local.set $macroH
                  (f64.mul
                    (f64.sub
                      (f64.add
                        (f64.mul (local.get $macroNoise) (local.get $macroScale))
                        (local.get $waterBias))
                      (f64.mul (local.get $cut) (local.get $cutScale)))
                    (local.get $amp)))

                (if (i32.gt_s (local.get $localOct) (i32.const 0))
                  (then
                    (local.set $hills
                      (call $clampUnit
                        (f64.div (f64.load offset=53248 (local.get $addr8)) (local.get $localNorm))))
                    (local.set $ridges
                      (f64.sub
                        (call $clampUnit
                          (f64.div (f64.load offset=90112 (local.get $addr8)) (local.get $localNorm)))
                        (f64.const 0.35)))
                    (local.set $localH
                      (f64.mul
                        (f64.mul
                          (f64.add
                            (f64.mul (local.get $hills) (f64.const 0.72))
                            (f64.mul (local.get $ridges) (f64.const 0.28)))
                          (local.get $amp))
                        (local.get $localScale))))
                  (else
                    (local.set $localH (f64.const 0.0))))

                (local.set $h
                  (f64.add (f64.add (local.get $macroH) (local.get $localH)) (local.get $rowBaseH)))
                (local.set $shT (f64.load offset=6688 (local.get $col8)))
                (if (f64.ge (local.get $shT) (f64.const 0.0))
                  (then
                    (local.set $shShelf
                      (f64.add (f64.load offset=7224 (local.get $col8)) (local.get $rowWinSill)))
                    (local.set $h
                      (f64.add
                        (local.get $shShelf)
                        (f64.mul
                          (f64.sub (local.get $h) (local.get $shShelf))
                          (local.get $shT))))))))

            (f32.store offset=126976
              (i32.shl (local.get $idx) (i32.const 2))
              (f32.demote_f64 (local.get $h)))
            (if (f64.lt (local.get $h) (local.get $minH))
              (then (local.set $minH (local.get $h))))
            (if (f64.gt (local.get $h) (local.get $maxH))
              (then (local.set $maxH (local.get $h))))

            (local.set $mCol (i32.sub (local.get $col) (i32.const 1)))
            (if (i32.and
                  (i32.lt_u (local.get $mRow) (i32.const 65))
                  (i32.lt_u (local.get $mCol) (i32.const 65)))
              (then
                (local.set $edgeClass (i32.load8_u offset=7828 (local.get $col)))
                (block $matDone
                  (if (i32.eq (local.get $edgeClass) (i32.const 1))
                    (then (local.set $mat (local.get $idFoundation)) (br $matDone)))
                  (if (f64.le (local.get $h) (f64.const 0.0))
                    (then (local.set $mat (local.get $idWater)) (br $matDone)))
                  (if (i32.eq (local.get $edgeClass) (i32.const 2))
                    (then (local.set $mat (local.get $idRock)) (br $matDone)))
                  (if (f64.lt (local.get $h) (f64.const 3.5))
                    (then (local.set $mat (local.get $idSand)) (br $matDone)))
                  (if (local.get $bandedMatOrder)
                    (then
                      (if (f64.gt (local.get $h) (local.get $snowThresh))
                        (then (local.set $mat (local.get $idSnow)) (br $matDone)))
                      (if (i32.and
                            (f64.gt (local.get $absU) (f64.const 0.94))
                            (f64.gt (local.get $h) (local.get $capRockThresh)))
                        (then (local.set $mat (local.get $idRock)) (br $matDone))))
                    (else
                      (if (i32.and
                            (f64.gt (local.get $absU) (f64.const 0.94))
                            (f64.gt (local.get $h) (local.get $capRockThresh)))
                        (then (local.set $mat (local.get $idRock)) (br $matDone)))
                      (if (f64.gt (local.get $h) (local.get $snowThresh))
                        (then (local.set $mat (local.get $idSnow)) (br $matDone)))))
                  (if (f64.gt (local.get $h) (local.get $rockThresh))
                    (then (local.set $mat (local.get $idRock)) (br $matDone)))
                  (local.set $mat (local.get $idGrass)))
                (i32.store8 offset=145408
                  (i32.add (local.get $mOff) (local.get $mCol))
                  (local.get $mat))))

            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colLp)))

        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rowLp)))

    (f64.store offset=4480 (i32.const 0) (local.get $minH))
    (f64.store offset=4488 (i32.const 0) (local.get $maxH)))
)

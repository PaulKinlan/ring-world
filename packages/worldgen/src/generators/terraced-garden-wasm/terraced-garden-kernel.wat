;; Hand-written WebAssembly Text (WAT) Terraced Garden tile heightfield & material kernel
;; for @arcward/worldgen (`terraced-garden-v1`, Paul Request #13, Refs #736, #2219).
;;
;; Strictly <= 4,096 bytes compiled, 2 static memory pages (131,072 bytes, zero memory.grow),
;; and zero WASM imports so `new WebAssembly.Module(bytes)` and `new WebAssembly.Instance(mod, {})`
;; run synchronously on browser main threads, Web Workers, and Node without async public APIs.
;;
;; Key bit-exact (0-ULP / 0 Float32 bit diff) accelerations over pure-TS per-cell evaluation:
;;   1. Generic separable 2D periodic gradient fBM accumulator (`$accumFbm2`) for macro and
;;      local octaves: column wrap/floor/hashLane/fade run 67x per octave instead of 4,489x,
;;      row floor/fade run 67x per octave, and register-cached cell gradients skip hashY +
;;      GX/GY loads across contiguous same-cell runs.
;;   2. Single-pass stepped-terrace + orchard + canal + detail assembly, Float32 demotion,
;;      minH/maxH reduction, and material classification with precomputed column/row terms.
;;
;; Memory layout (2 static pages = 131,072 bytes):
;;   0      ..   2047 : GX[256] (f64)
;;   2048   ..   4095 : GY[256] (f64)
;;   4096   ..   4223 : OCT_H0_BUILDER[32] (i32)
;;   4224   ..   4351 : OCT_H0_FBM[32] (i32)
;;   4352   ..   4367 : OUT_MINMAX[2] (f64: [0]=minH, [1]=maxH)
;;   4400   ..   4935 : COL_MACRO_X[67] (f64)
;;   4936   ..   5471 : COL_LX[67] (f64)
;;   5472   ..   6007 : COL_ORCHARD_SIN_S[67] (f64)
;;   6008   ..   6543 : COL_FEEDER_CUT[67] (f64)
;;   6544   ..   7079 : COL_FEEDER_LIP[67] (f64)
;;   7080   ..   7615 : ROW_MACRO_Y[67] (f64)
;;   7616   ..   8151 : ROW_LY[67] (f64)
;;   8152   ..   8687 : ROW_VALLEY_SLOPE[67] (f64)
;;   8688   ..   9223 : ROW_ORCHARD_COS_U[67] (f64)
;;   9224   ..   9759 : ROW_MAIN_CANAL_CUT[67] (f64)
;;   9760   ..  10295 : ROW_FEEDER_REACH[67] (f64)
;;   10296  ..  10831 : ROW_MAIN_BANK_LIP[67] (f64)
;;   10832  ..  10898 : ROW_IN_ORCHARD[67] (u8)
;;   10904  ..  11439 : SCR_X_CUR[67] (f64)
;;   11440  ..  11975 : SCR_TX[67] (f64)
;;   11976  ..  12511 : SCR_U[67] (f64)
;;   12512  ..  12779 : SCR_FX[67] (i32)
;;   12780  ..  13047 : SCR_X1[67] (i32)
;;   13048  ..  13315 : SCR_HX0[67] (i32)
;;   13316  ..  13583 : SCR_HX1[67] (i32)
;;   16384  ..  52295 : BUF_MACRO[4489] (f64)
;;   53248  ..  89159 : BUF_DETAIL[4489] (f64)
;;   89600  .. 107555 : OUT_HEIGHTS[4489] (f32)
;;   107584 .. 111808 : OUT_MAT[4225] (u8)

(module
  (memory (export "mem") 2)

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

  ;; Clamp f64 to [0, 1] matching @arcward/detmath clamp(x, 0, 1).
  (func $clamp01 (param $v f64) (result f64)
    (if (f64.lt (local.get $v) (f64.const 0.0))
      (then (return (f64.const 0.0))))
    (if (f64.gt (local.get $v) (f64.const 1.0))
      (then (return (f64.const 1.0))))
    (local.get $v))

  ;; Hermite smoothstep matching @arcward/detmath smoothstep for finite inputs.
  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp01
        (f64.div
          (f64.sub (local.get $x) (local.get $e0))
          (f64.sub (local.get $e1) (local.get $e0)))))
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

  ;; Separable 2D periodic gradient fBM accumulator over 67x67.
  (func $accumFbm2
    (param $h0Base i32)
    (param $colBase i32)
    (param $rowBase i32)
    (param $bufBase i32)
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
    (local $rowOff i32)
    (local $addr i32)
    (local $col4 i32)
    (local $dst i32)
    (local $isFirst i32)

    (if (i32.le_s (local.get $octCount) (i32.const 0))
      (then (return)))

    (local.set $col (i32.const 0))
    (block $seedDone
      (loop $seedLp
        (br_if $seedDone (i32.ge_s (local.get $col) (i32.const 67)))
        (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
        (f64.store offset=10904 (local.get $addr)
          (call $wrapPos
            (f64.load (i32.add (local.get $colBase) (local.get $addr)))
            (local.get $firstPeriodX)))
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
        (local.set $h0
          (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $oct) (i32.const 2)))))

        (local.set $col (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
            (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
            (local.set $x (f64.load offset=10904 (local.get $addr)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px))
              (then (local.set $x1 (f64.const 0.0))))
            (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
            (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
            (f64.store offset=11440 (local.get $addr) (local.get $tx))
            (f64.store offset=11976 (local.get $addr) (call $fade (local.get $tx)))
            (i32.store offset=12512 (local.get $col4) (local.get $fxI))
            (i32.store offset=12780 (local.get $col4) (local.get $x1I))
            (i32.store offset=13048 (local.get $col4) (call $hashLane (local.get $h0) (local.get $fxI)))
            (i32.store offset=13316 (local.get $col4) (call $hashLane (local.get $h0) (local.get $x1I)))
            (f64.store offset=10904 (local.get $addr) (f64.mul (local.get $x) (f64.const 2.0)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y
              (f64.mul
                (f64.load (i32.add (local.get $rowBase) (i32.shl (local.get $row) (i32.const 3))))
                (local.get $scalePow)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
            (local.set $v (call $fade (local.get $ty)))

            (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))
            (local.set $hasPrev (i32.const 0))
            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                (local.set $fxI (i32.load offset=12512 (local.get $col4)))
                (local.set $x1I (i32.load offset=12780 (local.get $col4)))
                (if (i32.or
                      (i32.eqz (local.get $hasPrev))
                      (i32.or
                        (i32.ne (local.get $fxI) (local.get $prevFxI))
                        (i32.ne (local.get $x1I) (local.get $prevX1I))))
                  (then
                    (local.set $hasPrev (i32.const 1))
                    (local.set $prevFxI (local.get $fxI))
                    (local.set $prevX1I (local.get $x1I))
                    (local.set $hx0 (i32.load offset=13048 (local.get $col4)))
                    (local.set $hx1 (i32.load offset=13316 (local.get $col4)))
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
                (local.set $tx (f64.load offset=11440 (local.get $addr)))
                (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
                (local.set $u (f64.load offset=11976 (local.get $addr)))

                (local.set $d00 (f64.add (f64.mul (local.get $gx00) (local.get $tx)) (local.get $gy00Ty)))
                (local.set $d10 (f64.add (f64.mul (local.get $gx10) (local.get $sx)) (local.get $gy10Ty)))
                (local.set $d01 (f64.add (f64.mul (local.get $gx01) (local.get $tx)) (local.get $gy01Sy)))
                (local.set $d11 (f64.add (f64.mul (local.get $gx11) (local.get $sx)) (local.get $gy11Sy)))

                (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
                (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
                (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))

                (local.set $dst
                  (i32.add (local.get $bufBase) (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3))))
                (f64.store (local.get $dst)
                  (f64.add
                    (if (result f64) (local.get $isFirst)
                      (then (f64.const 0.0))
                      (else (f64.load (local.get $dst))))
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

  ;; Evaluates a complete 67x67 terraced-garden-v1 tile heightfield (f32 -> OUT_HEIGHTS),
  ;; minH/maxH (-> OUT_MINMAX), and 65x65 material grid (u8 -> OUT_MAT).
  (func (export "evalTerracedGardenTile")
    (param $builderPeriodS f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $builderNorm f64)
    (param $localPeriodS f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $localNorm f64)
    (param $amp f64)
    (param $canalBedH f64)
    (param $isCaps i32)
    (param $idWater i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idRock i32)
    (param $idSnow i32)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $addr8 i32)
    (local $col8 i32)
    (local $row8 i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $mOff i32)
    (local $valleySlope f64)
    (local $orchardCosU f64)
    (local $mainCanalCut f64)
    (local $feederReach f64)
    (local $mainBankLip f64)
    (local $inOrchard i32)
    (local $macroFbm f64)
    (local $rawProfile f64)
    (local $scaled f64)
    (local $stepIdx f64)
    (local $stepFrac f64)
    (local $smoothRiser f64)
    (local $terracedNorm f64)
    (local $riserMask f64)
    (local $orchardWave f64)
    (local $orchardSink f64)
    (local $feederCut f64)
    (local $canalMask f64)
    (local $feederLip f64)
    (local $combinedRiser f64)
    (local $detailH f64)
    (local $benchBaseH f64)
    (local $h f64)
    (local $minH f64)
    (local $maxH f64)
    (local $snowThresh f64)
    (local $mat i32)

    (call $accumFbm2
      (i32.const 4096)
      (i32.const 4400)
      (i32.const 7080)
      (i32.const 16384)
      (local.get $builderPeriodS)
      (local.get $builderGain)
      (local.get $builderOct))

    (if (i32.gt_s (local.get $localOct) (i32.const 0))
      (then
        (call $accumFbm2
          (i32.const 4224)
          (i32.const 4936)
          (i32.const 7616)
          (i32.const 53248)
          (local.get $localPeriodS)
          (local.get $localGain)
          (local.get $localOct))))

    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))
    (local.set $snowThresh (f64.mul (local.get $amp) (f64.const 0.96)))

    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $rowDone
      (loop $rowLp
        (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $row8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $valleySlope (f64.load offset=8152 (local.get $row8)))
        (local.set $orchardCosU (f64.load offset=8688 (local.get $row8)))
        (local.set $mainCanalCut (f64.load offset=9224 (local.get $row8)))
        (local.set $feederReach (f64.load offset=9760 (local.get $row8)))
        (local.set $mainBankLip (f64.load offset=10296 (local.get $row8)))
        (local.set $inOrchard (i32.load8_u offset=10832 (local.get $row)))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $mOff (i32.mul (local.get $mRow) (i32.const 65)))

        (local.set $col (i32.const 0))
        (block $colDone
          (loop $colLp
            (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $addr8 (i32.shl (local.get $idx) (i32.const 3)))

            (local.set $macroFbm
              (call $clampUnit
                (f64.div (f64.load offset=16384 (local.get $addr8)) (local.get $builderNorm))))
            (local.set $rawProfile
              (call $clamp01
                (f64.add
                  (f64.mul (local.get $valleySlope) (f64.const 0.72))
                  (f64.mul
                    (f64.add (f64.mul (local.get $macroFbm) (f64.const 0.5)) (f64.const 0.5))
                    (f64.const 0.28)))))
            (local.set $scaled (f64.mul (local.get $rawProfile) (f64.const 8.0)))
            (local.set $stepIdx (f64.floor (local.get $scaled)))
            (local.set $stepFrac (f64.sub (local.get $scaled) (local.get $stepIdx)))
            (local.set $smoothRiser (call $smoothstep (f64.const 0.76) (f64.const 0.96) (local.get $stepFrac)))
            (local.set $terracedNorm (f64.div (f64.add (local.get $stepIdx) (local.get $smoothRiser)) (f64.const 8.0)))
            (local.set $riserMask
              (f64.mul
                (call $smoothstep (f64.const 0.72) (f64.const 0.84) (local.get $stepFrac))
                (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.92) (f64.const 0.99) (local.get $stepFrac)))))

            (local.set $orchardSink (f64.const 0.0))
            (if (i32.and (local.get $inOrchard) (f64.lt (local.get $riserMask) (f64.const 0.2)))
              (then
                (local.set $orchardWave
                  (f64.mul (f64.load offset=5472 (local.get $col8)) (local.get $orchardCosU)))
                (if (f64.gt (local.get $orchardWave) (f64.const 0.52))
                  (then
                    (local.set $orchardSink
                      (f64.mul
                        (f64.mul (f64.sub (local.get $orchardWave) (f64.const 0.52)) (local.get $amp))
                        (f64.const 0.08)))))))

            (local.set $feederCut
              (f64.mul (f64.load offset=6008 (local.get $col8)) (local.get $feederReach)))
            (local.set $canalMask (f64.max (local.get $mainCanalCut) (local.get $feederCut)))
            (local.set $feederLip
              (f64.mul (f64.load offset=6544 (local.get $col8)) (local.get $feederReach)))
            (local.set $combinedRiser
              (call $clamp01
                (f64.max
                  (local.get $riserMask)
                  (f64.mul (f64.add (local.get $mainBankLip) (local.get $feederLip)) (f64.const 0.7)))))

            (if (i32.gt_s (local.get $localOct) (i32.const 0))
              (then
                (local.set $detailH
                  (f64.mul
                    (f64.mul
                      (f64.mul
                        (call $clampUnit
                          (f64.div (f64.load offset=53248 (local.get $addr8)) (local.get $localNorm)))
                        (local.get $amp))
                      (f64.const 0.045))
                    (f64.sub (f64.const 1.0) (f64.mul (local.get $riserMask) (f64.const 0.65))))))
              (else
                (local.set $detailH (f64.const 0.0))))

            (local.set $benchBaseH
              (f64.add
                (f64.sub
                  (f64.add (f64.const 6.0) (f64.mul (local.get $terracedNorm) (local.get $amp)))
                  (local.get $orchardSink))
                (local.get $detailH)))
            (local.set $h
              (f64.add
                (f64.mul (local.get $benchBaseH) (f64.sub (f64.const 1.0) (local.get $canalMask)))
                (f64.mul (local.get $canalBedH) (local.get $canalMask))))

            (f32.store offset=89600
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
                (block $matDone
                  (if (f64.le (local.get $h) (f64.const 0.0))
                    (then (local.set $mat (local.get $idWater)) (br $matDone)))
                  (if (i32.or
                        (f64.gt (local.get $canalMask) (f64.const 0.18))
                        (f64.lt (local.get $h) (f64.const 3.4)))
                    (then (local.set $mat (local.get $idSand)) (br $matDone)))
                  (if (f64.gt (local.get $combinedRiser) (f64.const 0.36))
                    (then (local.set $mat (local.get $idRock)) (br $matDone)))
                  (if (i32.and
                        (i32.eqz (local.get $isCaps))
                        (f64.gt (local.get $h) (local.get $snowThresh)))
                    (then (local.set $mat (local.get $idSnow)) (br $matDone)))
                  (local.set $mat (local.get $idGrass)))
                (i32.store8 offset=107584
                  (i32.add (local.get $mOff) (local.get $mCol))
                  (local.get $mat))))

            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colLp)))

        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rowLp)))

    (f64.store offset=4352 (i32.const 0) (local.get $minH))
    (f64.store offset=4360 (i32.const 0) (local.get $maxH)))
)

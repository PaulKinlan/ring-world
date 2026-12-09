;; Hand-written WebAssembly Text (WAT) Canyon-Rift tile heightfield & material kernel
;; for @arcward/worldgen (`canyon-rift-v1`, Paul Request #13, Refs #736, #2219).
;;
;; Strictly <= 4,096 bytes compiled with zero WASM imports and static 2-page linear memory
;; (131,072 bytes, zero memory.grow), so `new WebAssembly.Module(bytes)` and
;; `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
;; and Node without async public APIs.
;;
;; Key bit-exact (0 ULP) accelerations over pure-TS per-cell evaluation:
;;   1. Separable per-octave noise pass (`$accumField`) shared across all 5 periodic
;;      fields (macro plateau, primary rift, 2x tributary slot gorges, local fbm2,
;;      local ridged2): 67x column prep + register-cached cell gradients across spans.
;;   2. Zero-hazard static 2-page buffer reuse:
;;      - Phase 1: macro -> BUF_A, rift -> BUF_B, trib (2x) -> BUF_C, combined into
;;        `terracedM` in BUF_A (freeing BUF_B and BUF_C).
;;      - Phase 2: local fbm2 -> BUF_B, local ridged2 -> BUF_C.
;;      - Phase 3: final height written as f32 into OUT_HEIGHTS (aliasing BUF_C at
;;        4*idx < 8*idx, strictly behind f64 reads) + u8 material -> OUT_MAT.
;;
;; Memory layout (2 pages = 131,072 bytes):
;;   0      ..  2047 : GX[256] (f64)
;;   2048   ..  4095 : GY[256] (f64)
;;   4096   ..  4223 : OCT_H0_MACRO[32] (i32)
;;   4224   ..  4351 : OCT_H0_RIFT[32] (i32)
;;   4352   ..  4479 : OCT_H0_TRIB[32] (i32)
;;   4480   ..  4607 : OCT_H0_FBM[32] (i32)
;;   4608   ..  4735 : OCT_H0_RIDGED[32] (i32)
;;   4736   ..  4751 : OUT_MINMAX[2] (f64: [0]=minH, [1]=maxH)
;;   4800   ..  5335 : COL_LX[67] (f64)
;;   5336   ..  5871 : ROW_LY[67] (f64)
;;   5872   ..  6407 : ROW_ESC[67] (f64)
;;   6408   ..  6943 : SCR_X_CUR[67] (f64)
;;   6944   ..  7479 : SCR_TX[67] (f64)
;;   7480   ..  8015 : SCR_U[67] (f64)
;;   8016   ..  8283 : SCR_FX[67] (i32)
;;   8284   ..  8551 : SCR_X1[67] (i32)
;;   8552   ..  8819 : SCR_HX0[67] (i32)
;;   8820   ..  9087 : SCR_HX1[67] (i32)
;;   9216   .. 13440 : OUT_MAT[4225] (u8)
;;   14336  .. 50247 : BUF_A[4489] (f64: macro -> terracedM)
;;   51200  .. 87111 : BUF_B[4489] (f64: rift -> local fbm)
;;   88064  ..123975 : BUF_C[4489] (f64: trib -> local ridged) / OUT_HEIGHTS[4489] (f32: 88064..106019)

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

  ;; 1 - smoothstep(e0, e1, x).
  (func $invSmooth (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (f64.sub (f64.const 1.0) (call $smoothstep (local.get $e0) (local.get $e1) (local.get $x))))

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

  ;; Separable 2D periodic gradient noise over 67x67 (COL_LX * coordScale, ROW_LY * coordScale).
  ;; isRidged == 0: fbm2 raw sum -> outBase; isRidged != 0: ridged2 raw sum -> outBase.
  (func $accumField
    (param $h0Base i32)
    (param $outBase i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $octCount i32)
    (param $isRidged i32)
    (param $coordScale f64)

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
        (f64.store offset=6408 (local.get $addr)
          (call $wrapPos
            (f64.mul (f64.load offset=4800 (local.get $addr)) (local.get $coordScale))
            (local.get $firstPeriodX)))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $seedLp)))

    (local.set $amp (local.get $one))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (local.get $coordScale))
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
            (local.set $x (f64.load offset=6408 (local.get $addr)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $x1 (f64.add (local.get $fx) (local.get $one)))
            (if (f64.eq (local.get $x1) (local.get $px))
              (then (local.set $x1 (local.get $zero))))
            (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
            (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
            (f64.store offset=6944 (local.get $addr) (local.get $tx))
            (f64.store offset=7480 (local.get $addr) (call $fade (local.get $tx)))
            (i32.store offset=8016 (local.get $col4) (local.get $fxI))
            (i32.store offset=8284 (local.get $col4) (local.get $x1I))
            (i32.store offset=8552 (local.get $col4) (call $hashLane (local.get $h0) (local.get $fxI)))
            (i32.store offset=8820 (local.get $col4) (call $hashLane (local.get $h0) (local.get $x1I)))
            (f64.store offset=6408 (local.get $addr) (f64.mul (local.get $x) (local.get $two)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y
              (f64.mul (f64.load offset=5336 (i32.shl (local.get $row) (i32.const 3))) (local.get $scalePow)))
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
                (local.set $fxI (i32.load offset=8016 (local.get $col4)))
                (local.set $x1I (i32.load offset=8284 (local.get $col4)))
                (if (i32.or (i32.eqz (local.get $hasPrev))
                      (i32.or (i32.ne (local.get $fxI) (local.get $prevFxI))
                        (i32.ne (local.get $x1I) (local.get $prevX1I))))
                  (then
                    (local.set $hasPrev (i32.const 1))
                    (local.set $prevFxI (local.get $fxI))
                    (local.set $prevX1I (local.get $x1I))
                    (local.set $hx0 (i32.load offset=8552 (local.get $col4)))
                    (local.set $hx1 (i32.load offset=8820 (local.get $col4)))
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
                (local.set $tx (f64.load offset=6944 (local.get $addr)))
                (local.set $sx (f64.sub (local.get $tx) (local.get $one)))
                (local.set $u (f64.load offset=7480 (local.get $addr)))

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

  ;; Evaluates a complete 67x67 canyon-rift-v1 tile heightfield (f32 -> OUT_HEIGHTS@88064),
  ;; minH/maxH (-> OUT_MINMAX@4736), and 65x65 material grid (u8 -> OUT_MAT@9216).
  (func (export "evalCanyonRiftTile")
    (param $localPeriodS f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $localNorm f64)
    (param $macroNorm f64)
    (param $scaleM f64)
    (param $idWater i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idRock i32)

    (local $idx i32)
    (local $addr8 i32)
    (local $row i32)
    (local $col i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $mOff i32)
    (local $mat i32)
    (local $plateauH f64)
    (local $primaryField f64)
    (local $tribField f64)
    (local $primaryCarve f64)
    (local $tribCarve f64)
    (local $carveMask f64)
    (local $floorBaseM f64)
    (local $carvedRawM f64)
    (local $scaled f64)
    (local $tier f64)
    (local $stepped f64)
    (local $terracedM f64)
    (local $fbm f64)
    (local $ridge f64)
    (local $detailM f64)
    (local $escRise f64)
    (local $h f64)
    (local $minH f64)
    (local $maxH f64)
    (local $mesaSandThresh f64)

    ;; Phase 1: Macro plateau (BUF_A), primary rift (BUF_B), 2x tributary gorges (BUF_C).
    (call $accumField (i32.const 4096) (i32.const 14336)
      (local.get $localPeriodS) (f64.const 0.48) (i32.const 3) (i32.const 0) (f64.const 1.0))
    (call $accumField (i32.const 4224) (i32.const 51200)
      (local.get $localPeriodS) (f64.const 0.5) (i32.const 3) (i32.const 0) (f64.const 1.0))
    (call $accumField (i32.const 4352) (i32.const 88064)
      (f64.mul (local.get $localPeriodS) (f64.const 2.0)) (f64.const 0.5) (i32.const 3) (i32.const 0) (f64.const 2.0))

    ;; Combine Phase 1 into `terracedM` stored in BUF_A@14336 (freeing BUF_B & BUF_C).
    (local.set $idx (i32.const 0))
    (block $p1Done
      (loop $p1Lp
        (br_if $p1Done (i32.ge_s (local.get $idx) (i32.const 4489)))
        (local.set $addr8 (i32.shl (local.get $idx) (i32.const 3)))
        (local.set $plateauH
          (f64.mul (local.get $scaleM)
            (f64.add (f64.const 0.86)
              (f64.mul (f64.const 0.34)
                (call $clampUnit (f64.div (f64.load offset=14336 (local.get $addr8)) (local.get $macroNorm)))))))
        (local.set $primaryField
          (f64.abs (call $clampUnit (f64.div (f64.load offset=51200 (local.get $addr8)) (f64.const 1.75)))))
        (local.set $tribField
          (f64.abs (call $clampUnit (f64.div (f64.load offset=88064 (local.get $addr8)) (f64.const 1.75)))))

        (local.set $primaryCarve (call $invSmooth (f64.const 0.035) (f64.const 0.19) (local.get $primaryField)))
        (local.set $tribCarve
          (f64.mul (call $invSmooth (f64.const 0.022) (f64.const 0.115) (local.get $tribField)) (f64.const 0.72)))
        (local.set $carveMask
          (if (result f64) (f64.gt (local.get $primaryCarve) (local.get $tribCarve))
            (then (local.get $primaryCarve))
            (else (local.get $tribCarve))))

        (local.set $floorBaseM
          (f64.sub (f64.const 2.0)
            (f64.mul (call $invSmooth (f64.const 0.015) (f64.const 0.052) (local.get $primaryField)) (f64.const 10.5))))
        (local.set $carvedRawM
          (f64.add (local.get $plateauH)
            (f64.mul (f64.sub (local.get $floorBaseM) (local.get $plateauH)) (local.get $carveMask))))

        (if (f64.le (local.get $carvedRawM) (f64.const 10.0))
          (then
            (local.set $terracedM (local.get $carvedRawM)))
          (else
            (local.set $scaled (f64.div (local.get $carvedRawM) (f64.const 28.0)))
            (local.set $tier (f64.floor (local.get $scaled)))
            (local.set $stepped
              (f64.mul
                (f64.add (local.get $tier)
                  (call $smoothstep (f64.const 0.18) (f64.const 0.82) (f64.sub (local.get $scaled) (local.get $tier))))
                (f64.const 28.0)))
            (local.set $terracedM
              (f64.add (local.get $carvedRawM)
                (f64.mul (f64.sub (local.get $stepped) (local.get $carvedRawM))
                  (f64.mul (f64.const 0.68)
                    (call $smoothstep (f64.const 10.0) (f64.const 32.0) (local.get $carvedRawM))))))))

        (f64.store offset=14336 (local.get $addr8) (local.get $terracedM))
        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
        (br $p1Lp)))

    ;; Phase 2: Local fbm2 (BUF_B@51200) and ridged2 (BUF_C@88064).
    (if (i32.gt_s (local.get $localOct) (i32.const 0))
      (then
        (call $accumField (i32.const 4480) (i32.const 51200)
          (local.get $localPeriodS) (local.get $localGain) (local.get $localOct) (i32.const 0) (f64.const 1.0))
        (call $accumField (i32.const 4608) (i32.const 88064)
          (local.get $localPeriodS) (local.get $localGain) (local.get $localOct) (i32.const 1) (f64.const 1.0))))

    ;; Phase 3: Final combine -> OUT_HEIGHTS (f32@88064, aliasing BUF_C at 4*idx < 8*idx) + OUT_MAT@9216.
    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))
    (local.set $mesaSandThresh (f64.mul (local.get $scaleM) (f64.const 0.78)))

    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $rowDone
      (loop $rowLp
        (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $escRise (f64.load offset=5872 (i32.shl (local.get $row) (i32.const 3))))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $mOff (i32.mul (local.get $mRow) (i32.const 65)))

        (local.set $col (i32.const 0))
        (block $colDone
          (loop $colLp
            (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $addr8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $terracedM (f64.load offset=14336 (local.get $addr8)))

            (if (i32.gt_s (local.get $localOct) (i32.const 0))
              (then
                (local.set $fbm
                  (call $clampUnit (f64.div (f64.load offset=51200 (local.get $addr8)) (local.get $localNorm))))
                (local.set $ridge
                  (f64.sub
                    (call $clampUnit (f64.div (f64.load offset=88064 (local.get $addr8)) (local.get $localNorm)))
                    (f64.const 0.35)))
                (local.set $detailM
                  (f64.mul
                    (f64.add (f64.mul (local.get $fbm) (f64.const 0.55)) (f64.mul (local.get $ridge) (f64.const 0.45)))
                    (f64.add (f64.const 3.5)
                      (f64.mul (call $smoothstep (f64.const -2.0) (f64.const 18.0) (local.get $terracedM)) (f64.const 22.0))))))
              (else
                (local.set $detailM (f64.const 0.0))))

            (local.set $h (f64.add (f64.add (local.get $terracedM) (local.get $detailM)) (local.get $escRise)))
            (f32.store offset=88064 (i32.shl (local.get $idx) (i32.const 2)) (f32.demote_f64 (local.get $h)))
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
                  (if (f64.lt (local.get $h) (f64.const 11.0))
                    (then (local.set $mat (local.get $idGrass)) (br $matDone)))
                  (if (f64.lt (local.get $h) (f64.const 28.0))
                    (then (local.set $mat (local.get $idSand)) (br $matDone)))
                  (if (f64.gt (local.get $h) (local.get $mesaSandThresh))
                    (then (local.set $mat (local.get $idSand)) (br $matDone)))
                  (local.set $mat (local.get $idRock)))
                (i32.store8 offset=9216 (i32.add (local.get $mOff) (local.get $mCol)) (local.get $mat))))

            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colLp)))

        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rowLp)))

    (f64.store offset=4736 (i32.const 0) (local.get $minH))
    (f64.store offset=4744 (i32.const 0) (local.get $maxH)))
)

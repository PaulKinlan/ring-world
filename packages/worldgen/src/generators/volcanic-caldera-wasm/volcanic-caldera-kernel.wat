;; Hand-written WebAssembly Text (WAT) Volcanic Caldera tile heightfield & material kernel
;; for @arcward/worldgen (`volcanic-caldera-v1`, Paul Request #13, Refs #736, #2219).
;;
;; Strictly <= 4,096 bytes compiled with zero WASM imports and static 2-page linear memory
;; (131,072 bytes, zero memory.grow), so `new WebAssembly.Module(bytes)` and
;; `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
;; and Node without async public APIs.
;;
;; Memory layout (2 pages = 131,072 bytes):
;;   0      ..  2047 : GX[256] (f64)
;;   2048   ..  4095 : GY[256] (f64)
;;   4096   ..  4223 : OCT_H0_MACRO[32] (i32)
;;   4224   ..  4351 : OCT_H0_FBM[32] (i32)
;;   4352   ..  4479 : OCT_H0_RIDGED[32] (i32)
;;   4480   ..  4495 : OUT_MINMAX[2] (f64: [0]=minH, [1]=maxH)
;;   4544   ..  5079 : COL_SNORM[67] (f64)
;;   5080   ..  5615 : COL_MACRO_X[67] (f64)
;;   5616   ..  6151 : COL_LX[67] (f64)
;;   6152   ..  6687 : ROW_UNORM[67] (f64)
;;   6688   ..  7223 : ROW_MACRO_Y[67] (f64)
;;   7224   ..  7759 : ROW_LY[67] (f64)
;;   7760   ..  8295 : ROW_EDGELIFT[67] (f64)
;;   8296   ..  8831 : SCR_X_CUR[67] (f64)
;;   8832   ..  9367 : SCR_TX[67] (f64)
;;   9368   ..  9903 : SCR_U[67] (f64)
;;   9904   .. 10171 : SCR_FX[67] (i32)
;;   10172  .. 10439 : SCR_X1[67] (i32)
;;   10440  .. 10707 : SCR_HX0[67] (i32)
;;   10708  .. 10975 : SCR_HX1[67] (i32)
;;   11264  .. 14143 : CELL_TBL[20 * 6 * 3 = 360 f64s] (precomputed jx, jy, rimRadius)
;;   16384  .. 52295 : BUF_MACRO[4489] (f64)
;;   52296  .. 88207 : BUF_FBM[4489] (f64) / overlaid by OUT_HEIGHTS[4489] (f32: 52296..70251)
;;   88208  ..124119 : BUF_RIDGED[4489] (f64)
;;   124200 ..128424 : OUT_MAT[4225] (u8)

(module
  (memory (export "mem") 2)

  ;; xxHash32 lane update matching packages/rng/src/hash.ts bit-for-bit.
  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17))
      (i32.const 668265263)))

  ;; xxHash32 final lane + avalanche -> 0..255 gradient index bit-for-bit.
  (func $gIdx (param $hx i32) (param $y i32) (result i32)
    (local $acc i32)
    (local.set $acc (call $hashLane (local.get $hx) (local.get $y)))
    (local.set $acc
      (i32.mul
        (i32.xor (local.get $acc) (i32.shr_u (local.get $acc) (i32.const 15)))
        (i32.const -2048144777)))
    (local.set $acc
      (i32.mul
        (i32.xor (local.get $acc) (i32.shr_u (local.get $acc) (i32.const 13)))
        (i32.const -1028477379)))
    (local.set $acc (i32.xor (local.get $acc) (i32.shr_u (local.get $acc) (i32.const 16))))
    (i32.shl (i32.shr_u (local.get $acc) (i32.const 24)) (i32.const 3)))

  ;; Quintic fade 6t^5 - 15t^4 + 10t^3 matching packages/noise/src/lattice.ts.
  (func $fade (param $t f64) (result f64)
    (f64.mul
      (f64.mul (f64.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64.add
        (f64.mul (local.get $t) (f64.sub (f64.mul (local.get $t) (f64.const 6.0)) (f64.const 15.0)))
        (f64.const 10.0))))

  ;; Clamp f64 to [lo, hi].
  (func $clampRange (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $v) (local.get $lo))
      (then (return (local.get $lo))))
    (if (f64.gt (local.get $v) (local.get $hi))
      (then (return (local.get $hi))))
    (local.get $v))

  ;; Hermite smoothstep matching @arcward/detmath smoothstep for e0 < e1.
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

  ;; Exact periodic wrap matching packages/noise/src/fractal.ts wrap(x, period).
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

  ;; Veltkamp square residual `x^2 - hi` for exact dhypot.
  (func $veltkampLo (param $x f64) (param $sq f64) (result f64)
    (local $c f64)
    (local $h f64)
    (local $l f64)
    (local.set $c (f64.mul (local.get $x) (f64.const 134217729.0)))
    (local.set $h (f64.add (f64.sub (local.get $x) (local.get $c)) (local.get $c)))
    (local.set $l (f64.sub (local.get $x) (local.get $h)))
    (f64.add
      (f64.add
        (f64.sub (f64.mul (local.get $h) (local.get $h)) (local.get $sq))
        (f64.mul (f64.mul (f64.const 2.0) (local.get $h)) (local.get $l)))
      (f64.mul (local.get $l) (local.get $l))))

  ;; Exact Veltkamp-splitting hypotenuse matching @arcward/detmath dhypot for finite inputs.
  (func $dhypot (param $x f64) (param $y f64) (result f64)
    (local $t f64)
    (local $z f64)
    (local $hx f64)
    (local $hy f64)
    (local $ex i32)
    (local $ey i32)

    (local.set $x (f64.abs (local.get $x)))
    (local.set $y (f64.abs (local.get $y)))
    (if (f64.lt (local.get $x) (local.get $y))
      (then
        (local.set $t (local.get $x))
        (local.set $x (local.get $y))
        (local.set $y (local.get $t))))
    (if (f64.eq (local.get $y) (f64.const 0.0))
      (then (return (local.get $x))))
    (local.set $ex (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 52))))
    (local.set $ey (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $y)) (i64.const 52))))
    (if (i32.gt_s (i32.sub (local.get $ex) (local.get $ey)) (i32.const 64))
      (then (return (f64.add (local.get $x) (local.get $y)))))
    (local.set $z (f64.const 1.0))
    (if (i32.lt_s (local.get $ey) (i32.const 573))
      (then
        (local.set $z (f64.const 1.90109156629516e-211))
        (local.set $t (f64.const 5.260135901548374e210))
        (local.set $x (f64.mul (local.get $x) (local.get $t)))
        (local.set $y (f64.mul (local.get $y) (local.get $t)))))
    (local.set $hx (f64.mul (local.get $x) (local.get $x)))
    (local.set $hy (f64.mul (local.get $y) (local.get $y)))
    (f64.mul (local.get $z)
      (f64.sqrt
        (f64.add
          (f64.add
            (f64.add (call $veltkampLo (local.get $y) (local.get $hy))
              (call $veltkampLo (local.get $x) (local.get $hx)))
            (local.get $hy))
          (local.get $hx)))))

  ;; Separable octave noise pass matching @arcward/noise fbm2 / ridged2 bit-for-bit.
  ;; Mode: 0 = fbm2, 1 = ridged2.
  (func $accumField
    (param $xArrOff i32)
    (param $yArrOff i32)
    (param $h0Base i32)
    (param $octCount i32)
    (param $gain f64)
    (param $firstPeriodX f64)
    (param $mode i32)
    (param $outBase i32)

    (local $oct i32)
    (local $row i32)
    (local $col i32)
    (local $amp f64)
    (local $norm f64)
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
    (local $s f64)
    (local $rowOff i32)
    (local $addr i32)
    (local $col4 i32)
    (local $isFirst i32)
    (local $isLast i32)

    (if (i32.le_s (local.get $octCount) (i32.const 0))
      (then (return)))

    (local.set $zero (f64.const 0.0))
    (local.set $one (f64.const 1.0))
    (local.set $two (f64.const 2.0))

    ;; Seed wrapped column X into SCR_X_CUR (8296).
    (local.set $col (i32.const 0))
    (block $seedDone
      (loop $seedLp
        (br_if $seedDone (i32.ge_s (local.get $col) (i32.const 67)))
        (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
        (f64.store offset=8296 (local.get $addr)
          (call $wrapPos
            (f64.load (i32.add (local.get $xArrOff) (local.get $addr)))
            (local.get $firstPeriodX)))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $seedLp)))

    (local.set $amp (local.get $one))
    (local.set $norm (local.get $zero))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (local.get $one))
    (local.set $oct (i32.const 0))

    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $octCount)))
        (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
        (local.set $isFirst (i32.eqz (local.get $oct)))
        (local.set $isLast (i32.eq (i32.add (local.get $oct) (i32.const 1)) (local.get $octCount)))
        (local.set $h0 (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $oct) (i32.const 2)))))

        ;; Prepare column lattice indices and hashes once per octave.
        (local.set $col (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
            (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
            (local.set $x (f64.load offset=8296 (local.get $addr)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $x1 (f64.add (local.get $fx) (local.get $one)))
            (if (f64.eq (local.get $x1) (local.get $px))
              (then (local.set $x1 (local.get $zero))))
            (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
            (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
            (f64.store offset=8832 (local.get $addr) (local.get $tx))
            (f64.store offset=9368 (local.get $addr) (call $fade (local.get $tx)))
            (i32.store offset=9904 (local.get $col4) (local.get $fxI))
            (i32.store offset=10172 (local.get $col4) (local.get $x1I))
            (i32.store offset=10440 (local.get $col4) (call $hashLane (local.get $h0) (local.get $fxI)))
            (i32.store offset=10708 (local.get $col4) (call $hashLane (local.get $h0) (local.get $x1I)))
            (f64.store offset=8296 (local.get $addr) (f64.mul (local.get $x) (local.get $two)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y
              (f64.mul
                (f64.load (i32.add (local.get $yArrOff) (i32.shl (local.get $row) (i32.const 3))))
                (local.get $scalePow)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (local.get $one)))
            (local.set $v (call $fade (local.get $ty)))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $y1I (i32.add (local.get $fyI) (i32.const 1)))
            (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))
            (local.set $hasPrev (i32.const 0))
            (local.set $prevFxI (i32.const 0))
            (local.set $prevX1I (i32.const 0))

            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                (local.set $fxI (i32.load offset=9904 (local.get $col4)))
                (local.set $x1I (i32.load offset=10172 (local.get $col4)))

                (if (i32.eqz
                      (i32.and (local.get $hasPrev)
                        (i32.and
                          (i32.eq (local.get $fxI) (local.get $prevFxI))
                          (i32.eq (local.get $x1I) (local.get $prevX1I)))))
                  (then
                    (local.set $hasPrev (i32.const 1))
                    (local.set $prevFxI (local.get $fxI))
                    (local.set $prevX1I (local.get $x1I))
                    (local.set $hx0 (i32.load offset=10440 (local.get $col4)))
                    (local.set $hx1 (i32.load offset=10708 (local.get $col4)))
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
                (local.set $tx (f64.load offset=8832 (local.get $addr)))
                (local.set $sx (f64.sub (local.get $tx) (local.get $one)))
                (local.set $u (f64.load offset=9368 (local.get $addr)))

                (local.set $d00 (f64.add (f64.mul (local.get $gx00) (local.get $tx)) (local.get $gy00Ty)))
                (local.set $d10 (f64.add (f64.mul (local.get $gx10) (local.get $sx)) (local.get $gy10Ty)))
                (local.set $d01 (f64.add (f64.mul (local.get $gx01) (local.get $tx)) (local.get $gy01Sy)))
                (local.set $d11 (f64.add (f64.mul (local.get $gx11) (local.get $sx)) (local.get $gy11Sy)))
                (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
                (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
                (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))

                (if (local.get $mode)
                  (then
                    (local.set $r (f64.sub (local.get $one) (f64.abs (local.get $n))))
                    (local.set $n
                      (f64.sub (f64.mul (f64.mul (local.get $two) (local.get $r)) (local.get $r)) (local.get $one)))))

                (local.set $addr
                  (i32.add (local.get $outBase) (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3))))
                (local.set $s
                  (f64.add
                    (if (result f64) (local.get $isFirst)
                      (then (local.get $zero))
                      (else (f64.load (local.get $addr))))
                    (f64.mul (local.get $amp) (local.get $n))))
                (if (local.get $isLast)
                  (then
                    (local.set $s
                      (call $clampRange (f64.div (local.get $s) (local.get $norm)) (f64.const -1.0) (local.get $one)))))
                (f64.store (local.get $addr) (local.get $s))

                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $colLp)))

            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (local.get $two)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (local.get $two)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  (func (export "evalVolcanicCalderaTile")
    (param $macroPeriodS i32)
    (param $macroOct i32)
    (param $macroGain f64)
    (param $localPeriodS i32)
    (param $safeOct i32)
    (param $localGain f64)
    (param $amp f64)
    (param $cellsS i32)
    (param $riftWaterBias f64)
    (param $lakeSurfaceH f64)
    (param $idWater i32)
    (param $idRock i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idSnow i32)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $rowOff i32)
    (local $mRowOff i32)
    (local $uNorm f64)
    (local $edgeLift f64)
    (local $gy f64)
    (local $iy0 i32)
    (local $sNorm f64)
    (local $gx f64)
    (local $ix0 i32)
    (local $macroFbm f64)
    (local $warp f64)
    (local $dyCell i32)
    (local $dxCell i32)
    (local $cy i32)
    (local $rawDy f64)
    (local $rawCx i32)
    (local $rawDx f64)
    (local $wCx i32)
    (local $cellPtr i32)
    (local $dx f64)
    (local $dy f64)
    (local $dist f64)
    (local $rimRadius f64)
    (local $rWarped f64)
    (local $cellOuter f64)
    (local $cellRim f64)
    (local $cellRimSq f64)
    (local $cellInside f64)
    (local $cellDip f64)
    (local $cellLake f64)
    (local $cellInnerRim f64)
    (local $rimPeak f64)
    (local $rimPeakSq f64)
    (local $insideCaldera f64)
    (local $outerSlope f64)
    (local $craterDip f64)
    (local $lakeWeight f64)
    (local $innerRimMask f64)
    (local $shelfRaw f64)
    (local $shelfIdx f64)
    (local $shelfFrac f64)
    (local $shelfHeight f64)
    (local $isGeo i32)
    (local $detailH f64)
    (local $shieldBase f64)
    (local $craterFloorH f64)
    (local $h f64)
    (local $lakeDepthBlend f64)
    (local $targetLakeFloorH f64)
    (local $isLake i32)
    (local $rimWallMask f64)
    (local $matId i32)
    (local $minH f64)
    (local $maxH f64)
    (local $zero f64)
    (local $one f64)

    (local.set $zero (f64.const 0.0))
    (local.set $one (f64.const 1.0))

    ;; 1. Accumulate macro fbm, local fbm, and local ridged across 67x67 tile grid.
    (call $accumField
      (i32.const 5080) (i32.const 6688) (i32.const 4096)
      (local.get $macroOct) (local.get $macroGain)
      (f64.convert_i32_s (local.get $macroPeriodS))
      (i32.const 0) (i32.const 16384))

    (if (i32.gt_s (local.get $safeOct) (i32.const 0))
      (then
        (call $accumField
          (i32.const 5616) (i32.const 7224) (i32.const 4224)
          (local.get $safeOct) (local.get $localGain)
          (f64.convert_i32_s (local.get $localPeriodS))
          (i32.const 0) (i32.const 52296))
        (call $accumField
          (i32.const 5616) (i32.const 7224) (i32.const 4352)
          (local.get $safeOct) (local.get $localGain)
          (f64.convert_i32_s (local.get $localPeriodS))
          (i32.const 1) (i32.const 88208))))

    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))

    ;; 2. Combine 3x3 caldera Voronoi cells, crater lakes, heights (f32), min/max, and materials (u8).
    (local.set $row (i32.const 0))
    (block $rowDone
      (loop $rowLp
        (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $uNorm (f64.load offset=6152 (i32.shl (local.get $row) (i32.const 3))))
        (local.set $edgeLift (f64.load offset=7760 (i32.shl (local.get $row) (i32.const 3))))
        (local.set $gy (f64.mul (f64.add (f64.mul (local.get $uNorm) (f64.const 0.5)) (f64.const 0.5)) (f64.const 3.0)))
        (local.set $iy0 (i32.trunc_f64_s (f64.floor (local.get $gy))))
        (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $mRowOff (i32.mul (local.get $mRow) (i32.const 65)))

        (local.set $col (i32.const 0))
        (block $colDone
          (loop $colLp
            (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $idx (i32.add (local.get $rowOff) (local.get $col)))
            (local.set $sNorm (f64.load offset=4544 (i32.shl (local.get $col) (i32.const 3))))
            (local.set $macroFbm (f64.load offset=16384 (i32.shl (local.get $idx) (i32.const 3))))

            (local.set $detailH (local.get $zero))
            (if (i32.gt_s (local.get $safeOct) (i32.const 0))
              (then
                (local.set $detailH
                  (f64.mul
                    (f64.mul
                      (f64.add
                        (f64.mul (f64.load offset=52296 (i32.shl (local.get $idx) (i32.const 3))) (f64.const 0.35))
                        (f64.mul
                          (f64.sub (f64.load offset=88208 (i32.shl (local.get $idx) (i32.const 3))) (f64.const 0.3))
                          (f64.const 0.65)))
                      (local.get $amp))
                    (f64.const 0.32)))))

            (local.set $gx (f64.mul (local.get $sNorm) (f64.convert_i32_s (local.get $cellsS))))
            (local.set $ix0 (i32.trunc_f64_s (f64.floor (local.get $gx))))
            (local.set $warp
              (call $clampRange (f64.mul (local.get $macroFbm) (f64.const 0.03)) (f64.const -0.035) (f64.const 0.035)))

            (local.set $rimPeak (local.get $zero))
            (local.set $rimPeakSq (local.get $zero))
            (local.set $insideCaldera (local.get $zero))
            (local.set $outerSlope (local.get $zero))
            (local.set $craterDip (local.get $zero))
            (local.set $lakeWeight (local.get $zero))
            (local.set $innerRimMask (local.get $zero))

            (local.set $dyCell (i32.const -1))
            (block $dyDone
              (loop $dyLp
                (br_if $dyDone (i32.gt_s (local.get $dyCell) (i32.const 1)))
                (local.set $cy (i32.add (local.get $iy0) (local.get $dyCell)))
                (local.set $rawDy (f64.sub (local.get $gy) (f64.convert_i32_s (local.get $cy))))
                (if (i32.and (f64.gt (local.get $rawDy) (f64.const -0.3)) (f64.lt (local.get $rawDy) (f64.const 1.3)))
                  (then
                    (local.set $dxCell (i32.const -1))
                    (block $dxDone
                      (loop $dxLp
                        (br_if $dxDone (i32.gt_s (local.get $dxCell) (i32.const 1)))
                        (local.set $rawCx (i32.add (local.get $ix0) (local.get $dxCell)))
                        (local.set $rawDx (f64.sub (local.get $gx) (f64.convert_i32_s (local.get $rawCx))))
                        (if (i32.and (f64.gt (local.get $rawDx) (f64.const -0.3)) (f64.lt (local.get $rawDx) (f64.const 1.3)))
                          (then
                            (local.set $wCx (i32.rem_s (local.get $rawCx) (local.get $cellsS)))
                            (if (i32.lt_s (local.get $wCx) (i32.const 0))
                              (then (local.set $wCx (i32.add (local.get $wCx) (local.get $cellsS)))))
                            (local.set $cellPtr
                              (i32.add (i32.const 11264)
                                (i32.mul
                                  (i32.add (i32.mul (i32.add (local.get $cy) (i32.const 1)) (local.get $cellsS)) (local.get $wCx))
                                  (i32.const 24))))
                            (local.set $dx (f64.sub (local.get $rawDx) (f64.load offset=0 (local.get $cellPtr))))
                            (if (i32.and (f64.lt (local.get $dx) (f64.const 0.65)) (f64.gt (local.get $dx) (f64.const -0.65)))
                              (then
                                (local.set $dy (f64.sub (local.get $rawDy) (f64.load offset=8 (local.get $cellPtr))))
                                (if (i32.and (f64.lt (local.get $dy) (f64.const 0.65)) (f64.gt (local.get $dy) (f64.const -0.65)))
                                  (then
                                    (local.set $dist (call $dhypot (local.get $dx) (local.get $dy)))
                                    (local.set $rimRadius (f64.load offset=16 (local.get $cellPtr)))
                                    (local.set $rWarped (f64.add (local.get $dist) (local.get $warp)))
                                    (local.set $cellOuter
                                      (f64.sub (local.get $one)
                                        (call $smoothstep (local.get $rimRadius) (f64.add (local.get $rimRadius) (f64.const 0.28)) (local.get $rWarped))))
                                    (if (f64.gt (local.get $cellOuter) (local.get $zero))
                                      (then
                                        (local.set $cellRim
                                          (f64.sub (local.get $one)
                                            (call $smoothstep (local.get $zero) (f64.const 0.13) (f64.abs (f64.sub (local.get $rWarped) (local.get $rimRadius))))))
                                        (local.set $cellRimSq (f64.mul (local.get $cellRim) (local.get $cellRim)))
                                        (local.set $cellInside
                                          (f64.sub (local.get $one)
                                            (call $smoothstep (f64.sub (local.get $rimRadius) (f64.const 0.08)) (f64.sub (local.get $rimRadius) (f64.const 0.01)) (local.get $rWarped))))
                                        (local.set $cellDip
                                          (f64.mul (local.get $cellInside)
                                            (f64.sub (local.get $one)
                                              (call $smoothstep (local.get $zero) (f64.mul (local.get $rimRadius) (f64.const 0.65)) (local.get $rWarped)))))
                                        (local.set $cellLake
                                          (f64.mul
                                            (call $smoothstep (f64.const 0.55) (f64.const 0.85) (local.get $cellInside))
                                            (f64.sub (local.get $one)
                                              (call $smoothstep (f64.mul (local.get $rimRadius) (f64.const 0.42)) (f64.mul (local.get $rimRadius) (f64.const 0.68)) (local.get $rWarped)))))
                                        (local.set $cellInnerRim
                                          (f64.mul
                                            (call $smoothstep (f64.sub (local.get $rimRadius) (f64.const 0.1)) (local.get $rimRadius) (local.get $rWarped))
                                            (local.get $cellInside)))

                                        (local.set $outerSlope
                                          (f64.add (local.get $outerSlope)
                                            (f64.sub (local.get $cellOuter) (f64.mul (local.get $outerSlope) (local.get $cellOuter)))))
                                        (local.set $rimPeak
                                          (f64.add (local.get $rimPeak)
                                            (f64.sub (local.get $cellRim) (f64.mul (local.get $rimPeak) (local.get $cellRim)))))
                                        (local.set $rimPeakSq
                                          (f64.add (local.get $rimPeakSq)
                                            (f64.sub (local.get $cellRimSq) (f64.mul (local.get $rimPeakSq) (local.get $cellRimSq)))))
                                        (local.set $insideCaldera
                                          (f64.add (local.get $insideCaldera)
                                            (f64.sub (local.get $cellInside) (f64.mul (local.get $insideCaldera) (local.get $cellInside)))))
                                        (local.set $craterDip
                                          (f64.add (local.get $craterDip)
                                            (f64.sub (local.get $cellDip) (f64.mul (local.get $craterDip) (local.get $cellDip)))))
                                        (local.set $lakeWeight
                                          (f64.add (local.get $lakeWeight)
                                            (f64.sub (local.get $cellLake) (f64.mul (local.get $lakeWeight) (local.get $cellLake)))))
                                        (local.set $innerRimMask
                                          (f64.add (local.get $innerRimMask)
                                            (f64.sub (local.get $cellInnerRim) (f64.mul (local.get $innerRimMask) (local.get $cellInnerRim)))))))))))))
                        (local.set $dxCell (i32.add (local.get $dxCell) (i32.const 1)))
                        (br $dxLp)))))
                (local.set $dyCell (i32.add (local.get $dyCell) (i32.const 1)))
                (br $dyLp)))

            (local.set $shelfRaw
              (call $clampRange
                (f64.mul (f64.add (f64.mul (local.get $macroFbm) (f64.const 0.5)) (f64.const 0.5)) (f64.const 4.0))
                (local.get $zero) (f64.const 4.0)))
            (local.set $shelfIdx (f64.floor (local.get $shelfRaw)))
            (local.set $shelfFrac (f64.sub (local.get $shelfRaw) (local.get $shelfIdx)))
            (local.set $shelfHeight
              (f64.mul
                (f64.mul
                  (f64.div
                    (f64.add (local.get $shelfIdx) (call $smoothstep (f64.const 0.7) (f64.const 0.95) (local.get $shelfFrac)))
                    (f64.const 4.0))
                  (local.get $amp))
                (f64.const 0.24)))
            (local.set $isGeo
              (i32.and
                (i32.and (f64.lt (local.get $insideCaldera) (f64.const 0.1)) (f64.lt (local.get $rimPeak) (f64.const 0.25)))
                (f64.lt (local.get $shelfFrac) (f64.const 0.65))))

            (local.set $shieldBase
              (f64.add
                (f64.add (local.get $shelfHeight) (f64.mul (f64.mul (local.get $outerSlope) (local.get $amp)) (f64.const 0.42)))
                (f64.mul (f64.mul (local.get $rimPeakSq) (local.get $amp)) (f64.const 0.68))))
            (local.set $craterFloorH
              (f64.sub
                (f64.mul (local.get $amp) (f64.const 0.07))
                (f64.mul (f64.mul (f64.const 0.14) (local.get $amp)) (local.get $craterDip))))
            (local.set $h
              (f64.add
                (f64.add
                  (f64.add
                    (f64.add
                      (f64.mul (local.get $shieldBase) (f64.sub (local.get $one) (local.get $insideCaldera)))
                      (f64.mul (local.get $craterFloorH) (local.get $insideCaldera)))
                    (f64.mul (local.get $detailH)
                      (f64.add (f64.const 0.2)
                        (f64.mul (f64.const 0.8) (f64.sub (local.get $one) (f64.mul (local.get $insideCaldera) (f64.const 0.75)))))))
                  (f64.mul (local.get $riftWaterBias) (f64.sub (local.get $one) (local.get $outerSlope))))
                (local.get $edgeLift)))

            (local.set $lakeDepthBlend
              (f64.mul (local.get $lakeWeight)
                (f64.sub (local.get $one)
                  (call $smoothstep
                    (f64.sub (local.get $lakeSurfaceH) (f64.const 2.0))
                    (f64.add (local.get $lakeSurfaceH) (f64.const 10.0))
                    (local.get $h)))))
            (local.set $targetLakeFloorH
              (f64.sub (local.get $lakeSurfaceH) (f64.mul (f64.const 4.0) (local.get $lakeWeight))))
            (local.set $h
              (f64.add (local.get $h)
                (f64.mul (f64.mul (f64.sub (local.get $targetLakeFloorH) (local.get $h)) (local.get $lakeDepthBlend)) (f64.const 0.85))))

            (f32.store offset=52296 (i32.shl (local.get $idx) (i32.const 2)) (f32.demote_f64 (local.get $h)))
            (if (f64.lt (local.get $h) (local.get $minH))
              (then (local.set $minH (local.get $h))))
            (if (f64.gt (local.get $h) (local.get $maxH))
              (then (local.set $maxH (local.get $h))))

            (local.set $mCol (i32.sub (local.get $col) (i32.const 1)))
            (if (i32.and
                  (i32.and (i32.ge_s (local.get $mRow) (i32.const 0)) (i32.lt_s (local.get $mRow) (i32.const 65)))
                  (i32.and (i32.ge_s (local.get $mCol) (i32.const 0)) (i32.lt_s (local.get $mCol) (i32.const 65))))
              (then
                (local.set $isLake
                  (i32.and (f64.gt (local.get $lakeWeight) (f64.const 0.35)) (f64.le (local.get $h) (local.get $lakeSurfaceH))))
                (local.set $rimWallMask
                  (call $clampRange (f64.add (f64.mul (local.get $rimPeak) (f64.const 1.15)) (local.get $innerRimMask)) (local.get $zero) (local.get $one)))
                (if (i32.or (f64.le (local.get $h) (local.get $zero)) (local.get $isLake))
                  (then (local.set $matId (local.get $idWater)))
                  (else
                    (if (i32.and (f64.gt (local.get $h) (f64.mul (local.get $amp) (f64.const 0.88))) (f64.lt (local.get $rimWallMask) (f64.const 0.7)))
                      (then (local.set $matId (local.get $idSnow)))
                      (else
                        (if (i32.or (f64.gt (local.get $rimWallMask) (f64.const 0.32)) (f64.gt (local.get $h) (f64.mul (local.get $amp) (f64.const 0.42))))
                          (then (local.set $matId (local.get $idRock)))
                          (else
                            (if (i32.and (local.get $isGeo) (f64.lt (local.get $h) (f64.mul (local.get $amp) (f64.const 0.18))))
                              (then (local.set $matId (local.get $idSand)))
                              (else (local.set $matId (local.get $idGrass))))))))))
                (i32.store8 offset=124200 (i32.add (local.get $mRowOff) (local.get $mCol)) (local.get $matId))))

            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colLp)))

        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rowLp)))

    (f64.store offset=4480 (i32.const 0) (local.get $minH))
    (f64.store offset=4488 (i32.const 0) (local.get $maxH)))
)

;; Hand-written WebAssembly Text (WAT) Archipelago tile heightfield & material kernel
;; for @arcward/worldgen (`archipelago-v1`, Paul Request #13, Refs #736, #2219).
;;
;; Strictly <= 4,096 bytes compiled with zero WASM imports and static 2-page linear memory
;; (131,072 bytes, zero memory.grow), so `new WebAssembly.Module(bytes)` and
;; `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
;; and Node without async public APIs.
;;
;; Memory layout (2 pages = 131,072 bytes):
;;   0      ..  2047 : GX[256] (f64)
;;   2048   ..  4095 : GY[256] (f64)
;;   4096   ..  4223 : OCT_H0_CHAIN[32] (i32)
;;   4224   ..  4351 : OCT_H0_FBM[32] (i32)
;;   4352   ..  4479 : OCT_H0_RIDGED[32] (i32)
;;   4480   ..  4495 : OUT_MINMAX[2] (f64: [0]=minH, [1]=maxH)
;;   4544   ..  5079 : COL_SWRAP[67] (f64)
;;   5080   ..  5615 : COL_LX[67] (f64)
;;   5616   ..  6151 : ROW_UM[67] (f64)
;;   6152   ..  6687 : ROW_LY[67] (f64)
;;   6688   ..  7223 : ROW_BOUNDRISE[67] (f64)
;;   7224   ..  7759 : SCR_X_CUR[67] (f64)
;;   7760   ..  8295 : SCR_TX[67] (f64)
;;   8296   ..  8831 : SCR_U[67] (f64)
;;   8832   ..  9367 : COL_HPAIR[67] (67 x 8 B: hx0:i32, hx1:i32)
;;   9376   ..  9911 : SCR_SX[67] (f64)
;;   10496  .. 11071 : CELL_CACHE[9 * 64B] (8 f64s/cell)
;;   12288  .. 48199 : BUF_A[4489] (f64: fbm -> detailMix)
;;   49152  .. 85063 : BUF_B[4489] (f64: ridged -> chainBias)
;;   86016  ..103971 : OUT_HEIGHTS[4489] (f32)
;;   104448 ..108672 : OUT_MAT[4225] (u8)

(module
  (memory (export "mem") 2 2)

  ;; xxHash32 lane update matching @arcward/noise and @arcward/rng bit-for-bit.
  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17))
      (i32.const 668265263)))

  ;; xxHash32 final lane + avalanche matching @arcward/noise and @arcward/rng bit-for-bit.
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

  ;; Fixed-width i32x4 4-corner xxHash32 avalanche -> GX/GY byte offsets [i00, i10, i01, i11].
  (func $hash4GradMix (param $hxPairPtr i32) (param $yMixVec v128) (result v128)
    (local $h v128)
    (local.set $h
      (i32x4.add
        (v128.load64_splat align=8 (local.get $hxPairPtr))
        (local.get $yMixVec)))
    (local.set $h
      (i32x4.mul
        (v128.or (i32x4.shl (local.get $h) (i32.const 17)) (i32x4.shr_u (local.get $h) (i32.const 15)))
        (i32x4.splat (i32.const 668265263))))
    (local.set $h
      (i32x4.mul
        (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 15)))
        (i32x4.splat (i32.const -2048144777))))
    (local.set $h
      (i32x4.mul
        (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13)))
        (i32x4.splat (i32.const -1028477379))))
    (i32x4.shl
      (i32x4.shr_u
        (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16)))
        (i32.const 24))
      (i32.const 3)))

  ;; toUnit(hash2(seed, x, y)) matching @arcward/rng bit-for-bit (P5 + 8 = 0x165667b9).
  (func $hash2Unit (param $seed i32) (param $x i32) (param $y i32) (result f64)
    (f64.mul
      (f64.convert_i32_u
        (call $hashY
          (call $hashLane (i32.add (local.get $seed) (i32.const 0x165667b9)) (local.get $x))
          (local.get $y)))
      (f64.const 2.3283064365386963e-10)))

  ;; Quintic fade 6t^5 - 15t^4 + 10t^3 matching packages/noise/src/lattice.ts fade.
  (func $fade (param $t f64) (result f64)
    (f64.mul
      (f64.mul (f64.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64.add
        (f64.mul (local.get $t) (f64.sub (f64.mul (local.get $t) (f64.const 6.0)) (f64.const 15.0)))
        (f64.const 10.0))))

  ;; Clamp f64 to [-1, 1] matching packages/noise/src/lattice.ts clampUnit.
  (func $clampUnit (param $v f64) (result f64)
    (f64.min (f64.max (local.get $v) (f64.const -1.0)) (f64.const 1.0)))

  ;; Hermite smoothstep matching @arcward/detmath smoothstep for finite inputs.
  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (f64.min
        (f64.max
          (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))
          (f64.const 0.0))
        (f64.const 1.0)))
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

  ;; Exact Veltkamp-splitting hypotenuse matching @arcward/detmath dhypot for finite |x|,|y| < 1 using f64x2.
  (func $dhypot (param $x f64) (param $y f64) (result f64)
    (local $t f64)
    (local $z f64)
    (local $ex i32)
    (local $ey i32)
    (local $xyV v128)
    (local $cV v128)
    (local $hV v128)
    (local $lV v128)
    (local $sqV v128)
    (local $loV v128)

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
    (local.set $xyV (f64x2.replace_lane 1 (f64x2.splat (local.get $x)) (local.get $y)))
    (local.set $cV (f64x2.mul (local.get $xyV) (f64x2.splat (f64.const 134217729.0))))
    (local.set $hV (f64x2.add (f64x2.sub (local.get $xyV) (local.get $cV)) (local.get $cV)))
    (local.set $lV (f64x2.sub (local.get $xyV) (local.get $hV)))
    (local.set $sqV (f64x2.mul (local.get $xyV) (local.get $xyV)))
    (local.set $loV
      (f64x2.add
        (f64x2.add
          (f64x2.sub (f64x2.mul (local.get $hV) (local.get $hV)) (local.get $sqV))
          (f64x2.mul (f64x2.mul (f64x2.splat (f64.const 2.0)) (local.get $hV)) (local.get $lV)))
        (f64x2.mul (local.get $lV) (local.get $lV))))
    (f64.mul (local.get $z)
      (f64.sqrt
        (f64.add
          (f64.add
            (f64.add (f64x2.extract_lane 1 (local.get $loV)) (f64x2.extract_lane 0 (local.get $loV)))
            (f64x2.extract_lane 1 (local.get $sqV)))
          (f64x2.extract_lane 0 (local.get $sqV))))))

  ;; fdlibm kernelSin(x, y) & kernelCos(x, y) + 115-bit Cody-Waite reduction on [0, 22].
  (func $trigSmall (param $x f64) (param $isCos i32) (result f64)
    (local $q i32)
    (local $nF f64)
    (local $r f64)
    (local $w f64)
    (local $t f64)
    (local $y0 f64)
    (local $y1 f64)
    (local $z f64)
    (local $v f64)
    (local $hz f64)
    (local $res f64)
    (local $half f64)

    (local.set $half (f64.const 0.5))
    (local.set $nF (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 0.6366197723675814)) (local.get $half))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $nF) (f64.const 1.5707963267341256))))
    (local.set $w (f64.mul (local.get $nF) (f64.const 6.077100506506192e-11)))
    (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
    (if (i32.gt_s
          (i32.sub
            (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 52)))
            (i32.and (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $y0)) (i64.const 52))) (i32.const 0x7ff)))
          (i32.const 16))
      (then
        (local.set $t (local.get $r))
        (local.set $w (f64.mul (local.get $nF) (f64.const 6.07710050359346e-11)))
        (local.set $r (f64.sub (local.get $t) (local.get $w)))
        (local.set $w
          (f64.sub
            (f64.mul (local.get $nF) (f64.const 2.912732056093356e-20))
            (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))))
        (local.set $y0 (f64.sub (local.get $r) (local.get $w)))))
    (local.set $y1 (f64.sub (f64.sub (local.get $r) (local.get $y0)) (local.get $w)))

    (local.set $q
      (i32.and (i32.add (i32.trunc_f64_s (local.get $nF)) (local.get $isCos)) (i32.const 3)))
    (local.set $z (f64.mul (local.get $y0) (local.get $y0)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (if (i32.and (local.get $q) (i32.const 1))
      (then
        (local.set $r
          (f64.add
            (f64.mul (local.get $z)
              (f64.add (f64.const 0.0416666666666666)
                (f64.mul (local.get $z)
                  (f64.add (f64.const -0.001388888888887411)
                    (f64.mul (local.get $z) (f64.const 0.00002480158728947673))))))
            (f64.mul (f64.mul (local.get $w) (local.get $w))
              (f64.add (f64.const -2.7557314351390663e-7)
                (f64.mul (local.get $z)
                  (f64.add (f64.const 2.087572321298175e-9)
                    (f64.mul (local.get $z) (f64.const -1.1359647557788195e-11))))))))
        (local.set $hz (f64.mul (local.get $half) (local.get $z)))
        (local.set $t (f64.const 1.0))
        (local.set $w (f64.sub (local.get $t) (local.get $hz)))
        (local.set $res
          (f64.add (local.get $w)
            (f64.add
              (f64.sub (f64.sub (local.get $t) (local.get $w)) (local.get $hz))
              (f64.sub (f64.mul (local.get $z) (local.get $r)) (f64.mul (local.get $y0) (local.get $y1)))))))
      (else
        (local.set $r
          (f64.add
            (f64.add (f64.const 0.00833333333332249)
              (f64.mul (local.get $z)
                (f64.add (f64.const -0.0001984126982985795)
                  (f64.mul (local.get $z) (f64.const 0.0000027557313707070068)))))
            (f64.mul (f64.mul (local.get $z) (local.get $w))
              (f64.add (f64.const -2.5050760253406863e-8)
                (f64.mul (local.get $z) (f64.const 1.58969099521155e-10))))))
        (local.set $v (f64.mul (local.get $z) (local.get $y0)))
        (local.set $res
          (f64.sub (local.get $y0)
            (f64.sub
              (f64.sub
                (f64.mul (local.get $z)
                  (f64.sub (f64.mul (local.get $half) (local.get $y1)) (f64.mul (local.get $v) (local.get $r))))
                (local.get $y1))
              (f64.mul (local.get $v) (f64.const -0.16666666666666632)))))))
    (if (i32.and (local.get $q) (i32.const 2))
      (then (local.set $res (f64.neg (local.get $res)))))
    (local.get $res))

  ;; Separable 2D periodic gradient noise over 67x67 (COL_LX, ROW_LY) using i32x4 + f64x2 SIMD.
  ;; isRidged == 0: fbm2 raw sum -> outBase; isRidged != 0: ridged2 raw sum -> outBase.
  (func $accumField
    (param $h0Base i32)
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
    (local $sy f64)
    (local $x1 f64)
    (local $fxI i32)
    (local $x1I i32)
    (local $fyI i32)
    (local $y1I i32)
    (local $hasPrev i32)
    (local $curPair i64)
    (local $prevPair i64)
    (local $pairPtr i32)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $n f64)
    (local $rowOff i32)
    (local $addr i32)
    (local $isFirst i32)
    (local $yMixVec v128)
    (local $gIdxVec v128)
    (local $posOneVec v128)
    (local $twoVec v128)
    (local $vVec v128)
    (local $ampVec v128)
    (local $gx00v v128)
    (local $gy00tyV v128)
    (local $gx10v v128)
    (local $gy10tyV v128)
    (local $gx01v v128)
    (local $gy01syV v128)
    (local $gx11v v128)
    (local $gy11syV v128)
    (local $txVec v128)
    (local $sxVec v128)
    (local $uVec v128)
    (local $d00v v128)
    (local $d10v v128)
    (local $d01v v128)
    (local $d11v v128)
    (local $av v128)
    (local $bv v128)
    (local $nVec v128)
    (local $rVec v128)

    (if (i32.le_s (local.get $octCount) (i32.const 0))
      (then (return)))

    (local.set $zero (f64.const 0.0))
    (local.set $one (f64.const 1.0))
    (local.set $two (f64.const 2.0))
    (local.set $posOneVec (f64x2.splat (local.get $one)))
    (local.set $twoVec (f64x2.splat (local.get $two)))

    (local.set $amp (local.get $one))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (local.get $one))
    (local.set $oct (i32.const 0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $octCount)))
        (local.set $isFirst (i32.eqz (local.get $oct)))
        (local.set $h0 (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $oct) (i32.const 2)))))
        (local.set $ampVec (f64x2.splat (local.get $amp)))

        (local.set $col (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
            (local.set $x
              (if (result f64) (local.get $isFirst)
                (then (call $wrapPos (f64.load offset=5080 (local.get $addr)) (local.get $px)))
                (else (f64.load offset=7224 (local.get $addr)))))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $x1 (f64.add (local.get $fx) (local.get $one)))
            (if (f64.eq (local.get $x1) (local.get $px))
              (then (local.set $x1 (local.get $zero))))
            (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
            (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
            (f64.store offset=7760 (local.get $addr) (local.get $tx))
            (f64.store offset=9376 (local.get $addr) (f64.sub (local.get $tx) (local.get $one)))
            (f64.store offset=8296 (local.get $addr) (call $fade (local.get $tx)))
            (i32.store offset=8832 (local.get $addr) (call $hashLane (local.get $h0) (local.get $fxI)))
            (i32.store offset=8836 (local.get $addr) (call $hashLane (local.get $h0) (local.get $x1I)))
            (f64.store offset=7224 (local.get $addr) (f64.mul (local.get $x) (local.get $two)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y
              (f64.mul (f64.load offset=6152 (i32.shl (local.get $row) (i32.const 3))) (local.get $scalePow)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (local.get $one)))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (local.get $one)))))
            (local.set $vVec (f64x2.splat (call $fade (local.get $ty))))
            (local.set $yMixVec
              (i32x4.mul
                (i32x4.replace_lane 3
                  (i32x4.replace_lane 2 (i32x4.splat (local.get $fyI)) (local.get $y1I))
                  (local.get $y1I))
                (i32x4.splat (i32.const -1028477379))))
            (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))
            (local.set $hasPrev (i32.const 0))

            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                (local.set $pairPtr (i32.add (i32.const 8832) (local.get $addr)))
                (local.set $curPair (i64.load (local.get $pairPtr)))
                (if (i32.or (i32.eqz (local.get $hasPrev)) (i64.ne (local.get $curPair) (local.get $prevPair)))
                  (then
                    (local.set $gIdxVec (call $hash4GradMix (local.get $pairPtr) (local.get $yMixVec)))
                    (local.set $i00 (i32x4.extract_lane 0 (local.get $gIdxVec)))
                    (local.set $i10 (i32x4.extract_lane 1 (local.get $gIdxVec)))
                    (local.set $i01 (i32x4.extract_lane 2 (local.get $gIdxVec)))
                    (local.set $i11 (i32x4.extract_lane 3 (local.get $gIdxVec)))
                    (local.set $gx00v (v128.load64_splat align=8 (local.get $i00)))
                    (local.set $gy00tyV (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i00)) (local.get $ty))))
                    (local.set $gx10v (v128.load64_splat align=8 (local.get $i10)))
                    (local.set $gy10tyV (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i10)) (local.get $ty))))
                    (local.set $gx01v (v128.load64_splat align=8 (local.get $i01)))
                    (local.set $gy01syV (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i01)) (local.get $sy))))
                    (local.set $gx11v (v128.load64_splat align=8 (local.get $i11)))
                    (local.set $gy11syV (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i11)) (local.get $sy))))
                    (local.set $prevPair (local.get $curPair))
                    (local.set $hasPrev (i32.const 1))))

                (local.set $txVec (v128.load offset=7760 align=8 (local.get $addr)))
                (local.set $sxVec (v128.load offset=9376 align=8 (local.get $addr)))
                (local.set $uVec (v128.load offset=8296 align=8 (local.get $addr)))

                (local.set $d00v (f64x2.add (f64x2.mul (local.get $gx00v) (local.get $txVec)) (local.get $gy00tyV)))
                (local.set $d10v (f64x2.add (f64x2.mul (local.get $gx10v) (local.get $sxVec)) (local.get $gy10tyV)))
                (local.set $d01v (f64x2.add (f64x2.mul (local.get $gx01v) (local.get $txVec)) (local.get $gy01syV)))
                (local.set $d11v (f64x2.add (f64x2.mul (local.get $gx11v) (local.get $sxVec)) (local.get $gy11syV)))

                (local.set $av (f64x2.add (local.get $d00v) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d10v) (local.get $d00v)))))
                (local.set $bv (f64x2.add (local.get $d01v) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d11v) (local.get $d01v)))))
                (local.set $nVec (f64x2.add (local.get $av) (f64x2.mul (local.get $vVec) (f64x2.sub (local.get $bv) (local.get $av)))))
                (if (local.get $isRidged)
                  (then
                    (local.set $rVec (f64x2.sub (local.get $posOneVec) (f64x2.abs (local.get $nVec))))
                    (local.set $nVec (f64x2.sub (f64x2.mul (f64x2.mul (local.get $twoVec) (local.get $rVec)) (local.get $rVec)) (local.get $posOneVec)))))
                (local.set $nVec (f64x2.mul (local.get $ampVec) (local.get $nVec)))

                (local.set $addr
                  (i32.add (local.get $outBase) (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3))))
                (if
                  (i32.and
                    (i32.lt_s (local.get $col) (i32.const 66))
                    (i64.eq (local.get $curPair) (i64.load (i32.add (local.get $pairPtr) (i32.const 8)))))
                  (then
                    (if (local.get $isFirst)
                      (then (v128.store align=8 (local.get $addr) (local.get $nVec)))
                      (else (v128.store align=8 (local.get $addr) (f64x2.add (v128.load align=8 (local.get $addr)) (local.get $nVec)))))
                    (local.set $col (i32.add (local.get $col) (i32.const 2))))
                  (else
                    (local.set $n (f64x2.extract_lane 0 (local.get $nVec)))
                    (if (local.get $isFirst)
                      (then (f64.store (local.get $addr) (local.get $n)))
                      (else (f64.store (local.get $addr) (f64.add (f64.load (local.get $addr)) (local.get $n)))))
                    (local.set $col (i32.add (local.get $col) (i32.const 1)))))
                (br $colLp)))

            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (local.get $two)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (local.get $two)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  ;; Populates CELL_CACHE[0..count-1] for the 3x3 Voronoi neighborhood around (ix0, iy0).
  (func $fillAtollCache
    (param $ix0 i64)
    (param $iy0 i64)
    (param $periodCells i64)
    (param $atollSeed i32)
    (param $peakScaleM f64)
    (result i32)

    (local $dyCell i32)
    (local $dxCell i32)
    (local $cy64 i64)
    (local $rawCx64 i64)
    (local $cx64 i64)
    (local $cx32 i32)
    (local $cy32 i32)
    (local $count i32)
    (local $base i32)
    (local $spawnU f64)
    (local $kindU f64)
    (local $sizeU f64)
    (local $gapAngle f64)
    (local $baseR f64)
    (local $c02 f64)
    (local $c06 f64)

    (local.set $c02 (f64.const 0.2))
    (local.set $c06 (f64.const 0.6))
    (local.set $count (i32.const 0))
    (local.set $dyCell (i32.const -1))
    (block $dyDone
      (loop $dyLp
        (br_if $dyDone (i32.gt_s (local.get $dyCell) (i32.const 1)))
        (local.set $cy64 (i64.add (local.get $iy0) (i64.extend_i32_s (local.get $dyCell))))
        (local.set $cy32 (i32.wrap_i64 (local.get $cy64)))

        (local.set $dxCell (i32.const -1))
        (block $dxDone
          (loop $dxLp
            (br_if $dxDone (i32.gt_s (local.get $dxCell) (i32.const 1)))
            (local.set $rawCx64 (i64.add (local.get $ix0) (i64.extend_i32_s (local.get $dxCell))))
            (local.set $cx64 (i64.rem_s (local.get $rawCx64) (local.get $periodCells)))
            (local.set $cx64 (select (i64.add (local.get $cx64) (local.get $periodCells)) (local.get $cx64) (i64.lt_s (local.get $cx64) (i64.const 0))))
            (local.set $cx32 (i32.wrap_i64 (local.get $cx64)))

            (local.set $spawnU (call $hash2Unit (local.get $atollSeed) (local.get $cx32) (local.get $cy32)))
            (if (f64.ge (local.get $spawnU) (f64.const 0.3199))
              (then
                (local.set $base (i32.add (i32.const 10496) (i32.shl (local.get $count) (i32.const 6))))
                (f64.store offset=0 (local.get $base) (local.get $spawnU))
                (f64.store offset=8 (local.get $base)
                  (f64.add (f64.convert_i64_s (local.get $rawCx64))
                    (f64.add (local.get $c02)
                      (f64.mul (local.get $c06)
                        (call $hash2Unit (i32.xor (local.get $atollSeed) (i32.const 0x13579bdf)) (local.get $cx32) (local.get $cy32))))))
                (f64.store offset=16 (local.get $base)
                  (f64.add (f64.convert_i64_s (local.get $cy64))
                    (f64.add (local.get $c02)
                      (f64.mul (local.get $c06)
                        (call $hash2Unit (i32.xor (local.get $atollSeed) (i32.const 0x2468ace1)) (local.get $cx32) (local.get $cy32))))))
                (f64.store offset=24 (local.get $base)
                  (local.tee $kindU
                    (call $hash2Unit (i32.xor (local.get $atollSeed) (i32.const 0x369cf258)) (local.get $cx32) (local.get $cy32))))
                (f64.store offset=32 (local.get $base)
                  (local.tee $sizeU
                    (call $hash2Unit (i32.xor (local.get $atollSeed) (i32.const 0x7f4a7c15)) (local.get $cx32) (local.get $cy32))))

                (if (f64.lt (local.get $kindU) (f64.const 0.58))
                  (then
                    (local.set $gapAngle
                      (f64.mul (f64.const 6.283185307179586)
                        (call $hash2Unit (i32.xor (local.get $atollSeed) (i32.const 0x6b8d2e11)) (local.get $cx32) (local.get $cy32))))
                    (f64.store offset=40 (local.get $base) (call $trigSmall (local.get $gapAngle) (i32.const 1)))
                    (f64.store offset=48 (local.get $base) (call $trigSmall (local.get $gapAngle) (i32.const 0))))
                  (else
                    (f64.store offset=40 (local.get $base)
                      (local.tee $baseR (f64.add (local.get $c02) (f64.mul (f64.const 0.18) (local.get $sizeU)))))
                    (f64.store offset=48 (local.get $base) (f64.add (local.get $baseR) (f64.const 0.16)))
                    (f64.store offset=56 (local.get $base)
                      (f64.mul (local.get $peakScaleM) (f64.add (f64.const 0.48) (f64.mul (f64.const 0.65) (local.get $sizeU)))))))

                (local.set $count (i32.add (local.get $count) (i32.const 1)))))

            (local.set $dxCell (i32.add (local.get $dxCell) (i32.const 1)))
            (br $dxLp)))

        (local.set $dyCell (i32.add (local.get $dyCell) (i32.const 1)))
        (br $dyLp)))
    (local.get $count))

  ;; Evaluates a complete 67x67 archipelago-v1 tile heightfield (f32 -> OUT_HEIGHTS),
  ;; minH/maxH (-> OUT_MINMAX), and 65x65 material grid (u8 -> OUT_MAT).
  (func (export "evalArchipelagoTile")
    (param $localPeriodS f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $localNorm f64)
    (param $peakScaleM f64)
    (param $builderSeed i32)
    (param $idWater i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idRock i32)
    (param $idSnow i32)

    (local $idx i32)
    (local $addr8 i32)
    (local $row i32)
    (local $col i32)
    (local $row8 i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $mOff i32)
    (local $atollSeed i32)
    (local $periodCells64 i64)
    (local $hasCache i32)
    (local $cachedIx0 i64)
    (local $cachedIy0 i64)
    (local $cellCount i32)
    (local $ix0 i64)
    (local $iy0 i64)
    (local $k i32)
    (local $base i32)
    (local $zero f64)
    (local $one f64)
    (local $c16 f64)
    (local $c24 f64)
    (local $c35 f64)
    (local $c14 f64)
    (local $c05 f64)
    (local $abyss f64)
    (local $shelfSpan f64)
    (local $maxDist f64)
    (local $invCell f64)
    (local $gx f64)
    (local $gy f64)
    (local $boundRise f64)
    (local $chainBias f64)
    (local $threshold f64)
    (local $bestH f64)
    (local $cellH f64)
    (local $dx f64)
    (local $dy f64)
    (local $dist f64)
    (local $kindU f64)
    (local $sizeU f64)
    (local $ringR f64)
    (local $rimWidth f64)
    (local $outerShelfR f64)
    (local $align f64)
    (local $baseR f64)
    (local $reefR f64)
    (local $reefFloor f64)
    (local $normD f64)
    (local $cone f64)
    (local $peakH f64)
    (local $spireDiff f64)
    (local $detailM f64)
    (local $detailScale f64)
    (local $h f64)
    (local $minH f64)
    (local $maxH f64)
    (local $snowThresh f64)
    (local $rockThresh f64)
    (local $mat i32)

    (local.set $zero (f64.const 0.0))
    (local.set $one (f64.const 1.0))
    (local.set $c16 (f64.const 0.16))
    (local.set $c24 (f64.const 0.24))
    (local.set $c35 (f64.const 0.35))
    (local.set $c14 (f64.const 14.0))
    (local.set $c05 (f64.const 0.5))
    (local.set $abyss (f64.const -58.0))
    (local.set $shelfSpan (f64.const 53.5))
    (local.set $maxDist (f64.const 0.72))
    (local.set $invCell (f64.const 0.00048828125))

    ;; Phase 1: Local fbm2 (BUF_A@12288) + ridged2 (BUF_B@49152), combined in-place into BUF_A.
    (if (i32.gt_s (local.get $localOct) (i32.const 0))
      (then
        (call $accumField (i32.const 4224) (i32.const 12288)
          (local.get $localPeriodS) (local.get $localGain) (local.get $localOct) (i32.const 0))
        (call $accumField (i32.const 4352) (i32.const 49152)
          (local.get $localPeriodS) (local.get $localGain) (local.get $localOct) (i32.const 1))
        (local.set $idx (i32.const 0))
        (block $mixDone
          (loop $mixLp
            (br_if $mixDone (i32.ge_s (local.get $idx) (i32.const 4489)))
            (local.set $addr8 (i32.shl (local.get $idx) (i32.const 3)))
            (f64.store offset=12288 (local.get $addr8)
              (f64.add
                (f64.mul
                  (call $clampUnit (f64.div (f64.load offset=12288 (local.get $addr8)) (local.get $localNorm)))
                  (f64.const 0.65))
                (f64.mul
                  (f64.sub
                    (call $clampUnit (f64.div (f64.load offset=49152 (local.get $addr8)) (local.get $localNorm)))
                    (local.get $c35))
                  (local.get $c35))))
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (br $mixLp)))))

    ;; Phase 2: 3-octave macro volcanic chain wave (`chainBias`) into freed BUF_B@49152.
    (call $accumField (i32.const 4096) (i32.const 49152)
      (local.get $localPeriodS) (local.get $c05) (i32.const 3) (i32.const 0))

    ;; Phase 3: Periodic 3x3 Voronoi atolls/calderas + detail/abyss combine + f32 height + material.
    (local.set $atollSeed (i32.xor (local.get $builderSeed) (i32.const 0x51a7c0de)))
    (local.set $periodCells64
      (i64.trunc_f64_s (f64.max (local.get $one) (f64.mul (local.get $localPeriodS) (f64.const 2.0)))))
    (local.set $hasCache (i32.const 0))
    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))
    (local.set $snowThresh (f64.mul (local.get $peakScaleM) (f64.const 0.92)))
    (local.set $rockThresh (f64.mul (local.get $peakScaleM) (f64.const 0.48)))
    (local.set $detailScale (f64.mul (local.get $peakScaleM) (local.get $c16)))

    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $rowDone
      (loop $rowLp
        (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $row8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $gy (f64.mul (f64.load offset=5616 (local.get $row8)) (local.get $invCell)))
        (local.set $iy0 (i64.trunc_f64_s (f64.floor (local.get $gy))))
        (local.set $boundRise (f64.load offset=6688 (local.get $row8)))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $mOff (i32.mul (local.get $mRow) (i32.const 65)))

        (local.set $col (i32.const 0))
        (block $colDone
          (loop $colLp
            (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $gx
              (f64.mul (f64.load offset=4544 (i32.shl (local.get $col) (i32.const 3))) (local.get $invCell)))
            (local.set $ix0 (i64.trunc_f64_s (f64.floor (local.get $gx))))

            (if (i32.or (i32.eqz (local.get $hasCache))
                  (i32.or (i64.ne (local.get $ix0) (local.get $cachedIx0))
                    (i64.ne (local.get $iy0) (local.get $cachedIy0))))
              (then
                (local.set $hasCache (i32.const 1))
                (local.set $cachedIx0 (local.get $ix0))
                (local.set $cachedIy0 (local.get $iy0))
                (local.set $cellCount
                  (call $fillAtollCache (local.get $ix0) (local.get $iy0)
                    (local.get $periodCells64) (local.get $atollSeed) (local.get $peakScaleM)))))

            (local.set $addr8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $chainBias
              (call $clampUnit (f64.div (f64.load offset=49152 (local.get $addr8)) (f64.const 1.75))))
            (local.set $threshold (f64.sub (f64.const 0.56) (f64.mul (local.get $chainBias) (local.get $c24))))
            (local.set $bestH (local.get $abyss))

            (local.set $k (i32.const 0))
            (block $cellDone
              (loop $cellLp
                (br_if $cellDone (i32.ge_s (local.get $k) (local.get $cellCount)))
                (local.set $base (i32.add (i32.const 10496) (i32.shl (local.get $k) (i32.const 6))))
                (block $nextCell
                  (br_if $nextCell (f64.lt (f64.load offset=0 (local.get $base)) (local.get $threshold)))
                  (local.set $dx (f64.sub (local.get $gx) (f64.load offset=8 (local.get $base))))
                  (br_if $nextCell (f64.ge (f64.abs (local.get $dx)) (local.get $maxDist)))
                  (local.set $dy (f64.sub (local.get $gy) (f64.load offset=16 (local.get $base))))
                  (br_if $nextCell (f64.ge (f64.abs (local.get $dy)) (local.get $maxDist)))
                  (local.set $dist (call $dhypot (local.get $dx) (local.get $dy)))
                  (br_if $nextCell (f64.ge (local.get $dist) (local.get $maxDist)))

                  (local.set $kindU (f64.load offset=24 (local.get $base)))
                  (local.set $sizeU (f64.load offset=32 (local.get $base)))
                  (if (f64.lt (local.get $kindU) (f64.const 0.58))
                    (then
                      (local.set $ringR (f64.add (f64.const 0.19) (f64.mul (local.get $c16) (local.get $sizeU))))
                      (local.set $rimWidth (f64.add (f64.const 0.055) (f64.mul (f64.const 0.03) (local.get $sizeU))))
                      (local.set $outerShelfR (f64.add (f64.add (local.get $ringR) (local.get $rimWidth)) (f64.const 0.14)))
                      (br_if $nextCell (f64.ge (local.get $dist) (local.get $outerShelfR)))
                      (local.set $align
                        (f64.mul
                          (f64.add
                            (f64.mul (local.get $dx) (f64.load offset=40 (local.get $base)))
                            (f64.mul (local.get $dy) (f64.load offset=48 (local.get $base))))
                          (if (result f64) (f64.gt (local.get $dist) (f64.const 1e-6))
                            (then (f64.div (local.get $one) (local.get $dist)))
                            (else (local.get $zero)))))
                      (local.set $cellH
                        (f64.add
                          (f64.add
                            (f64.add (local.get $abyss)
                              (f64.mul (local.get $shelfSpan)
                                (call $invSmooth
                                  (f64.add (local.get $ringR) (f64.mul (local.get $rimWidth) (local.get $c05)))
                                  (local.get $outerShelfR)
                                  (local.get $dist))))
                            (f64.mul
                              (f64.add (local.get $c14) (f64.mul (f64.const 34.0) (local.get $sizeU)))
                              (f64.mul
                                (call $invSmooth (local.get $zero) (local.get $rimWidth)
                                  (f64.abs (f64.sub (local.get $dist) (local.get $ringR))))
                                (f64.sub (local.get $one)
                                  (f64.mul (f64.const 0.88)
                                    (call $smoothstep (f64.const 0.68) (f64.const 0.94) (local.get $align)))))))
                          (f64.mul
                            (call $invSmooth (local.get $zero) (f64.mul (local.get $ringR) (f64.const 0.28)) (local.get $dist))
                            (select (f64.const 12.0) (local.get $zero) (f64.lt (local.get $kindU) (f64.const 0.2)))))))
                    (else
                      (local.set $reefR (f64.load offset=48 (local.get $base)))
                      (br_if $nextCell (f64.ge (local.get $dist) (local.get $reefR)))
                      (local.set $baseR (f64.load offset=40 (local.get $base)))
                      (local.set $reefFloor
                        (f64.add (local.get $abyss)
                          (f64.mul (local.get $shelfSpan)
                            (call $invSmooth (f64.mul (local.get $baseR) (f64.const 0.75)) (local.get $reefR) (local.get $dist)))))
                      (local.set $normD (f64.div (local.get $dist) (local.get $baseR)))
                      (if (f64.lt (local.get $normD) (local.get $one))
                        (then
                          (local.set $cone (call $invSmooth (local.get $zero) (local.get $one) (local.get $normD)))
                          (local.set $peakH (f64.load offset=56 (local.get $base)))
                          (local.set $spireDiff
                            (f64.sub
                              (f64.mul
                                (f64.add (local.get $cone)
                                  (f64.mul
                                    (f64.mul (f64.const 0.04)
                                      (call $trigSmall
                                        (f64.mul (f64.mul (local.get $cone) (f64.const 6.283185307179586)) (f64.const 3.5))
                                        (i32.const 0)))
                                    (local.get $cone)))
                                (local.get $peakH))
                              (f64.mul
                                (f64.mul
                                  (call $invSmooth (f64.const 0.06) (local.get $c24) (local.get $normD))
                                  (local.get $peakH))
                                (f64.const 0.26))))
                          (local.set $cellH
                            (f64.add (local.get $reefFloor)
                              (select (local.get $spireDiff) (local.get $zero) (f64.gt (local.get $spireDiff) (local.get $zero))))))
                        (else
                          (local.set $cellH (local.get $reefFloor))))))

                  (local.set $bestH (f64.max (local.get $bestH) (local.get $cellH))))
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (br $cellLp)))

            (local.set $detailM
              (if (result f64) (i32.gt_s (local.get $localOct) (i32.const 0))
                (then
                  (f64.mul (f64.load offset=12288 (local.get $addr8))
                    (f64.add (f64.const 8.0)
                      (f64.mul (call $smoothstep (f64.const -14.0) (f64.const 18.0) (local.get $bestH))
                        (local.get $detailScale)))))
                (else (local.get $zero))))

            (local.set $h
              (f64.add
                (f64.add
                  (f64.add (local.get $bestH) (local.get $detailM))
                  (f64.mul (f64.mul (local.get $chainBias) (local.get $c14))
                    (call $invSmooth (f64.const -32.0) (f64.const -8.0) (local.get $bestH))))
                (local.get $boundRise)))

            (f32.store offset=86016 (i32.shl (local.get $idx) (i32.const 2)) (f32.demote_f64 (local.get $h)))
            (local.set $minH (f64.min (local.get $minH) (local.get $h)))
            (local.set $maxH (f64.max (local.get $maxH) (local.get $h)))

            (local.set $mCol (i32.sub (local.get $col) (i32.const 1)))
            (if (i32.and (i32.lt_u (local.get $mRow) (i32.const 65)) (i32.lt_u (local.get $mCol) (i32.const 65)))
              (then
                (local.set $mat
                  (select
                    (local.get $idWater)
                    (select
                      (local.get $idSand)
                      (select
                        (local.get $idSnow)
                        (select
                          (local.get $idRock)
                          (local.get $idGrass)
                          (f64.gt (local.get $h) (local.get $rockThresh)))
                        (f64.gt (local.get $h) (local.get $snowThresh)))
                      (f64.lt (local.get $h) (f64.const 5.5)))
                    (f64.le (local.get $h) (local.get $zero))))
                (i32.store8 offset=104448 (i32.add (local.get $mOff) (local.get $mCol)) (local.get $mat))))

            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colLp)))

        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rowLp)))

    (f64.store offset=4480 (i32.const 0) (local.get $minH))
    (f64.store offset=4488 (i32.const 0) (local.get $maxH)))
)

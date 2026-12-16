;; Zero-import deterministic worldgen terrain kernel for `mesa-buttes-v1` (Refs #736, #2219).
;; Strictly <= 4,096 bytes when compiled so `new WebAssembly.Module` compiles synchronously
;; on browser main threads, Web Workers, and Node with zero async initialization.
;;
;; Static 2-page (128 KiB) linear memory layout (0 memory.grow):
;;   0..2047        GX[256] (f64 gradient X table, length sqrt(2))
;;   2048..4095     GY[256] (f64 gradient Y table, length sqrt(2))
;;   4096..4159     H0_BUILDER[16] (i32 octave start hashes for macroFbm)
;;   4160..4223     H0_LOCAL_FBM[16] (i32 octave start hashes for local desert ripple fbm)
;;   4224..4239     H0_MESA_FBM[4] (i32 1-octave start hash for broad mesa fbm)
;;   4240..4255     H0_MESA_RIDGE[4] (i32 1-octave start hash for broad mesa ridged)
;;   4256..4271     OUT_MINMAX[2] (f64 minH, maxH)
;;   4272..4287     REM[2] (f64 y0, y1 scratch for exact fdlibm rempio2)
;;   4288..4823     COL_MACRO_X[67] (f64)
;;   4832..5367     COL_LX[67] (f64)
;;   5376..5911     COL_MX[67] (f64)
;;   5920..6455     COL_WASH_WAVE[67] (f64, precomputed via @arcward/detmath dsin/dcos)
;;   6464..6999     COL_OASIS_SIN[67] (f64, precomputed via @arcward/detmath dsin)
;;   7008..7543     ROW_UNORM[67] (f64)
;;   7552..8087     ROW_MACRO_Y[67] (f64)
;;   8096..8631     ROW_LY[67] (f64)
;;   8640..9175     ROW_MY[67] (f64)
;;   9184..9719     ROW_RIM_LIFT[67] (f64)
;;   9728..10263    ROW_OASIS_EDGE[67] (f64)
;;   10272..10807   WORK_X[67] (f64)
;;   10816..11351   WORK_Y[67] (f64)
;;   11392..11659   PREP_HX0[67] (i32)
;;   11660..11927   PREP_HX1[67] (i32)
;;   11928..12463   PREP_TX[67] (f64)
;;   12464..12999   PREP_SX[67] (f64)
;;   13000..13535   PREP_U[67] (f64)
;;   13568..49479   BUF_A[4489] (f64 macroFbm; OUT_HEIGHTS f32 aliases 13568..31523 in-place)
;;   49536..85447   BUF_B[4489] (f64 localFbm)
;;   85504..121415  BUF_C[4489] (f64 mesaField = (broadFbm * 0.5 + 0.5) * 0.62 + broadRidge * 0.38)
;;   121472..125696 OUT_MAT[4225] (u8 65x65 material IDs)

(module
  (memory (export "mem") 2 2)

  (func $toI32 (param $x f64) (result i32)
    (i32.wrap_i64 (i64.trunc_f64_s (local.get $x)))
  )

  (func $highWord (param $x f64) (result i32)
    (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32)))
  )

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d)))
        (i32.const 17)
      )
      (i32.const 0x27d4eb2f)
    )
  )

  ;; 4-lane fixed-width SIMD hash finalizer returning [i00, i10, i01, i11] gradient byte offsets.
  (func $gIdx4 (param $hx4 v128) (param $y4 v128) (result v128)
    (local $h v128)
    (local.set $h (i32x4.add (local.get $hx4) (i32x4.mul (local.get $y4) (i32x4.splat (i32.const 0xc2b2ae3d)))))
    (local.set $h (i32x4.mul (v128.or (i32x4.shl (local.get $h) (i32.const 17)) (i32x4.shr_u (local.get $h) (i32.const 15))) (i32x4.splat (i32.const 0x27d4eb2f))))
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 15))) (i32x4.splat (i32.const 0x85ebca77))))
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13))) (i32x4.splat (i32.const 0xc2b2ae3d))))
    (i32x4.shl (i32x4.shr_u (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16))) (i32.const 24)) (i32.const 3))
  )

  (func $fade (param $t f64) (result f64)
    (local $t2 f64)
    (local.set $t2 (f64.mul (local.get $t) (local.get $t)))
    (f64.mul
      (f64.mul (local.get $t2) (local.get $t))
      (f64.add
        (f64.mul (local.get $t) (f64.sub (f64.mul (local.get $t) (f64.const 6.0)) (f64.const 15.0)))
        (f64.const 10.0)
      )
    )
  )

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $x) (local.get $lo)) (then (return (local.get $lo))))
    (f64.min (local.get $x) (local.get $hi))
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp
        (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0)))
        (f64.const 0.0)
        (f64.const 1.0)
      )
    )
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))
    )
  )

  ;; Exact fdlibm kernelSin(x, y, true) matching packages/detmath/src/trig.ts bit-for-bit.
  (func $kernelSin (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $v f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.add
          (f64.const 0.00833333333332249)
          (f64.mul
            (local.get $z)
            (f64.add (f64.const -0.0001984126982985795) (f64.mul (local.get $z) (f64.const 0.0000027557313707070068)))
          )
        )
        (f64.mul
          (f64.mul (local.get $z) (local.get $w))
          (f64.add (f64.const -2.5050760253406863e-8) (f64.mul (local.get $z) (f64.const 1.58969099521155e-10)))
        )
      )
    )
    (local.set $v (f64.mul (local.get $z) (local.get $x)))
    (f64.sub
      (local.get $x)
      (f64.sub
        (f64.sub
          (f64.mul (local.get $z) (f64.sub (f64.mul (f64.const 0.5) (local.get $y)) (f64.mul (local.get $v) (local.get $r))))
          (local.get $y)
        )
        (f64.mul (local.get $v) (f64.const -0.16666666666666632))
      )
    )
  )

  ;; Exact fdlibm kernelCos(x, y) matching packages/detmath/src/trig.ts bit-for-bit.
  (func $kernelCos (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $hz f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.mul
          (local.get $z)
          (f64.add
            (f64.const 0.0416666666666666)
            (f64.mul (local.get $z) (f64.add (f64.const -0.001388888888887411) (f64.mul (local.get $z) (f64.const 0.00002480158728947673))))
          )
        )
        (f64.mul
          (f64.mul (local.get $w) (local.get $w))
          (f64.add
            (f64.const -2.7557314351390663e-7)
            (f64.mul (local.get $z) (f64.add (f64.const 2.087572321298175e-9) (f64.mul (local.get $z) (f64.const -1.1359647557788195e-11))))
          )
        )
      )
    )
    (local.set $hz (f64.mul (f64.const 0.5) (local.get $z)))
    (local.set $w (f64.sub (f64.const 1.0) (local.get $hz)))
    (f64.add
      (local.get $w)
      (f64.add
        (f64.sub (f64.sub (f64.const 1.0) (local.get $w)) (local.get $hz))
        (f64.sub (f64.mul (local.get $z) (local.get $r)) (f64.mul (local.get $x) (local.get $y)))
      )
    )
  )

  ;; Exact Cody-Waite medium reduction matching packages/detmath/src/rempio2.ts (|x| < 2^21 * pi).
  (func $rempio2Medium (param $x f64) (param $ix i32) (result i32)
    (local $n f64)
    (local $r f64)
    (local $w f64)
    (local $j i32)
    (local $y0 f64)
    (local $i i32)
    (local $t f64)
    (local.set $n (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 0.6366197723675814)) (f64.const 0.5))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $n) (f64.const 1.5707963267341256))))
    (local.set $w (f64.mul (local.get $n) (f64.const 6.077100506506192e-11)))
    (local.set $j (i32.shr_s (local.get $ix) (i32.const 20)))
    (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
    (local.set $i (i32.sub (local.get $j) (i32.and (i32.shr_s (call $highWord (local.get $y0)) (i32.const 20)) (i32.const 0x7ff))))
    (if (i32.gt_s (local.get $i) (i32.const 16))
      (then
        (local.set $t (local.get $r))
        (local.set $w (f64.mul (local.get $n) (f64.const 6.07710050359346e-11)))
        (local.set $r (f64.sub (local.get $t) (local.get $w)))
        (local.set $w (f64.sub (f64.mul (local.get $n) (f64.const 2.912732056093356e-20)) (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))))
        (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
        (local.set $i (i32.sub (local.get $j) (i32.and (i32.shr_s (call $highWord (local.get $y0)) (i32.const 20)) (i32.const 0x7ff))))
        (if (i32.gt_s (local.get $i) (i32.const 46))
          (then
            (local.set $t (local.get $r))
            (local.set $w (f64.mul (local.get $n) (f64.const 2.9127320548227e-20)))
            (local.set $r (f64.sub (local.get $t) (local.get $w)))
            (local.set $w (f64.sub (f64.mul (local.get $n) (f64.const 1.2706558760139879e-29)) (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))))
            (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
          )
        )
      )
    )
    (f64.store (i32.const 4272) (local.get $y0))
    (f64.store (i32.const 4280) (f64.sub (f64.sub (local.get $r) (local.get $y0)) (local.get $w)))
    (call $toI32 (local.get $n))
  )

  ;; Exact fdlibm dcos(x) for |x| < 2^21 * pi (mesa-buttes domain is |x| <= 8.0).
  (func $dcosSmall (param $x f64) (result f64)
    (local $hx i32)
    (local $ix i32)
    (local $k i32)
    (local $n i32)
    (local $kf f64)
    (local $z f64)
    (local $t f64)
    (local $y0 f64)
    (local $y1 f64)
    (local $q i32)

    (local.set $hx (call $highWord (local.get $x)))
    (local.set $ix (i32.and (local.get $hx) (i32.const 0x7fffffff)))
    (if (i32.le_s (local.get $ix) (i32.const 0x3fe921fb))
      (then
        (if (i32.lt_s (local.get $ix) (i32.const 0x3e46a09e)) (then (return (f64.const 1.0))))
        (return (call $kernelCos (local.get $x) (f64.const 0.0)))
      )
    )

    (local.set $k (i32.const 0))
    (if (i32.le_s (local.get $ix) (i32.const 0x400f6a7a))
      (then
        (if (i32.ne (i32.and (local.get $ix) (i32.const 0xfffff)) (i32.const 0x921fb))
          (then
            (if (i32.le_s (local.get $ix) (i32.const 0x4002d97c))
              (then (local.set $k (i32.const 1)))
              (else (local.set $k (i32.const 2)))
            )
          )
        )
      )
      (else
        (if (i32.le_s (local.get $ix) (i32.const 0x401c463b))
          (then
            (if (i32.le_s (local.get $ix) (i32.const 0x4015fdbc))
              (then
                (if (i32.ne (local.get $ix) (i32.const 0x4012d97c)) (then (local.set $k (i32.const 3))))
              )
              (else
                (if (i32.ne (local.get $ix) (i32.const 0x401921fb)) (then (local.set $k (i32.const 4))))
              )
            )
          )
        )
      )
    )

    (if (local.get $k)
      (then
        (local.set $kf (f64.convert_i32_s (local.get $k)))
        (local.set $t (f64.mul (local.get $kf) (f64.const 6.077100506506192e-11)))
        (if (i32.gt_s (local.get $hx) (i32.const 0))
          (then
            (local.set $z (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 1.5707963267341256))))
            (local.set $y0 (f64.sub (local.get $z) (local.get $t)))
            (local.set $y1 (f64.sub (f64.sub (local.get $z) (local.get $y0)) (local.get $t)))
            (local.set $n (local.get $k))
          )
          (else
            (local.set $z (f64.add (local.get $x) (f64.mul (local.get $kf) (f64.const 1.5707963267341256))))
            (local.set $y0 (f64.add (local.get $z) (local.get $t)))
            (local.set $y1 (f64.add (f64.sub (local.get $z) (local.get $y0)) (local.get $t)))
            (local.set $n (i32.sub (i32.const 0) (local.get $k)))
          )
        )
      )
      (else
        (local.set $n (call $rempio2Medium (local.get $x) (local.get $ix)))
        (local.set $y0 (f64.load (i32.const 4272)))
        (local.set $y1 (f64.load (i32.const 4280)))
      )
    )

    (local.set $q (i32.and (local.get $n) (i32.const 3)))
    (if (i32.eqz (local.get $q)) (then (return (call $kernelCos (local.get $y0) (local.get $y1)))))
    (if (i32.eq (local.get $q) (i32.const 1)) (then (return (f64.neg (call $kernelSin (local.get $y0) (local.get $y1))))))
    (if (i32.eq (local.get $q) (i32.const 2)) (then (return (f64.neg (call $kernelCos (local.get $y0) (local.get $y1))))))
    (call $kernelSin (local.get $y0) (local.get $y1))
  )

  (func $wrapPeriod (param $x f64) (param $px f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $px) (f64.const 0.0))
      (then (return (f64.add (local.get $x) (f64.const 0.0))))
    )
    (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $px)))
      (then (return (f64.add (local.get $x) (f64.const 0.0))))
    )
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $px))) (local.get $px))
      )
    )
    (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $px)))))
    (if (f64.ge (local.get $r) (local.get $px)) (then (local.set $r (f64.sub (local.get $r) (local.get $px)))))
    (f64.add (local.get $r) (f64.const 0.0))
  )

  ;; Separable 67x67 fbm2 / ridged2 evaluator.
  ;; mode=0: standard fbm2 -> outBase
  ;; mode=2: 1-octave ridged2 blended with existing broadFbm in outBase:
  ;;         outBase[i] = (outBase[i] * 0.5 + 0.5) * 0.62 + broadRidge * 0.38
  (func $accumField
    (param $h0Base i32)
    (param $colXPtr i32)
    (param $rowYPtr i32)
    (param $outBase i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $octCount i32)
    (param $mode i32)

    (local $norm f64)
    (local $amp f64)
    (local $px f64)
    (local $o i32)
    (local $col i32)
    (local $row i32)
    (local $h0 i32)
    (local $col4 i32)
    (local $col8 i32)
    (local $x f64)
    (local $fx f64)
    (local $x1 f64)
    (local $tx f64)
    (local $y f64)
    (local $fy f64)
    (local $ty f64)
    (local $sy f64)
    (local $v f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $rowOff i32)
    (local $outAddr i32)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $prevHx0 i32)
    (local $prevHx1 i32)
    (local $hasPrev i32)
    (local $isPair i32)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $y4 v128)
    (local $idx4 v128)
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
    (local $v2 v128)
    (local $amp2 v128)
    (local $one2 v128)
    (local $negOne2 v128)
    (local $two2 v128)
    (local $half2 v128)
    (local $d00_2 v128)
    (local $d01_2 v128)
    (local $a2 v128)
    (local $b2 v128)
    (local $n2 v128)
    (local $r2 v128)
    (local $norm2 v128)

    (local.set $one2 (f64x2.splat (f64.const 1.0)))
    (local.set $negOne2 (f64x2.splat (f64.const -1.0)))
    (local.set $two2 (f64x2.splat (f64.const 2.0)))
    (local.set $half2 (f64x2.splat (f64.const 0.5)))
    (local.set $px (local.get $firstPeriodX))
    (local.set $col (i32.const 0))
    (block $initDone
      (loop $initLp
        (br_if $initDone (i32.ge_s (local.get $col) (i32.const 67)))
        (f64.store
          (i32.add (i32.const 10272) (i32.shl (local.get $col) (i32.const 3)))
          (call $wrapPeriod (f64.load (i32.add (local.get $colXPtr) (i32.shl (local.get $col) (i32.const 3)))) (local.get $px))
        )
        (f64.store
          (i32.add (i32.const 10816) (i32.shl (local.get $col) (i32.const 3)))
          (f64.add (f64.load (i32.add (local.get $rowYPtr) (i32.shl (local.get $col) (i32.const 3)))) (f64.const 0.0))
        )
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $initLp)
      )
    )

    (local.set $norm (f64.const 0.0))
    (local.set $amp (f64.const 1.0))
    (local.set $o (i32.const 0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $o) (local.get $octCount)))
        (local.set $h0 (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $o) (i32.const 2)))))
        (local.set $amp2 (f64x2.splat (local.get $amp)))

        (local.set $col (i32.const 0))
        (block $prepDone
          (loop $prepLp
            (br_if $prepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $x (f64.load offset=10272 (local.get $col8)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (i32.store offset=11392 (local.get $col4) (call $hashLane (local.get $h0) (call $toI32 (local.get $fx))))
            (i32.store offset=11660 (local.get $col4) (call $hashLane (local.get $h0) (call $toI32 (local.get $x1))))
            (f64.store offset=11928 (local.get $col8) (local.get $tx))
            (f64.store offset=12464 (local.get $col8) (f64.sub (local.get $tx) (f64.const 1.0)))
            (f64.store offset=13000 (local.get $col8) (call $fade (local.get $tx)))
            (f64.store offset=10272 (local.get $col8) (f64.mul (local.get $x) (f64.const 2.0)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $prepLp)
          )
        )

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y (f64.load (i32.add (i32.const 10816) (i32.shl (local.get $row) (i32.const 3)))))
            (f64.store
              (i32.add (i32.const 10816) (i32.shl (local.get $row) (i32.const 3)))
              (f64.mul (local.get $y) (f64.const 2.0))
            )
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $v2 (f64x2.splat (call $fade (local.get $ty))))
            (local.set $fyI (call $toI32 (local.get $fy)))
            (local.set $y1I (call $toI32 (f64.add (local.get $fy) (f64.const 1.0))))
            (local.set $y4 (i32x4.replace_lane 2 (i32x4.replace_lane 3 (i32x4.splat (local.get $fyI)) (local.get $y1I)) (local.get $y1I)))
            (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))
            (local.set $hasPrev (i32.const 0))

            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                (local.set $hx0 (i32.load offset=11392 (local.get $col4)))
                (local.set $hx1 (i32.load offset=11660 (local.get $col4)))
                (if
                  (i32.or
                    (i32.eqz (local.get $hasPrev))
                    (i32.or
                      (i32.ne (local.get $hx0) (local.get $prevHx0))
                      (i32.ne (local.get $hx1) (local.get $prevHx1))
                    )
                  )
                  (then
                    (local.set $idx4
                      (call $gIdx4
                        (i32x4.replace_lane 1 (i32x4.replace_lane 3 (i32x4.splat (local.get $hx0)) (local.get $hx1)) (local.get $hx1))
                        (local.get $y4)
                      )
                    )
                    (local.set $i00 (i32x4.extract_lane 0 (local.get $idx4)))
                    (local.set $i10 (i32x4.extract_lane 1 (local.get $idx4)))
                    (local.set $i01 (i32x4.extract_lane 2 (local.get $idx4)))
                    (local.set $i11 (i32x4.extract_lane 3 (local.get $idx4)))
                    (local.set $gx00_2 (v128.load64_splat (local.get $i00)))
                    (local.set $gx10_2 (v128.load64_splat (local.get $i10)))
                    (local.set $gx01_2 (v128.load64_splat (local.get $i01)))
                    (local.set $gx11_2 (v128.load64_splat (local.get $i11)))
                    (local.set $gy00Ty2 (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i00)) (local.get $ty))))
                    (local.set $gy10Ty2 (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i10)) (local.get $ty))))
                    (local.set $gy01Sy2 (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i01)) (local.get $sy))))
                    (local.set $gy11Sy2 (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i11)) (local.get $sy))))
                    (local.set $prevHx0 (local.get $hx0))
                    (local.set $prevHx1 (local.get $hx1))
                    (local.set $hasPrev (i32.const 1))
                  )
                )
                (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
                (local.set $isPair
                  (i32.and
                    (i32.lt_s (local.get $col) (i32.const 66))
                    (i32.and
                      (i32.eq (i32.load offset=11396 (local.get $col4)) (local.get $prevHx0))
                      (i32.eq (i32.load offset=11664 (local.get $col4)) (local.get $prevHx1))
                    )
                  )
                )
                (if (local.get $isPair)
                  (then
                    (local.set $tx2 (v128.load offset=11928 (local.get $col8)))
                    (local.set $sx2 (v128.load offset=12464 (local.get $col8)))
                    (local.set $u2 (v128.load offset=13000 (local.get $col8)))
                  )
                  (else
                    (local.set $tx2 (v128.load64_splat offset=11928 (local.get $col8)))
                    (local.set $sx2 (v128.load64_splat offset=12464 (local.get $col8)))
                    (local.set $u2 (v128.load64_splat offset=13000 (local.get $col8)))
                  )
                )
                (local.set $d00_2 (f64x2.add (f64x2.mul (local.get $gx00_2) (local.get $tx2)) (local.get $gy00Ty2)))
                (local.set $a2 (f64x2.add (local.get $d00_2) (f64x2.mul (local.get $u2) (f64x2.sub (f64x2.add (f64x2.mul (local.get $gx10_2) (local.get $sx2)) (local.get $gy10Ty2)) (local.get $d00_2)))))
                (local.set $d01_2 (f64x2.add (f64x2.mul (local.get $gx01_2) (local.get $tx2)) (local.get $gy01Sy2)))
                (local.set $b2 (f64x2.add (local.get $d01_2) (f64x2.mul (local.get $u2) (f64x2.sub (f64x2.add (f64x2.mul (local.get $gx11_2) (local.get $sx2)) (local.get $gy11Sy2)) (local.get $d01_2)))))
                (local.set $n2 (f64x2.add (local.get $a2) (f64x2.mul (local.get $v2) (f64x2.sub (local.get $b2) (local.get $a2)))))

                (local.set $outAddr (i32.add (local.get $outBase) (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3))))
                (if (i32.eq (local.get $mode) (i32.const 2))
                  (then
                    (local.set $r2 (f64x2.sub (local.get $one2) (f64x2.abs (local.get $n2))))
                    (local.set $n2
                      (f64x2.max
                        (local.get $negOne2)
                        (f64x2.min
                          (local.get $one2)
                          (f64x2.sub (f64x2.mul (f64x2.mul (local.get $two2) (local.get $r2)) (local.get $r2)) (local.get $one2))
                        )
                      )
                    )
                    (local.set $n2
                      (f64x2.add
                        (f64x2.mul
                          (f64x2.add
                            (f64x2.mul
                              (if (result v128) (local.get $isPair) (then (v128.load (local.get $outAddr))) (else (v128.load64_splat (local.get $outAddr))))
                              (local.get $half2)
                            )
                            (local.get $half2)
                          )
                          (f64x2.splat (f64.const 0.62))
                        )
                        (f64x2.mul (local.get $n2) (f64x2.splat (f64.const 0.38)))
                      )
                    )
                  )
                  (else
                    (local.set $n2 (f64x2.mul (local.get $amp2) (local.get $n2)))
                    (if (local.get $o)
                      (then
                        (local.set $n2
                          (f64x2.add
                            (if (result v128) (local.get $isPair) (then (v128.load (local.get $outAddr))) (else (v128.load64_splat (local.get $outAddr))))
                            (local.get $n2)
                          )
                        )
                      )
                    )
                  )
                )
                (if (local.get $isPair)
                  (then
                    (v128.store (local.get $outAddr) (local.get $n2))
                    (local.set $col (i32.add (local.get $col) (i32.const 2)))
                  )
                  (else
                    (f64.store (local.get $outAddr) (f64x2.extract_lane 0 (local.get $n2)))
                    (local.set $col (i32.add (local.get $col) (i32.const 1)))
                  )
                )
                (br $colLp)
              )
            )
            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)
          )
        )

        (local.set $norm (f64.add (local.get $norm) (local.get $amp)))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $o (i32.add (local.get $o) (i32.const 1)))
        (br $octLp)
      )
    )

    (if (i32.ne (local.get $mode) (i32.const 2))
      (then
        (local.set $norm2 (f64x2.splat (local.get $norm)))
        (local.set $col (i32.const 0))
        (block $normDone
          (loop $normLp
            (br_if $normDone (i32.ge_s (local.get $col) (i32.const 4488)))
            (local.set $outAddr (i32.add (local.get $outBase) (i32.shl (local.get $col) (i32.const 3))))
            (v128.store
              (local.get $outAddr)
              (f64x2.max
                (local.get $negOne2)
                (f64x2.min (local.get $one2) (f64x2.div (v128.load (local.get $outAddr)) (local.get $norm2)))
              )
            )
            (local.set $col (i32.add (local.get $col) (i32.const 2)))
            (br $normLp)
          )
        )
        (local.set $outAddr (i32.add (local.get $outBase) (i32.const 35904)))
        (f64.store
          (local.get $outAddr)
          (call $clamp (f64.div (f64.load (local.get $outAddr)) (local.get $norm)) (f64.const -1.0) (f64.const 1.0))
        )
      )
    )
  )

  ;; Evaluates a complete 67x67 mesa-buttes-v1 tile heightfield + minH/maxH + 65x65 materials.
  (func (export "evalMesaButtesTile")
    (param $step f64)
    (param $baseUM f64)
    (param $invHalfWidthM f64)
    (param $amp f64)
    (param $mesaPeriod f64)
    (param $mesaScaleU f64)
    (param $oasisFloorH f64)
    (param $builderFirstPeriodX f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $localFirstPeriodX f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $seaLevelM f64)
    (param $idWater i32)
    (param $idGrass i32)
    (param $idRock i32)
    (param $idSand i32)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $idx8 i32)
    (local $col8 i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $uM f64)
    (local $uNorm f64)
    (local $absU f64)
    (local $rowRimLift f64)
    (local $rowOasisEdge f64)
    (local $rowOasisU f64)
    (local $macroFbm f64)
    (local $washCenterU f64)
    (local $arroyoMask f64)
    (local $desertRippleH f64)
    (local $mesaField f64)
    (local $notInWash f64)
    (local $benchMask f64)
    (local $caprockMask f64)
    (local $mesaH f64)
    (local $oasisWave f64)
    (local $oasisMask f64)
    (local $desertFloorH f64)
    (local $arroyoFloorH f64)
    (local $arroyoCut f64)
    (local $landH f64)
    (local $h f64)
    (local $minH f64)
    (local $maxH f64)
    (local $mat i32)

    ;; Precompute row arrays.
    (local.set $row (i32.const 0))
    (block $rPrepDone
      (loop $rPrepLp
        (br_if $rPrepDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $idx8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $uM (f64.add (local.get $baseUM) (f64.mul (f64.convert_i32_s (i32.sub (local.get $row) (i32.const 1))) (local.get $step))))
        (local.set $uNorm (call $clamp (f64.mul (local.get $uM) (local.get $invHalfWidthM)) (f64.const -1.0) (f64.const 1.0)))
        (local.set $absU (f64.abs (local.get $uNorm)))
        (f64.store (i32.add (i32.const 7008) (local.get $idx8)) (local.get $uNorm))
        (f64.store (i32.add (i32.const 7552) (local.get $idx8)) (f64.mul (local.get $uNorm) (f64.const 2.1)))
        (f64.store (i32.add (i32.const 8096) (local.get $idx8)) (f64.mul (local.get $uM) (f64.const 0.000244140625)))
        (f64.store (i32.add (i32.const 8640) (local.get $idx8)) (f64.mul (local.get $uM) (local.get $mesaScaleU)))
        (f64.store (i32.add (i32.const 9184) (local.get $idx8)) (f64.mul (f64.const 0.08) (call $smoothstep (f64.const 0.76) (f64.const 0.98) (local.get $absU))))
        (f64.store (i32.add (i32.const 9728) (local.get $idx8)) (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 0.65) (f64.const 0.92) (local.get $absU))))
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rPrepLp)
      )
    )

    ;; Evaluate macroFbm -> BUF_A, and optional localFbm -> BUF_B + fused mesaField -> BUF_C.
    (call $accumField (i32.const 4096) (i32.const 4288) (i32.const 7552) (i32.const 13568) (local.get $builderFirstPeriodX) (local.get $builderGain) (local.get $builderOct) (i32.const 0))
    (if (i32.gt_s (local.get $localOct) (i32.const 0))
      (then
        (call $accumField (i32.const 4160) (i32.const 4832) (i32.const 8096) (i32.const 49536) (local.get $localFirstPeriodX) (local.get $localGain) (local.get $localOct) (i32.const 0))
        (call $accumField (i32.const 4224) (i32.const 5376) (i32.const 8640) (i32.const 85504) (local.get $mesaPeriod) (f64.const 0.5) (i32.const 1) (i32.const 0))
        (call $accumField (i32.const 4240) (i32.const 5376) (i32.const 8640) (i32.const 85504) (local.get $mesaPeriod) (f64.const 0.5) (i32.const 1) (i32.const 2))
      )
    )

    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))
    (local.set $idx (i32.const 0))

    (local.set $row (i32.const 0))
    (block $outRowDone
      (loop $outRowLp
        (br_if $outRowDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $idx8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $uNorm (f64.load (i32.add (i32.const 7008) (local.get $idx8))))
        (local.set $rowRimLift (f64.load (i32.add (i32.const 9184) (local.get $idx8))))
        (local.set $rowOasisEdge (f64.load (i32.add (i32.const 9728) (local.get $idx8))))
        (local.set $rowOasisU (f64.mul (local.get $uNorm) (f64.const 6.0)))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))

        (local.set $col (i32.const 0))
        (block $outColDone
          (loop $outColLp
            (br_if $outColDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $macroFbm (f64.load (i32.add (i32.const 13568) (local.get $idx8))))
            (local.set $washCenterU
              (f64.add
                (f64.load (i32.add (i32.const 5920) (local.get $col8)))
                (f64.mul (local.get $macroFbm) (f64.const 0.24))
              )
            )
            (local.set $arroyoMask
              (f64.sub
                (f64.const 1.0)
                (call $smoothstep (f64.const 0.035) (f64.const 0.135) (f64.abs (f64.sub (local.get $uNorm) (local.get $washCenterU))))
              )
            )

            (if (i32.gt_s (local.get $localOct) (i32.const 0))
              (then
                (local.set $desertRippleH
                  (f64.mul (f64.mul (f64.load (i32.add (i32.const 49536) (local.get $idx8))) (local.get $amp)) (f64.const 0.032))
                )
                (local.set $mesaField (f64.load (i32.add (i32.const 85504) (local.get $idx8))))
              )
              (else
                (local.set $desertRippleH (f64.const 0.0))
                (local.set $mesaField (f64.const 0.4))
              )
            )

            (local.set $notInWash (f64.sub (f64.const 1.0) (f64.mul (local.get $arroyoMask) (f64.const 0.92))))
            (local.set $benchMask (f64.mul (call $smoothstep (f64.const 0.36) (f64.const 0.64) (local.get $mesaField)) (local.get $notInWash)))
            (local.set $caprockMask (f64.mul (call $smoothstep (f64.const 0.6) (f64.const 0.88) (local.get $mesaField)) (local.get $notInWash)))
            (local.set $mesaH
              (f64.mul
                (f64.add (f64.mul (local.get $benchMask) (f64.const 0.34)) (f64.mul (local.get $caprockMask) (f64.const 0.4)))
                (local.get $amp)
              )
            )

            (local.set $oasisMask (f64.const 0.0))
            (if (i32.and (f64.gt (local.get $arroyoMask) (f64.const 0.0)) (f64.gt (local.get $rowOasisEdge) (f64.const 0.0)))
              (then
                (local.set $oasisWave
                  (f64.mul
                    (f64.load (i32.add (i32.const 6464) (local.get $col8)))
                    (call $dcosSmall (f64.add (local.get $rowOasisU) (f64.mul (local.get $macroFbm) (f64.const 2.0))))
                  )
                )
                (local.set $oasisMask
                  (f64.mul
                    (f64.mul (local.get $arroyoMask) (call $smoothstep (f64.const 0.32) (f64.const 0.72) (local.get $oasisWave)))
                    (local.get $rowOasisEdge)
                  )
                )
              )
            )

            (local.set $desertFloorH
              (f64.add
                (f64.mul
                  (f64.add
                    (f64.add (f64.const 0.055) (f64.mul (f64.const 0.045) (f64.add (f64.mul (local.get $macroFbm) (f64.const 0.5)) (f64.const 0.5))))
                    (local.get $rowRimLift)
                  )
                  (local.get $amp)
                )
                (local.get $desertRippleH)
              )
            )
            (local.set $arroyoFloorH
              (f64.add
                (f64.mul
                  (f64.add (f64.const 0.015) (f64.mul (f64.const 0.015) (f64.add (f64.mul (local.get $macroFbm) (f64.const 0.5)) (f64.const 0.5))))
                  (local.get $amp)
                )
                (f64.mul (local.get $desertRippleH) (f64.const 0.4))
              )
            )
            (local.set $arroyoCut (f64.mul (local.get $arroyoMask) (f64.const 0.65)))
            (local.set $landH
              (f64.add
                (f64.mul (f64.add (local.get $desertFloorH) (local.get $mesaH)) (f64.sub (f64.const 1.0) (local.get $arroyoCut)))
                (f64.mul (local.get $arroyoFloorH) (local.get $arroyoCut))
              )
            )
            (local.set $h
              (f64.add
                (f64.mul (local.get $landH) (f64.sub (f64.const 1.0) (local.get $oasisMask)))
                (f64.mul (local.get $oasisFloorH) (local.get $oasisMask))
              )
            )

            (f32.store (i32.add (i32.const 13568) (i32.shl (local.get $idx) (i32.const 2))) (f32.demote_f64 (local.get $h)))
            (if (f64.lt (local.get $h) (local.get $minH)) (then (local.set $minH (local.get $h))))
            (if (f64.gt (local.get $h) (local.get $maxH)) (then (local.set $maxH (local.get $h))))

            (local.set $mCol (i32.sub (local.get $col) (i32.const 1)))
            (if
              (i32.and
                (i32.and (i32.ge_s (local.get $mRow) (i32.const 0)) (i32.lt_s (local.get $mRow) (i32.const 65)))
                (i32.and (i32.ge_s (local.get $mCol) (i32.const 0)) (i32.lt_s (local.get $mCol) (i32.const 65)))
              )
              (then
                (if (f64.le (local.get $h) (local.get $seaLevelM))
                  (then (local.set $mat (local.get $idWater)))
                  (else
                    (if (i32.and (f64.gt (local.get $oasisMask) (f64.const 0.22)) (f64.lt (local.get $h) (f64.const 5.5)))
                      (then (local.set $mat (local.get $idGrass)))
                      (else
                        (if (i32.or (f64.gt (local.get $benchMask) (f64.const 0.28)) (f64.gt (local.get $caprockMask) (f64.const 0.2)))
                          (then (local.set $mat (local.get $idRock)))
                          (else (local.set $mat (local.get $idSand)))
                        )
                      )
                    )
                  )
                )
                (i32.store8
                  (i32.add (i32.const 121472) (i32.add (i32.mul (local.get $mRow) (i32.const 65)) (local.get $mCol)))
                  (local.get $mat)
                )
              )
            )
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $outColLp)
          )
        )
        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $outRowLp)
      )
    )
    (f64.store (i32.const 4256) (local.get $minH))
    (f64.store (i32.const 4264) (local.get $maxH))
  )
)

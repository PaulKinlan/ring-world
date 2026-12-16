(module
  ;; Hand-written WebAssembly Text (WAT) batched point terrain-base kernel for @arcward/worldgen
  ;; `placeFaunaCell` (#1412; decision 2026-12-09-wat-wasm-for-hot-algorithms).
  ;;
  ;; Evaluates bit-exact uncarved ground (`evalBaseHeightNormalised`) across an arbitrary point batch
  ;; (nPts <= 64: candidate +2s/+2u triplets inside one 512 m fauna cell) with Voronoi and noise
  ;; lattice caching, strictly <= 4,096 B compiled so `new WebAssembly.Module` succeeds
  ;; synchronously on main threads, Web Workers, and Node without async public APIs.
  ;;
  ;; Memory layout (1 page = 64 KiB):
  ;;   0      ..  2047 : GX[256] (f64)
  ;;   2048   ..  4095 : GY[256] (f64)
  ;;   4096   ..  4111 : OCT_H0_BUILDER[4] (i32)
  ;;   4112   ..  4175 : OCT_H0_FBM[16] (i32)
  ;;   4176   ..  4239 : OCT_H0_RIDGED[16] (i32)
  ;;   4240   ..  4751 : PROV_CDF[64] (f64)
  ;;   4752   ..  5263 : STYLE_AMP[64] (f64)
  ;;   5264   ..  5775 : STYLE_RIDGE[64] (f64)
  ;;   5776   ..  6287 : STYLE_TERRACE[64] (f64)
  ;;   6400   ..  6911 : PT_SNORM[64] (f64)
  ;;   6912   ..  7423 : PT_XB[64] (f64)
  ;;   7424   ..  7935 : PT_XL[64] (f64)
  ;;   7936   ..  8447 : PT_UNORM[64] (f64)
  ;;   8448   ..  8959 : PT_YB[64] (f64)
  ;;   8960   ..  9471 : PT_BANDS[64] (f64)
  ;;   9472   ..  9983 : PT_RIM[64] (f64)
  ;;   9984   .. 10495 : PT_YL[64] (f64)
  ;;   10496  .. 11007 : OUT_BASE_H[64] (f64)
  ;;   11008  .. 11519 : BUF_FBM[64] (f64)
  ;;   11520  .. 12031 : BUF_RIDGED[64] (f64)
  ;;   12032  .. 12543 : BUF_AMP[64] (f64)
  ;;   12544  .. 13055 : BUF_RIDGE_W[64] (f64)
  ;;   13056  .. 13119 : BUF_TERRACED[64] (u8)
  ;;   13120  .. 13191 : PROV_SX[9] (f64)
  ;;   13192  .. 13263 : PROV_SY[9] (f64)
  ;;   13264  .. 13335 : PROV_D2[9] (f64)
  ;;   13336  .. 13371 : PROV_ST[9] (i32)
  ;;   13376  .. 13447 : PROV_W[9] (f64)
  ;;   13448  .. 13483 : PROV_SI[9] (i32)

  (import "env" "dsin" (func $dsin (param f64) (result f64)))
  (memory (export "mem") 1 1)

  (global $prevIx (mut i32) (i32.const -2147483648))
  (global $prevIy (mut i32) (i32.const -2147483648))
  (global $pCount (mut i32) (i32.const 0))
  (global $pInvSumW (mut f64) (f64.const 1.0))

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17))
      (i32.const 668265263)))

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

  (func $hash_y_x4 (param $h v128) (param $y v128) (result v128)
    (local $v v128)
    (local.set $v
      (i32x4.mul
        (v128.or
          (i32x4.shl (i32x4.add (local.get $h) (i32x4.mul (local.get $y) (i32x4.splat (i32.const -1028477379)))) (i32.const 17))
          (i32x4.shr_u (i32x4.add (local.get $h) (i32x4.mul (local.get $y) (i32x4.splat (i32.const -1028477379)))) (i32.const 15)))
        (i32x4.splat (i32.const 668265263))))
    (local.set $v
      (i32x4.mul
        (v128.xor (local.get $v) (i32x4.shr_u (local.get $v) (i32.const 15)))
        (i32x4.splat (i32.const -2048144777))))
    (local.set $v
      (i32x4.mul
        (v128.xor (local.get $v) (i32x4.shr_u (local.get $v) (i32.const 13)))
        (i32x4.splat (i32.const -1028477379))))
    (v128.xor (local.get $v) (i32x4.shr_u (local.get $v) (i32.const 16))))

  (func $fade_x2 (param $t v128) (result v128)
    (f64x2.mul
      (f64x2.mul (f64x2.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64x2.add
        (f64x2.mul
          (local.get $t)
          (f64x2.sub (f64x2.mul (local.get $t) (f64x2.splat (f64.const 6.0))) (f64x2.splat (f64.const 15.0))))
        (f64x2.splat (f64.const 10.0)))))

  (func $clampUnit (param $v f64) (result f64)
    (if (f64.lt (local.get $v) (f64.const -1.0))
      (then (return (f64.const -1.0))))
    (if (f64.gt (local.get $v) (f64.const 1.0))
      (then (return (f64.const 1.0))))
    (local.get $v))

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

  (func $evalProvinceBlendPt
    (param $pt i32)
    (param $provincePeriodS i32)
    (param $pSeedH0 i32)
    (param $styleCount i32)

    (local $ptOff i32)
    (local $xP f64)
    (local $yP f64)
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
    (local $pxy v128)
    (local $sxy v128)
    (local $ddxy v128)
    (local $sq v128)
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

    (local.set $ptOff (i32.shl (local.get $pt) (i32.const 3)))
    (local.set $periodF (f64.convert_i32_s (local.get $provincePeriodS)))
    (local.set $xP (f64.mul (f64.load offset=6400 (local.get $ptOff)) (local.get $periodF)))
    (if (f64.ge (local.get $xP) (local.get $periodF))
      (then (local.set $xP (f64.const 0.0))))
    (local.set $yP (f64.mul (f64.load offset=7936 (local.get $ptOff)) (f64.const 2.0)))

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
                (f64.store offset=13120 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (f64.const 0.00048828125))))
                (f64.store offset=13192 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (f64.const 0.00048828125))))
                (i32.store offset=13336 (i32.shl (local.get $k) (i32.const 2))
                  (call $pickStyle
                    (local.get $styleCount)
                    (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 20))) (f64.const 0.000244140625))))
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
                (br $dxLp)))
            (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
            (br $dyLp)))))

    (local.set $pxy (f64x2.replace_lane 1 (f64x2.splat (local.get $xP)) (local.get $yP)))
    (local.set $d2Min (f64.const inf))
    (local.set $bestK (i32.const 0))
    (local.set $k (i32.const 0))
    (block $dDone
      (loop $dLp
        (br_if $dDone (i32.ge_s (local.get $k) (i32.const 9)))
        (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
        (local.set $sxy
          (f64x2.replace_lane 1
            (f64x2.splat (f64.load offset=13120 (local.get $kOff)))
            (f64.load offset=13192 (local.get $kOff))))
        (local.set $ddxy (f64x2.sub (local.get $pxy) (local.get $sxy)))
        (local.set $sq (f64x2.mul (local.get $ddxy) (local.get $ddxy)))
        (local.set $d2 (f64.add (f64x2.extract_lane 0 (local.get $sq)) (f64x2.extract_lane 1 (local.get $sq))))
        (f64.store offset=13264 (local.get $kOff) (local.get $d2))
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
        (local.set $d2 (f64.load offset=13264 (i32.shl (local.get $i) (i32.const 3))))
        (if (f64.lt (local.get $d2) (local.get $d2Max))
          (then
            (local.set $d (select (local.get $dMin) (f64.sqrt (local.get $d2)) (i32.eq (local.get $i) (local.get $bestK))))
            (local.set $diff (f64.sub (local.get $d) (local.get $dMin)))
            (if (f64.lt (local.get $diff) (f64.const 0.18))
              (then
                (local.set $t (f64.sub (f64.const 1.0) (f64.mul (local.get $diff) (f64.const 5.555555555555555))))
                (local.set $w (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))
                (f64.store offset=13376 (i32.shl (local.get $count) (i32.const 3)) (local.get $w))
                (i32.store offset=13448 (i32.shl (local.get $count) (i32.const 2))
                  (i32.load offset=13336 (i32.shl (local.get $i) (i32.const 2))))
                (local.set $sumW (f64.add (local.get $sumW) (local.get $w)))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $wLp)))

    (global.set $pCount (local.get $count))
    (global.set $pInvSumW (f64.div (f64.const 1.0) (local.get $sumW))))

  (func $combinePt (param $pt i32) (param $localNorm f64) (result f64)
    (local $addr i32)
    (local $amp f64)
    (local $ridgeW f64)
    (local $fbmV f64)
    (local $ridgedV f64)
    (local.set $addr (i32.shl (local.get $pt) (i32.const 3)))
    (local.set $amp (f64.load offset=12032 (local.get $addr)))
    (local.set $ridgeW (f64.load offset=12544 (local.get $addr)))
    (local.set $fbmV (call $clampUnit (f64.div (f64.load offset=11008 (local.get $addr)) (local.get $localNorm))))
    (local.set $ridgedV
      (if (result f64) (f64.gt (local.get $ridgeW) (f64.const 0.0))
        (then (call $clampUnit (f64.div (f64.load offset=11520 (local.get $addr)) (local.get $localNorm))))
        (else (f64.const 0.0))))
    (f64.add
      (f64.load offset=10496 (local.get $addr))
      (f64.mul
        (local.get $amp)
        (f64.add
          (f64.mul (f64.sub (f64.const 1.0) (local.get $ridgeW)) (local.get $fbmV))
          (f64.mul (local.get $ridgeW) (local.get $ridgedV))))))

  ;; Accumulates 2D periodic/aperiodic gradient fBM or ridged noise across nPts scattered points.
  ;; Caches lattice cell gradients across adjacent points (c, +2s, +2u) for identical cells!
  (func $accumOctavesPts
    (param $nPts i32)
    (param $accBase i32)
    (param $ptXBase i32)
    (param $ptYBase i32)
    (param $h0Base i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $startOct i32)
    (param $endOct i32)
    (param $isRidged i32)
    (param $clearAcc i32)

    (local $oct i32)
    (local $pt i32)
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
    (local $prevFxI i32)
    (local $prevFyI i32)
    (local $hasGrad i32)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $vgx0 v128)
    (local $vgx1 v128)
    (local $vgy0 v128)
    (local $vgy1 v128)
    (local $hv v128)
    (local $yv v128)
    (local $iv v128)
    (local $vty v128)
    (local $vd0 v128)
    (local $vd1 v128)
    (local $vuv v128)
    (local $vab v128)
    (local $a f64)
    (local $b f64)
    (local $n f64)
    (local $r f64)
    (local $addr i32)
    (local $ptOff i32)
    (local $isFirstWrite i32)

    (if (i32.ge_s (local.get $startOct) (local.get $endOct))
      (then (return)))

    (local.set $amp (f64.const 1.0))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (f64.const 1.0))
    (local.set $oct (i32.const 0))
    (block $iDone
      (loop $iLp
        (br_if $iDone (i32.ge_s (local.get $oct) (local.get $startOct)))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $iLp)))

    (local.set $oct (local.get $startOct))
    (block $oDone
      (loop $oLp
        (br_if $oDone (i32.ge_s (local.get $oct) (local.get $endOct)))
        (local.set $isFirstWrite
          (i32.and (local.get $clearAcc) (i32.eq (local.get $oct) (local.get $startOct))))
        (local.set $h0
          (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $oct) (i32.const 2)))))
        (local.set $hasGrad (i32.const 0))
        (local.set $prevFxI (i32.const -2147483648))
        (local.set $prevFyI (i32.const -2147483648))

        (local.set $pt (i32.const 0))
        (block $pDone
          (loop $pLp
            (br_if $pDone (i32.ge_s (local.get $pt) (local.get $nPts)))
            (local.set $ptOff (i32.shl (local.get $pt) (i32.const 3)))
            (local.set $x
              (f64.mul
                (call $wrapPos
                  (f64.load (i32.add (local.get $ptXBase) (local.get $ptOff)))
                  (local.get $firstPeriodX))
                (local.get $scalePow)))
            (local.set $y
              (f64.mul
                (f64.load (i32.add (local.get $ptYBase) (local.get $ptOff)))
                (local.get $scalePow)))

            (local.set $fx (f64.floor (local.get $x)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))

            (if (i32.or
                  (i32.eqz (local.get $hasGrad))
                  (i32.or (i32.ne (local.get $fxI) (local.get $prevFxI)) (i32.ne (local.get $fyI) (local.get $prevFyI))))
              (then
                (local.set $hasGrad (i32.const 1))
                (local.set $prevFxI (local.get $fxI))
                (local.set $prevFyI (local.get $fyI))
                (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
                (if (f64.eq (local.get $x1) (local.get $px))
                  (then (local.set $x1 (f64.const 0.0))))
                (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
                (local.set $y1I (i32.add (local.get $fyI) (i32.const 1)))
                (local.set $hx0 (call $hashLane (local.get $h0) (local.get $fxI)))
                (local.set $hx1 (call $hashLane (local.get $h0) (local.get $x1I)))
                (local.set $hv
                  (i32x4.replace_lane 3
                    (i32x4.replace_lane 2
                      (i32x4.replace_lane 1 (i32x4.splat (local.get $hx0)) (local.get $hx1))
                      (local.get $hx0))
                    (local.get $hx1)))
                (local.set $yv
                  (i32x4.replace_lane 3
                    (i32x4.replace_lane 2 (i32x4.splat (local.get $fyI)) (local.get $y1I))
                    (local.get $y1I)))
                (local.set $iv (i32x4.shl (i32x4.shr_u (call $hash_y_x4 (local.get $hv) (local.get $yv)) (i32.const 24)) (i32.const 3)))
                (local.set $i00 (i32x4.extract_lane 0 (local.get $iv)))
                (local.set $i10 (i32x4.extract_lane 1 (local.get $iv)))
                (local.set $i01 (i32x4.extract_lane 2 (local.get $iv)))
                (local.set $i11 (i32x4.extract_lane 3 (local.get $iv)))
                (local.set $vgx0 (f64x2.replace_lane 1 (f64x2.splat (f64.load (local.get $i00))) (f64.load (local.get $i01))))
                (local.set $vgx1 (f64x2.replace_lane 1 (f64x2.splat (f64.load (local.get $i10))) (f64.load (local.get $i11))))
                (local.set $vgy0 (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (local.get $i00))) (f64.load offset=2048 (local.get $i01))))
                (local.set $vgy1 (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (local.get $i10))) (f64.load offset=2048 (local.get $i11))))))

            (local.set $vty (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (local.get $sy)))
            (local.set $vd0
              (f64x2.add
                (f64x2.mul (local.get $vgx0) (f64x2.splat (local.get $tx)))
                (f64x2.mul (local.get $vgy0) (local.get $vty))))
            (local.set $vd1
              (f64x2.add
                (f64x2.mul (local.get $vgx1) (f64x2.splat (local.get $sx)))
                (f64x2.mul (local.get $vgy1) (local.get $vty))))
            (local.set $vuv (call $fade_x2 (f64x2.replace_lane 1 (f64x2.splat (local.get $tx)) (local.get $ty))))
            (local.set $vab
              (f64x2.add
                (local.get $vd0)
                (f64x2.mul
                  (f64x2.splat (f64x2.extract_lane 0 (local.get $vuv)))
                  (f64x2.sub (local.get $vd1) (local.get $vd0)))))
            (local.set $a (f64x2.extract_lane 0 (local.get $vab)))
            (local.set $b (f64x2.extract_lane 1 (local.get $vab)))
            (local.set $n
              (f64.add (local.get $a)
                (f64.mul (f64x2.extract_lane 1 (local.get $vuv)) (f64.sub (local.get $b) (local.get $a)))))

            (if (local.get $isRidged)
              (then
                (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
                (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))))

            (local.set $addr (i32.add (local.get $accBase) (local.get $ptOff)))
            (f64.store
              (local.get $addr)
              (f64.add
                (if (result f64) (local.get $isFirstWrite)
                  (then (f64.const 0.0))
                  (else (f64.load (local.get $addr))))
                (f64.mul (local.get $amp) (local.get $n))))

            (local.set $pt (i32.add (local.get $pt) (i32.const 1)))
            (br $pLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $oLp))))

  ;; Evaluates bit-exact uncarved ground (`evalBaseHeightNormalised`) for OUT_BASE_H[0..nPts-1].
  (func (export "evalFaunaBasePointsBatch")
    (param $nPts i32)
    (param $builderPeriodS f64)
    (param $builderSeaOffset f64)
    (param $provincePeriodS i32)
    (param $provinceSeed i32)
    (param $styleCount i32)
    (param $localPeriodS f64)
    (param $octaveEnd i32)
    (param $localNorm f64)

    (local $pt i32)
    (local $addr i32)
    (local $builderRaw f64)
    (local $macroH f64)
    (local $rimScale f64)
    (local $pSeedH0 i32)
    (local $i i32)
    (local $stOff i32)
    (local $w f64)
    (local $amp f64)
    (local $ridgeW f64)
    (local $step f64)
    (local $anyRidge i32)
    (local $anyTerrace i32)
    (local $cellTerrace i32)
    (local $baseH f64)
    (local $terraceDelta f64)

    (if (i32.le_s (local.get $nPts) (i32.const 0))
      (then (return)))

    (call $accumOctavesPts
      (local.get $nPts)
      (i32.const 10496) (i32.const 6912) (i32.const 8448) (i32.const 4096)
      (local.get $builderPeriodS) (f64.const 0.5) (i32.const 0) (i32.const 3) (i32.const 0) (i32.const 1))

    (local.set $pt (i32.const 0))
    (block $bDone
      (loop $bLp
        (br_if $bDone (i32.ge_s (local.get $pt) (local.get $nPts)))
        (local.set $addr (i32.shl (local.get $pt) (i32.const 3)))
        (local.set $builderRaw
          (f64.add
            (call $clampUnit (f64.div (f64.load offset=10496 (local.get $addr)) (f64.const 1.75)))
            (f64.load offset=8960 (local.get $addr))))
        (local.set $macroH
          (f64.mul (f64.sub (local.get $builderRaw) (local.get $builderSeaOffset)) (f64.const 900.0)))
        (local.set $rimScale (f64.load offset=9472 (local.get $addr)))
        (if (f64.ne (local.get $rimScale) (f64.const 0.0))
          (then
            (local.set $macroH
              (f64.add
                (local.get $macroH)
                (f64.mul (local.get $rimScale) (f64.add (f64.const 2600.0) (f64.mul (f64.const 600.0) (call $clampUnit (local.get $builderRaw)))))))))
        (f64.store offset=10496 (local.get $addr) (local.get $macroH))
        (local.set $pt (i32.add (local.get $pt) (i32.const 1)))
        (br $bLp)))

    (if (i32.le_s (local.get $octaveEnd) (i32.const 0))
      (then (return)))

    (local.set $pSeedH0 (i32.add (local.get $provinceSeed) (i32.const 374761401)))
    (global.set $prevIx (i32.const -2147483648))
    (global.set $prevIy (i32.const -2147483648))
    (local.set $anyRidge (i32.const 0))
    (local.set $anyTerrace (i32.const 0))

    (local.set $pt (i32.const 0))
    (block $pDone
      (loop $pLp
        (br_if $pDone (i32.ge_s (local.get $pt) (local.get $nPts)))
        (call $evalProvinceBlendPt (local.get $pt) (local.get $provincePeriodS) (local.get $pSeedH0) (local.get $styleCount))
        (local.set $amp (f64.const 0.0))
        (local.set $ridgeW (f64.const 0.0))
        (local.set $cellTerrace (i32.const 0))
        (local.set $i (i32.const 0))
        (block $sDone
          (loop $sLp
            (br_if $sDone (i32.ge_s (local.get $i) (global.get $pCount)))
            (local.set $w (f64.mul (f64.load offset=13376 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))
            (local.set $stOff (i32.shl (i32.load offset=13448 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
            (local.set $amp (f64.add (local.get $amp) (f64.mul (local.get $w) (f64.load offset=4752 (local.get $stOff)))))
            (local.set $ridgeW (f64.add (local.get $ridgeW) (f64.mul (local.get $w) (f64.load offset=5264 (local.get $stOff)))))
            (if (f64.gt (f64.load offset=5776 (local.get $stOff)) (f64.const 0.0))
              (then (local.set $cellTerrace (i32.const 1))))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $sLp)))
        (local.set $addr (i32.shl (local.get $pt) (i32.const 3)))
        (f64.store offset=12032 (local.get $addr) (local.get $amp))
        (f64.store offset=12544 (local.get $addr) (local.get $ridgeW))
        (i32.store8 offset=13056 (local.get $pt) (local.get $cellTerrace))
        (if (f64.gt (local.get $ridgeW) (f64.const 0.0))
          (then (local.set $anyRidge (i32.const 1))))
        (if (local.get $cellTerrace)
          (then (local.set $anyTerrace (i32.const 1))))
        (local.set $pt (i32.add (local.get $pt) (i32.const 1)))
        (br $pLp)))

    (if (i32.eqz (local.get $anyTerrace))
      (then
        (call $accumOctavesPts
          (local.get $nPts)
          (i32.const 11008) (i32.const 7424) (i32.const 9984) (i32.const 4112)
          (local.get $localPeriodS) (f64.const 0.54) (i32.const 0) (local.get $octaveEnd) (i32.const 0) (i32.const 1))
        (if (local.get $anyRidge)
          (then
            (call $accumOctavesPts
              (local.get $nPts)
              (i32.const 11520) (i32.const 7424) (i32.const 9984) (i32.const 4176)
              (local.get $localPeriodS) (f64.const 0.54) (i32.const 0) (local.get $octaveEnd) (i32.const 1) (i32.const 1))))
        (local.set $pt (i32.const 0))
        (block $fDone
          (loop $fLp
            (br_if $fDone (i32.ge_s (local.get $pt) (local.get $nPts)))
            (f64.store offset=10496 (i32.shl (local.get $pt) (i32.const 3))
              (call $combinePt (local.get $pt) (local.get $localNorm)))
            (local.set $pt (i32.add (local.get $pt) (i32.const 1)))
            (br $fLp))))
      (else
        (call $accumOctavesPts
          (local.get $nPts)
          (i32.const 11008) (i32.const 7424) (i32.const 9984) (i32.const 4112)
          (local.get $localPeriodS) (f64.const 0.54) (i32.const 0) (i32.const 1) (i32.const 0) (i32.const 1))
        (if (local.get $anyRidge)
          (then
            (call $accumOctavesPts
              (local.get $nPts)
              (i32.const 11520) (i32.const 7424) (i32.const 9984) (i32.const 4176)
              (local.get $localPeriodS) (f64.const 0.54) (i32.const 0) (i32.const 1) (i32.const 1) (i32.const 1))))

        (global.set $prevIx (i32.const -2147483648))
        (global.set $prevIy (i32.const -2147483648))
        (local.set $pt (i32.const 0))
        (block $tDone
          (loop $tLp
            (br_if $tDone (i32.ge_s (local.get $pt) (local.get $nPts)))
            (if (i32.load8_u offset=13056 (local.get $pt))
              (then
                (local.set $addr (i32.shl (local.get $pt) (i32.const 3)))
                (local.set $baseH (call $combinePt (local.get $pt) (local.get $localNorm)))
                (call $evalProvinceBlendPt (local.get $pt) (local.get $provincePeriodS) (local.get $pSeedH0) (local.get $styleCount))
                (local.set $terraceDelta (f64.const 0.0))
                (local.set $i (i32.const 0))
                (block $tsDone
                  (loop $tsLp
                    (br_if $tsDone (i32.ge_s (local.get $i) (global.get $pCount)))
                    (local.set $stOff (i32.shl (i32.load offset=13448 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
                    (local.set $step (f64.load offset=5776 (local.get $stOff)))
                    (if (f64.gt (local.get $step) (f64.const 0.0))
                      (then
                        (local.set $w (f64.mul (f64.load offset=13376 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))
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
                (f64.store offset=10496 (local.get $addr) (f64.add (local.get $baseH) (local.get $terraceDelta)))
                (f64.store offset=11008 (local.get $addr) (f64.const 0.0))
                (if (local.get $anyRidge)
                  (then (f64.store offset=11520 (local.get $addr) (f64.const 0.0))))))
            (local.set $pt (i32.add (local.get $pt) (i32.const 1)))
            (br $tLp)))

        (if (i32.gt_s (local.get $octaveEnd) (i32.const 1))
          (then
            (call $accumOctavesPts
              (local.get $nPts)
              (i32.const 11008) (i32.const 7424) (i32.const 9984) (i32.const 4112)
              (local.get $localPeriodS) (f64.const 0.54) (i32.const 1) (local.get $octaveEnd) (i32.const 0) (i32.const 0))
            (if (local.get $anyRidge)
              (then
                (call $accumOctavesPts
                  (local.get $nPts)
                  (i32.const 11520) (i32.const 7424) (i32.const 9984) (i32.const 4176)
                  (local.get $localPeriodS) (f64.const 0.54) (i32.const 1) (local.get $octaveEnd) (i32.const 1) (i32.const 0))))))

        (local.set $pt (i32.const 0))
        (block $mDone
          (loop $mLp
            (br_if $mDone (i32.ge_s (local.get $pt) (local.get $nPts)))
            (if (i32.or
                  (i32.gt_s (local.get $octaveEnd) (i32.const 1))
                  (i32.eqz (i32.load8_u offset=13056 (local.get $pt))))
              (then
                (f64.store offset=10496 (i32.shl (local.get $pt) (i32.const 3))
                  (call $combinePt (local.get $pt) (local.get $localNorm)))))
            (local.set $pt (i32.add (local.get $pt) (i32.const 1)))
            (br $mLp))))))
)

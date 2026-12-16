;; Hand-written WebAssembly Text (WAT) probe, vista, snap, stencil & shore-bisect kernel
;; for @arcward/worldgen notable features (issue #1446; decision 2026-12-09-wat-wasm-for-hot-algorithms).
;;
;; Strictly <= 4,096 bytes compiled so `new WebAssembly.Module(bytes)` compiles synchronously
;; everywhere without async public APIs.
;;
;; Evaluates bit-exact uncarved ground (`baseHeightAtAbs(ctx, absS, u, octaveEnd)`) using a
;; persistent 9-cell Voronoi province cache (`$prevIx / $prevIy`) and fuses:
;;   1. `evalVistaEye17(absS, u, h0, detailed)` -> exact [0, 1] horizon + arch clearance score
;;   2. `evalStencil8(ps, pu, spanM, octaveEnd)` -> writes 8 neighbor heights into OUT_F64[0..7]
;;   3. `snapFindBaseCandidate(startK, sSafe, uSafe, sLo, sHi, uLo, uHi, radiusM)` -> finds first k in [startK..24] passing `isBaseWalkableAbs`
;;      and writes `(cs, cu, h, dhds, dhdu, amp, ridgeW)` to `OUT_F64[0..6]`.
;;
;; Memory layout (1 page = 65,536 bytes):
;;   0     .. 2047 : GX[256] (f64)
;;   2048  .. 4095 : GY[256] (f64)
;;   4096  .. 4111 : OCT_H0_BUILDER[4] (i32)
;;   4112  .. 4175 : OCT_H0_FBM[16] (i32)
;;   4176  .. 4239 : OCT_H0_RIDGED[16] (i32)
;;   4240  .. 4751 : PROV_CDF[64] (f64)
;;   4752  .. 5263 : STYLE_AMP[64] (f64)
;;   5264  .. 5775 : STYLE_RIDGE[64] (f64)
;;   5776  .. 6287 : STYLE_TERRACE[64] (f64)
;;   Scalar f64 ring params at 6288..6399:
;;     6288: C, 6296: invTilesAround0, 6304: halfWidthM, 6312: invHalfWidthM,
;;     6320: builderPeriodS, 6328: builderSkew, 6336: builderBandPhase, 6344: builderBandAmp,
;;     6352: builderSeaOffset, 6360: localPeriodS, 6368: localNorm, 6376: waterLevelM, 6384: inv2R,
;;     6392: tilesAround0
;;   Scalar i32 ring params at 6400..6411:
;;     6400: provincePeriodS, 6404: pSeedH0, 6408: styleCount
;;   Constant tables at 6432..6703:
;;     6432: DIR8_COS[8] (f64), 6496: DIR8_SIN[8] (f64),
;;     6560: DIR4_COS[4] (f64), 6592: DIR4_SIN[4] (f64),
;;     6624: VISTA_DISTS_FINE[4] (f64), 6656: VISTA_DISTS_COARSE[2] (f64), 6672: SNAP_RAD_MULTS[3] (f64)
;;   Voronoi cache at 6720..7087:
;;     6720: PROV_SX[9], 6792: PROV_SY[9], 6864: PROV_D2[9], 6936: PROV_ST[9],
;;     6976: PROV_W[9], 7048: PROV_SI[9]
;;   Output buffer at 7168..7423:
;;     7168: OUT_F64[32] (f64)

(module
  (import "env" "dsin" (func $dsin (param f64) (result f64)))
  (import "env" "dcos" (func $dcos (param f64) (result f64)))
  (memory (export "mem") 1 1)
  (data (i32.const 6704) "\01\ff\00\00\01\ff\01\ff\00\00\01\ff\01\01\ff\ff")

  (global $prevIx (mut i32) (i32.const -2147483648))
  (global $prevIy (mut i32) (i32.const -2147483648))
  (global $pCount (mut i32) (i32.const 0))
  (global $pInvSumW (mut f64) (f64.const 1.0))
  (global $lastAmp (mut f64) (f64.const 0.0))
  (global $lastRidgeW (mut f64) (f64.const 0.0))
  (global $rejectH (mut f64) (f64.const -inf))
  (global $F0 f64 (f64.const 0.0))
  (global $F1 f64 (f64.const 1.0))
  (global $F2 f64 (f64.const 2.0))
  (global $F05 f64 (f64.const 0.5))

  (func (export "resetCache")
    (local $p i32)
    (global.set $prevIx (i32.const -99))
    (global.set $prevIy (i32.const -99))
    (local.set $p (i32.const 7424))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $p) (i32.const 8448)))
        (i32.store (local.get $p) (i32.const -1))
        (local.set $p (i32.add (local.get $p) (i32.const 32)))
        (br $lp))))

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

  (func $toI32 (param $v f64) (result i32)
    (i32.wrap_i64 (i64.trunc_f64_s (local.get $v))))

  (func $gradOff (param $hx i32) (param $y i32) (result i32)
    (i32.shl (i32.shr_u (call $hashY (local.get $hx) (local.get $y)) (i32.const 24)) (i32.const 3)))

  (func $fade_x2 (param $t v128) (result v128)
    (f64x2.mul
      (f64x2.mul (f64x2.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64x2.add
        (f64x2.mul
          (local.get $t)
          (f64x2.sub (f64x2.mul (local.get $t) (f64x2.splat (f64.const 6.0))) (f64x2.splat (f64.const 15.0))))
        (f64x2.splat (f64.const 10.0)))))

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $x) (local.get $lo))
      (then (return (local.get $lo))))
    (if (f64.gt (local.get $x) (local.get $hi))
      (then (return (local.get $hi))))
    (local.get $x))

  (func $clamp01 (param $x f64) (result f64)
    (call $clamp (local.get $x) (global.get $F0) (global.get $F1)))

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp01
        (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0)))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  (func $wrapPos (param $x f64) (param $period f64) (result f64)
    (local $r f64)
    (if (i32.and
          (f64.ge (local.get $x) (global.get $F0))
          (f64.lt (local.get $x) (local.get $period)))
      (then (return (f64.add (local.get $x) (global.get $F0)))))
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $period))) (local.get $period))))
    (if (f64.lt (local.get $r) (global.get $F0))
      (then (local.set $r (f64.add (local.get $r) (local.get $period)))))
    (if (f64.ge (local.get $r) (local.get $period))
      (then (local.set $r (f64.sub (local.get $r) (local.get $period)))))
    (f64.add (local.get $r) (global.get $F0)))

  (func $evalFbmSingle
    (param $x f64)
    (param $y f64)
    (param $h0Base i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $startOct i32)
    (param $endOct i32)
    (param $isRidged i32)
    (param $totalNorm f64)
    (result f64)

    (local $px f64)
    (local $amp f64)
    (local $sum f64)
    (local $i i32)
    (local $fx f64)
    (local $fy f64)
    (local $tx f64)
    (local $ty f64)
    (local $x1 f64)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $h0 i32)
    (local $fxI i32)
    (local $fyI i32)
    (local $y1I i32)
    (local $slotOff i32)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $sx f64)
    (local $sy f64)
    (local $vty v128)
    (local $vd0 v128)
    (local $vd1 v128)
    (local $vuv v128)
    (local $vab v128)
    (local $a f64)
    (local $b f64)
    (local $n f64)
    (local $r f64)

    (local.set $px (local.get $firstPeriodX))
    (local.set $x (call $wrapPos (local.get $x) (local.get $px)))
    (local.set $amp (global.get $F1))
    (local.set $i (i32.const 0))
    (block $skipDone
      (loop $skipLp
        (br_if $skipDone (i32.ge_s (local.get $i) (local.get $startOct)))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $x (f64.mul (local.get $x) (global.get $F2)))
        (local.set $y (f64.mul (local.get $y) (global.get $F2)))
        (local.set $px (f64.mul (local.get $px) (global.get $F2)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $skipLp)))

    (local.set $sum (global.get $F0))
    (local.set $i (local.get $startOct))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $i) (local.get $endOct)))
        (local.set $fx (f64.floor (local.get $x)))
        (local.set $fy (f64.floor (local.get $y)))
        (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
        (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
        (local.set $fxI (call $toI32 (local.get $fx)))
        (local.set $fyI (call $toI32 (local.get $fy)))
        (local.set $slotOff
          (i32.add (i32.const 7424)
            (i32.shl (i32.add (i32.shr_u (i32.sub (local.get $h0Base) (i32.const 4096)) (i32.const 2)) (local.get $i)) (i32.const 5))))
        (if
          (i32.and (i32.eq (i32.load (local.get $slotOff)) (local.get $fxI))
                   (i32.eq (i32.load offset=4 (local.get $slotOff)) (local.get $fyI)))
          (then
            (local.set $i00 (i32.load offset=8 (local.get $slotOff)))
            (local.set $i10 (i32.load offset=12 (local.get $slotOff)))
            (local.set $i01 (i32.load offset=16 (local.get $slotOff)))
            (local.set $i11 (i32.load offset=20 (local.get $slotOff))))
          (else
            (local.set $x1 (f64.add (local.get $fx) (global.get $F1)))
            (if (f64.eq (local.get $x1) (local.get $px))
              (then (local.set $x1 (global.get $F0))))
            (local.set $y1I (call $toI32 (f64.add (local.get $fy) (global.get $F1))))
            (local.set $h0 (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $i) (i32.const 2)))))
            (local.set $hx0 (call $hashLane (local.get $h0) (local.get $fxI)))
            (local.set $hx1 (call $hashLane (local.get $h0) (call $toI32 (local.get $x1))))
            (i32.store (local.get $slotOff) (local.get $fxI))
            (i32.store offset=4 (local.get $slotOff) (local.get $fyI))
            (i32.store offset=8 (local.get $slotOff) (local.tee $i00 (call $gradOff (local.get $hx0) (local.get $fyI))))
            (i32.store offset=12 (local.get $slotOff) (local.tee $i10 (call $gradOff (local.get $hx1) (local.get $fyI))))
            (i32.store offset=16 (local.get $slotOff) (local.tee $i01 (call $gradOff (local.get $hx0) (local.get $y1I))))
            (i32.store offset=20 (local.get $slotOff) (local.tee $i11 (call $gradOff (local.get $hx1) (local.get $y1I))))))

        (local.set $sx (f64.sub (local.get $tx) (global.get $F1)))
        (local.set $sy (f64.sub (local.get $ty) (global.get $F1)))
        (local.set $vty (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (local.get $sy)))
        (local.set $vd0
          (f64x2.add
            (f64x2.mul
              (f64x2.replace_lane 1 (f64x2.splat (f64.load (local.get $i00))) (f64.load (local.get $i01)))
              (f64x2.splat (local.get $tx)))
            (f64x2.mul
              (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (local.get $i00))) (f64.load offset=2048 (local.get $i01)))
              (local.get $vty))))
        (local.set $vd1
          (f64x2.add
            (f64x2.mul
              (f64x2.replace_lane 1 (f64x2.splat (f64.load (local.get $i10))) (f64.load (local.get $i11)))
              (f64x2.splat (local.get $sx)))
            (f64x2.mul
              (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (local.get $i10))) (f64.load offset=2048 (local.get $i11)))
              (local.get $vty))))

        (local.set $vuv (call $fade_x2 (f64x2.replace_lane 1 (f64x2.splat (local.get $tx)) (local.get $ty))))
        (local.set $vab
          (f64x2.add (local.get $vd0)
            (f64x2.mul (f64x2.splat (f64x2.extract_lane 0 (local.get $vuv))) (f64x2.sub (local.get $vd1) (local.get $vd0)))))
        (local.set $a (f64x2.extract_lane 0 (local.get $vab)))
        (local.set $b (f64x2.extract_lane 1 (local.get $vab)))
        (local.set $n (f64.add (local.get $a) (f64.mul (f64x2.extract_lane 1 (local.get $vuv)) (f64.sub (local.get $b) (local.get $a)))))

        (if (local.get $isRidged)
          (then
            (local.set $r (f64.sub (global.get $F1) (f64.abs (local.get $n))))
            (local.set $n (f64.sub (f64.mul (f64.mul (global.get $F2) (local.get $r)) (local.get $r)) (global.get $F1)))))

        (local.set $sum (f64.add (local.get $sum) (f64.mul (local.get $amp) (local.get $n))))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $x (f64.mul (local.get $x) (global.get $F2)))
        (local.set $y (f64.mul (local.get $y) (global.get $F2)))
        (local.set $px (f64.mul (local.get $px) (global.get $F2)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $octLp)))

    (call $clamp (f64.div (local.get $sum) (local.get $totalNorm)) (f64.const -1.0) (global.get $F1)))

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

  (func $evalProvinceBlendAt (param $sNorm f64) (param $uNorm f64)
    (local $provincePeriodS i32)
    (local $pSeedH0 i32)
    (local $styleCount i32)
    (local $periodF f64)
    (local $xP f64)
    (local $yP f64)
    (local $ix i32)
    (local $iy i32)
    (local $cx i32)
    (local $cy i32)
    (local $wx i32)
    (local $k i32)
    (local $kOff i32)
    (local $h i32)
    (local $d2Min f64)
    (local $bestK i32)
    (local $pxy v128)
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

    (local.set $provincePeriodS (i32.load offset=6400 (i32.const 0)))
    (local.set $pSeedH0 (i32.load offset=6404 (i32.const 0)))
    (local.set $styleCount (i32.load offset=6408 (i32.const 0)))
    (local.set $periodF (f64.convert_i32_s (local.get $provincePeriodS)))
    (local.set $xP (f64.mul (local.get $sNorm) (local.get $periodF)))
    (if (f64.ge (local.get $xP) (local.get $periodF))
      (then (local.set $xP (global.get $F0))))
    (local.set $yP (f64.mul (local.get $uNorm) (global.get $F2)))

    (local.set $ix (call $toI32 (f64.floor (local.get $xP))))
    (local.set $iy (call $toI32 (f64.floor (local.get $yP))))

    (if (i32.or (i32.ne (local.get $ix) (global.get $prevIx)) (i32.ne (local.get $iy) (global.get $prevIy)))
      (then
        (global.set $prevIx (local.get $ix))
        (global.set $prevIy (local.get $iy))
        (local.set $k (i32.const 0))
        (block $kDone
          (loop $kLp
            (br_if $kDone (i32.ge_s (local.get $k) (i32.const 9)))
            (local.set $cx (i32.add (local.get $ix) (i32.sub (i32.rem_u (local.get $k) (i32.const 3)) (i32.const 1))))
            (local.set $cy (i32.add (local.get $iy) (i32.sub (i32.div_u (local.get $k) (i32.const 3)) (i32.const 1))))
            (local.set $h
              (call $hashY
                (call $hashLane (local.get $pSeedH0)
                  (i32.rem_u (i32.add (local.get $cx) (local.get $provincePeriodS)) (local.get $provincePeriodS)))
                (local.get $cy)))
            (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
            (f64.store offset=6720 (local.get $kOff)
              (f64.add
                (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25))
                (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (f64.const 0.00048828125))))
            (f64.store offset=6792 (local.get $kOff)
              (f64.add
                (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
                (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (f64.const 0.00048828125))))
            (i32.store offset=6936 (i32.shl (local.get $k) (i32.const 2))
              (call $pickStyle
                (local.get $styleCount)
                (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 20))) (f64.const 0.000244140625))))
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $kLp)))))

    (local.set $pxy (f64x2.replace_lane 1 (f64x2.splat (local.get $xP)) (local.get $yP)))
    (local.set $d2Min (f64.const inf))
    (local.set $bestK (i32.const 0))
    (local.set $k (i32.const 0))
    (block $dDone
      (loop $dLp
        (br_if $dDone (i32.ge_s (local.get $k) (i32.const 9)))
        (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
        (local.set $ddxy
          (f64x2.sub (local.get $pxy)
            (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=6720 (local.get $kOff))) (f64.load offset=6792 (local.get $kOff)))))
        (local.set $sq (f64x2.mul (local.get $ddxy) (local.get $ddxy)))
        (local.set $d2 (f64.add (f64x2.extract_lane 0 (local.get $sq)) (f64x2.extract_lane 1 (local.get $sq))))
        (f64.store offset=6864 (local.get $kOff) (local.get $d2))
        (if (f64.lt (local.get $d2) (local.get $d2Min))
          (then
            (local.set $d2Min (local.get $d2))
            (local.set $bestK (local.get $k))))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $dLp)))

    (local.set $dMin (f64.sqrt (local.get $d2Min)))
    (local.set $dMax (f64.add (local.get $dMin) (f64.const 0.18)))
    (local.set $d2Max (f64.mul (local.get $dMax) (local.get $dMax)))
    (local.set $sumW (global.get $F0))
    (local.set $count (i32.const 0))
    (local.set $i (i32.const 0))
    (block $wDone
      (loop $wLp
        (br_if $wDone (i32.ge_s (local.get $i) (i32.const 9)))
        (local.set $d2 (f64.load offset=6864 (i32.shl (local.get $i) (i32.const 3))))
        (if (f64.lt (local.get $d2) (local.get $d2Max))
          (then
            (local.set $d (select (local.get $dMin) (f64.sqrt (local.get $d2)) (i32.eq (local.get $i) (local.get $bestK))))
            (local.set $diff (f64.sub (local.get $d) (local.get $dMin)))
            (if (f64.lt (local.get $diff) (f64.const 0.18))
              (then
                (local.set $t (f64.sub (global.get $F1) (f64.mul (local.get $diff) (f64.const 5.555555555555555))))
                (local.set $w (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (global.get $F2) (local.get $t)))))
                (f64.store offset=6976 (i32.shl (local.get $count) (i32.const 3)) (local.get $w))
                (i32.store offset=7048 (i32.shl (local.get $count) (i32.const 2))
                  (i32.load offset=6936 (i32.shl (local.get $i) (i32.const 2))))
                (local.set $sumW (f64.add (local.get $sumW) (local.get $w)))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $wLp)))

    (global.set $pCount (local.get $count))
    (global.set $pInvSumW (f64.div (global.get $F1) (local.get $sumW))))

  (func $evalLocalRange
    (param $xL f64) (param $yL f64) (param $startOct i32) (param $endOct i32)
    (param $amp f64) (param $ridgeW f64) (result f64)
    (local $lPeriodS f64)
    (local $lNorm f64)
    (local $fbmV f64)
    (local $ridgedV f64)
    (local.set $lPeriodS (f64.load offset=6360 (i32.const 0)))
    (local.set $lNorm (f64.load offset=6368 (i32.const 0)))
    (local.set $fbmV
      (call $evalFbmSingle
        (local.get $xL) (local.get $yL) (i32.const 4112) (local.get $lPeriodS)
        (f64.const 0.54) (local.get $startOct) (local.get $endOct) (i32.const 0) (local.get $lNorm)))
    (local.set $ridgedV
      (if (result f64) (f64.gt (local.get $ridgeW) (global.get $F0))
        (then
          (call $evalFbmSingle
            (local.get $xL) (local.get $yL) (i32.const 4176) (local.get $lPeriodS)
            (f64.const 0.54) (local.get $startOct) (local.get $endOct) (i32.const 1) (local.get $lNorm)))
        (else (global.get $F0))))
    (f64.mul
      (local.get $amp)
      (f64.add
        (f64.mul (f64.sub (global.get $F1) (local.get $ridgeW)) (local.get $fbmV))
        (f64.mul (local.get $ridgeW) (local.get $ridgedV)))))

  ;; Bit-exact baseHeightAtAbs(ctx, absS, u, octaveEnd) using scalar tables in linear memory.
  (func $evalBaseAt (export "evalBaseAt") (param $absS f64) (param $u f64) (param $octaveEnd i32) (result f64)
    (local $wrapped f64)
    (local $s f64)
    (local $ts0 f64)
    (local $tilesAround0 f64)
    (local $uClamped f64)
    (local $halfW f64)
    (local $tilePosS f64)
    (local $sNorm f64)
    (local $uNorm f64)
    (local $uAbs f64)
    (local $uB f64)
    (local $yB f64)
    (local $xB f64)
    (local $bPeriodS f64)
    (local $builderRaw f64)
    (local $macroH f64)
    (local $rimT f64)
    (local $i i32)
    (local $w f64)
    (local $stOff i32)
    (local $amp f64)
    (local $ridgeW f64)
    (local $hasTerrace i32)
    (local $xL f64)
    (local $yL f64)
    (local $baseH f64)
    (local $terraceDelta f64)
    (local $step f64)

    (local.set $wrapped (call $wrapPos (local.get $absS) (f64.load offset=6288 (i32.const 0))))

    (local.set $ts0 (f64.floor (f64.mul (local.get $wrapped) (f64.const 0.015625))))
    (local.set $s (f64.sub (local.get $wrapped) (f64.mul (local.get $ts0) (f64.const 64.0))))
    (if (f64.ge (local.get $s) (f64.const 64.0))
      (then
        (local.set $s (global.get $F0))
        (local.set $ts0 (f64.add (local.get $ts0) (global.get $F1))))
      (else
        (if (f64.lt (local.get $s) (global.get $F0))
          (then (local.set $s (global.get $F0))))))
    (local.set $tilesAround0 (f64.load offset=6392 (i32.const 0)))
    (if (f64.ge (local.get $ts0) (local.get $tilesAround0))
      (then (local.set $ts0 (f64.sub (local.get $ts0) (local.get $tilesAround0)))))

    (local.set $halfW (f64.load offset=6304 (i32.const 0)))
    (local.set $uClamped (call $clamp (local.get $u) (f64.neg (local.get $halfW)) (local.get $halfW)))

    (local.set $tilePosS (f64.add (local.get $ts0) (f64.mul (local.get $s) (f64.const 0.015625))))
    (local.set $sNorm (f64.mul (local.get $tilePosS) (f64.load offset=6296 (i32.const 0))))
    (if (f64.ge (local.get $sNorm) (global.get $F1))
      (then (local.set $sNorm (global.get $F0))))
    (local.set $uNorm (f64.mul (local.get $uClamped) (f64.load offset=6312 (i32.const 0))))
    (local.set $uAbs (f64.abs (local.get $uNorm)))

    ;; Layer 1 + 3: Builder + Rim
    (local.set $bPeriodS (f64.load offset=6320 (i32.const 0)))
    (local.set $uB (f64.sqrt (f64.add (f64.mul (local.get $uNorm) (local.get $uNorm)) (f64.const 0.0025))))
    (local.set $yB
      (f64.mul
        (f64.add (local.get $uB) (f64.mul (f64.load offset=6328 (i32.const 0)) (local.get $uNorm)))
        (global.get $F2)))
    (local.set $xB (f64.mul (local.get $sNorm) (local.get $bPeriodS)))
    (local.set $builderRaw
      (f64.add
        (call $evalFbmSingle
          (local.get $xB) (local.get $yB) (i32.const 4096) (local.get $bPeriodS)
          (global.get $F05) (i32.const 0) (i32.const 3) (i32.const 0) (f64.const 1.75))
        (f64.mul
          (call $dcos
            (f64.add (f64.mul (local.get $uB) (f64.const 6.283185307179586)) (f64.load offset=6336 (i32.const 0))))
          (f64.load offset=6344 (i32.const 0)))))
    (local.set $macroH
      (f64.mul (f64.sub (local.get $builderRaw) (f64.load offset=6352 (i32.const 0))) (f64.const 900.0)))
    (if (f64.gt (local.get $uAbs) (f64.const 0.78))
      (then
        (local.set $rimT (call $smoothstep (f64.const 0.78) (global.get $F1) (local.get $uAbs)))
        (local.set $macroH
          (f64.add
            (local.get $macroH)
            (f64.mul
              (f64.mul (local.get $rimT) (local.get $rimT))
              (f64.add
                (f64.const 2600.0)
                (f64.mul
                  (f64.const 600.0)
                  (call $clamp (local.get $builderRaw) (f64.const -1.0) (global.get $F1)))))))))
    (if (i32.le_s (local.get $octaveEnd) (i32.const 0))
      (then (return (local.get $macroH))))

    ;; Layer 2: Province blend
    (call $evalProvinceBlendAt (local.get $sNorm) (local.get $uNorm))
    (local.set $amp (global.get $F0))
    (local.set $ridgeW (global.get $F0))
    (local.set $hasTerrace (i32.const 0))
    (local.set $i (i32.const 0))
    (block $pDone
      (loop $pLp
        (br_if $pDone (i32.ge_s (local.get $i) (global.get $pCount)))
        (local.set $w (f64.mul (f64.load offset=6976 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))
        (local.set $stOff (i32.shl (i32.load offset=7048 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
        (local.set $amp (f64.add (local.get $amp) (f64.mul (local.get $w) (f64.load offset=4752 (local.get $stOff)))))
        (local.set $ridgeW (f64.add (local.get $ridgeW) (f64.mul (local.get $w) (f64.load offset=5264 (local.get $stOff)))))
        (if (f64.gt (f64.load offset=5776 (local.get $stOff)) (global.get $F0))
          (then (local.set $hasTerrace (i32.const 1))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $pLp)))
    (global.set $lastAmp (local.get $amp))
    (global.set $lastRidgeW (local.get $ridgeW))

    ;; Layer 4: Local terrain
    (local.set $xL (f64.mul (local.get $tilePosS) (f64.const 0.015625)))
    (if (f64.ge (local.get $xL) (f64.load offset=6360 (i32.const 0)))
      (then (local.set $xL (global.get $F0))))
    (local.set $yL (f64.mul (local.get $uClamped) (f64.const 0.000244140625)))

    ;; Exact octave-0/2/5 early reject for submerged non-terraced probes ($rejectH > -inf).
    ;; Skipped in 1 compare when $rejectH == -inf or when macroH - amp > $rejectH (guaranteed dry).
    ;; Each octave has |n| <= 1, and (0.54^k - 0.54^12)/(1 - 0.54^12) < 0.54^k (0.2916, 0.0459).
    ;; Returns a conservative upper bound <= $rejectH so callers see h <= $rejectH without false skips.
    (if (i32.and
          (i32.eqz (local.get $hasTerrace))
          (f64.le (f64.sub (local.get $macroH) (local.get $amp)) (global.get $rejectH)))
      (then
        (local.set $step (f64.add (local.get $macroH) (local.get $amp)))
        (if (f64.le (local.get $step) (global.get $rejectH))
          (then (return (local.get $step))))
        (local.set $baseH
          (f64.add
            (local.get $macroH)
            (call $evalLocalRange (local.get $xL) (local.get $yL) (i32.const 0) (i32.const 2) (local.get $amp) (local.get $ridgeW))))
        (local.set $step (f64.add (local.get $baseH) (f64.mul (local.get $amp) (f64.const 0.292))))
        (if (f64.le (local.get $step) (global.get $rejectH))
          (then (return (local.get $step))))
        (local.set $baseH
          (f64.add
            (local.get $baseH)
            (call $evalLocalRange (local.get $xL) (local.get $yL) (i32.const 2) (i32.const 5) (local.get $amp) (local.get $ridgeW))))
        (local.set $step (f64.add (local.get $baseH) (f64.mul (local.get $amp) (f64.const 0.046))))
        (if (f64.le (local.get $step) (global.get $rejectH))
          (then (return (local.get $step))))))

    (local.set $baseH
      (f64.add
        (local.get $macroH)
        (call $evalLocalRange
          (local.get $xL) (local.get $yL) (i32.const 0)
          (select (i32.const 1) (local.get $octaveEnd) (local.get $hasTerrace))
          (local.get $amp) (local.get $ridgeW))))
    (if (i32.eqz (local.get $hasTerrace))
      (then (return (local.get $baseH))))

    (local.set $terraceDelta (global.get $F0))
    (local.set $i (i32.const 0))
    (block $tDone
      (loop $tLp
        (br_if $tDone (i32.ge_s (local.get $i) (global.get $pCount)))
        (local.set $stOff (i32.shl (i32.load offset=7048 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
        (local.set $step (f64.load offset=5776 (local.get $stOff)))
        (if (f64.gt (local.get $step) (global.get $F0))
          (then
            (local.set $w (f64.mul (f64.load offset=6976 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))
            (local.set $terraceDelta
              (f64.add
                (local.get $terraceDelta)
                (f64.mul
                  (local.get $w)
                  (f64.mul
                    (f64.mul (f64.const -0.75) (f64.mul (local.get $step) (f64.const 0.15915494309189535)))
                    (call $dsin (f64.div (f64.mul (f64.const 6.283185307179586) (local.get $baseH)) (local.get $step)))))))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tLp)))

    (local.set $baseH (f64.add (local.get $baseH) (local.get $terraceDelta)))
    (if (i32.le_s (local.get $octaveEnd) (i32.const 1))
      (then (return (local.get $baseH))))

    (f64.add
      (local.get $baseH)
      (call $evalLocalRange (local.get $xL) (local.get $yL) (i32.const 1) (local.get $octaveEnd) (local.get $amp) (local.get $ridgeW))))

  (func $evalBase12 (param $absS f64) (param $u f64) (result f64)
    (call $evalBaseAt (local.get $absS) (local.get $u) (i32.const 12)))

  (func $isBaseWalkable (param $absS f64) (param $u f64) (param $minH f64) (param $rejH f64) (result i32)
    (local $h f64)
    (local $dhds f64)
    (local $dhdu f64)
    (global.set $rejectH (local.get $rejH))
    (local.set $h (call $evalBase12 (local.get $absS) (local.get $u)))
    (global.set $rejectH (f64.const -inf))
    (f64.store offset=7184 (i32.const 0) (local.get $h))
    (if (i32.or
          (f64.ne (f64.sub (local.get $h) (local.get $h)) (global.get $F0))
          (f64.le (local.get $h) (local.get $minH)))
      (then (return (i32.const 0))))
    (v128.store offset=7208 (i32.const 0) (f64x2.replace_lane 1 (f64x2.splat (global.get $lastAmp)) (global.get $lastRidgeW)))
    (local.set $dhds
      (f64.sub
        (call $evalBase12 (f64.add (local.get $absS) (global.get $F05)) (local.get $u))
        (call $evalBase12 (f64.sub (local.get $absS) (global.get $F05)) (local.get $u))))
    (if (f64.gt (f64.abs (local.get $dhds)) (f64.const 0.88))
      (then (return (i32.const 0))))
    (local.set $dhdu
      (f64.sub
        (call $evalBase12 (local.get $absS) (f64.add (local.get $u) (global.get $F05)))
        (call $evalBase12 (local.get $absS) (f64.sub (local.get $u) (global.get $F05)))))
    (v128.store offset=7192 (i32.const 0) (f64x2.replace_lane 1 (f64x2.splat (local.get $dhds)) (local.get $dhdu)))
    (f64.le
      (f64.add (f64.mul (local.get $dhds) (local.get $dhds)) (f64.mul (local.get $dhdu) (local.get $dhdu)))
      (f64.const 0.7744)))

  ;; Export 1: snapFindBaseCandidate(startK, sSafe, uSafe, sLo, sHi, uLo, uHi, radiusM) -> k in [0..24] or -1.
  ;; Writes matched (cs, cu) to OUT_F64[0..1].
  (func (export "snapFindBaseCandidate")
    (param $startK i32)
    (param $sSafe f64)
    (param $uSafe f64)
    (param $sLo f64)
    (param $sHi f64)
    (param $uLo f64)
    (param $uHi f64)
    (param $radiusM f64)
    (result i32)

    (local $k i32)
    (local $idx i32)
    (local $r f64)
    (local $dOff i32)
    (local $cs f64)
    (local $cu f64)
    (local $minH f64)
    (local $rejH f64)

    (local.set $minH (f64.add (f64.load offset=6376 (i32.const 0)) (f64.const 0.08)))
    ;; For radiusM == 0 (single-point probe), cap early-reject at -140 m so callers get exact h
    ;; above DEEP_SEA_SKIP_M while still skipping deep abyss at octave 0/2/5.
    (local.set $rejH
      (select
        (f64.min (local.get $minH) (f64.const -140.0))
        (local.get $minH)
        (f64.eq (local.get $radiusM) (global.get $F0))))
    (local.set $k (local.get $startK))
    (block $done
      (loop $lp
        (br_if $done (i32.gt_s (local.get $k) (i32.const 24)))
        (if (i32.eq (local.get $k) (i32.const 0))
          (then
            (local.set $cs (local.get $sSafe))
            (local.set $cu (local.get $uSafe)))
          (else
            (local.set $idx (i32.sub (local.get $k) (i32.const 1)))
            (local.set $r
              (f64.mul
                (local.get $radiusM)
                (f64.load offset=6672 (i32.shl (i32.shr_u (local.get $idx) (i32.const 3)) (i32.const 3)))))
            (local.set $dOff (i32.shl (i32.and (local.get $idx) (i32.const 7)) (i32.const 3)))
            (local.set $cs
              (call $clamp
                (f64.add (local.get $sSafe) (f64.mul (f64.load offset=6432 (local.get $dOff)) (local.get $r)))
                (local.get $sLo) (local.get $sHi)))
            (local.set $cu
              (call $clamp
                (f64.add (local.get $uSafe) (f64.mul (f64.load offset=6496 (local.get $dOff)) (local.get $r)))
                (local.get $uLo) (local.get $uHi)))))
        (if (call $isBaseWalkable (local.get $cs) (local.get $cu) (local.get $minH) (local.get $rejH))
          (then
            (v128.store offset=7168 (i32.const 0) (f64x2.replace_lane 1 (f64x2.splat (local.get $cs)) (local.get $cu)))
            (return (local.get $k))))
        (br_if $done (f64.eq (local.get $radiusM) (global.get $F0)))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $lp)))
    (i32.const -1))

  ;; Export 2: evalVistaEye17(absS, u, h0, detailed) -> [0, 1]
  (func (export "evalVistaEye17")
    (param $absS f64)
    (param $u f64)
    (param $h0 f64)
    (param $detailed i32)
    (result f64)

    (local $eyeH f64)
    (local $halfW f64)
    (local $inv2R f64)
    (local $dirStep i32)
    (local $distCount i32)
    (local $distBase i32)
    (local $octaveEnd i32)
    (local $openDirs f64)
    (local $farDropScore f64)
    (local $archClear f64)
    (local $dIdx i32)
    (local $dOff i32)
    (local $k i32)
    (local $cs f64)
    (local $cu f64)
    (local $maxSlopeAngle f64)
    (local $minTerrainRel f64)
    (local $d f64)
    (local $su f64)
    (local $sh f64)
    (local $archLift f64)
    (local $tanAngle f64)
    (local $drop f64)
    (local $rayOpen f64)
    (local $invCount f64)

    (local.set $eyeH (f64.add (local.get $h0) (f64.const 1.7)))
    (local.set $halfW (f64.load offset=6304 (i32.const 0)))
    (local.set $inv2R (f64.load offset=6384 (i32.const 0)))
    (local.set $dirStep (select (i32.const 1) (i32.const 2) (local.get $detailed)))
    (local.set $distCount (select (i32.const 4) (i32.const 2) (local.get $detailed)))
    (local.set $distBase (select (i32.const 6624) (i32.const 6656) (local.get $detailed)))
    (local.set $octaveEnd (select (i32.const 5) (i32.const 4) (local.get $detailed)))
    (local.set $invCount (select (f64.const 0.125) (f64.const 0.25) (local.get $detailed)))

    (local.set $openDirs (global.get $F0))
    (local.set $farDropScore (global.get $F0))
    (local.set $archClear (global.get $F0))
    (local.set $dIdx (i32.const 0))
    (block $dirDone
      (loop $dirLp
        (br_if $dirDone (i32.ge_s (local.get $dIdx) (i32.const 8)))
        (local.set $dOff (i32.shl (local.get $dIdx) (i32.const 3)))
        (local.set $cs (f64.load offset=6432 (local.get $dOff)))
        (local.set $cu (f64.load offset=6496 (local.get $dOff)))
        (local.set $maxSlopeAngle (f64.const -10.0))
        (local.set $minTerrainRel (global.get $F0))

        (local.set $k (i32.const 0))
        (block $distDone
          (loop $distLp
            (br_if $distDone (i32.ge_s (local.get $k) (local.get $distCount)))
            (local.set $d (f64.load (i32.add (local.get $distBase) (i32.shl (local.get $k) (i32.const 3)))))
            (local.set $su (f64.add (local.get $u) (f64.mul (local.get $cu) (local.get $d))))
            (if (i32.and (f64.ge (local.get $su) (f64.neg (local.get $halfW))) (f64.le (local.get $su) (local.get $halfW)))
              (then
                (local.set $sh
                  (call $evalBaseAt
                    (f64.add (local.get $absS) (f64.mul (local.get $cs) (local.get $d)))
                    (local.get $su)
                    (local.get $octaveEnd)))
                (local.set $archLift
                  (f64.mul (f64.mul (f64.mul (local.get $d) (local.get $d)) (f64.mul (local.get $cs) (local.get $cs))) (local.get $inv2R)))
                (local.set $tanAngle
                  (f64.div (f64.sub (f64.add (local.get $sh) (local.get $archLift)) (local.get $eyeH)) (local.get $d)))
                (if (f64.gt (local.get $tanAngle) (local.get $maxSlopeAngle))
                  (then (local.set $maxSlopeAngle (local.get $tanAngle))))
                (local.set $drop
                  (f64.div
                    (f64.sub (local.get $h0) (local.get $sh))
                    (f64.add (f64.const 15.0) (f64.mul (local.get $d) (f64.const 0.08)))))
                (if (f64.gt (local.get $drop) (local.get $minTerrainRel))
                  (then (local.set $minTerrainRel (local.get $drop))))))
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $distLp)))

        (local.set $rayOpen (f64.sub (global.get $F1) (call $smoothstep (f64.const -0.02) (f64.const 0.11) (local.get $maxSlopeAngle))))
        (local.set $openDirs (f64.add (local.get $openDirs) (local.get $rayOpen)))
        (local.set $farDropScore (f64.add (local.get $farDropScore) (call $clamp01 (local.get $minTerrainRel))))
        (if (f64.gt (f64.abs (local.get $cs)) (f64.const 0.7))
          (then
            (if (f64.gt (local.get $rayOpen) (local.get $archClear))
              (then (local.set $archClear (local.get $rayOpen))))))
        (local.set $dIdx (i32.add (local.get $dIdx) (local.get $dirStep)))
        (br $dirLp)))

    (call $clamp01
      (f64.add
        (f64.add
          (f64.mul (f64.const 0.45) (f64.mul (local.get $openDirs) (local.get $invCount)))
          (f64.mul
            (f64.const 0.35)
            (call $clamp01
              (f64.mul (f64.mul (local.get $farDropScore) (local.get $invCount)) (f64.const 0.75)))))
        (f64.mul (f64.const 0.2) (local.get $archClear)))))

  ;; Export 3: evalStencil8(ps, pu, spanM, octaveEnd) -> writes hE..hSW to OUT_F64[0..7]
  (func (export "evalStencil8")
    (param $ps f64)
    (param $pu f64)
    (param $spanM f64)
    (param $octaveEnd i32)
    (local $i i32)
    (local $dx f64)
    (local $du f64)
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (i32.const 8)))
        (local.set $dx (f64.convert_i32_s (i32.load8_s offset=6704 (local.get $i))))
        (local.set $du (f64.convert_i32_s (i32.load8_s offset=6712 (local.get $i))))
        (f64.store offset=7168
          (i32.shl (local.get $i) (i32.const 3))
          (call $evalBaseAt
            (f64.add (local.get $ps) (f64.mul (local.get $dx) (local.get $spanM)))
            (f64.add (local.get $pu) (f64.mul (local.get $du) (local.get $spanM)))
            (local.get $octaveEnd)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp))))
)

;; Hand-written WebAssembly Text (WAT) organic smooth terrain v2 kernel
;; for @arcward/worldgen (Wave 45-A, #5876).
;;
;; Strictly <= 4,096 bytes compiled so `new WebAssembly.Module(bytes)` compiles synchronously.
;; Bounded linear memory (14 pages = 917,504 B, maxPages = 14 bounded, zero memory.grow).
;;
;; Memory layout (14 pages = 917,504 B):
;;   0      ..  4095 : GXY[256] interleaved (gx, gy) (f64x2, 16B aligned)
;;   4096   ..  4111 : OCT_H0_BUILDER[4] (i32)
;;   4112   ..  4175 : OCT_H0_FBM[16] (i32; [14]=warpHx, [15]=warpHy)
;;   4176   ..  4239 : OCT_H0_RIDGED[16] (i32)
;;   4240   ..  4751 : PROV_CDF[64] (f64)
;;   4752   ..  5263 : STYLE_AMP[64] (f64)
;;   5264   ..  5775 : STYLE_RIDGE[64] (f64)
;;   5776   ..  6287 : STYLE_TERRACE[64] (f64)
;;   6400   ..  6967 : COL_SNORM[71] (f64)
;;   6976   ..  7543 : COL_XB[71] (f64)
;;   7552   ..  8119 : COL_XL[71] (f64)
;;   8128   ..  8695 : ROW_YB[71] (f64)
;;   8704   ..  9271 : ROW_BANDS[71] (f64)
;;   9280   ..  9847 : ROW_RIM_SCALE[71] (f64)
;;   9856   .. 10423 : ROW_YL[71] (f64)
;;   10432  .. 10999 : SCR_X_CUR[71] (f64)
;;   11008  .. 11575 : SCR_TX[71] (f64)
;;   11584  .. 12151 : SCR_U[71] (f64)
;;   12160  .. 12443 : SCR_HX0[71] (i32)
;;   12448  .. 12731 : SCR_HX1[71] (i32)
;;   12736  .. 12807 : PROV_SX[9] (f64)
;;   12808  .. 12879 : PROV_SY[9] (f64)
;;   12880  .. 12951 : PROV_D2[9] (f64)
;;   12952  .. 12987 : PROV_ST[9] (i32, styleIdx << 3)
;;   12992  .. 13063 : PROV_W[9] (f64)
;;   13064  .. 13099 : PROV_SI[9] (i32, styleIdx << 3)
;;   13104  .. 13671 : ROW_YP[71] (f64)
;;   13696  .. 13983 : MIX_CELL_CACHE[4] (72B/slot: 4 x f64x2 grad pairs + fxI + fyI)
;;   16384  .. 20927 : ROW_GRADS[71] (4 x f64x2 per col = 64B/col)
;;   24576  .. 64903 : OUT_BASE_H[5041] (f64)
;;   65536  ..105863 : BUF_FBM[5041] (f64; wX then octaves 2..octaveEnd fbm)
;;   106496 ..146823 : BUF_RIDGED[5041] (f64; wY then octaves 2..octaveEnd smoothRidged)
;;   147456 ..187783 : BUF_AMP_ENV[5041] (f64; holds amp * env)
;;   188416 ..228743 : BUF_RIDGE_W[5041] (f64)
;;   270336 ..290499 : TALUS_A[5041] (f32, 284B/row; inner 67x67 at [2..68][2..68])
;;   290816 ..310979 : TALUS_B[5041] (f32, 284B/row)
;;   327680 ..509155 : TERR_PACKED[45369] (i32: (stOff << 16) | addr)
;;   509160 ..872111 : TERR_W[45369] (f64)

(module
  (memory (export "mem") 14 14)

  (global $prevIx (mut i32) (i32.const -1))
  (global $prevIy (mut i32) (i32.const -1))
  (global $pCount (mut i32) (i32.const 0))
  (global $pInvSumW (mut f64) (f64.const 1.0))
  (global $anyRidge (mut i32) (i32.const 0))

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379))) (i32.const 17))
      (i32.const 668265263)))

  (func $hashMix (param $h i32) (result i32)
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const -2048144777)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const -1028477379)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))

  (func $gradIdx (param $hx i32) (param $y i32) (result i32)
    (i32.shl (i32.shr_u (call $hashMix (call $hashLane (local.get $hx) (local.get $y))) (i32.const 24)) (i32.const 4)))

  (func $fade (param $t f64) (result f64)
    (f64.mul (f64.mul (f64.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64.add (f64.mul (local.get $t) (f64.sub (f64.mul (local.get $t) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))

  (func $clampUnit (param $v f64) (result f64)
    (f64.min (f64.const 1.0) (f64.max (f64.const -1.0) (local.get $v))))

  (func $smooth01 (param $t f64) (result f64)
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  (func $storeGradPair (param $dst i32) (param $hx i32) (param $fyI i32) (param $y1I i32) (param $tx f64)
    (local $i0 i32) (local $i1 i32) (local $g0 v128) (local $g1 v128)
    (local.set $g0 (v128.load (local.tee $i0 (call $gradIdx (local.get $hx) (local.get $fyI)))))
    (local.set $g1 (v128.load (local.tee $i1 (call $gradIdx (local.get $hx) (local.get $y1I)))))
    (v128.store offset=0 (local.get $dst) (f64x2.mul (f64x2.replace_lane 1 (local.get $g0) (f64.load (local.get $i1))) (f64x2.splat (local.get $tx))))
    (v128.store offset=16 (local.get $dst) (f64x2.replace_lane 0 (local.get $g1) (f64.load offset=8 (local.get $i0)))))

  (func $gradAt (param $h0 i32) (param $fxI i32) (param $x1I i32) (param $fyI i32)
    (param $slot i32) (param $tx f64) (param $ty f64) (param $u f64) (param $v f64) (result f64)
    (local $y1I i32) (local $one f64) (local $tysy v128) (local $d0 v128) (local $d1 v128) (local $ab v128) (local $a f64)
    (local.set $one (f64.const 1.0))
    (if (i32.eqz (i32.and (i32.eq (local.get $fxI) (i32.load offset=64 (local.get $slot)))
                          (i32.eq (local.get $fyI) (i32.load offset=68 (local.get $slot)))))
      (then
        (local.set $y1I (i32.add (local.get $fyI) (i32.const 1)))
        (call $storeGradPair (local.get $slot) (call $hashLane (local.get $h0) (local.get $fxI)) (local.get $fyI) (local.get $y1I) (local.get $one))
        (call $storeGradPair (i32.add (local.get $slot) (i32.const 32)) (call $hashLane (local.get $h0) (local.get $x1I)) (local.get $fyI) (local.get $y1I) (local.get $one))
        (i32.store offset=64 (local.get $slot) (local.get $fxI))
        (i32.store offset=68 (local.get $slot) (local.get $fyI))))
    (local.set $tysy (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (f64.sub (local.get $ty) (local.get $one))))
    (local.set $d0 (f64x2.add (f64x2.mul (v128.load offset=0 (local.get $slot)) (f64x2.splat (local.get $tx)))
                              (f64x2.mul (v128.load offset=16 (local.get $slot)) (local.get $tysy))))
    (local.set $d1 (f64x2.add (f64x2.mul (v128.load offset=32 (local.get $slot)) (f64x2.splat (f64.sub (local.get $tx) (local.get $one))))
                              (f64x2.mul (v128.load offset=48 (local.get $slot)) (local.get $tysy))))
    (local.set $ab (f64x2.add (local.get $d0) (f64x2.mul (f64x2.splat (local.get $u)) (f64x2.sub (local.get $d1) (local.get $d0)))))
    (local.set $a (f64x2.extract_lane 0 (local.get $ab)))
    (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (local.get $a)))))

  (func $evalMixAt (param $h0F i32) (param $h0R i32) (param $wx f64) (param $wy f64) (param $px f64) (param $ridgeW f64) (param $slot i32) (result f64)
    (local $fx f64) (local $fy f64) (local $tx f64) (local $ty f64) (local $x1 f64)
    (local $fxI i32) (local $x1I i32) (local $fyI i32) (local $u f64) (local $v f64) (local $nF f64) (local $rn f64) (local $r f64)
    (local $zero f64) (local $one f64)
    (local.set $zero (f64.const 0.0))
    (local.set $one (f64.const 1.0))
    (if (f64.ge (local.get $wx) (local.get $px)) (then (local.set $wx (local.get $zero))))
    (local.set $fx (f64.floor (local.get $wx)))
    (local.set $fy (f64.floor (local.get $wy)))
    (local.set $tx (f64.sub (local.get $wx) (local.get $fx)))
    (local.set $ty (f64.sub (local.get $wy) (local.get $fy)))
    (local.set $x1 (f64.add (local.get $fx) (local.get $one)))
    (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (local.get $zero))))
    (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
    (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
    (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
    (local.set $u (call $fade (local.get $tx)))
    (local.set $v (call $fade (local.get $ty)))
    (local.set $nF
      (call $gradAt (local.get $h0F) (local.get $fxI) (local.get $x1I) (local.get $fyI) (local.get $slot)
        (local.get $tx) (local.get $ty) (local.get $u) (local.get $v)))
    (if (f64.eq (local.get $ridgeW) (local.get $zero)) (then (return (local.get $nF))))
    (local.set $rn
      (call $gradAt (local.get $h0R) (local.get $fxI) (local.get $x1I) (local.get $fyI) (i32.add (local.get $slot) (i32.const 72))
        (local.get $tx) (local.get $ty) (local.get $u) (local.get $v)))
    (local.set $r
      (f64.sub (local.get $one)
        (f64.sub (f64.sqrt (f64.add (f64.mul (local.get $rn) (local.get $rn)) (f64.const 0.06760000000000001))) (f64.const 0.26))))
    (f64.add
      (f64.mul (f64.sub (local.get $one) (local.get $ridgeW)) (local.get $nF))
      (f64.mul (local.get $ridgeW)
        (f64.sub (f64.mul (f64.add (local.get $r) (local.get $r)) (local.get $r)) (local.get $one)))))

  (func $evalProvinceBlend
    (param $col8 i32) (param $yP f64) (param $provincePeriodS i32) (param $pSeedH0 i32) (param $sLim i32)
    (local $periodF f64) (local $xP f64) (local $ix i32) (local $iy i32)
    (local $dy i32) (local $dx i32) (local $cx i32) (local $cy i32) (local $wx i32)
    (local $kOff i32) (local $h i32) (local $cyQ f64)
    (local $d2Min f64) (local $d2Sec f64) (local $bestOff i32)
    (local $ddx f64) (local $ddy f64) (local $d2 f64)
    (local $dMin f64) (local $d2Max f64) (local $d f64) (local $diff f64)
    (local $w f64) (local $sumW f64) (local $count i32) (local $i i32) (local $bw f64)
    (local $sOff i32) (local $uPick f64) (local $fOne f64) (local $fZero f64) (local $fQ f64) (local $fJ f64)

    (local.set $bw (f64.const 0.18))
    (local.set $fOne (f64.const 1.0))
    (local.set $fZero (f64.const 0.0))
    (local.set $fQ (f64.const 0.25))
    (local.set $fJ (f64.const 0.00048828125))
    (local.set $periodF (f64.convert_i32_s (local.get $provincePeriodS)))
    (local.set $xP (f64.mul (f64.load offset=6400 (local.get $col8)) (local.get $periodF)))
    (if (f64.ge (local.get $xP) (local.get $periodF)) (then (local.set $xP (local.get $fZero))))
    (local.set $ix (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $xP)))))
    (local.set $iy (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $yP)))))

    (if (i32.or (i32.ne (local.get $ix) (global.get $prevIx)) (i32.ne (local.get $iy) (global.get $prevIy)))
      (then
        (global.set $prevIx (local.get $ix))
        (global.set $prevIy (local.get $iy))
        (local.set $kOff (i32.const 0))
        (local.set $dy (i32.const -1))
        (block $dyDone
          (loop $dyLp
            (br_if $dyDone (i32.gt_s (local.get $dy) (i32.const 1)))
            (local.set $cy (i32.add (local.get $iy) (local.get $dy)))
            (local.set $cyQ (f64.add (f64.convert_i32_s (local.get $cy)) (local.get $fQ)))
            (local.set $dx (i32.const -1))
            (block $dxDone
              (loop $dxLp
                (br_if $dxDone (i32.gt_s (local.get $dx) (i32.const 1)))
                (local.set $cx (i32.add (local.get $ix) (local.get $dx)))
                (local.set $wx (i32.rem_s (i32.add (local.get $cx) (local.get $provincePeriodS)) (local.get $provincePeriodS)))
                (local.set $h (call $hashMix (call $hashLane (call $hashLane (local.get $pSeedH0) (local.get $wx)) (local.get $cy))))
                (f64.store offset=12736 (local.get $kOff)
                  (f64.add (f64.add (f64.convert_i32_s (local.get $cx)) (local.get $fQ))
                    (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (local.get $fJ))))
                (f64.store offset=12808 (local.get $kOff)
                  (f64.add (local.get $cyQ)
                    (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (local.get $fJ))))
                (local.set $uPick (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 20))) (f64.const 0.000244140625)))
                (local.set $sOff (i32.const 0))
                (block $psDone
                  (loop $psLp
                    (br_if $psDone (i32.ge_u (local.get $sOff) (local.get $sLim)))
                    (br_if $psDone (f64.lt (local.get $uPick) (f64.load offset=4240 (local.get $sOff))))
                    (local.set $sOff (i32.add (local.get $sOff) (i32.const 8)))
                    (br $psLp)))
                (i32.store offset=12952 (i32.shr_u (local.get $kOff) (i32.const 1)) (local.get $sOff))
                (local.set $kOff (i32.add (local.get $kOff) (i32.const 8)))
                (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
                (br $dxLp)))
            (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
            (br $dyLp)))))

    (local.set $d2Sec (local.tee $d2Min (f64.const inf)))
    (local.set $bestOff (i32.const 0))
    (local.set $kOff (i32.const 0))
    (block $dDone
      (loop $dLp
        (br_if $dDone (i32.ge_u (local.get $kOff) (i32.const 72)))
        (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=12736 (local.get $kOff))))
        (local.set $ddy (f64.sub (local.get $yP) (f64.load offset=12808 (local.get $kOff))))
        (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.mul (local.get $ddy) (local.get $ddy))))
        (f64.store offset=12880 (local.get $kOff) (local.get $d2))
        (if (f64.lt (local.get $d2) (local.get $d2Min))
          (then (local.set $d2Sec (local.get $d2Min)) (local.set $d2Min (local.get $d2)) (local.set $bestOff (local.get $kOff)))
          (else (if (f64.lt (local.get $d2) (local.get $d2Sec)) (then (local.set $d2Sec (local.get $d2))))))
        (local.set $kOff (i32.add (local.get $kOff) (i32.const 8)))
        (br $dLp)))

    (local.set $dMin (f64.sqrt (local.get $d2Min)))
    (local.set $d2Max (f64.add (local.get $dMin) (local.get $bw)))
    (local.set $d2Max (f64.mul (local.get $d2Max) (local.get $d2Max)))
    (if (f64.ge (local.get $d2Sec) (local.get $d2Max))
      (then
        (f64.store offset=12992 (i32.const 0) (local.get $fOne))
        (i32.store offset=13064 (i32.const 0) (i32.load offset=12952 (i32.shr_u (local.get $bestOff) (i32.const 1))))
        (global.set $pCount (i32.const 1))
        (global.set $pInvSumW (local.get $fOne))
        (return)))
    (local.set $sumW (local.get $fZero))
    (local.set $count (i32.const 0))
    (local.set $kOff (i32.const 0))
    (block $wDone
      (loop $wLp
        (br_if $wDone (i32.ge_u (local.get $kOff) (i32.const 72)))
        (local.set $d2 (f64.load offset=12880 (local.get $kOff)))
        (if (f64.lt (local.get $d2) (local.get $d2Max))
          (then
            (local.set $d (select (local.get $dMin) (f64.sqrt (local.get $d2)) (i32.eq (local.get $kOff) (local.get $bestOff))))
            (local.set $diff (f64.sub (local.get $d) (local.get $dMin)))
            (if (f64.lt (local.get $diff) (local.get $bw))
              (then
                (local.set $w (call $smooth01 (f64.sub (local.get $fOne) (f64.mul (local.get $diff) (f64.const 5.555555555555555)))))
                (f64.store offset=12992 (i32.shl (local.get $count) (i32.const 3)) (local.get $w))
                (i32.store offset=13064 (i32.shl (local.get $count) (i32.const 2))
                  (i32.load offset=12952 (i32.shr_u (local.get $kOff) (i32.const 1))))
                (local.set $sumW (f64.add (local.get $sumW) (local.get $w)))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
        (local.set $kOff (i32.add (local.get $kOff) (i32.const 8)))
        (br $wLp)))
    (global.set $pCount (local.get $count))
    (global.set $pInvSumW (f64.div (local.get $fOne) (local.get $sumW))))

  ;; Compact cell-cached separable 71x71 periodic fbm / C2 smoothRidged accumulator.
  (func $accumOctaves71
    (param $accBase i32) (param $colXBase i32) (param $rowYBase i32) (param $h0Base i32)
    (param $firstPeriodX f64) (param $gain f64) (param $startOct i32) (param $endOct i32)
    (param $isSmoothRidged i32)

    (local $oct i32) (local $col i32) (local $row i32)
    (local $amp f64) (local $px f64) (local $h0 i32)
    (local $x f64) (local $y f64) (local $fx f64) (local $fy f64) (local $tx f64) (local $ty f64) (local $x1 f64)
    (local $fyI i32) (local $y1I i32) (local $prevFyI i32) (local $v f64)
    (local $tysy v128) (local $d0 v128) (local $d1 v128) (local $ab v128)
    (local $n f64) (local $a f64) (local $r f64) (local $optr i32) (local $addr i32) (local $col4 i32) (local $gptr i32) (local $scalePow f64)
    (local $fTwo f64) (local $fOne f64) (local $fZero f64)

    (local.set $fTwo (f64.const 2.0))
    (local.set $fOne (f64.const 1.0))
    (local.set $fZero (f64.const 0.0))

    (local.set $optr (local.get $accBase))
    (local.set $addr (i32.add (local.get $accBase) (i32.const 40336)))
    (block $zDone
      (loop $zLp
        (br_if $zDone (i32.ge_u (local.get $optr) (local.get $addr)))
        (v128.store (local.get $optr) (i32x4.splat (i32.const 0)))
        (local.set $optr (i32.add (local.get $optr) (i32.const 16)))
        (br $zLp)))

    (if (i32.ge_s (local.get $startOct) (local.get $endOct)) (then (return)))

    (local.set $amp (local.get $fOne))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (local.get $fOne))
    (if (local.get $startOct)
      (then
        (local.set $amp (f64.mul (local.get $gain) (local.get $gain)))
        (local.set $scalePow (f64.mul (local.get $fTwo) (local.get $fTwo)))
        (local.set $px (f64.mul (local.get $px) (local.get $scalePow)))))

    (local.set $addr (i32.const 0))
    (block $seedDone
      (loop $seedLp
        (br_if $seedDone (i32.ge_u (local.get $addr) (i32.const 568)))
        (local.set $x (f64.load (i32.add (local.get $colXBase) (local.get $addr))))
        (if (f64.ge (local.get $x) (local.get $firstPeriodX)) (then (local.set $x (local.get $fZero))))
        (f64.store offset=10432 (local.get $addr) (f64.mul (local.get $x) (local.get $scalePow)))
        (local.set $addr (i32.add (local.get $addr) (i32.const 8)))
        (br $seedLp)))

    (local.set $oct (local.get $startOct))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $endOct)))
        (local.set $h0 (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $oct) (i32.const 2)))))

        (local.set $addr (i32.const 0))
        (local.set $col4 (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_u (local.get $addr) (i32.const 568)))
            (local.set $x (f64.load offset=10432 (local.get $addr)))
            (f64.store offset=10432 (local.get $addr) (f64.mul (local.get $x) (local.get $fTwo)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $x1 (f64.add (local.get $fx) (local.get $fOne)))
            (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (local.get $fZero))))
            (f64.store offset=11008 (local.get $addr) (local.get $tx))
            (f64.store offset=11584 (local.get $addr) (call $fade (local.get $tx)))
            (i32.store offset=12160 (local.get $col4)
              (call $hashLane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx)))))
            (i32.store offset=12448 (local.get $col4)
              (call $hashLane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))))
            (local.set $addr (i32.add (local.get $addr) (i32.const 8)))
            (local.set $col4 (i32.add (local.get $col4) (i32.const 4)))
            (br $colPrepLp)))

        (local.set $prevFyI (i32.const -2147483648))
        (local.set $optr (local.get $accBase))
        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_u (local.get $row) (i32.const 568)))
            (local.set $y
              (f64.mul (f64.load (i32.add (local.get $rowYBase) (local.get $row))) (local.get $scalePow)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $tysy (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (f64.sub (local.get $ty) (local.get $fOne))))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $v (call $fade (local.get $ty)))

            (if (i32.ne (local.get $fyI) (local.get $prevFyI))
              (then
                (local.set $y1I (i32.add (local.get $fyI) (i32.const 1)))
                (local.set $gptr (i32.const 16384))
                (local.set $addr (i32.const 0))
                (local.set $col4 (i32.const 0))
                (block $gDone
                  (loop $gLp
                    (br_if $gDone (i32.ge_u (local.get $col4) (i32.const 284)))
                    (local.set $tx (f64.load offset=11008 (local.get $addr)))
                    (call $storeGradPair (local.get $gptr) (i32.load offset=12160 (local.get $col4)) (local.get $fyI) (local.get $y1I) (local.get $tx))
                    (call $storeGradPair (i32.add (local.get $gptr) (i32.const 32)) (i32.load offset=12448 (local.get $col4)) (local.get $fyI) (local.get $y1I) (f64.sub (local.get $tx) (local.get $fOne)))
                    (local.set $gptr (i32.add (local.get $gptr) (i32.const 64)))
                    (local.set $addr (i32.add (local.get $addr) (i32.const 8)))
                    (local.set $col4 (i32.add (local.get $col4) (i32.const 4)))
                    (br $gLp)))
                (local.set $prevFyI (local.get $fyI))))

            (local.set $gptr (i32.const 16384))
            (local.set $addr (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_u (local.get $addr) (i32.const 568)))
                (local.set $d0 (f64x2.add (v128.load offset=0 (local.get $gptr)) (f64x2.mul (v128.load offset=16 (local.get $gptr)) (local.get $tysy))))
                (local.set $d1 (f64x2.add (v128.load offset=32 (local.get $gptr)) (f64x2.mul (v128.load offset=48 (local.get $gptr)) (local.get $tysy))))
                (local.set $ab (f64x2.add (local.get $d0) (f64x2.mul (f64x2.splat (f64.load offset=11584 (local.get $addr))) (f64x2.sub (local.get $d1) (local.get $d0)))))
                (local.set $a (f64x2.extract_lane 0 (local.get $ab)))
                (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (local.get $a)))))
                (if (local.get $isSmoothRidged)
                  (then
                    (local.set $r
                      (f64.sub (local.get $fOne)
                        (f64.sub (f64.sqrt (f64.add (f64.mul (local.get $n) (local.get $n)) (f64.const 0.06760000000000001))) (f64.const 0.26))))
                    (local.set $n (f64.sub (f64.mul (f64.add (local.get $r) (local.get $r)) (local.get $r)) (local.get $fOne)))))
                (f64.store (local.get $optr) (f64.add (f64.load (local.get $optr)) (f64.mul (local.get $amp) (local.get $n))))
                (local.set $gptr (i32.add (local.get $gptr) (i32.const 64)))
                (local.set $optr (i32.add (local.get $optr) (i32.const 8)))
                (local.set $addr (i32.add (local.get $addr) (i32.const 8)))
                (br $colLp)))

            (local.set $row (i32.add (local.get $row) (i32.const 8)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (local.get $fTwo)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (local.get $fTwo)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  (func $flux4 (param $vc v128) (param $vn v128) (param $thresh4 v128) (result v128)
    (local $d v128)
    (local.set $d (f32x4.sub (local.get $vc) (local.get $vn)))
    (v128.or (f32x4.max (f32x4.sub (f32x4.abs (local.get $d)) (local.get $thresh4)) (i32x4.splat (i32.const 0)))
             (v128.and (local.get $d) (i32x4.splat (i32.const -2147483648)))))

  ;; v128 f32x4 SIMD thermal talus + convex crest-rounding pass over stride-71 f32 grid (284 B/row).
  (func $talusPass (param $src i32) (param $dst i32) (param $rStart i32) (param $thresh f32)
    (local $r i32) (local $c i32) (local $cc i32) (local $rEnd i32) (local $cLast i32) (local $rBase i32)
    (local $bOff i32) (local $delta i32)
    (local $thresh4 v128)
    (local $vc v128) (local $vn v128) (local $vs v128) (local $vw v128) (local $ve v128)
    (local $fluxSum v128) (local $avg4 v128) (local $crest v128)

    (local.set $rEnd (i32.sub (i32.const 70) (local.get $rStart)))
    (local.set $cLast (i32.sub (i32.const 67) (local.get $rStart)))
    (local.set $delta (i32.add (i32.sub (local.get $dst) (local.get $src)) (i32.const 284)))
    (local.set $thresh4 (f32x4.splat (local.get $thresh)))

    (local.set $rBase (i32.add (local.get $src) (i32.mul (i32.sub (local.get $rStart) (i32.const 1)) (i32.const 284))))
    (local.set $r (local.get $rStart))
    (block $rDone
      (loop $rLp
        (br_if $rDone (i32.gt_s (local.get $r) (local.get $rEnd)))
        (local.set $c (local.get $rStart))
        (block $cDone
          (loop $cLp
            (br_if $cDone (i32.gt_s (local.get $c) (local.get $rEnd)))
            (local.set $cc (select (local.get $cLast) (local.get $c) (i32.gt_s (local.get $c) (local.get $cLast))))
            (local.set $bOff (i32.add (local.get $rBase) (i32.shl (local.get $cc) (i32.const 2))))

            (local.set $vn (v128.load offset=0 (local.get $bOff)))
            (local.set $vw (v128.load offset=280 (local.get $bOff)))
            (local.set $vc (v128.load offset=284 (local.get $bOff)))
            (local.set $ve (v128.load offset=288 (local.get $bOff)))
            (local.set $vs (v128.load offset=568 (local.get $bOff)))

            (local.set $fluxSum
              (f32x4.add
                (f32x4.add (call $flux4 (local.get $vc) (local.get $vn) (local.get $thresh4))
                           (call $flux4 (local.get $vc) (local.get $vs) (local.get $thresh4)))
                (f32x4.add (call $flux4 (local.get $vc) (local.get $vw) (local.get $thresh4))
                           (call $flux4 (local.get $vc) (local.get $ve) (local.get $thresh4)))))

            (local.set $avg4
              (f32x4.mul (f32x4.splat (f32.const 0.25))
                (f32x4.add (f32x4.add (local.get $vn) (local.get $vs)) (f32x4.add (local.get $vw) (local.get $ve)))))
            (local.set $crest (f32x4.max (f32x4.sub (local.get $vc) (local.get $avg4)) (i32x4.splat (i32.const 0))))
            (v128.store (i32.add (local.get $bOff) (local.get $delta))
              (f32x4.sub
                (f32x4.sub (local.get $vc) (f32x4.mul (f32x4.splat (f32.const 0.16)) (local.get $fluxSum)))
                (f32x4.mul (f32x4.splat (f32.const 0.16)) (local.get $crest))))

            (local.set $c (i32.add (local.get $c) (i32.const 4)))
            (br $cLp)))
        (local.set $rBase (i32.add (local.get $rBase) (i32.const 284)))
        (local.set $r (i32.add (local.get $r) (i32.const 1)))
        (br $rLp))))

  (func $accumLocal71 (param $accBase i32) (param $h0Base i32) (param $pS f64) (param $sO i32) (param $eO i32) (param $sr i32)
    (call $accumOctaves71
      (local.get $accBase) (i32.const 7552) (i32.const 9856) (local.get $h0Base)
      (local.get $pS) (f64.const 0.54) (local.get $sO) (local.get $eO) (local.get $sr)))

  ;; Main exported entrypoint: fills OUT_BASE_H[0..4488] (67x67 f64).
  ;; phase=0 runs steps 1..3; returns tCount>0 if JS terrace dsin is needed before phase=1,
  ;; or finishes steps 4..6 and returns 0 when tCount=0.
  (func (export "fillTileBaseHeightsV2")
    (param $builderPeriodS f64) (param $builderSeaOffset f64)
    (param $provincePeriodS i32) (param $pSeedH0 i32) (param $styleCount i32)
    (param $localPeriodS f64) (param $octaveEnd i32) (param $localNorm f64) (param $thresh f32)
    (param $phase i32) (result i32)

    (local $row i32) (local $col i32) (local $idx i32) (local $addr i32)
    (local $bands f64) (local $rimScale f64) (local $builderRaw f64)
    (local $yP f64) (local $i i32) (local $stOff i32) (local $w f64)
    (local $amp f64) (local $ridgeW f64) (local $tOff4 i32) (local $cellTerrace i32)
    (local $h0F0 i32) (local $h0R0 i32) (local $h0F1 i32) (local $h0R1 i32)
    (local $wx f64) (local $wy f64) (local $mix f64) (local $tEnv f64) (local $env f64) (local $ampEnv f64)
    (local $baseH f64) (local $oct1Delta f64) (local $p2 f64) (local $nSr f64)
    (local $fZero f64) (local $fOne f64) (local $fTwo f64) (local $fWarp f64) (local $yL f64)

    (local.set $fZero (f64.const 0.0))
    (local.set $fOne (f64.const 1.0))
    (local.set $fTwo (f64.const 2.0))
    (local.set $fWarp (f64.const 0.24))

    (if (i32.eqz (local.get $phase))
      (then
        (global.set $anyRidge (i32.const 0))
        ;; 1. Builder + rim across 71x71 stencil.
    (call $accumOctaves71
      (i32.const 24576) (i32.const 6976) (i32.const 8128) (i32.const 4096)
      (local.get $builderPeriodS) (f64.const 0.5) (i32.const 0) (i32.const 3) (i32.const 0))

    (block $bRowDone
      (loop $bRowLp
        (br_if $bRowDone (i32.ge_u (local.get $row) (i32.const 568)))
        (local.set $bands (f64.load offset=8704 (local.get $row)))
        (local.set $rimScale (f64.load offset=9280 (local.get $row)))
        (local.set $col (i32.add (local.get $idx) (i32.const 568)))
        (block $bColDone
          (loop $bColLp
            (br_if $bColDone (i32.ge_u (local.get $idx) (local.get $col)))
            (local.set $builderRaw (f64.add (call $clampUnit (f64.div (f64.load offset=24576 (local.get $idx)) (f64.const 1.75))) (local.get $bands)))
            (f64.store offset=24576 (local.get $idx)
              (f64.add
                (f64.mul (f64.sub (local.get $builderRaw) (local.get $builderSeaOffset)) (f64.const 900.0))
                (f64.mul (local.get $rimScale) (f64.add (f64.const 2600.0) (f64.mul (f64.const 600.0) (call $clampUnit (local.get $builderRaw)))))))
            (local.set $idx (i32.add (local.get $idx) (i32.const 8)))
            (br $bColLp)))
        (local.set $row (i32.add (local.get $row) (i32.const 8)))
        (br $bRowLp)))

    (if (i32.gt_s (local.get $octaveEnd) (i32.const 0))
      (then
        ;; 2. Separable periodic warp fields wX -> BUF_FBM (65536), wY -> BUF_RIDGED (106496).
        (call $accumLocal71 (i32.const 65536) (i32.const 4168) (local.get $localPeriodS) (i32.const 0) (i32.const 1) (i32.const 0))
        (call $accumLocal71 (i32.const 106496) (i32.const 4172) (local.get $localPeriodS) (i32.const 0) (i32.const 1) (i32.const 0))

        ;; 3. Single fused loop: Province blend + warped oct 0 + terrace + env + warped oct 1.
        (global.set $prevIx (i32.const -1))
        (local.set $addr (i32.const 13760))
        (block $scDone
          (loop $scLp
            (br_if $scDone (i32.ge_u (local.get $addr) (i32.const 14048)))
            (i32.store (local.get $addr) (i32.const -1))
            (local.set $addr (i32.add (local.get $addr) (i32.const 72)))
            (br $scLp)))
        (local.set $h0F0 (i32.load offset=4112 (i32.const 0)))
        (local.set $h0R0 (i32.load offset=4176 (i32.const 0)))
        (local.set $h0F1 (i32.load offset=4112 (i32.const 4)))
        (local.set $h0R1 (i32.load offset=4176 (i32.const 4)))
        (local.set $p2 (f64.mul (local.get $localPeriodS) (local.get $fTwo)))

        (local.set $addr (i32.const 0))
        (local.set $row (i32.const 0))
        (block $pRowDone
          (loop $pRowLp
            (br_if $pRowDone (i32.ge_u (local.get $row) (i32.const 568)))
            (local.set $yP (f64.load offset=13104 (local.get $row)))
            (local.set $yL (f64.load offset=9856 (local.get $row)))
            (local.set $col (i32.const 0))
            (block $pColDone
              (loop $pColLp
                (br_if $pColDone (i32.ge_u (local.get $col) (i32.const 568)))
                (call $evalProvinceBlend (local.get $col) (local.get $yP) (local.get $provincePeriodS) (local.get $pSeedH0) (local.get $styleCount))
                (local.set $amp (local.get $fZero))
                (local.set $ridgeW (local.get $fZero))
                (local.set $cellTerrace (i32.const 0))
                (local.set $i (i32.const 0))
                (block $bDone
                  (loop $bLp
                    (br_if $bDone (i32.ge_s (local.get $i) (global.get $pCount)))
                    (local.set $w (f64.mul (f64.load offset=12992 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))
                    (local.set $stOff (i32.load offset=13064 (i32.shl (local.get $i) (i32.const 2))))
                    (local.set $amp (f64.add (local.get $amp) (f64.mul (local.get $w) (f64.load offset=4752 (local.get $stOff)))))
                    (local.set $ridgeW (f64.add (local.get $ridgeW) (f64.mul (local.get $w) (f64.load offset=5264 (local.get $stOff)))))
                    (local.set $cellTerrace (i32.or (local.get $cellTerrace) (f64.gt (f64.load offset=5776 (local.get $stOff)) (local.get $fZero))))
                    (local.set $i (i32.add (local.get $i) (i32.const 1)))
                    (br $bLp)))
                (f64.store offset=188416 (local.get $addr) (local.get $ridgeW))
                (global.set $anyRidge (i32.or (global.get $anyRidge) (f64.gt (local.get $ridgeW) (local.get $fZero))))

                (local.set $wx
                  (f64.add (f64.load offset=7552 (local.get $col))
                    (f64.mul (local.get $fWarp) (f64.load offset=65536 (local.get $addr)))))
                (if (f64.lt (local.get $wx) (local.get $fZero)) (then (local.set $wx (f64.add (local.get $wx) (local.get $localPeriodS)))))
                (if (f64.ge (local.get $wx) (local.get $localPeriodS)) (then (local.set $wx (f64.sub (local.get $wx) (local.get $localPeriodS)))))
                (local.set $wy
                  (f64.add (local.get $yL)
                    (f64.mul (local.get $fWarp) (f64.load offset=106496 (local.get $addr)))))

                (local.set $mix (call $evalMixAt (local.get $h0F0) (local.get $h0R0) (local.get $wx) (local.get $wy) (local.get $localPeriodS) (local.get $ridgeW) (i32.const 13696)))
                (local.set $tEnv (f64.min (local.get $fOne) (f64.max (local.get $fZero) (f64.mul (f64.add (local.get $mix) (f64.const 0.35)) (f64.const 1.1111111111111112)))))
                (local.set $env (f64.add (f64.const 0.28) (f64.mul (f64.const 0.64) (call $smooth01 (local.get $tEnv)))))
                (f64.store offset=147456 (local.get $addr) (local.tee $ampEnv (f64.mul (local.get $amp) (local.get $env))))

                (local.set $baseH (f64.add (f64.load offset=24576 (local.get $addr)) (f64.mul (local.get $amp) (f64.div (local.get $mix) (local.get $localNorm)))))
                (local.set $oct1Delta (local.get $fZero))
                (if (i32.gt_s (local.get $octaveEnd) (i32.const 1))
                  (then
                    (local.set $mix (call $evalMixAt (local.get $h0F1) (local.get $h0R1)
                      (f64.mul (local.get $wx) (local.get $fTwo)) (f64.mul (local.get $wy) (local.get $fTwo))
                      (local.get $p2) (local.get $ridgeW) (i32.const 13840)))
                    (local.set $oct1Delta
                      (f64.mul (local.get $ampEnv)
                        (f64.div (f64.mul (f64.const 0.54) (local.get $mix)) (local.get $localNorm))))))
                (if (local.get $cellTerrace)
                  (then
                    (local.set $i (i32.const 0))
                    (block $tsDone
                      (loop $tsLp
                        (br_if $tsDone (i32.ge_s (local.get $i) (global.get $pCount)))
                        (local.set $stOff (i32.load offset=13064 (i32.shl (local.get $i) (i32.const 2))))
                        (if (f64.gt (f64.load offset=5776 (local.get $stOff)) (local.get $fZero))
                          (then
                            (i32.store offset=327680 (local.get $tOff4)
                              (i32.or (i32.shl (local.get $stOff) (i32.const 16)) (local.get $addr)))
                            (f64.store offset=509160 (i32.shl (local.get $tOff4) (i32.const 1))
                              (f64.mul (f64.load offset=12992 (i32.shl (local.get $i) (i32.const 3))) (global.get $pInvSumW)))
                            (local.set $tOff4 (i32.add (local.get $tOff4) (i32.const 4)))))
                        (local.set $i (i32.add (local.get $i) (i32.const 1)))
                        (br $tsLp)))
                    (f64.store offset=65536 (local.get $addr) (local.get $oct1Delta)))
                  (else
                    (local.set $baseH (f64.add (local.get $baseH) (local.get $oct1Delta)))))

                (f64.store offset=24576 (local.get $addr) (local.get $baseH))
                (local.set $addr (i32.add (local.get $addr) (i32.const 8)))
                (local.set $col (i32.add (local.get $col) (i32.const 8)))
                (br $pColLp)))
            (local.set $row (i32.add (local.get $row) (i32.const 8)))
            (br $pRowLp)))
        (if (local.get $tOff4) (then (return (i32.shr_u (local.get $tOff4) (i32.const 2)))))))))

        ;; 4. Fine octaves [2, octaveEnd) weighted by amp * env.
        (if (i32.gt_s (local.get $octaveEnd) (i32.const 2))
          (then
            (call $accumLocal71 (i32.const 65536) (i32.const 4112) (local.get $localPeriodS) (i32.const 2) (local.get $octaveEnd) (i32.const 0))
            (if (global.get $anyRidge)
              (then
                (call $accumLocal71 (i32.const 106496) (i32.const 4176) (local.get $localPeriodS) (i32.const 2) (local.get $octaveEnd) (i32.const 1))))
            (local.set $addr (i32.const 0))
            (block $cDone
              (loop $cLp
                (br_if $cDone (i32.ge_u (local.get $addr) (i32.const 40328)))
                (local.set $ridgeW (f64.load offset=188416 (local.get $addr)))
                (local.set $mix (call $clampUnit (f64.div (f64.load offset=65536 (local.get $addr)) (local.get $localNorm))))
                (if (f64.ne (local.get $ridgeW) (local.get $fZero))
                  (then
                    (local.set $nSr (call $clampUnit (f64.div (f64.load offset=106496 (local.get $addr)) (local.get $localNorm))))
                    (local.set $mix (f64.add (f64.mul (f64.sub (local.get $fOne) (local.get $ridgeW)) (local.get $mix)) (f64.mul (local.get $ridgeW) (local.get $nSr))))))
                (f64.store offset=24576 (local.get $addr)
                  (f64.add (f64.load offset=24576 (local.get $addr))
                    (f64.mul (f64.load offset=147456 (local.get $addr)) (local.get $mix))))
                (local.set $addr (i32.add (local.get $addr) (i32.const 8)))
                (br $cLp)))))

    ;; 5. Flat copy 71x71 OUT_BASE_H -> TALUS_A (f32, stride 71), run 2 SIMD passes -> TALUS_A (67x67).
    (local.set $idx (i32.const 24576))
    (local.set $addr (i32.const 270336))
    (block $cpDone
      (loop $cpLp
        (br_if $cpDone (i32.ge_u (local.get $addr) (i32.const 290500)))
        (f32.store (local.get $addr) (f32.demote_f64 (f64.load (local.get $idx))))
        (local.set $idx (i32.add (local.get $idx) (i32.const 8)))
        (local.set $addr (i32.add (local.get $addr) (i32.const 4)))
        (br $cpLp)))

    (call $talusPass (i32.const 270336) (i32.const 290816) (i32.const 1) (local.get $thresh))
    (call $talusPass (i32.const 290816) (i32.const 270336) (i32.const 2) (local.get $thresh))

    ;; 6. Pack inner 67x67 TALUS_A[2..68][2..68] -> contiguous OUT_BASE_H[0..4488] (f64).
    (local.set $idx (i32.const 24576))
    (local.set $addr (i32.const 270912))
    (local.set $col (i32.const 0))
    (block $outDone
      (loop $outLp
        (br_if $outDone (i32.ge_u (local.get $idx) (i32.const 60488)))
        (f64.store (local.get $idx) (f64.promote_f32 (f32.load (local.get $addr))))
        (local.set $idx (i32.add (local.get $idx) (i32.const 8)))
        (local.set $addr (i32.add (local.get $addr) (i32.const 4)))
        (if (i32.eq (local.tee $col (i32.add (local.get $col) (i32.const 1))) (i32.const 67))
          (then
            (local.set $col (i32.const 0))
            (local.set $addr (i32.add (local.get $addr) (i32.const 16)))))
        (br $outLp)))
    (i32.const 0))
)

;; Fixed-width v128 (f64x2) dual-lane SIMD terrain pair & batch evaluator for
;; @arcward/worldgen/journeys (#6170). Strictly <= 4,096 bytes compiled.
;; Evaluates pairs `[A, B]` concurrently in f64x2 SIMD lanes for slope neighbors (`+-0.5 m` in s/u)
;; and `legCheck` 10-sample batches, sharing lattice hashes when lanes sit in the same cell.
;; Returns 1 on store to PAIR_OUT (mem[6928..6943]), or 0 on mixed terrace boundary (`hasTA != hasTB`).

(module
  (import "env" "dsin" (func $dsin (param f64) (result f64)))
  (import "env" "dcos" (func $dcos (param f64) (result f64)))
  (memory (export "mem") 1 1)

  (global $prevIx (mut i32) (i32.const -2147483648))
  (global $prevIy (mut i32) (i32.const -2147483648))
  (global $pAmp (mut f64) (f64.const 0.0))
  (global $pRidgeW (mut f64) (f64.const 0.0))
  (global $pCount (mut i32) (i32.const 0))
  (global $hasTerrace (mut i32) (i32.const 0))

  (global $vZero v128 (v128.const f64x2 0.0 0.0))
  (global $vOne v128 (v128.const f64x2 1.0 1.0))
  (global $vNegOne v128 (v128.const f64x2 -1.0 -1.0))
  (global $vTwo v128 (v128.const f64x2 2.0 2.0))

  (func (export "resetCache")
    (local $i i32)
    (global.set $prevIx (i32.const -2147483648))
    (global.set $prevIy (i32.const -2147483648))
    (block $rDone
      (loop $rLp
        (br_if $rDone (i32.ge_s (local.get $i) (i32.const 2880)))
        (i32.store offset=7168 (local.get $i) (i32.const -2147483648))
        (local.set $i (i32.add (local.get $i) (i32.const 80)))
        (br $rLp))))

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379))) (i32.const 17)) (i32.const 668265263)))

  (func $hashY (param $h i32) (param $y i32) (result i32)
    (local.set $h (call $hashLane (local.get $h) (local.get $y)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const -2048144777)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const -1028477379)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))

  (func $fade2 (param $t v128) (result v128)
    (f64x2.mul
      (f64x2.mul (f64x2.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64x2.add
        (f64x2.mul (local.get $t) (f64x2.sub (f64x2.mul (local.get $t) (f64x2.splat (f64.const 6.0))) (f64x2.splat (f64.const 15.0))))
        (f64x2.splat (f64.const 10.0)))))

  (func $clampUnit2 (param $v v128) (result v128)
    (f64x2.min (global.get $vOne) (f64x2.max (global.get $vNegOne) (local.get $v))))

  (func $wrapPos (param $x f64) (param $period f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $period) (f64.const 0.0)) (then (return (local.get $x))))
    (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $period)))
      (then (return (f64.add (local.get $x) (f64.const 0.0)))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (f64.floor (f64.div (local.get $x) (local.get $period))) (local.get $period))))
    (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $period)))))
    (if (f64.ge (local.get $r) (local.get $period)) (then (local.set $r (f64.sub (local.get $r) (local.get $period)))))
    (f64.add (local.get $r) (f64.const 0.0)))

  (func $pickStyle (param $styleCount i32) (param $u f64) (result i32)
    (local $i i32) (local $lim i32)
    (local.set $lim (i32.sub (local.get $styleCount) (i32.const 1)))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $lim)))
        (if (f64.lt (local.get $u) (f64.load offset=4240 (i32.shl (local.get $i) (i32.const 3)))) (then (return (local.get $i))))
        (local.set $i (i32.add (local.get $i) (i32.const 1))) (br $lp)))
    (local.get $lim))

  (func $evalProvince (param $sNorm f64) (param $uNorm f64)
    (local $provincePeriodS i32) (local $pSeedH0 i32) (local $styleCount i32)
    (local $sWrap f64) (local $periodF f64) (local $xP f64) (local $yP f64)
    (local $ix i32) (local $iy i32) (local $dy i32) (local $dx i32) (local $cx i32) (local $cy i32) (local $wx i32)
    (local $k i32) (local $kOff i32) (local $h i32)
    (local $d2Min f64) (local $d2Sec f64) (local $bestK i32) (local $ddx f64) (local $ddy f64) (local $d2 f64)
    (local $dMin f64) (local $d2Max f64) (local $d f64) (local $diff f64) (local $t f64) (local $w f64) (local $sumW f64)
    (local $count i32) (local $i i32) (local $invSumW f64) (local $nw f64) (local $amp f64) (local $ridge f64)
    (local $stIdx i32) (local $stOff i32) (local $hasT i32)

    (local.set $provincePeriodS (i32.load offset=6912 (i32.const 0)))
    (local.set $pSeedH0 (i32.load offset=6916 (i32.const 0)))
    (local.set $styleCount (i32.load offset=6920 (i32.const 0)))
    (local.set $sWrap
      (if (result f64) (i32.and (f64.ge (local.get $sNorm) (f64.const 0.0)) (f64.lt (local.get $sNorm) (f64.const 1.0)))
        (then (local.get $sNorm)) (else (call $wrapPos (local.get $sNorm) (f64.const 1.0)))))
    (local.set $periodF (f64.convert_i32_s (local.get $provincePeriodS)))
    (local.set $xP (f64.mul (local.get $sWrap) (local.get $periodF)))
    (if (f64.ge (local.get $xP) (local.get $periodF)) (then (local.set $xP (f64.const 0.0))))
    (local.set $yP (f64.mul (local.get $uNorm) (f64.const 2.0)))
    (local.set $ix (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $xP)))))
    (local.set $iy (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $yP)))))

    (if (i32.or (i32.ne (local.get $ix) (global.get $prevIx)) (i32.ne (local.get $iy) (global.get $prevIy)))
      (then
        (global.set $prevIx (local.get $ix)) (global.set $prevIy (local.get $iy))
        (local.set $k (i32.const 0)) (local.set $dy (i32.const -1))
        (block $dyDone
          (loop $dyLp
            (br_if $dyDone (i32.gt_s (local.get $dy) (i32.const 1)))
            (local.set $cy (i32.add (local.get $iy) (local.get $dy))) (local.set $dx (i32.const -1))
            (block $dxDone
              (loop $dxLp
                (br_if $dxDone (i32.gt_s (local.get $dx) (i32.const 1)))
                (local.set $cx (i32.add (local.get $ix) (local.get $dx))) (local.set $wx (local.get $cx))
                (if (i32.lt_s (local.get $wx) (i32.const 0))
                  (then (local.set $wx (i32.add (local.get $wx) (local.get $provincePeriodS))))
                  (else (if (i32.ge_s (local.get $wx) (local.get $provincePeriodS)) (then (local.set $wx (i32.sub (local.get $wx) (local.get $provincePeriodS)))))))
                (local.set $h (call $hashY (call $hashLane (local.get $pSeedH0) (local.get $wx)) (local.get $cy)))
                (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
                (f64.store offset=6400 (local.get $kOff)
                  (f64.add (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (f64.const 0.00048828125))))
                (f64.store offset=6472 (local.get $kOff)
                  (f64.add (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (f64.const 0.00048828125))))
                (i32.store offset=6616 (i32.shl (local.get $k) (i32.const 2))
                  (call $pickStyle (local.get $styleCount) (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 20))) (f64.const 0.000244140625))))
                (local.set $k (i32.add (local.get $k) (i32.const 1))) (local.set $dx (i32.add (local.get $dx) (i32.const 1))) (br $dxLp)))
            (local.set $dy (i32.add (local.get $dy) (i32.const 1))) (br $dyLp)))))

    (local.set $d2Min (f64.const inf)) (local.set $d2Sec (f64.const inf)) (local.set $bestK (i32.const 0)) (local.set $k (i32.const 0))
    (block $dDone
      (loop $dLp
        (br_if $dDone (i32.ge_s (local.get $k) (i32.const 9)))
        (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
        (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=6400 (local.get $kOff))))
        (local.set $ddy (f64.sub (local.get $yP) (f64.load offset=6472 (local.get $kOff))))
        (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.mul (local.get $ddy) (local.get $ddy))))
        (f64.store offset=6544 (local.get $kOff) (local.get $d2))
        (if (f64.lt (local.get $d2) (local.get $d2Min))
          (then (local.set $d2Sec (local.get $d2Min)) (local.set $d2Min (local.get $d2)) (local.set $bestK (local.get $k)))
          (else (if (f64.lt (local.get $d2) (local.get $d2Sec)) (then (local.set $d2Sec (local.get $d2))))))
        (local.set $k (i32.add (local.get $k) (i32.const 1))) (br $dLp)))

    (local.set $dMin (f64.sqrt (local.get $d2Min)))
    (local.set $d2Max (f64.add (local.get $dMin) (f64.const 0.18))) (local.set $d2Max (f64.mul (local.get $d2Max) (local.get $d2Max)))
    (if (f64.ge (local.get $d2Sec) (local.get $d2Max))
      (then
        (local.set $stIdx (i32.load offset=6616 (i32.shl (local.get $bestK) (i32.const 2))))
        (local.set $stOff (i32.shl (local.get $stIdx) (i32.const 3)))
        (f64.store offset=6656 (i32.const 0) (f64.const 1.0)) (i32.store offset=6728 (i32.const 0) (local.get $stIdx))
        (global.set $pAmp (f64.load offset=4752 (local.get $stOff))) (global.set $pRidgeW (f64.load offset=5264 (local.get $stOff)))
        (global.set $pCount (i32.const 1)) (global.set $hasTerrace (f64.gt (f64.load offset=5776 (local.get $stOff)) (f64.const 0.0))) (return)))
    (local.set $sumW (f64.const 0.0)) (local.set $count (i32.const 0)) (local.set $i (i32.const 0))
    (block $wDone
      (loop $wLp
        (br_if $wDone (i32.ge_s (local.get $i) (i32.const 9)))
        (local.set $d2 (f64.load offset=6544 (i32.shl (local.get $i) (i32.const 3))))
        (if (f64.lt (local.get $d2) (local.get $d2Max))
          (then
            (local.set $d (select (local.get $dMin) (f64.sqrt (local.get $d2)) (i32.eq (local.get $i) (local.get $bestK))))
            (local.set $diff (f64.sub (local.get $d) (local.get $dMin)))
            (if (f64.lt (local.get $diff) (f64.const 0.18))
              (then
                (local.set $t (f64.sub (f64.const 1.0) (f64.mul (local.get $diff) (f64.const 5.555555555555555))))
                (local.set $w (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))
                (f64.store offset=6656 (i32.shl (local.get $count) (i32.const 3)) (local.get $w))
                (i32.store offset=6728 (i32.shl (local.get $count) (i32.const 2)) (i32.load offset=6616 (i32.shl (local.get $i) (i32.const 2))))
                (local.set $sumW (f64.add (local.get $sumW) (local.get $w))) (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
        (local.set $i (i32.add (local.get $i) (i32.const 1))) (br $wLp)))
    (local.set $invSumW (f64.div (f64.const 1.0) (local.get $sumW)))
    (local.set $amp (f64.const 0.0)) (local.set $ridge (f64.const 0.0)) (local.set $hasT (i32.const 0)) (local.set $i (i32.const 0))
    (block $nDone
      (loop $nLp
        (br_if $nDone (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $kOff (i32.shl (local.get $i) (i32.const 3)))
        (local.set $nw (f64.mul (f64.load offset=6656 (local.get $kOff)) (local.get $invSumW)))
        (f64.store offset=6656 (local.get $kOff) (local.get $nw))
        (local.set $stIdx (i32.load offset=6728 (i32.shl (local.get $i) (i32.const 2))))
        (local.set $stOff (i32.shl (local.get $stIdx) (i32.const 3)))
        (local.set $amp (f64.add (local.get $amp) (f64.mul (local.get $nw) (f64.load offset=4752 (local.get $stOff)))))
        (local.set $ridge (f64.add (local.get $ridge) (f64.mul (local.get $nw) (f64.load offset=5264 (local.get $stOff)))))
        (if (f64.gt (f64.load offset=5776 (local.get $stOff)) (f64.const 0.0)) (then (local.set $hasT (i32.const 1))))
        (local.set $i (i32.add (local.get $i) (i32.const 1))) (br $nLp)))
    (global.set $pAmp (local.get $amp)) (global.set $pRidgeW (local.get $ridge))
    (global.set $pCount (local.get $count)) (global.set $hasTerrace (local.get $hasT)))

  (func $ensureCellCache (param $octPtr i32) (param $fxI i32) (param $x1I i32) (param $fyI i32) (param $y1I i32) (result i32)
    (local $cBase i32) (local $h0 i32) (local $hx0 i32) (local $hx1 i32)
    (local $hv v128) (local $yv v128)
    (local $g00 v128) (local $g10 v128) (local $g01 v128) (local $g11 v128)
    (local.set $cBase (i32.add (i32.const 7168) (i32.mul (i32.sub (local.get $octPtr) (i32.const 4096)) (i32.const 20))))
    (if
      (i32.and
        (i32.and (i32.eq (i32.load (local.get $cBase)) (local.get $fxI)) (i32.eq (i32.load offset=4 (local.get $cBase)) (local.get $x1I)))
        (i32.and (i32.eq (i32.load offset=8 (local.get $cBase)) (local.get $fyI)) (i32.eq (i32.load offset=12 (local.get $cBase)) (local.get $y1I))))
      (then (return (local.get $cBase))))
    (local.set $h0 (i32.load (local.get $octPtr)))
    (local.set $hx0 (call $hashLane (local.get $h0) (local.get $fxI)))
    (local.set $hx1 (call $hashLane (local.get $h0) (local.get $x1I)))
    (local.set $hv (i32x4.replace_lane 3 (i32x4.replace_lane 2 (i32x4.replace_lane 1 (i32x4.splat (local.get $hx0)) (local.get $hx1)) (local.get $hx0)) (local.get $hx1)))
    (local.set $yv (i32x4.replace_lane 3 (i32x4.replace_lane 2 (i32x4.splat (local.get $fyI)) (local.get $y1I)) (local.get $y1I)))
    (local.set $hv (i32x4.add (local.get $hv) (i32x4.mul (local.get $yv) (i32x4.splat (i32.const -1028477379)))))
    (local.set $hv (i32x4.mul (v128.or (i32x4.shl (local.get $hv) (i32.const 17)) (i32x4.shr_u (local.get $hv) (i32.const 15))) (i32x4.splat (i32.const 668265263))))
    (local.set $hv (i32x4.mul (v128.xor (local.get $hv) (i32x4.shr_u (local.get $hv) (i32.const 15))) (i32x4.splat (i32.const -2048144777))))
    (local.set $hv (i32x4.mul (v128.xor (local.get $hv) (i32x4.shr_u (local.get $hv) (i32.const 13))) (i32x4.splat (i32.const -1028477379))))
    (local.set $hv (i32x4.shl (i32x4.shr_u (v128.xor (local.get $hv) (i32x4.shr_u (local.get $hv) (i32.const 16))) (i32.const 24)) (i32.const 4)))
    (local.set $g00 (v128.load (i32x4.extract_lane 0 (local.get $hv)))) (local.set $g10 (v128.load (i32x4.extract_lane 1 (local.get $hv))))
    (local.set $g01 (v128.load (i32x4.extract_lane 2 (local.get $hv)))) (local.set $g11 (v128.load (i32x4.extract_lane 3 (local.get $hv))))
    (i32.store (local.get $cBase) (local.get $fxI)) (i32.store offset=4 (local.get $cBase) (local.get $x1I))
    (i32.store offset=8 (local.get $cBase) (local.get $fyI)) (i32.store offset=12 (local.get $cBase) (local.get $y1I))
    (v128.store offset=16 (local.get $cBase) (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $g00) (local.get $g01)))
    (v128.store offset=32 (local.get $cBase) (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $g00) (local.get $g01)))
    (v128.store offset=48 (local.get $cBase) (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $g10) (local.get $g11)))
    (v128.store offset=64 (local.get $cBase) (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $g10) (local.get $g11)))
    (local.get $cBase))

  (func $evalCellOne (param $cBase i32) (param $tx f64) (param $ty f64) (param $sx f64) (param $sy f64) (param $u f64) (param $v f64) (result f64)
    (local $tysy v128) (local $d0 v128) (local $d1 v128) (local $ab v128)
    (local.set $tysy (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (local.get $sy)))
    (local.set $d0 (f64x2.add (f64x2.mul (v128.load offset=16 (local.get $cBase)) (f64x2.splat (local.get $tx))) (f64x2.mul (v128.load offset=32 (local.get $cBase)) (local.get $tysy))))
    (local.set $d1 (f64x2.add (f64x2.mul (v128.load offset=48 (local.get $cBase)) (f64x2.splat (local.get $sx))) (f64x2.mul (v128.load offset=64 (local.get $cBase)) (local.get $tysy))))
    (local.set $ab (f64x2.add (local.get $d0) (f64x2.mul (f64x2.splat (local.get $u)) (f64x2.sub (local.get $d1) (local.get $d0)))))
    (f64.add (f64x2.extract_lane 0 (local.get $ab)) (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (f64x2.extract_lane 0 (local.get $ab))))))

  (func $octSample2
    (param $octPtr i32) (param $fx2 v128) (param $x12 v128) (param $fy2 v128) (param $y12 v128)
    (param $tx2 v128) (param $ty2 v128) (param $sx2 v128) (param $sy2 v128) (param $u2 v128) (param $v2 v128)
    (result v128)
    (local $fxA i32) (local $x1A i32) (local $fyA i32) (local $y1A i32)
    (local $fxB i32) (local $x1B i32) (local $fyB i32) (local $y1B i32)
    (local $cBase i32) (local $gx0 v128) (local $gy0 v128) (local $gx1 v128) (local $gy1 v128)
    (local $d00 v128) (local $d10 v128) (local $d01 v128) (local $d11 v128) (local $a v128) (local $b v128) (local $nA f64)
    (local.set $fxA (i32.wrap_i64 (i64.trunc_f64_s (f64x2.extract_lane 0 (local.get $fx2)))))
    (local.set $fxB (i32.wrap_i64 (i64.trunc_f64_s (f64x2.extract_lane 1 (local.get $fx2)))))
    (local.set $x1A (i32.wrap_i64 (i64.trunc_f64_s (f64x2.extract_lane 0 (local.get $x12)))))
    (local.set $x1B (i32.wrap_i64 (i64.trunc_f64_s (f64x2.extract_lane 1 (local.get $x12)))))
    (local.set $fyA (i32.wrap_i64 (i64.trunc_f64_s (f64x2.extract_lane 0 (local.get $fy2)))))
    (local.set $fyB (i32.wrap_i64 (i64.trunc_f64_s (f64x2.extract_lane 1 (local.get $fy2)))))
    (local.set $y1A (i32.wrap_i64 (i64.trunc_f64_s (f64x2.extract_lane 0 (local.get $y12)))))
    (local.set $y1B (i32.wrap_i64 (i64.trunc_f64_s (f64x2.extract_lane 1 (local.get $y12)))))
    (local.set $cBase (call $ensureCellCache (local.get $octPtr) (local.get $fxA) (local.get $x1A) (local.get $fyA) (local.get $y1A)))
    (if
      (i32.and
        (i32.and (i32.eq (local.get $fxA) (local.get $fxB)) (i32.eq (local.get $x1A) (local.get $x1B)))
        (i32.and (i32.eq (local.get $fyA) (local.get $fyB)) (i32.eq (local.get $y1A) (local.get $y1B))))
      (then
        (local.set $gx0 (v128.load offset=16 (local.get $cBase))) (local.set $gy0 (v128.load offset=32 (local.get $cBase)))
        (local.set $gx1 (v128.load offset=48 (local.get $cBase))) (local.set $gy1 (v128.load offset=64 (local.get $cBase)))
        (local.set $d00 (f64x2.add (f64x2.mul (f64x2.splat (f64x2.extract_lane 0 (local.get $gx0))) (local.get $tx2)) (f64x2.mul (f64x2.splat (f64x2.extract_lane 0 (local.get $gy0))) (local.get $ty2))))
        (local.set $d10 (f64x2.add (f64x2.mul (f64x2.splat (f64x2.extract_lane 0 (local.get $gx1))) (local.get $sx2)) (f64x2.mul (f64x2.splat (f64x2.extract_lane 0 (local.get $gy1))) (local.get $ty2))))
        (local.set $d01 (f64x2.add (f64x2.mul (f64x2.splat (f64x2.extract_lane 1 (local.get $gx0))) (local.get $tx2)) (f64x2.mul (f64x2.splat (f64x2.extract_lane 1 (local.get $gy0))) (local.get $sy2))))
        (local.set $d11 (f64x2.add (f64x2.mul (f64x2.splat (f64x2.extract_lane 1 (local.get $gx1))) (local.get $sx2)) (f64x2.mul (f64x2.splat (f64x2.extract_lane 1 (local.get $gy1))) (local.get $sy2))))
        (local.set $a (f64x2.add (local.get $d00) (f64x2.mul (local.get $u2) (f64x2.sub (local.get $d10) (local.get $d00)))))
        (local.set $b (f64x2.add (local.get $d01) (f64x2.mul (local.get $u2) (f64x2.sub (local.get $d11) (local.get $d01)))))
        (return (f64x2.add (local.get $a) (f64x2.mul (local.get $v2) (f64x2.sub (local.get $b) (local.get $a)))))))
    (local.set $nA (call $evalCellOne (local.get $cBase) (f64x2.extract_lane 0 (local.get $tx2)) (f64x2.extract_lane 0 (local.get $ty2)) (f64x2.extract_lane 0 (local.get $sx2)) (f64x2.extract_lane 0 (local.get $sy2)) (f64x2.extract_lane 0 (local.get $u2)) (f64x2.extract_lane 0 (local.get $v2))))
    (local.set $cBase (call $ensureCellCache (local.get $octPtr) (local.get $fxB) (local.get $x1B) (local.get $fyB) (local.get $y1B)))
    (f64x2.replace_lane 1 (f64x2.splat (local.get $nA))
      (call $evalCellOne (local.get $cBase) (f64x2.extract_lane 1 (local.get $tx2)) (f64x2.extract_lane 1 (local.get $ty2)) (f64x2.extract_lane 1 (local.get $sx2)) (f64x2.extract_lane 1 (local.get $sy2)) (f64x2.extract_lane 1 (local.get $u2)) (f64x2.extract_lane 1 (local.get $v2)))))

  ;; Unified dual-lane f64x2 builder/local fractal evaluator (`h0Fbm = 4096` for builder with gain=0.5, `4112` for local with gain=0.54).
  (func $evalFbmLocal2
    (param $h0FbmBase i32) (param $xA f64) (param $yA f64) (param $xB f64) (param $yB f64) (param $px f64)
    (param $gain f64) (param $endOct i32) (param $norm f64) (param $ridgeW2 v128) (param $doRidged i32)
    (result v128)
    (local $x2 v128) (local $y2 v128) (local $px2 v128) (local $amp2 v128) (local $sumF2 v128) (local $sumR2 v128) (local $cg v128)
    (local $fx2 v128) (local $fy2 v128) (local $tx2 v128) (local $ty2 v128) (local $sx2 v128) (local $sy2 v128)
    (local $u2 v128) (local $v2 v128) (local $x12 v128) (local $y12 v128) (local $n2 v128) (local $r2 v128)
    (local $oct i32) (local $octOff i32)

    (local.set $cg (f64x2.splat (local.get $gain)))
    (local.set $x2 (f64x2.replace_lane 1 (f64x2.splat (call $wrapPos (local.get $xA) (local.get $px))) (call $wrapPos (local.get $xB) (local.get $px))))
    (local.set $y2 (f64x2.replace_lane 1 (f64x2.splat (local.get $yA)) (local.get $yB)))
    (local.set $px2 (f64x2.splat (local.get $px))) (local.set $amp2 (global.get $vOne))
    (local.set $sumF2 (global.get $vZero)) (local.set $sumR2 (global.get $vZero))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $endOct)))
        (local.set $fx2 (f64x2.floor (local.get $x2))) (local.set $fy2 (f64x2.floor (local.get $y2)))
        (local.set $tx2 (f64x2.sub (local.get $x2) (local.get $fx2))) (local.set $ty2 (f64x2.sub (local.get $y2) (local.get $fy2)))
        (local.set $x12 (f64x2.add (local.get $fx2) (global.get $vOne)))
        (local.set $x12 (v128.bitselect (global.get $vZero) (local.get $x12) (f64x2.eq (local.get $x12) (local.get $px2))))
        (local.set $y12 (f64x2.add (local.get $fy2) (global.get $vOne)))
        (local.set $sx2 (f64x2.sub (local.get $tx2) (global.get $vOne))) (local.set $sy2 (f64x2.sub (local.get $ty2) (global.get $vOne)))
        (local.set $u2 (call $fade2 (local.get $tx2))) (local.set $v2 (call $fade2 (local.get $ty2)))
        (local.set $octOff (i32.shl (local.get $oct) (i32.const 2)))
        (local.set $sumF2
          (f64x2.add (local.get $sumF2)
            (f64x2.mul (local.get $amp2)
              (call $octSample2 (i32.add (local.get $h0FbmBase) (local.get $octOff))
                (local.get $fx2) (local.get $x12) (local.get $fy2) (local.get $y12)
                (local.get $tx2) (local.get $ty2) (local.get $sx2) (local.get $sy2) (local.get $u2) (local.get $v2)))))
        (if (local.get $doRidged)
          (then
            (local.set $n2
              (call $octSample2 (i32.add (i32.const 4176) (local.get $octOff))
                (local.get $fx2) (local.get $x12) (local.get $fy2) (local.get $y12)
                (local.get $tx2) (local.get $ty2) (local.get $sx2) (local.get $sy2) (local.get $u2) (local.get $v2)))
            (local.set $r2 (f64x2.sub (global.get $vOne) (f64x2.abs (local.get $n2))))
            (local.set $sumR2
              (f64x2.add (local.get $sumR2)
                (f64x2.mul (local.get $amp2) (f64x2.sub (f64x2.mul (f64x2.mul (global.get $vTwo) (local.get $r2)) (local.get $r2)) (global.get $vOne)))))))
        (local.set $amp2 (f64x2.mul (local.get $amp2) (local.get $cg)))
        (local.set $x2 (f64x2.mul (local.get $x2) (global.get $vTwo))) (local.set $y2 (f64x2.mul (local.get $y2) (global.get $vTwo))) (local.set $px2 (f64x2.mul (local.get $px2) (global.get $vTwo)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1))) (br $octLp)))

    (if (result v128) (local.get $doRidged)
      (then
        (f64x2.add
          (f64x2.mul (f64x2.sub (global.get $vOne) (local.get $ridgeW2)) (call $clampUnit2 (f64x2.div (local.get $sumF2) (f64x2.splat (local.get $norm)))))
          (f64x2.mul (local.get $ridgeW2) (call $clampUnit2 (f64x2.div (local.get $sumR2) (f64x2.splat (local.get $norm)))))))
      (else (call $clampUnit2 (f64x2.div (local.get $sumF2) (f64x2.splat (local.get $norm)))))))

  (func $evalBasePair (export "evalBasePair")
    (param $ts0A f64) (param $sA f64) (param $uA f64)
    (param $ts0B f64) (param $sB f64) (param $uB f64)
    (result i32)
    (local $tpA f64) (local $tpB f64) (local $sNormA f64) (local $sNormB f64)
    (local $uNorm2 v128) (local $uAbs2 v128) (local $uAbsSmooth2 v128) (local $yB2 v128)
    (local $bp f64) (local $bandA f64) (local $bandB f64) (local $bandPhase f64) (local $bandAmp f64)
    (local $bRaw2 v128) (local $macro2 v128) (local $vRim v128) (local $vMask v128)
    (local $rimT2 v128) (local $rimS2 v128) (local $rimScale2 v128)
    (local $ampA f64) (local $ridgeA f64) (local $hasTA i32)
    (local $ampB f64) (local $ridgeB f64) (local $hasTB i32)
    (local $amp2 v128) (local $ridge2 v128) (local $doRidged i32)
    (local $lp f64) (local $lnorm f64) (local $xLA f64) (local $xLB f64) (local $yLA f64) (local $yLB f64)

    (local.set $tpA (f64.add (local.get $ts0A) (f64.mul (local.get $sA) (f64.const 0.015625))))
    (local.set $tpB (f64.add (local.get $ts0B) (f64.mul (local.get $sB) (f64.const 0.015625))))
    (local.set $sNormA (f64.mul (local.get $tpA) (f64.load offset=6824 (i32.const 0))))
    (if (f64.ge (local.get $sNormA) (f64.const 1.0)) (then (local.set $sNormA (f64.const 0.0))))
    (local.set $sNormB (f64.mul (local.get $tpB) (f64.load offset=6824 (i32.const 0))))
    (if (f64.ge (local.get $sNormB) (f64.const 1.0)) (then (local.set $sNormB (f64.const 0.0))))

    (local.set $uNorm2 (f64x2.mul (f64x2.replace_lane 1 (f64x2.splat (local.get $uA)) (local.get $uB)) (f64x2.splat (f64.load offset=6832 (i32.const 0)))))
    (local.set $uAbs2 (f64x2.abs (local.get $uNorm2)))

    (call $evalProvince (local.get $sNormA) (f64x2.extract_lane 0 (local.get $uNorm2)))
    (local.set $ampA (global.get $pAmp)) (local.set $ridgeA (global.get $pRidgeW)) (local.set $hasTA (global.get $hasTerrace))
    (if (local.get $hasTA) (then (return (i32.const 0))))

    (if (i32.and (f64.eq (local.get $sNormA) (local.get $sNormB)) (f64.eq (local.get $uA) (local.get $uB)))
      (then (local.set $ampB (local.get $ampA)) (local.set $ridgeB (local.get $ridgeA)))
      (else
        (call $evalProvince (local.get $sNormB) (f64x2.extract_lane 1 (local.get $uNorm2)))
        (local.set $ampB (global.get $pAmp)) (local.set $ridgeB (global.get $pRidgeW)) (local.set $hasTB (global.get $hasTerrace))
        (if (local.get $hasTB) (then (return (i32.const 0))))))

    (local.set $bp (f64.load offset=6784 (i32.const 0)))
    (local.set $uAbsSmooth2 (f64x2.sqrt (f64x2.add (f64x2.mul (local.get $uNorm2) (local.get $uNorm2)) (f64x2.splat (f64.const 0.0025)))))
    (local.set $yB2 (f64x2.mul (f64x2.add (local.get $uAbsSmooth2) (f64x2.mul (f64x2.splat (f64.load offset=6792 (i32.const 0))) (local.get $uNorm2))) (global.get $vTwo)))
    (local.set $bandPhase (f64.load offset=6800 (i32.const 0)))
    (local.set $bandAmp (f64.load offset=6808 (i32.const 0)))
    (local.set $bandA (f64.mul (call $dcos (f64.add (f64.mul (f64x2.extract_lane 0 (local.get $uAbsSmooth2)) (f64.const 6.283185307179586)) (local.get $bandPhase))) (local.get $bandAmp)))
    (if (f64.eq (local.get $uA) (local.get $uB))
      (then (local.set $bandB (local.get $bandA)))
      (else (local.set $bandB (f64.mul (call $dcos (f64.add (f64.mul (f64x2.extract_lane 1 (local.get $uAbsSmooth2)) (f64.const 6.283185307179586)) (local.get $bandPhase))) (local.get $bandAmp)))))

    (local.set $bRaw2
      (f64x2.add
        (call $evalFbmLocal2 (i32.const 4096)
          (f64.mul (local.get $sNormA) (local.get $bp)) (f64x2.extract_lane 0 (local.get $yB2))
          (f64.mul (local.get $sNormB) (local.get $bp)) (f64x2.extract_lane 1 (local.get $yB2))
          (local.get $bp) (f64.const 0.5) (i32.const 3) (f64.const 1.75) (global.get $vZero) (i32.const 0))
        (f64x2.replace_lane 1 (f64x2.splat (local.get $bandA)) (local.get $bandB))))
    (local.set $macro2 (f64x2.mul (f64x2.sub (local.get $bRaw2) (f64x2.splat (f64.load offset=6816 (i32.const 0)))) (f64x2.splat (f64.const 900.0))))

    (local.set $vRim (f64x2.splat (f64.const 0.78)))
    (local.set $vMask (f64x2.gt (local.get $uAbs2) (local.get $vRim)))
    (if (v128.any_true (local.get $vMask))
      (then
        (local.set $rimT2 (f64x2.min (global.get $vOne) (f64x2.max (global.get $vZero)
          (f64x2.div (f64x2.sub (local.get $uAbs2) (local.get $vRim)) (f64x2.splat (f64.const 0.22))))))
        (local.set $rimS2 (f64x2.mul (f64x2.mul (local.get $rimT2) (local.get $rimT2)) (f64x2.sub (f64x2.splat (f64.const 3.0)) (f64x2.mul (global.get $vTwo) (local.get $rimT2)))))
        (local.set $rimScale2 (v128.bitselect (f64x2.mul (local.get $rimS2) (local.get $rimS2)) (global.get $vZero) (local.get $vMask)))
        (local.set $macro2 (f64x2.add (local.get $macro2) (f64x2.mul (local.get $rimScale2) (f64x2.add (f64x2.splat (f64.const 2600.0)) (f64x2.mul (f64x2.splat (f64.const 600.0)) (call $clampUnit2 (local.get $bRaw2)))))))))

    (local.set $lp (f64.load offset=6840 (i32.const 0))) (local.set $lnorm (f64.load offset=6848 (i32.const 0)))
    (local.set $xLA (f64.mul (local.get $tpA) (f64.const 0.015625)))
    (if (f64.ge (local.get $xLA) (local.get $lp)) (then (local.set $xLA (f64.const 0.0))))
    (local.set $xLB (f64.mul (local.get $tpB) (f64.const 0.015625)))
    (if (f64.ge (local.get $xLB) (local.get $lp)) (then (local.set $xLB (f64.const 0.0))))
    (local.set $yLA (f64.mul (local.get $uA) (f64.const 0.000244140625)))
    (local.set $yLB (f64.mul (local.get $uB) (f64.const 0.000244140625)))

    (local.set $amp2 (f64x2.replace_lane 1 (f64x2.splat (local.get $ampA)) (local.get $ampB)))
    (local.set $ridge2 (f64x2.replace_lane 1 (f64x2.splat (local.get $ridgeA)) (local.get $ridgeB)))
    (local.set $doRidged (i32.or (f64.gt (local.get $ridgeA) (f64.const 0.0)) (f64.gt (local.get $ridgeB) (f64.const 0.0))))

    (v128.store offset=6928 (i32.const 0)
      (f64x2.add (local.get $macro2)
        (f64x2.mul (local.get $amp2)
          (call $evalFbmLocal2 (i32.const 4112) (local.get $xLA) (local.get $yLA) (local.get $xLB) (local.get $yLB) (local.get $lp) (f64.const 0.54) (i32.const 12) (local.get $lnorm) (local.get $ridge2) (local.get $doRidged)))))
    (i32.const 1))
)

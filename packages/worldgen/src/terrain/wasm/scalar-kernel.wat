;; Hand-written WebAssembly Text (WAT) scalar terrain base-height kernel
;; for @arcward/worldgen (issue #1628; decision 2026-12-09-wat-wasm-for-hot-algorithms).
;;
;; Strictly <= 4,096 bytes compiled so `new WebAssembly.Module(bytes)` compiles synchronously
;; on main threads, Web Workers, and Node without async public APIs.
;;
;; Bit-exact (0-ULP) evaluation of `evalBaseHeightNormalised(ctx, ts0, s, u, octaveEnd)`:
;;   1. Builder macro layout (3-octave fbm2) + seeded symmetry bands (`env.dcos`) + rim spill.
;;   2. Ring-wide 9-cell jittered Voronoi province blend with `(ix, iy)` cache so sequential
;;      terrain/ground/raycast/site queries reuse the 9 cell hashes.
;;   3. Fused local terrain `fbm2` + `ridged2` octaves (or single `fbm2` when `ridgeWeight == 0`)
;;      plus octave-0 split `env.dsin` terracing when active provinces have `terraceStepM > 0`.
;;
;; Memory layout (1 page = 64 KiB, maxPages = 1 bounded):
;;   0      ..  4095 : GXY[256] interleaved (gx, gy) (f64x2, 16B aligned)
;;   4096   ..  4111 : OCT_H0_BUILDER[4] (i32)
;;   4112   ..  4175 : OCT_H0_FBM[16] (i32)
;;   4176   ..  4239 : OCT_H0_RIDGED[16] (i32)
;;   4240   ..  4751 : PROV_CDF[64] (f64)
;;   4752   ..  5263 : STYLE_AMP[64] (f64)
;;   5264   ..  5775 : STYLE_RIDGE[64] (f64)
;;   5776   ..  6287 : STYLE_TERRACE[64] (f64)
;;   6400   ..  6471 : PROV_SX[9] (f64)
;;   6472   ..  6543 : PROV_SY[9] (f64)
;;   6544   ..  6615 : PROV_D2[9] (f64)
;;   6616   ..  6651 : PROV_ST[9] (i32)
;;   6656   ..  6727 : PROV_NW[9] (f64)
;;   6728   ..  6763 : PROV_SI[9] (i32)
;;   6784   ..  6855 : PARAMS[9] (f64):
;;                      0:+6784 builderPeriodS,  1:+6792 builderSkew,    2:+6800 builderBandPhase,
;;                      3:+6808 builderBandAmp,  4:+6816 builderSeaOffset,
;;                      5:+6824 invTilesAround0, 6:+6832 invHalfWidthM,
;;                      7:+6840 localPeriodS,    8:+6848 localNorm
;;   6912   ..  6923 : IPARAMS[3] (i32):
;;                      0:+6912 provincePeriodS, 1:+6916 pSeedH0, 2:+6920 styleCount
;;   7168   .. 10047 : PER-OCTAVE GRADIENT CACHE[36 * 80 B]
;;   10240  .. 18431 : BATCH_TS0[1024] (f64)
;;   18432  .. 26623 : BATCH_S[1024]   (f64)
;;   26624  .. 34815 : BATCH_U[1024]   (f64)
;;   34816  .. 43007 : BATCH_OUT[1024] (f64)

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

  ;; Exact periodic wrap into [0, period) when period > 0.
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

  ;; Pick province style index from PROV_CDF[0..styleCount-1] for u in [0, 1).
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

  ;; Evaluates the 9-cell jittered Voronoi province blend at (sNorm, uNorm) using (prevIx, prevIy) cache.
  (func $evalProvince (param $sNorm f64) (param $uNorm f64)
    (local $provincePeriodS i32)
    (local $pSeedH0 i32)
    (local $styleCount i32)
    (local $sWrap f64)
    (local $periodF f64)
    (local $xP f64)
    (local $yP f64)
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
    (local $d2Sec f64)
    (local $bestK i32)
    (local $ddx f64)
    (local $ddy f64)
    (local $d2 f64)
    (local $dMin f64)
    (local $d2Max f64)
    (local $d f64)
    (local $diff f64)
    (local $t f64)
    (local $w f64)
    (local $sumW f64)
    (local $count i32)
    (local $i i32)
    (local $invSumW f64)
    (local $nw f64)
    (local $amp f64)
    (local $ridge f64)
    (local $stIdx i32)
    (local $stOff i32)
    (local $hasT i32)

    (local.set $provincePeriodS (i32.load offset=6912 (i32.const 0)))
    (local.set $pSeedH0 (i32.load offset=6916 (i32.const 0)))
    (local.set $styleCount (i32.load offset=6920 (i32.const 0)))

    (local.set $sWrap
      (if (result f64)
        (i32.and (f64.ge (local.get $sNorm) (f64.const 0.0)) (f64.lt (local.get $sNorm) (f64.const 1.0)))
        (then (local.get $sNorm))
        (else (call $wrapPos (local.get $sNorm) (f64.const 1.0)))))
    (local.set $periodF (f64.convert_i32_s (local.get $provincePeriodS)))
    (local.set $xP (f64.mul (local.get $sWrap) (local.get $periodF)))
    (if (f64.ge (local.get $xP) (local.get $periodF))
      (then (local.set $xP (f64.const 0.0))))
    (local.set $yP (f64.mul (local.get $uNorm) (f64.const 2.0)))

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
                (f64.store offset=6400 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (f64.const 0.00048828125))))
                (f64.store offset=6472 (local.get $kOff)
                  (f64.add
                    (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
                    (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (f64.const 0.00048828125))))
                (i32.store offset=6616 (i32.shl (local.get $k) (i32.const 2))
                  (call $pickStyle
                    (local.get $styleCount)
                    (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 20))) (f64.const 0.000244140625))))
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
                (br $dxLp)))
            (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
            (br $dyLp)))))

    (local.set $d2Min (f64.const inf))
    (local.set $d2Sec (f64.const inf))
    (local.set $bestK (i32.const 0))
    (local.set $k (i32.const 0))
    (block $dDone
      (loop $dLp
        (br_if $dDone (i32.ge_s (local.get $k) (i32.const 9)))
        (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
        (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=6400 (local.get $kOff))))
        (local.set $ddy (f64.sub (local.get $yP) (f64.load offset=6472 (local.get $kOff))))
        (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.mul (local.get $ddy) (local.get $ddy))))
        (f64.store offset=6544 (local.get $kOff) (local.get $d2))
        (if (f64.lt (local.get $d2) (local.get $d2Min))
          (then
            (local.set $d2Sec (local.get $d2Min))
            (local.set $d2Min (local.get $d2))
            (local.set $bestK (local.get $k)))
          (else
            (if (f64.lt (local.get $d2) (local.get $d2Sec))
              (then (local.set $d2Sec (local.get $d2))))))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $dLp)))

    (local.set $dMin (f64.sqrt (local.get $d2Min)))
    (local.set $d2Max (f64.add (local.get $dMin) (f64.const 0.18)))
    (local.set $d2Max (f64.mul (local.get $d2Max) (local.get $d2Max)))
    (if (f64.ge (local.get $d2Sec) (local.get $d2Max))
      (then
        (local.set $stIdx (i32.load offset=6616 (i32.shl (local.get $bestK) (i32.const 2))))
        (local.set $stOff (i32.shl (local.get $stIdx) (i32.const 3)))
        (f64.store offset=6656 (i32.const 0) (f64.const 1.0))
        (i32.store offset=6728 (i32.const 0) (local.get $stIdx))
        (global.set $pAmp (f64.load offset=4752 (local.get $stOff)))
        (global.set $pRidgeW (f64.load offset=5264 (local.get $stOff)))
        (global.set $pCount (i32.const 1))
        (global.set $hasTerrace (f64.gt (f64.load offset=5776 (local.get $stOff)) (f64.const 0.0)))
        (return)))
    (local.set $sumW (f64.const 0.0))
    (local.set $count (i32.const 0))
    (local.set $i (i32.const 0))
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
                (i32.store offset=6728 (i32.shl (local.get $count) (i32.const 2))
                  (i32.load offset=6616 (i32.shl (local.get $i) (i32.const 2))))
                (local.set $sumW (f64.add (local.get $sumW) (local.get $w)))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $wLp)))

    (local.set $invSumW (f64.div (f64.const 1.0) (local.get $sumW)))
    (local.set $amp (f64.const 0.0))
    (local.set $ridge (f64.const 0.0))
    (local.set $hasT (i32.const 0))
    (local.set $i (i32.const 0))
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
        (if (f64.gt (f64.load offset=5776 (local.get $stOff)) (f64.const 0.0))
          (then (local.set $hasT (i32.const 1))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $nLp)))

    (global.set $pAmp (local.get $amp))
    (global.set $pRidgeW (local.get $ridge))
    (global.set $pCount (local.get $count))
    (global.set $hasTerrace (local.get $hasT)))

  ;; Single-octave 2D periodic gradient sample with Fixed-Width v128 SIMD dot/lerp & 4-corner hashY
  ;; plus per-octave `(fxI, x1I, fyI, y1I)` -> `(gx0, gy0, gx1, gy1)` cache at 7168..10047.
  (func $octSample
    (param $octPtr i32)
    (param $fxI i32)
    (param $x1I i32)
    (param $fyI i32)
    (param $y1I i32)
    (param $tx f64)
    (param $ty f64)
    (param $sx f64)
    (param $sy f64)
    (param $u f64)
    (param $v f64)
    (result f64)

    (local $cBase i32)
    (local $h0 i32)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $hv v128)
    (local $yv v128)
    (local $g00 v128)
    (local $g10 v128)
    (local $g01 v128)
    (local $g11 v128)
    (local $gx0 v128)
    (local $gy0 v128)
    (local $gx1 v128)
    (local $gy1 v128)
    (local $tysy v128)
    (local $d0 v128)
    (local $d1 v128)
    (local $ab v128)

    (local.set $cBase (i32.add (i32.const 7168) (i32.mul (i32.sub (local.get $octPtr) (i32.const 4096)) (i32.const 20))))
    (if
      (i32.and
        (i32.and
          (i32.eq (i32.load (local.get $cBase)) (local.get $fxI))
          (i32.eq (i32.load offset=4 (local.get $cBase)) (local.get $x1I)))
        (i32.and
          (i32.eq (i32.load offset=8 (local.get $cBase)) (local.get $fyI))
          (i32.eq (i32.load offset=12 (local.get $cBase)) (local.get $y1I))))
      (then
        (local.set $gx0 (v128.load offset=16 (local.get $cBase)))
        (local.set $gy0 (v128.load offset=32 (local.get $cBase)))
        (local.set $gx1 (v128.load offset=48 (local.get $cBase)))
        (local.set $gy1 (v128.load offset=64 (local.get $cBase))))
      (else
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
        (local.set $g00 (v128.load (i32x4.extract_lane 0 (local.get $hv))))
        (local.set $g10 (v128.load (i32x4.extract_lane 1 (local.get $hv))))
        (local.set $g01 (v128.load (i32x4.extract_lane 2 (local.get $hv))))
        (local.set $g11 (v128.load (i32x4.extract_lane 3 (local.get $hv))))
        (local.set $gx0 (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $g00) (local.get $g01)))
        (local.set $gy0 (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $g00) (local.get $g01)))
        (local.set $gx1 (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $g10) (local.get $g11)))
        (local.set $gy1 (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $g10) (local.get $g11)))
        (i32.store (local.get $cBase) (local.get $fxI))
        (i32.store offset=4 (local.get $cBase) (local.get $x1I))
        (i32.store offset=8 (local.get $cBase) (local.get $fyI))
        (i32.store offset=12 (local.get $cBase) (local.get $y1I))
        (v128.store offset=16 (local.get $cBase) (local.get $gx0))
        (v128.store offset=32 (local.get $cBase) (local.get $gy0))
        (v128.store offset=48 (local.get $cBase) (local.get $gx1))
        (v128.store offset=64 (local.get $cBase) (local.get $gy1))))

    (local.set $tysy (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (local.get $sy)))
    (local.set $d0 (f64x2.add (f64x2.mul (local.get $gx0) (f64x2.splat (local.get $tx))) (f64x2.mul (local.get $gy0) (local.get $tysy))))
    (local.set $d1 (f64x2.add (f64x2.mul (local.get $gx1) (f64x2.splat (local.get $sx))) (f64x2.mul (local.get $gy1) (local.get $tysy))))
    (local.set $ab (f64x2.add (local.get $d0) (f64x2.mul (f64x2.splat (local.get $u)) (f64x2.sub (local.get $d1) (local.get $d0)))))
    (f64.add (f64x2.extract_lane 0 (local.get $ab)) (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (f64x2.extract_lane 0 (local.get $ab))))))

  ;; Single-field scalar fbm2 over octaves [startOct, endOct) matching packages/noise/src/fractal.ts bit-for-bit.
  (func $evalFbm
    (param $h0Base i32)
    (param $x f64)
    (param $y f64)
    (param $px f64)
    (param $gain f64)
    (param $startOct i32)
    (param $endOct i32)
    (param $norm f64)
    (result f64)

    (local $amp f64)
    (local $oct i32)
    (local $fx f64)
    (local $fy f64)
    (local $tx f64)
    (local $ty f64)
    (local $x1 f64)
    (local $y1 f64)
    (local $sum f64)
    (local $n f64)

    (local.set $x (call $wrapPos (local.get $x) (local.get $px)))
    (local.set $amp (f64.const 1.0))
    (local.set $oct (i32.const 0))
    (block $skipDone
      (loop $skipLp
        (br_if $skipDone (i32.ge_s (local.get $oct) (local.get $startOct)))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $x (f64.mul (local.get $x) (f64.const 2.0)))
        (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $skipLp)))

    (local.set $sum (f64.const 0.0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $endOct)))
        (local.set $fx (f64.floor (local.get $x)))
        (local.set $fy (f64.floor (local.get $y)))
        (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
        (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
        (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
        (if (f64.eq (local.get $x1) (local.get $px))
          (then (local.set $x1 (f64.const 0.0))))
        (local.set $y1 (f64.add (local.get $fy) (f64.const 1.0)))

        (local.set $n
          (call $octSample
            (i32.add (local.get $h0Base) (i32.shl (local.get $oct) (i32.const 2)))
            (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx)))
            (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))
            (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy)))
            (i32.wrap_i64 (i64.trunc_f64_s (local.get $y1)))
            (local.get $tx)
            (local.get $ty)
            (f64.sub (local.get $tx) (f64.const 1.0))
            (f64.sub (local.get $ty) (f64.const 1.0))
            (call $fade (local.get $tx))
            (call $fade (local.get $ty))))

        (local.set $sum (f64.add (local.get $sum) (f64.mul (local.get $amp) (local.get $n))))
        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $x (f64.mul (local.get $x) (f64.const 2.0)))
        (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp)))

    (call $clampUnit (f64.div (local.get $sum) (local.get $norm))))

  ;; Fused `(1 - ridgeW) * fbm + ridgeW * ridged` sharing cell floor/fade/wrap per octave.
  (func $evalLocalPair
    (param $x f64)
    (param $y f64)
    (param $px f64)
    (param $startOct i32)
    (param $endOct i32)
    (param $norm f64)
    (param $ridgeW f64)
    (result f64)

    (local $amp f64)
    (local $oct i32)
    (local $fx f64)
    (local $fy f64)
    (local $tx f64)
    (local $ty f64)
    (local $sx f64)
    (local $sy f64)
    (local $u f64)
    (local $v f64)
    (local $x1 f64)
    (local $y1 f64)
    (local $fxI i32)
    (local $x1I i32)
    (local $fyI i32)
    (local $y1I i32)
    (local $sumFbm f64)
    (local $sumRidged f64)
    (local $n f64)
    (local $r f64)
    (local $octOff i32)

    (local.set $x (call $wrapPos (local.get $x) (local.get $px)))
    (local.set $amp (f64.const 1.0))
    (local.set $oct (i32.const 0))
    (block $skipDone
      (loop $skipLp
        (br_if $skipDone (i32.ge_s (local.get $oct) (local.get $startOct)))
        (local.set $amp (f64.mul (local.get $amp) (f64.const 0.54)))
        (local.set $x (f64.mul (local.get $x) (f64.const 2.0)))
        (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $skipLp)))

    (local.set $sumFbm (f64.const 0.0))
    (local.set $sumRidged (f64.const 0.0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $endOct)))
        (local.set $fx (f64.floor (local.get $x)))
        (local.set $fy (f64.floor (local.get $y)))
        (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
        (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
        (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
        (if (f64.eq (local.get $x1) (local.get $px))
          (then (local.set $x1 (f64.const 0.0))))
        (local.set $y1 (f64.add (local.get $fy) (f64.const 1.0)))
        (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
        (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
        (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
        (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $y1))))
        (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
        (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
        (local.set $u (call $fade (local.get $tx)))
        (local.set $v (call $fade (local.get $ty)))

        (local.set $octOff (i32.shl (local.get $oct) (i32.const 2)))
        (local.set $n
          (call $octSample
            (i32.add (i32.const 4112) (local.get $octOff))
            (local.get $fxI) (local.get $x1I) (local.get $fyI) (local.get $y1I)
            (local.get $tx) (local.get $ty) (local.get $sx) (local.get $sy) (local.get $u) (local.get $v)))
        (local.set $sumFbm (f64.add (local.get $sumFbm) (f64.mul (local.get $amp) (local.get $n))))

        (local.set $n
          (call $octSample
            (i32.add (i32.const 4176) (local.get $octOff))
            (local.get $fxI) (local.get $x1I) (local.get $fyI) (local.get $y1I)
            (local.get $tx) (local.get $ty) (local.get $sx) (local.get $sy) (local.get $u) (local.get $v)))
        (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
        (local.set $sumRidged
          (f64.add
            (local.get $sumRidged)
            (f64.mul (local.get $amp) (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))))

        (local.set $amp (f64.mul (local.get $amp) (f64.const 0.54)))
        (local.set $x (f64.mul (local.get $x) (f64.const 2.0)))
        (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp)))

    (f64.add
      (f64.mul (f64.sub (f64.const 1.0) (local.get $ridgeW)) (call $clampUnit (f64.div (local.get $sumFbm) (local.get $norm))))
      (f64.mul (local.get $ridgeW) (call $clampUnit (f64.div (local.get $sumRidged) (local.get $norm))))))

  (func $evalLocalWeighted
    (param $x f64)
    (param $y f64)
    (param $localPeriodS f64)
    (param $startOct i32)
    (param $endOct i32)
    (param $localNorm f64)
    (param $ridgeW f64)
    (result f64)
    (if (f64.gt (local.get $ridgeW) (f64.const 0.0))
      (then
        (return
          (call $evalLocalPair
            (local.get $x) (local.get $y) (local.get $localPeriodS)
            (local.get $startOct) (local.get $endOct) (local.get $localNorm) (local.get $ridgeW)))))
    (call $evalFbm
      (i32.const 4112) (local.get $x) (local.get $y) (local.get $localPeriodS) (f64.const 0.54)
      (local.get $startOct) (local.get $endOct) (local.get $localNorm)))

  ;; Evaluate `evalBaseHeightNormalised(ctx, ts0, s, u, octaveEnd)` bit-for-bit (0-ULP).
  (func $evalBaseHeight (export "evalBaseHeight")
    (param $ts0 f64)
    (param $s f64)
    (param $u f64)
    (param $octaveEnd i32)
    (result f64)

    (local $tilePosS f64)
    (local $sNorm f64)
    (local $uNorm f64)
    (local $uAbs f64)
    (local $builderPeriodS f64)
    (local $uAbsSmooth f64)
    (local $yB f64)
    (local $builderRaw f64)
    (local $macroH f64)
    (local $rimT f64)
    (local $rimS f64)
    (local $rimScale f64)
    (local $xL f64)
    (local $yL f64)
    (local $localPeriodS f64)
    (local $localNorm f64)
    (local $amp f64)
    (local $ridgeW f64)
    (local $baseH f64)
    (local $terraceDelta f64)
    (local $i i32)
    (local $pCount i32)
    (local $stOff i32)
    (local $step f64)
    (local $w f64)

    (local.set $tilePosS (f64.add (local.get $ts0) (f64.mul (local.get $s) (f64.const 0.015625))))
    (local.set $sNorm (f64.mul (local.get $tilePosS) (f64.load offset=6824 (i32.const 0))))
    (if (f64.ge (local.get $sNorm) (f64.const 1.0))
      (then (local.set $sNorm (f64.const 0.0))))
    (local.set $uNorm (f64.mul (local.get $u) (f64.load offset=6832 (i32.const 0))))
    (local.set $uAbs (f64.abs (local.get $uNorm)))

    ;; Layer 1: builder layout (fbm2 3 octaves, gain 0.5, norm 1.75) + bands.
    (local.set $builderPeriodS (f64.load offset=6784 (i32.const 0)))
    (local.set $uAbsSmooth (f64.sqrt (f64.add (f64.mul (local.get $uNorm) (local.get $uNorm)) (f64.const 0.0025))))
    (local.set $yB (f64.mul (f64.add (local.get $uAbsSmooth) (f64.mul (f64.load offset=6792 (i32.const 0)) (local.get $uNorm))) (f64.const 2.0)))
    (local.set $builderRaw
      (f64.add
        (call $evalFbm
          (i32.const 4096)
          (f64.mul (local.get $sNorm) (local.get $builderPeriodS))
          (local.get $yB)
          (local.get $builderPeriodS)
          (f64.const 0.5) (i32.const 0) (i32.const 3) (f64.const 1.75))
        (f64.mul
          (call $dcos (f64.add (f64.mul (local.get $uAbsSmooth) (f64.const 6.283185307179586)) (f64.load offset=6800 (i32.const 0))))
          (f64.load offset=6808 (i32.const 0)))))

    (local.set $macroH
      (f64.mul (f64.sub (local.get $builderRaw) (f64.load offset=6816 (i32.const 0))) (f64.const 900.0)))

    ;; Layer 3: rim spill mountains (evalRimScale exact smoothstep(0.78, 1.0, uAbs)^2).
    (if (f64.gt (local.get $uAbs) (f64.const 0.78))
      (then
        (local.set $rimT (f64.div (f64.sub (local.get $uAbs) (f64.const 0.78)) (f64.sub (f64.const 1.0) (f64.const 0.78))))
        (if (f64.lt (local.get $rimT) (f64.const 0.0))
          (then (local.set $rimT (f64.const 0.0))))
        (if (f64.gt (local.get $rimT) (f64.const 1.0))
          (then (local.set $rimT (f64.const 1.0))))
        (local.set $rimS
          (f64.mul (f64.mul (local.get $rimT) (local.get $rimT)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $rimT)))))
        (local.set $rimScale (f64.mul (local.get $rimS) (local.get $rimS)))
        (local.set $macroH
          (f64.add
            (local.get $macroH)
            (f64.mul
              (local.get $rimScale)
              (f64.add (f64.const 2600.0) (f64.mul (f64.const 600.0) (call $clampUnit (local.get $builderRaw)))))))))

    (if (i32.le_s (local.get $octaveEnd) (i32.const 0))
      (then (return (local.get $macroH))))

    ;; Layer 2: Province blend.
    (call $evalProvince (local.get $sNorm) (local.get $uNorm))
    (local.set $amp (global.get $pAmp))
    (local.set $ridgeW (global.get $pRidgeW))

    ;; Layer 4: Local terrain coordinates.
    (local.set $localPeriodS (f64.load offset=6840 (i32.const 0)))
    (local.set $localNorm (f64.load offset=6848 (i32.const 0)))
    (local.set $xL (f64.mul (local.get $tilePosS) (f64.const 0.015625)))
    (if (f64.ge (local.get $xL) (local.get $localPeriodS))
      (then (local.set $xL (f64.const 0.0))))
    (local.set $yL (f64.mul (local.get $u) (f64.const 0.000244140625)))

    (if (i32.eqz (global.get $hasTerrace))
      (then
        (return
          (f64.add
            (local.get $macroH)
            (f64.mul
              (local.get $amp)
              (call $evalLocalWeighted
                (local.get $xL) (local.get $yL) (local.get $localPeriodS)
                (i32.const 0) (local.get $octaveEnd) (local.get $localNorm) (local.get $ridgeW)))))))

    ;; Terraced provinces: apply sinusoidal terrace only to coarse octave-0 base.
    (local.set $baseH
      (f64.add
        (local.get $macroH)
        (f64.mul
          (local.get $amp)
          (call $evalLocalWeighted
            (local.get $xL) (local.get $yL) (local.get $localPeriodS)
            (i32.const 0) (i32.const 1) (local.get $localNorm) (local.get $ridgeW)))))

    (local.set $terraceDelta (f64.const 0.0))
    (local.set $pCount (global.get $pCount))
    (local.set $i (i32.const 0))
    (block $tDone
      (loop $tLp
        (br_if $tDone (i32.ge_s (local.get $i) (local.get $pCount)))
        (local.set $stOff (i32.shl (i32.load offset=6728 (i32.shl (local.get $i) (i32.const 2))) (i32.const 3)))
        (local.set $step (f64.load offset=5776 (local.get $stOff)))
        (if (f64.gt (local.get $step) (f64.const 0.0))
          (then
            (local.set $w (f64.load offset=6656 (i32.shl (local.get $i) (i32.const 3))))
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

    (if (i32.le_s (local.get $octaveEnd) (i32.const 1))
      (then (return (f64.add (local.get $baseH) (local.get $terraceDelta)))))

    (f64.add
      (f64.add (local.get $baseH) (local.get $terraceDelta))
      (f64.mul
        (local.get $amp)
        (call $evalLocalWeighted
          (local.get $xL) (local.get $yL) (local.get $localPeriodS)
          (i32.const 1) (local.get $octaveEnd) (local.get $localNorm) (local.get $ridgeW)))))

  ;; Evaluate up to 1024 batched `(BATCH_TS0[i], BATCH_S[i], BATCH_U[i])` points into `BATCH_OUT[i]`.
  (func (export "evalBaseHeightBatch")
    (param $count i32)
    (param $octaveEnd i32)
    (local $i i32)
    (local $off i32)
    (if (i32.gt_s (local.get $count) (i32.const 1024))
      (then (local.set $count (i32.const 1024))))
    (block $bDone
      (loop $bLp
        (br_if $bDone (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $off (i32.shl (local.get $i) (i32.const 3)))
        (f64.store offset=34816 (local.get $off)
          (call $evalBaseHeight
            (f64.load offset=10240 (local.get $off))
            (f64.load offset=18432 (local.get $off))
            (f64.load offset=26624 (local.get $off))
            (local.get $octaveEnd)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $bLp))))
)

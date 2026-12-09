;; Hand-written WebAssembly Text (WAT) whole-ring overview row-chunk kernel
;; for @arcward/worldgen (issue #1203; decision 2026-12-09-wat-wasm-for-hot-algorithms).
;;
;; Strictly <= 4,096 bytes compiled so `new WebAssembly.Module(bytes)` compiles synchronously
;; on main threads, Web Workers, and Node without async public APIs.
;; Zero external imports; 2 pages (128 KiB) linear memory.
;;
;; Key bit-exact (0 ULP) accelerations over per-texel scalar `sampleCoarse`:
;;   1. Zero per-texel JS heap allocations (eliminates ~1.05M objects/arrays on 16384x32).
;;   2. Row-hoisted builder terms (`yB`, `bands`, `rimScale`, `rimSlope`, `snowLineM`, `yP`)
;;      and per-octave row floor/quintic-v computed once per row chunk.
;;   3. Register-cached builder gradient cells across contiguous same-cell texel spans.
;;   4. Province 9-cell (ix, iy) Voronoi site cache across contiguous texels in a row.
;;   5. Exact JS `Math.round(clamp(c, 0, 1) * 255)` RGBA8 packing directly into linear memory.
;;
;; Memory layout (2 pages = 131,072 bytes, max chunk = 4,096 texels):
;;   0      ..   2047 : GX[256] (f64)
;;   2048   ..   4095 : GY[256] (f64)
;;   4096   ..   4111 : OCT_H0_BUILDER[4] (i32)
;;   4112   ..   4623 : PROV_CDF[64] (f64)
;;   4624   ..   4751 : MAT_BASE_R[16] (f64)
;;   4752   ..   4879 : MAT_BASE_G[16] (f64)
;;   4880   ..   5007 : MAT_BASE_B[16] (f64)
;;   5120   ..   5191 : PROV_SX[9] (f64)
;;   5192   ..   5263 : PROV_SY[9] (f64)
;;   5264   ..   5335 : PROV_D2[9] (f64)
;;   5336   ..   5371 : PROV_ST[9] (i32)
;;   5376   ..   5447 : PROV_W[9] (f64)
;;   5448   ..   5483 : PROV_SI[9] (i32)
;;   8192   ..  16383 : STYLE_OFF_R[64 * 16] (f64)
;;   16384  ..  24575 : STYLE_OFF_G[64 * 16] (f64)
;;   24576  ..  32767 : STYLE_OFF_B[64 * 16] (f64)
;;   32768  ..  65535 : SCR_X[4096] (f64)
;;   65536  ..  98303 : SCR_FBM[4096] (f64)
;;   98304  .. 114687 : OUT_HEIGHTS[4096] (f32)
;;   114688 .. 131071 : OUT_ALBEDO[4096 * 4] (u8, RGBA8)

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

  ;; Exact JS `Math.round(clamp(v, 0, 1) * 255)` for finite v (ties round toward +inf).
  (func $packChannel (param $v f64) (result i32)
    (local $scaled f64)
    (local $f f64)
    (if (f64.le (local.get $v) (f64.const 0.0))
      (then (return (i32.const 0))))
    (if (f64.ge (local.get $v) (f64.const 1.0))
      (then (return (i32.const 255))))
    (local.set $scaled (f64.mul (local.get $v) (f64.const 255.0)))
    (local.set $f (f64.floor (local.get $scaled)))
    (i32.trunc_f64_u
      (select
        (f64.add (local.get $f) (f64.const 1.0))
        (local.get $f)
        (f64.ge (f64.sub (local.get $scaled) (local.get $f)) (f64.const 0.5)))))

  ;; Exact periodic wrap into [0, period) when period > 0.
  (func $wrapPos (param $x f64) (param $period f64) (result f64)
    (local $r f64)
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
        (if (f64.lt (local.get $u) (f64.load offset=4112 (i32.shl (local.get $i) (i32.const 3))))
          (then (return (local.get $i))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)))
    (local.get $lim))

  ;; Generate one row chunk `[xStart, xStart + chunkLen)` (chunkLen <= 4096) of an overview row
  ;; into OUT_HEIGHTS[0..chunkLen-1] (f32) and OUT_ALBEDO[0..chunkLen*4-1] (RGBA8 u8),
  ;; matching `sampleCoarse` + `generateOverview` bit-for-bit.
  (func (export "fillOverviewRowChunk")
    (param $xStart i32)
    (param $chunkLen i32)
    (param $widthF f64)
    (param $builderPeriodS f64)
    (param $builderSeaOffset f64)
    (param $yB f64)
    (param $bands f64)
    (param $rimScale f64)
    (param $rimSlope f64)
    (param $snowLineM f64)
    (param $yP f64)
    (param $provincePeriodS i32)
    (param $provinceSeed i32)
    (param $styleCount i32)
    (param $waterLevelM f64)
    (param $foundationBandM f64)
    (param $idWater i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idRock i32)
    (param $idSnow i32)
    (param $idFoundation i32)

    (local $k i32)
    (local $kOff i32)
    (local $oct i32)
    (local $amp f64)
    (local $px f64)
    (local $y f64)
    (local $fy f64)
    (local $ty f64)
    (local $sy f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $v f64)
    (local $h0 i32)
    (local $prevFx i32)
    (local $x f64)
    (local $fx f64)
    (local $fxI i32)
    (local $x1 f64)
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
    (local $tx f64)
    (local $sx f64)
    (local $u f64)
    (local $d00 f64)
    (local $d10 f64)
    (local $d01 f64)
    (local $d11 f64)
    (local $a f64)
    (local $b f64)
    (local $n f64)
    (local $sNorm f64)
    (local $builderRaw f64)
    (local $heightM f64)
    (local $matId i32)
    (local $isWater i32)
    (local $periodF f64)
    (local $xP f64)
    (local $ix i32)
    (local $iy i32)
    (local $prevIx i32)
    (local $pSeedH0 i32)
    (local $dy i32)
    (local $dx i32)
    (local $cx i32)
    (local $cy i32)
    (local $wx i32)
    (local $j i32)
    (local $jOff i32)
    (local $h i32)
    (local $d2Min f64)
    (local $bestK i32)
    (local $ddx f64)
    (local $ddy f64)
    (local $d2 f64)
    (local $dMin f64)
    (local $dMax f64)
    (local $d2Max f64)
    (local $d f64)
    (local $diff f64)
    (local $t f64)
    (local $w f64)
    (local $sumW f64)
    (local $invSumW f64)
    (local $count i32)
    (local $dr f64)
    (local $dg f64)
    (local $db f64)
    (local $tblOff i32)
    (local $matOff i32)
    (local $aOff i32)

    ;; 1. Seed SCR_X[0..chunkLen-1] with wrapped octave-0 builder X coords.
    (local.set $k (i32.const 0))
    (block $seedDone
      (loop $seedLp
        (br_if $seedDone (i32.ge_s (local.get $k) (local.get $chunkLen)))
        (local.set $sNorm
          (f64.div
            (f64.add (f64.convert_i32_s (i32.add (local.get $xStart) (local.get $k))) (f64.const 0.5))
            (local.get $widthF)))
        (if (f64.ge (local.get $sNorm) (f64.const 1.0))
          (then (local.set $sNorm (f64.const 0.0))))
        (f64.store offset=32768 (i32.shl (local.get $k) (i32.const 3))
          (call $wrapPos (f64.mul (local.get $sNorm) (local.get $builderPeriodS)) (local.get $builderPeriodS)))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $seedLp)))

    ;; 2. 3-octave periodic builder fbm2 over [0..chunkLen-1] with row-hoisted Y & cached X cell gradients.
    (local.set $amp (f64.const 1.0))
    (local.set $px (local.get $builderPeriodS))
    (local.set $y (local.get $yB))
    (local.set $oct (i32.const 0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (i32.const 3)))
        (local.set $fy (f64.floor (local.get $y)))
        (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
        (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
        (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
        (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
        (local.set $v (call $fade (local.get $ty)))
        (local.set $h0 (i32.load offset=4096 (i32.shl (local.get $oct) (i32.const 2))))
        (local.set $prevFx (i32.const -2147483648))

        (local.set $k (i32.const 0))
        (block $fDone
          (loop $fLp
            (br_if $fDone (i32.ge_s (local.get $k) (local.get $chunkLen)))
            (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
            (local.set $x (f64.load offset=32768 (local.get $kOff)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
            (if (i32.ne (local.get $fxI) (local.get $prevFx))
              (then
                (local.set $prevFx (local.get $fxI))
                (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
                (if (f64.eq (local.get $x1) (local.get $px))
                  (then (local.set $x1 (f64.const 0.0))))
                (local.set $hx0 (call $hashLane (local.get $h0) (local.get $fxI)))
                (local.set $hx1 (call $hashLane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))))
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

            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
            (local.set $u (call $fade (local.get $tx)))
            (local.set $d00 (f64.add (f64.mul (local.get $gx00) (local.get $tx)) (local.get $gy00Ty)))
            (local.set $d10 (f64.add (f64.mul (local.get $gx10) (local.get $sx)) (local.get $gy10Ty)))
            (local.set $d01 (f64.add (f64.mul (local.get $gx01) (local.get $tx)) (local.get $gy01Sy)))
            (local.set $d11 (f64.add (f64.mul (local.get $gx11) (local.get $sx)) (local.get $gy11Sy)))
            (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
            (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
            (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))

            (f64.store offset=65536 (local.get $kOff)
              (f64.add
                (if (result f64) (i32.eqz (local.get $oct))
                  (then (f64.const 0.0))
                  (else (f64.load offset=65536 (local.get $kOff))))
                (f64.mul (local.get $amp) (local.get $n))))
            (f64.store offset=32768 (local.get $kOff) (f64.mul (local.get $x) (f64.const 2.0)))

            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $fLp)))

        (local.set $amp (f64.mul (local.get $amp) (f64.const 0.5)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp)))

    ;; 3. Height + material classification + province Voronoi blend (cached by ix) + RGBA8 pack.
    (local.set $periodF (f64.convert_i32_s (local.get $provincePeriodS)))
    (local.set $iy (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $yP)))))
    (local.set $prevIx (i32.const -2147483648))
    (local.set $pSeedH0 (i32.add (local.get $provinceSeed) (i32.const 374761401)))

    (local.set $k (i32.const 0))
    (block $oDone
      (loop $oLp
        (br_if $oDone (i32.ge_s (local.get $k) (local.get $chunkLen)))
        (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))

        (local.set $builderRaw
          (f64.add
            (call $clampUnit (f64.div (f64.load offset=65536 (local.get $kOff)) (f64.const 1.75)))
            (local.get $bands)))
        (local.set $heightM
          (f64.mul (f64.sub (local.get $builderRaw) (local.get $builderSeaOffset)) (f64.const 900.0)))
        (if (f64.ne (local.get $rimScale) (f64.const 0.0))
          (then
            (local.set $heightM
              (f64.add
                (local.get $heightM)
                (f64.mul
                  (local.get $rimScale)
                  (f64.add (f64.const 2600.0) (f64.mul (f64.const 600.0) (call $clampUnit (local.get $builderRaw)))))))))
        (f32.store offset=98304 (i32.shl (local.get $k) (i32.const 2)) (f32.demote_f64 (local.get $heightM)))

        ;; Classify material matching classifyMaterialAtSnowLine(ctx, heightM, rimSlope, snowLineM).
        (local.set $isWater (f64.le (local.get $heightM) (local.get $waterLevelM)))
        (if (local.get $isWater)
          (then (local.set $matId (local.get $idWater)))
          (else
            (if (i32.and
                  (i32.and (f64.gt (local.get $foundationBandM) (f64.const 0.0)) (f64.le (local.get $heightM) (local.get $foundationBandM)))
                  (i32.or (f64.lt (local.get $rimSlope) (f64.const 0.05)) (f64.gt (local.get $rimSlope) (f64.const 1.4))))
              (then (local.set $matId (local.get $idFoundation)))
              (else
                (if (i32.and (f64.ge (local.get $heightM) (local.get $snowLineM)) (f64.lt (local.get $rimSlope) (f64.const 1.15)))
                  (then (local.set $matId (local.get $idSnow)))
                  (else
                    (if (i32.or (f64.ge (local.get $rimSlope) (f64.const 0.55)) (f64.ge (local.get $heightM) (f64.const 700.0)))
                      (then (local.set $matId (local.get $idRock)))
                      (else
                        (if (i32.and (f64.le (local.get $heightM) (f64.const 18.0)) (f64.lt (local.get $rimSlope) (f64.const 0.35)))
                          (then (local.set $matId (local.get $idSand)))
                          (else (local.set $matId (local.get $idGrass))))))))))))

        ;; Province 9-cell Voronoi blend with row-local ix cache (iy is constant across row).
        (local.set $sNorm
          (f64.div
            (f64.add (f64.convert_i32_s (i32.add (local.get $xStart) (local.get $k))) (f64.const 0.5))
            (local.get $widthF)))
        (if (f64.ge (local.get $sNorm) (f64.const 1.0))
          (then (local.set $sNorm (f64.const 0.0))))
        (local.set $xP (f64.mul (local.get $sNorm) (local.get $periodF)))
        (if (f64.ge (local.get $xP) (local.get $periodF))
          (then (local.set $xP (f64.const 0.0))))
        (local.set $ix (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $xP)))))

        (if (i32.ne (local.get $ix) (local.get $prevIx))
          (then
            (if (i32.and
                  (i32.ne (local.get $prevIx) (i32.const -2147483648))
                  (i32.eq (local.get $ix) (i32.add (local.get $prevIx) (i32.const 1))))
              (then
                ;; Horizontal 1-cell slide: shift columns (1,2) -> (0,1) and hash only dx = +1 (3 cells vs 9).
                (local.set $prevIx (local.get $ix))
                (local.set $cx (i32.add (local.get $ix) (i32.const 1)))
                (local.set $wx (local.get $cx))
                (if (i32.lt_s (local.get $wx) (i32.const 0))
                  (then (local.set $wx (i32.add (local.get $wx) (local.get $provincePeriodS))))
                  (else
                    (if (i32.ge_s (local.get $wx) (local.get $provincePeriodS))
                      (then (local.set $wx (i32.sub (local.get $wx) (local.get $provincePeriodS)))))))
                (local.set $hx0 (call $hashLane (local.get $pSeedH0) (local.get $wx)))
                (local.set $dy (i32.const -1))
                (local.set $j (i32.const 0))
                (block $sDone
                  (loop $sLp
                    (br_if $sDone (i32.gt_s (local.get $dy) (i32.const 1)))
                    (local.set $jOff (i32.shl (local.get $j) (i32.const 3)))
                    (f64.store offset=5120 (local.get $jOff) (f64.load offset=5128 (local.get $jOff)))
                    (f64.store offset=5128 (local.get $jOff) (f64.load offset=5136 (local.get $jOff)))
                    (f64.store offset=5192 (local.get $jOff) (f64.load offset=5200 (local.get $jOff)))
                    (f64.store offset=5200 (local.get $jOff) (f64.load offset=5208 (local.get $jOff)))
                    (local.set $aOff (i32.shl (local.get $j) (i32.const 2)))
                    (i32.store offset=5336 (local.get $aOff) (i32.load offset=5340 (local.get $aOff)))
                    (i32.store offset=5340 (local.get $aOff) (i32.load offset=5344 (local.get $aOff)))

                    (local.set $cy (i32.add (local.get $iy) (local.get $dy)))
                    (local.set $h (call $hashY (local.get $hx0) (local.get $cy)))
                    (f64.store offset=5136 (local.get $jOff)
                      (f64.add
                        (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25))
                        (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (f64.const 0.00048828125))))
                    (f64.store offset=5208 (local.get $jOff)
                      (f64.add
                        (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
                        (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (f64.const 0.00048828125))))
                    (i32.store offset=5344 (local.get $aOff)
                      (call $pickStyle
                        (local.get $styleCount)
                        (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 20))) (f64.const 0.000244140625))))
                    (local.set $j (i32.add (local.get $j) (i32.const 3)))
                    (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
                    (br $sLp))))
              (else
                (local.set $prevIx (local.get $ix))
                (local.set $j (i32.const 0))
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
                        (local.set $jOff (i32.shl (local.get $j) (i32.const 3)))
                        (f64.store offset=5120 (local.get $jOff)
                          (f64.add
                            (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25))
                            (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (f64.const 0.00048828125))))
                        (f64.store offset=5192 (local.get $jOff)
                          (f64.add
                            (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
                            (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (f64.const 0.00048828125))))
                        (i32.store offset=5336 (i32.shl (local.get $j) (i32.const 2))
                          (call $pickStyle
                            (local.get $styleCount)
                            (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h) (i32.const 20))) (f64.const 0.000244140625))))
                        (local.set $j (i32.add (local.get $j) (i32.const 1)))
                        (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
                        (br $dxLp)))
                    (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
                    (br $dyLp)))))))

        (local.set $d2Min (f64.const inf))
        (local.set $bestK (i32.const 0))
        (local.set $j (i32.const 0))
        (block $dDone
          (loop $dLp
            (br_if $dDone (i32.ge_s (local.get $j) (i32.const 9)))
            (local.set $jOff (i32.shl (local.get $j) (i32.const 3)))
            (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=5120 (local.get $jOff))))
            (local.set $ddy (f64.sub (local.get $yP) (f64.load offset=5192 (local.get $jOff))))
            (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.mul (local.get $ddy) (local.get $ddy))))
            (f64.store offset=5264 (local.get $jOff) (local.get $d2))
            (if (f64.lt (local.get $d2) (local.get $d2Min))
              (then
                (local.set $d2Min (local.get $d2))
                (local.set $bestK (local.get $j))))
            (local.set $j (i32.add (local.get $j) (i32.const 1)))
            (br $dLp)))

        (local.set $dMin (f64.sqrt (local.get $d2Min)))
        (local.set $dMax (f64.add (local.get $dMin) (f64.const 0.18)))
        (local.set $d2Max (f64.mul (local.get $dMax) (local.get $dMax)))
        (local.set $sumW (f64.const 0.0))
        (local.set $count (i32.const 0))
        (local.set $j (i32.const 0))
        (block $wDone
          (loop $wLp
            (br_if $wDone (i32.ge_s (local.get $j) (i32.const 9)))
            (local.set $d2 (f64.load offset=5264 (i32.shl (local.get $j) (i32.const 3))))
            (if (f64.lt (local.get $d2) (local.get $d2Max))
              (then
                (local.set $d (select (local.get $dMin) (f64.sqrt (local.get $d2)) (i32.eq (local.get $j) (local.get $bestK))))
                (local.set $diff (f64.sub (local.get $d) (local.get $dMin)))
                (if (f64.lt (local.get $diff) (f64.const 0.18))
                  (then
                    (local.set $t (f64.sub (f64.const 1.0) (f64.mul (local.get $diff) (f64.const 5.555555555555555))))
                    (local.set $w (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))
                    (f64.store offset=5376 (i32.shl (local.get $count) (i32.const 3)) (local.get $w))
                    (i32.store offset=5448 (i32.shl (local.get $count) (i32.const 2))
                      (i32.load offset=5336 (i32.shl (local.get $j) (i32.const 2))))
                    (local.set $sumW (f64.add (local.get $sumW) (local.get $w)))
                    (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
            (local.set $j (i32.add (local.get $j) (i32.const 1)))
            (br $wLp)))

        (local.set $invSumW (f64.div (f64.const 1.0) (local.get $sumW)))
        (local.set $dr (f64.const 0.0))
        (local.set $dg (f64.const 0.0))
        (local.set $db (f64.const 0.0))
        (local.set $j (i32.const 0))
        (block $cDone
          (loop $cLp
            (br_if $cDone (i32.ge_s (local.get $j) (local.get $count)))
            (local.set $w (f64.mul (f64.load offset=5376 (i32.shl (local.get $j) (i32.const 3))) (local.get $invSumW)))
            (local.set $tblOff
              (i32.shl
                (i32.or
                  (i32.shl (i32.load offset=5448 (i32.shl (local.get $j) (i32.const 2))) (i32.const 4))
                  (local.get $matId))
                (i32.const 3)))
            (local.set $dr (f64.add (local.get $dr) (f64.mul (local.get $w) (f64.load offset=8192 (local.get $tblOff)))))
            (local.set $dg (f64.add (local.get $dg) (f64.mul (local.get $w) (f64.load offset=16384 (local.get $tblOff)))))
            (local.set $db (f64.add (local.get $db) (f64.mul (local.get $w) (f64.load offset=24576 (local.get $tblOff)))))
            (local.set $j (i32.add (local.get $j) (i32.const 1)))
            (br $cLp)))

        (local.set $matOff (i32.shl (local.get $matId) (i32.const 3)))
        (local.set $aOff (i32.shl (local.get $k) (i32.const 2)))
        (i32.store8 offset=114688 (local.get $aOff)
          (call $packChannel (f64.add (f64.load offset=4624 (local.get $matOff)) (local.get $dr))))
        (i32.store8 offset=114689 (local.get $aOff)
          (call $packChannel (f64.add (f64.load offset=4752 (local.get $matOff)) (local.get $dg))))
        (i32.store8 offset=114690 (local.get $aOff)
          (call $packChannel (f64.add (f64.load offset=4880 (local.get $matOff)) (local.get $db))))
        (i32.store8 offset=114691 (local.get $aOff)
          (select (i32.const 255) (i32.const 0) (local.get $isWater)))

        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $oLp))))
)

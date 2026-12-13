;; Hand-written WebAssembly Text (WAT) whole-ring overview row-chunk kernel
;; for @arcward/worldgen (issue #1203; decision 2026-12-09-wat-wasm-for-hot-algorithms).
;;
;; Strictly <= 4,096 bytes compiled so `new WebAssembly.Module(bytes)` compiles synchronously
;; on main threads, Web Workers, and Node without async public APIs.
;; Zero external imports; 2 static pages (128 KiB) linear memory.
;;
;; Key bit-exact (0 ULP) accelerations over per-texel scalar `sampleCoarse`:
;;   1. Low-register-pressure 2-stage L1-resident chunk pipeline (`CHUNK_TEXELS = 2,048`, 64 KiB
;;      working set -> zero FP register spills on ARM64 / x86-64).
;;   2. Octave-0 `sNorm` caching (exact power-of-2 `invWidthF` multiply, falling back to `f64.div`
;;      for non-PoT widths) + inlined quintic fade + horizontal 1-cell gradient edge slide
;;      (`fxI == prevFx + 1` reuses right-edge gradients, 2x fewer hashes).
;;   3. Zero-copy 3-column Voronoi ring buffer (`slot0/slot1/slot2` register rotation), row-hoisted
;;      `COL_DDY2 = (yP - sy)^2`, and O(1) 4 KiB `PROV_STYLE_LUT[4096]` replacing CDF search.
;;   4. Exact triangle-inequality Voronoi skip (`safeFromX <= xP <= safeUntilX` inside same `ix`) +
;;      zero-`sqrt` single-site fast path emitting a single `u32` from `SINGLE_RGBA[st * 16 + matId]`.
;;   5. Exact row-major blend fallback + JS `Math.round(clamp(c, 0, 1) * 255)` RGBA8 packing in
;;      Voronoi blend zones for 0-ULP parity across all ring presets and non-PoT widths.
;;
;; Memory layout (2 pages = 131,072 bytes, max chunk = 2,048 texels to stay inside L1 cache):
;;   0      ..   2047 : GX[256] (f64)
;;   2048   ..   4095 : GY[256] (f64)
;;   4096   ..   4111 : OCT_H0_BUILDER[4] (i32)
;;   4112   ..   4239 : MAT_BASE_R[16] (f64)
;;   4240   ..   4367 : MAT_BASE_G[16] (f64)
;;   4368   ..   4495 : MAT_BASE_B[16] (f64)
;;   4608   ..   4679 : COL_SX[9] (f64, indexed slot*3 + r)
;;   4680   ..   4751 : COL_DDY2[9] (f64, indexed slot*3 + r)
;;   4824   ..   4859 : COL_ST[9] (i32, indexed slot*3 + r)
;;   4864   ..   4935 : PROV_W[9] (f64, blend-zone slow path)
;;   4936   ..   4971 : PROV_SI[9] (i32, blend-zone slow path)
;;   8192   ..  16383 : STYLE_OFF_R[64 * 16] (f64)
;;   16384  ..  24575 : STYLE_OFF_G[64 * 16] (f64)
;;   24576  ..  32767 : STYLE_OFF_B[64 * 16] (f64)
;;   32768  ..  36863 : PROV_STYLE_LUT[4096] (u8, O(1) style lookup for h >>> 20)
;;   36864  ..  40959 : SINGLE_RGBA[64 * 16] (u32, little-endian packed RGBA8)
;;   49152  ..  65535 : SCR_SNORM[2048] (f64)
;;   65536  ..  81919 : SCR_X[2048] (f64)
;;   81920  ..  98303 : SCR_FBM[2048] (f64)
;;   98304  .. 106495 : OUT_HEIGHTS[2048] (f32)
;;   106496 .. 114687 : OUT_ALBEDO[2048 * 4] (u8, RGBA8, 4-byte aligned)

(module
  (memory (export "mem") 2 2)

  ;; xxHash32 lane update matching packages/noise/src/hash.ts bit-for-bit.
  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17))
      (i32.const 668265263)))

  ;; xxHash32 final lane + avalanche (inlined lane) matching packages/noise/src/hash.ts bit-for-bit.
  (func $hashY (param $h i32) (param $y i32) (result i32)
    (local.set $h
      (i32.mul
        (i32.rotl
          (i32.add (local.get $h) (i32.mul (local.get $y) (i32.const -1028477379)))
          (i32.const 17))
        (i32.const 668265263)))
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

  ;; Fill one column slot (3 rows: dy = -1, 0, +1) of the 3-column Voronoi ring buffer.
  (func $fillProvCol
    (param $slotBase i32)
    (param $cx i32)
    (param $iy i32)
    (param $yP f64)
    (param $periodS i32)
    (param $pSeedH0 i32)

    (local $wx i32)
    (local $hx0 i32)
    (local $cxBase f64)
    (local $r i32)
    (local $cy i32)
    (local $h i32)
    (local $idx i32)
    (local $off8 i32)
    (local $sy f64)
    (local $ddy f64)

    (local.set $wx (local.get $cx))
    (if (i32.lt_s (local.get $wx) (i32.const 0))
      (then (local.set $wx (i32.add (local.get $wx) (local.get $periodS))))
      (else
        (if (i32.ge_s (local.get $wx) (local.get $periodS))
          (then (local.set $wx (i32.sub (local.get $wx) (local.get $periodS)))))))
    (local.set $hx0 (call $hashLane (local.get $pSeedH0) (local.get $wx)))
    (local.set $cxBase (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25)))

    (local.set $r (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $r) (i32.const 3)))
        (local.set $cy (i32.add (i32.sub (local.get $iy) (i32.const 1)) (local.get $r)))
        (local.set $h (call $hashY (local.get $hx0) (local.get $cy)))
        (local.set $idx (i32.add (local.get $slotBase) (local.get $r)))
        (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
        (f64.store offset=4608 (local.get $off8)
          (f64.add
            (local.get $cxBase)
            (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 1023))) (f64.const 0.00048828125))))
        (local.set $sy
          (f64.add
            (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
            (f64.mul (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 1023))) (f64.const 0.00048828125))))
        (local.set $ddy (f64.sub (local.get $yP) (local.get $sy)))
        (f64.store offset=4680 (local.get $off8) (f64.mul (local.get $ddy) (local.get $ddy)))
        (i32.store offset=4824 (i32.shl (local.get $idx) (i32.const 2))
          (i32.load8_u offset=32768 (i32.shr_u (local.get $h) (i32.const 20))))
        (local.set $r (i32.add (local.get $r) (i32.const 1)))
        (br $lp))))

  ;; Generate one row chunk `[xStart, xStart + chunkLen)` (chunkLen <= 2048) of an overview row
  ;; into OUT_HEIGHTS[0..chunkLen-1] (f32) and OUT_ALBEDO[0..chunkLen*4-1] (RGBA8 u8),
  ;; matching `sampleCoarse` + `generateOverview` bit-for-bit.
  ;; Pass `invWidthF = 1 / widthF` when `width` is a power of 2 (exact 0-ULP multiply), else `0.0`.
  (func (export "fillOverviewRowChunk")
    (param $xStart i32)
    (param $chunkLen i32)
    (param $widthF f64)
    (param $invWidthF f64)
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
    (local $useInvW i32)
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
    (local $slot0 i32)
    (local $slot1 i32)
    (local $slot2 i32)
    (local $tmpSlot i32)
    (local $safeFromX f64)
    (local $safeUntilX f64)
    (local $safeSt i32)
    (local $canSkipSpan i32)
    (local $stepX f64)
    (local $minSkipD2Diff f64)
    (local $r i32)
    (local $c i32)
    (local $slotBase i32)
    (local $idx i32)
    (local $off8 i32)
    (local $j i32)
    (local $d2Min f64)
    (local $d2Second f64)
    (local $bestIdx i32)
    (local $bestSt i32)
    (local $ddx f64)
    (local $d2 f64)
    (local $gap f64)
    (local $dMin f64)
    (local $dMax f64)
    (local $d2Max f64)
    (local $spanHalf f64)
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

    (if (i32.le_s (local.get $chunkLen) (i32.const 0))
      (then (return)))
    (if (i32.gt_s (local.get $chunkLen) (i32.const 2048))
      (then (local.set $chunkLen (i32.const 2048))))

    (local.set $useInvW (f64.ne (local.get $invWidthF) (f64.const 0.0)))

    ;; 1. Seed SCR_SNORM[k] & SCR_X[k] cleanly with hoisted PoT invWidthF check.
    (local.set $px (local.get $builderPeriodS))
    (local.set $k (i32.const 0))
    (if (local.get $useInvW)
      (then
        (block $s0Done
          (loop $s0Lp
            (br_if $s0Done (i32.ge_s (local.get $k) (local.get $chunkLen)))
            (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
            (local.set $sNorm
              (f64.mul
                (f64.add (f64.convert_i32_s (i32.add (local.get $xStart) (local.get $k))) (f64.const 0.5))
                (local.get $invWidthF)))
            (if (f64.ge (local.get $sNorm) (f64.const 1.0))
              (then (local.set $sNorm (f64.const 0.0))))
            (f64.store offset=49152 (local.get $kOff) (local.get $sNorm))
            (local.set $x (f64.mul (local.get $sNorm) (local.get $px)))
            (if (f64.ge (local.get $x) (local.get $px))
              (then (local.set $x (f64.const 0.0))))
            (f64.store offset=65536 (local.get $kOff) (local.get $x))
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $s0Lp))))
      (else
        (block $s1Done
          (loop $s1Lp
            (br_if $s1Done (i32.ge_s (local.get $k) (local.get $chunkLen)))
            (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
            (local.set $sNorm
              (f64.div
                (f64.add (f64.convert_i32_s (i32.add (local.get $xStart) (local.get $k))) (f64.const 0.5))
                (local.get $widthF)))
            (if (f64.ge (local.get $sNorm) (f64.const 1.0))
              (then (local.set $sNorm (f64.const 0.0))))
            (f64.store offset=49152 (local.get $kOff) (local.get $sNorm))
            (local.set $x (f64.mul (local.get $sNorm) (local.get $px)))
            (if (f64.ge (local.get $x) (local.get $px))
              (then (local.set $x (f64.const 0.0))))
            (f64.store offset=65536 (local.get $kOff) (local.get $x))
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $s1Lp)))))

    ;; 2. 3-octave periodic builder fbm2 over [0..chunkLen-1] (tiny FP register set -> zero spills).
    (local.set $amp (f64.const 1.0))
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
            (local.set $x (f64.load offset=65536 (local.get $kOff)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
            (if (i32.ne (local.get $fxI) (local.get $prevFx))
              (then
                (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
                (if (f64.eq (local.get $x1) (local.get $px))
                  (then (local.set $x1 (f64.const 0.0))))
                (if (i32.and
                      (i32.ne (local.get $prevFx) (i32.const -2147483648))
                      (i32.eq (local.get $fxI) (i32.add (local.get $prevFx) (i32.const 1))))
                  (then
                    (local.set $gx00 (local.get $gx10))
                    (local.set $gx01 (local.get $gx11))
                    (local.set $gy00Ty (local.get $gy10Ty))
                    (local.set $gy01Sy (local.get $gy11Sy)))
                  (else
                    (local.set $hx0 (call $hashLane (local.get $h0) (local.get $fxI)))
                    (local.set $i00 (i32.shl (i32.shr_u (call $hashY (local.get $hx0) (local.get $fyI)) (i32.const 24)) (i32.const 3)))
                    (local.set $i01 (i32.shl (i32.shr_u (call $hashY (local.get $hx0) (local.get $y1I)) (i32.const 24)) (i32.const 3)))
                    (local.set $gx00 (f64.load (local.get $i00)))
                    (local.set $gx01 (f64.load (local.get $i01)))
                    (local.set $gy00Ty (f64.mul (f64.load offset=2048 (local.get $i00)) (local.get $ty)))
                    (local.set $gy01Sy (f64.mul (f64.load offset=2048 (local.get $i01)) (local.get $sy)))))
                (local.set $prevFx (local.get $fxI))
                (local.set $hx1 (call $hashLane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))))
                (local.set $i10 (i32.shl (i32.shr_u (call $hashY (local.get $hx1) (local.get $fyI)) (i32.const 24)) (i32.const 3)))
                (local.set $i11 (i32.shl (i32.shr_u (call $hashY (local.get $hx1) (local.get $y1I)) (i32.const 24)) (i32.const 3)))
                (local.set $gx10 (f64.load (local.get $i10)))
                (local.set $gx11 (f64.load (local.get $i11)))
                (local.set $gy10Ty (f64.mul (f64.load offset=2048 (local.get $i10)) (local.get $ty)))
                (local.set $gy11Sy (f64.mul (f64.load offset=2048 (local.get $i11)) (local.get $sy)))))

            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
            (local.set $u
              (f64.mul
                (f64.mul (f64.mul (local.get $tx) (local.get $tx)) (local.get $tx))
                (f64.add
                  (f64.mul
                    (local.get $tx)
                    (f64.sub (f64.mul (local.get $tx) (f64.const 6.0)) (f64.const 15.0)))
                  (f64.const 10.0))))
            (local.set $d00 (f64.add (f64.mul (local.get $gx00) (local.get $tx)) (local.get $gy00Ty)))
            (local.set $d10 (f64.add (f64.mul (local.get $gx10) (local.get $sx)) (local.get $gy10Ty)))
            (local.set $d01 (f64.add (f64.mul (local.get $gx01) (local.get $tx)) (local.get $gy01Sy)))
            (local.set $d11 (f64.add (f64.mul (local.get $gx11) (local.get $sx)) (local.get $gy11Sy)))
            (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
            (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
            (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))

            (if (i32.eqz (local.get $oct))
              (then
                (f64.store offset=81920 (local.get $kOff) (f64.add (f64.const 0.0) (local.get $n)))
                (f64.store offset=65536 (local.get $kOff) (f64.mul (local.get $x) (f64.const 2.0))))
              (else
                (f64.store offset=81920 (local.get $kOff)
                  (f64.add (f64.load offset=81920 (local.get $kOff)) (f64.mul (local.get $amp) (local.get $n))))
                (if (i32.eq (local.get $oct) (i32.const 1))
                  (then
                    (f64.store offset=65536 (local.get $kOff) (f64.mul (local.get $x) (f64.const 2.0)))))))

            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $fLp)))

        (local.set $amp (f64.mul (local.get $amp) (f64.const 0.5)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp)))

    ;; 3. Height + material classification + zero-copy 3-column Voronoi + triangle-inequality fast path.
    (local.set $periodF (f64.convert_i32_s (local.get $provincePeriodS)))
    (local.set $iy (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $yP)))))
    (local.set $prevIx (i32.const -2147483648))
    (local.set $pSeedH0 (i32.add (local.get $provinceSeed) (i32.const 374761401)))
    (local.set $slot0 (i32.const 0))
    (local.set $slot1 (i32.const 3))
    (local.set $slot2 (i32.const 6))
    (local.set $safeFromX (f64.const 1.0))
    (local.set $safeUntilX (f64.const -1.0))
    (local.set $safeSt (i32.const 0))
    (local.set $stepX (f64.div (local.get $periodF) (local.get $widthF)))
    (local.set $canSkipSpan (f64.lt (f64.mul (local.get $periodF) (f64.const 2.0)) (local.get $widthF)))
    (local.set $minSkipD2Diff
      (f64.mul
        (f64.add (f64.const 0.18) (f64.mul (local.get $stepX) (f64.const 2.0)))
        (f64.add (f64.const 0.18) (f64.mul (local.get $stepX) (f64.const 2.0)))))

    (local.set $k (i32.const 0))
    (block $oDone
      (loop $oLp
        (br_if $oDone (i32.ge_s (local.get $k) (local.get $chunkLen)))
        (local.set $kOff (i32.shl (local.get $k) (i32.const 3)))
        (local.set $aOff (i32.shl (local.get $k) (i32.const 2)))

        (local.set $builderRaw
          (f64.add
            (call $clampUnit (f64.div (f64.load offset=81920 (local.get $kOff)) (f64.const 1.75)))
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
        (f32.store offset=98304 (local.get $aOff) (f32.demote_f64 (local.get $heightM)))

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

        ;; Province Voronoi cell coordinate from cached SCR_SNORM[k].
        (local.set $xP (f64.mul (f64.load offset=49152 (local.get $kOff)) (local.get $periodF)))
        (if (f64.ge (local.get $xP) (local.get $periodF))
          (then (local.set $xP (f64.const 0.0))))
        (local.set $ix (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $xP)))))

        ;; Triangle-inequality skip: inside the same cell & certified single-site span, emit directly!
        (if (i32.and
              (i32.eq (local.get $ix) (local.get $prevIx))
              (i32.and (f64.ge (local.get $xP) (local.get $safeFromX)) (f64.le (local.get $xP) (local.get $safeUntilX))))
          (then
            (i32.store offset=106496 (local.get $aOff)
              (i32.load offset=36864
                (i32.shl (i32.or (i32.shl (local.get $safeSt) (i32.const 4)) (local.get $matId)) (i32.const 2)))))
          (else
            (if (i32.ne (local.get $ix) (local.get $prevIx))
              (then
                (local.set $safeUntilX (f64.const -1.0))
                (if (i32.and
                      (i32.ne (local.get $prevIx) (i32.const -2147483648))
                      (i32.eq (local.get $ix) (i32.add (local.get $prevIx) (i32.const 1))))
                  (then
                    (local.set $tmpSlot (local.get $slot0))
                    (local.set $slot0 (local.get $slot1))
                    (local.set $slot1 (local.get $slot2))
                    (local.set $slot2 (local.get $tmpSlot))
                    (call $fillProvCol
                      (local.get $slot2)
                      (i32.add (local.get $ix) (i32.const 1))
                      (local.get $iy)
                      (local.get $yP)
                      (local.get $provincePeriodS)
                      (local.get $pSeedH0)))
                  (else
                    (local.set $slot0 (i32.const 0))
                    (local.set $slot1 (i32.const 3))
                    (local.set $slot2 (i32.const 6))
                    (call $fillProvCol (i32.const 0) (i32.sub (local.get $ix) (i32.const 1)) (local.get $iy) (local.get $yP) (local.get $provincePeriodS) (local.get $pSeedH0))
                    (call $fillProvCol (i32.const 3) (local.get $ix) (local.get $iy) (local.get $yP) (local.get $provincePeriodS) (local.get $pSeedH0))
                    (call $fillProvCol (i32.const 6) (i32.add (local.get $ix) (i32.const 1)) (local.get $iy) (local.get $yP) (local.get $provincePeriodS) (local.get $pSeedH0))))
                (local.set $prevIx (local.get $ix))))

            ;; Unrolled 3-column x 3-row scan tracking (d2Min, d2Second, bestIdx) with zero writes.
            (local.set $d2Min (f64.const inf))
            (local.set $d2Second (f64.const inf))
            (local.set $bestIdx (i32.const 0))
            (local.set $r (i32.const 0))
            (block $dDone
              (loop $dLp
                (br_if $dDone (i32.ge_s (local.get $r) (i32.const 3)))
                ;; Column 0 (dx = -1)
                (local.set $idx (i32.add (local.get $slot0) (local.get $r)))
                (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
                (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=4608 (local.get $off8))))
                (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.load offset=4680 (local.get $off8))))
                (if (f64.lt (local.get $d2) (local.get $d2Min))
                  (then
                    (local.set $d2Second (local.get $d2Min))
                    (local.set $d2Min (local.get $d2))
                    (local.set $bestIdx (local.get $idx)))
                  (else
                    (if (f64.lt (local.get $d2) (local.get $d2Second))
                      (then (local.set $d2Second (local.get $d2))))))

                ;; Column 1 (dx = 0)
                (local.set $idx (i32.add (local.get $slot1) (local.get $r)))
                (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
                (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=4608 (local.get $off8))))
                (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.load offset=4680 (local.get $off8))))
                (if (f64.lt (local.get $d2) (local.get $d2Min))
                  (then
                    (local.set $d2Second (local.get $d2Min))
                    (local.set $d2Min (local.get $d2))
                    (local.set $bestIdx (local.get $idx)))
                  (else
                    (if (f64.lt (local.get $d2) (local.get $d2Second))
                      (then (local.set $d2Second (local.get $d2))))))

                ;; Column 2 (dx = +1)
                (local.set $idx (i32.add (local.get $slot2) (local.get $r)))
                (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
                (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=4608 (local.get $off8))))
                (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.load offset=4680 (local.get $off8))))
                (if (f64.lt (local.get $d2) (local.get $d2Min))
                  (then
                    (local.set $d2Second (local.get $d2Min))
                    (local.set $d2Min (local.get $d2))
                    (local.set $bestIdx (local.get $idx)))
                  (else
                    (if (f64.lt (local.get $d2) (local.get $d2Second))
                      (then (local.set $d2Second (local.get $d2))))))

                (local.set $r (i32.add (local.get $r) (i32.const 1)))
                (br $dLp)))

            ;; Exact zero-sqrt single-site fast path: guarantees d2Second > (sqrt(d2Min) + 0.18)^2.
            (local.set $gap (f64.sub (f64.sub (local.get $d2Second) (local.get $d2Min)) (f64.const 0.0324)))
            (if (i32.and
                  (f64.gt (local.get $gap) (f64.const 0.0))
                  (f64.gt (f64.mul (local.get $gap) (local.get $gap)) (f64.mul (f64.const 0.12960001) (local.get $d2Min))))
              (then
                (local.set $bestSt (i32.load offset=4824 (i32.shl (local.get $bestIdx) (i32.const 2))))
                (if (i32.and
                      (local.get $canSkipSpan)
                      (f64.gt (f64.sub (local.get $d2Second) (local.get $d2Min)) (local.get $minSkipD2Diff)))
                  (then
                    (local.set $spanHalf
                      (f64.sub
                        (f64.mul
                          (f64.sub (f64.sub (f64.sqrt (local.get $d2Second)) (f64.sqrt (local.get $d2Min))) (f64.const 0.18))
                          (f64.const 0.5))
                        (f64.const 1e-7)))
                    (if (f64.ge (local.get $spanHalf) (local.get $stepX))
                      (then
                        (local.set $safeFromX (local.get $xP))
                        (local.set $safeUntilX (f64.add (local.get $xP) (local.get $spanHalf)))
                        (local.set $safeSt (local.get $bestSt))))))
                (i32.store offset=106496 (local.get $aOff)
                  (i32.load offset=36864
                    (i32.shl (i32.or (i32.shl (local.get $bestSt) (i32.const 4)) (local.get $matId)) (i32.const 2)))))
              (else
                ;; Exact sqrt check + row-major blend zone path.
                (local.set $dMin (f64.sqrt (local.get $d2Min)))
                (local.set $dMax (f64.add (local.get $dMin) (f64.const 0.18)))
                (local.set $d2Max (f64.mul (local.get $dMax) (local.get $dMax)))
                (if (f64.ge (local.get $d2Second) (local.get $d2Max))
                  (then
                    (local.set $bestSt (i32.load offset=4824 (i32.shl (local.get $bestIdx) (i32.const 2))))
                    (i32.store offset=106496 (local.get $aOff)
                      (i32.load offset=36864
                        (i32.shl (i32.or (i32.shl (local.get $bestSt) (i32.const 4)) (local.get $matId)) (i32.const 2)))))
                  (else
                    (local.set $sumW (f64.const 0.0))
                    (local.set $count (i32.const 0))
                    (local.set $r (i32.const 0))
                    (block $wrDone
                      (loop $wrLp
                        (br_if $wrDone (i32.ge_s (local.get $r) (i32.const 3)))
                        (local.set $c (i32.const 0))
                        (block $wcDone
                          (loop $wcLp
                            (br_if $wcDone (i32.ge_s (local.get $c) (i32.const 3)))
                            (local.set $slotBase
                              (select (local.get $slot0)
                                (select (local.get $slot1) (local.get $slot2) (i32.eq (local.get $c) (i32.const 1)))
                                (i32.eqz (local.get $c))))
                            (local.set $idx (i32.add (local.get $slotBase) (local.get $r)))
                            (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
                            (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=4608 (local.get $off8))))
                            (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.load offset=4680 (local.get $off8))))
                            (if (f64.lt (local.get $d2) (local.get $d2Max))
                              (then
                                (local.set $d (select (local.get $dMin) (f64.sqrt (local.get $d2)) (i32.eq (local.get $idx) (local.get $bestIdx))))
                                (local.set $diff (f64.sub (local.get $d) (local.get $dMin)))
                                (if (f64.lt (local.get $diff) (f64.const 0.18))
                                  (then
                                    (local.set $t (f64.sub (f64.const 1.0) (f64.mul (local.get $diff) (f64.const 5.555555555555555))))
                                    (local.set $w (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))
                                    (f64.store offset=4864 (i32.shl (local.get $count) (i32.const 3)) (local.get $w))
                                    (i32.store offset=4936 (i32.shl (local.get $count) (i32.const 2))
                                      (i32.load offset=4824 (i32.shl (local.get $idx) (i32.const 2))))
                                    (local.set $sumW (f64.add (local.get $sumW) (local.get $w)))
                                    (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
                            (local.set $c (i32.add (local.get $c) (i32.const 1)))
                            (br $wcLp)))
                        (local.set $r (i32.add (local.get $r) (i32.const 1)))
                        (br $wrLp)))

                    (local.set $invSumW (f64.div (f64.const 1.0) (local.get $sumW)))
                    (local.set $dr (f64.const 0.0))
                    (local.set $dg (f64.const 0.0))
                    (local.set $db (f64.const 0.0))
                    (local.set $j (i32.const 0))
                    (block $cDone
                      (loop $cLp
                        (br_if $cDone (i32.ge_s (local.get $j) (local.get $count)))
                        (local.set $w (f64.mul (f64.load offset=4864 (i32.shl (local.get $j) (i32.const 3))) (local.get $invSumW)))
                        (local.set $tblOff
                          (i32.shl
                            (i32.or
                              (i32.shl (i32.load offset=4936 (i32.shl (local.get $j) (i32.const 2))) (i32.const 4))
                              (local.get $matId))
                            (i32.const 3)))
                        (local.set $dr (f64.add (local.get $dr) (f64.mul (local.get $w) (f64.load offset=8192 (local.get $tblOff)))))
                        (local.set $dg (f64.add (local.get $dg) (f64.mul (local.get $w) (f64.load offset=16384 (local.get $tblOff)))))
                        (local.set $db (f64.add (local.get $db) (f64.mul (local.get $w) (f64.load offset=24576 (local.get $tblOff)))))
                        (local.set $j (i32.add (local.get $j) (i32.const 1)))
                        (br $cLp)))

                    (local.set $matOff (i32.shl (local.get $matId) (i32.const 3)))
                    (i32.store8 offset=106496 (local.get $aOff)
                      (call $packChannel (f64.add (f64.load offset=4112 (local.get $matOff)) (local.get $dr))))
                    (i32.store8 offset=106497 (local.get $aOff)
                      (call $packChannel (f64.add (f64.load offset=4240 (local.get $matOff)) (local.get $dg))))
                    (i32.store8 offset=106498 (local.get $aOff)
                      (call $packChannel (f64.add (f64.load offset=4368 (local.get $matOff)) (local.get $db))))
                    (i32.store8 offset=106499 (local.get $aOff)
                      (select (i32.const 255) (i32.const 0) (local.get $isWater)))))))))

        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $oLp))))
)

;; Hand-written WebAssembly Text (WAT) closed-cylinder overview band kernel for @arcward/worldgen
;; (`oneill-habitat-v1`, `oneill-banded-v1`, `topopolis-v1`, issue #5281, #6711).
;;
;; Strictly <= 4,096 bytes compiled with zero WASM imports so `new WebAssembly.Module(bytes)`
;; and `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
;; and Node without async public APIs.
;;
;; Fixed-width v128 SIMD (`f64x2`, `i32x4`, `f32x4`, 0 Relaxed SIMD) & 3 static pages (192 KiB, -50% vs 6/6):
;;   - Unified fused `$accumNoise` (`doDual=0` macro fbm2; `doDual=1` fused local hills fbm2 + ridged2)
;;     with octave-level cell-span grouping (`SCR_SPAN_END`): `hash4Grad` (`i32x4`) + gradient splats
;;     hoisted once per cell/window span, followed by a branchless `f64x2` pair stream (`$pairLp`)
;;     and single-texel tail (0 inner-loop function calls, 0 window/cell branches).
;;   - Paired `f64x2` Stage-3 shading (Topopolis 4-river min distance + `smoothstep2` +
;;     habitat/banded channel + shoulder blend) and `f32x4.demote_f64x2_zero` height stores.
;;   - Zero-overhead `OUT_HEIGHTS` / `OUT_ALBEDO` aliasing over consumed `BUF_HILLS` / `BUF_RIDGES`.
;;
;; Static linear memory layout (3 pages = 196,608 bytes, max block = 4,096 texels, cw <= 512, rh <= 64):
;;   0      ..   2047 : GX[256] (f64)
;;   2048   ..   4095 : GY[256] (f64)
;;   4096   ..   4127 : OCT_H0_BUILDER[8] (i32)
;;   4128   ..   4159 : OCT_H0_FBM[8] (i32)
;;   4160   ..   4191 : OCT_H0_RIDGED[8] (i32)
;;   4192   ..   4255 : MAT_RGBA[16] (u32, little-endian RGBA8)
;;   4256   ..   6303 : ROW_RIVER_CENTRE[64 * 4] (f64)
;;   6304   ..  10399 : COL_MACRO_X[512] (f64)
;;   10400  ..  14495 : COL_LX[512] (f64)
;;   14496  ..  18591 : COL_STREAM_B[512] (f64)
;;   18592  ..  22687 : COL_WIN_BASE[512] (f64)
;;   22688  ..  26783 : COL_SHOULDER_T[512] (f64)
;;   26784  ..  30879 : COL_SHOULDER_SHELF[512] / COL_SNORM[512] (f64, mutually exclusive)
;;   30880  ..  31391 : COL_WIN[512] (u8)
;;   31392  ..  31903 : COL_EDGE_CLASS[512] (u8)
;;   31904  ..  33951 : COL_WIN_RGBA[512] (u32)
;;   33952  ..  34463 : ROW_UNORM[64] (f64)
;;   34464  ..  34975 : ROW_MACRO_Y[64] (f64)
;;   34976  ..  35487 : ROW_LY[64] (f64)
;;   35488  ..  35999 : ROW_BASE_H[64] (f64)
;;   36000  ..  36511 : ROW_STREAM_A[64] (f64)
;;   36512  ..  37023 : ROW_WIN_SILL[64] (f64)
;;   37024  ..  37535 : ROW_BARRIER_T[64] (f64)
;;   37536  ..  41631 : SCR_X_CUR[512] (f64)
;;   41632  ..  45727 : SCR_TX[512] (f64)
;;   45728  ..  49823 : SCR_U[512] (f64)
;;   49824  ..  51871 : SCR_FX[512] (i32)
;;   51872  ..  53919 : SCR_SPAN_END[512] (i32)
;;   53920  ..  55967 : SCR_HX0_A[512] (i32)
;;   55968  ..  58015 : SCR_HX1_A[512] (i32)
;;   58016  ..  60063 : SCR_HX0_B[512] (i32)
;;   60064  ..  62111 : SCR_HX1_B[512] (i32)
;;   65536  ..  98303 : BUF_MACRO[4096] (f64)
;;   98304  .. 131071 : BUF_HILLS[4096] (f64) / OUT_HEIGHTS[4096] (f32, 98304..114687)
;;   131072 .. 163839 : BUF_RIDGES[4096] (f64) / OUT_ALBEDO[4096] (u32, 131072..147455)

(module
  (memory (export "mem") 3 3)

  ;; xxHash32 lane update matching packages/noise/src/hash.ts bit-for-bit.
  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17))
      (i32.const 668265263)))

  ;; 4-corner xxHash32 avalanche in i32x4 -> gradient table byte offsets [i00, i10, i01, i11].
  (func $hash4Grad (param $hx0 i32) (param $hx1 i32) (param $fyI i32) (param $y1I i32) (result v128)
    (local $hVec v128)
    (local $yVec v128)
    (local.set $hVec (i32x4.splat (local.get $hx0)))
    (local.set $hVec (i32x4.replace_lane 1 (local.get $hVec) (local.get $hx1)))
    (local.set $hVec (i32x4.replace_lane 3 (local.get $hVec) (local.get $hx1)))
    (local.set $yVec (i32x4.splat (local.get $fyI)))
    (local.set $yVec (i32x4.replace_lane 2 (local.get $yVec) (local.get $y1I)))
    (local.set $yVec (i32x4.replace_lane 3 (local.get $yVec) (local.get $y1I)))
    (local.set $hVec
      (i32x4.add
        (local.get $hVec)
        (i32x4.mul (local.get $yVec) (i32x4.splat (i32.const -1028477379)))))
    (local.set $hVec
      (i32x4.mul
        (v128.or (i32x4.shl (local.get $hVec) (i32.const 17)) (i32x4.shr_u (local.get $hVec) (i32.const 15)))
        (i32x4.splat (i32.const 668265263))))
    (local.set $hVec
      (i32x4.mul
        (v128.xor (local.get $hVec) (i32x4.shr_u (local.get $hVec) (i32.const 15)))
        (i32x4.splat (i32.const -2048144777))))
    (local.set $hVec
      (i32x4.mul
        (v128.xor (local.get $hVec) (i32x4.shr_u (local.get $hVec) (i32.const 13)))
        (i32x4.splat (i32.const -1028477379))))
    (i32x4.shl
      (i32x4.shr_u
        (v128.xor (local.get $hVec) (i32x4.shr_u (local.get $hVec) (i32.const 16)))
        (i32.const 24))
      (i32.const 3)))

  ;; Quintic fade 6t^5 - 15t^4 + 10t^3 matching packages/noise/src/lattice.ts fade.
  (func $fade (param $t f64) (result f64)
    (f64.mul
      (f64.mul (f64.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64.add
        (f64.mul
          (local.get $t)
          (f64.sub (f64.mul (local.get $t) (f64.const 6.0)) (f64.const 15.0)))
        (f64.const 10.0))))

  ;; Vectorized Hermite smoothstep in f64x2 matching @arcward/detmath smoothstep (0-ULP).
  (func $smoothstep2 (param $e0 v128) (param $span v128) (param $x v128) (result v128)
    (local $t v128)
    (local.set $t
      (f64x2.max
        (f64x2.splat (f64.const 0.0))
        (f64x2.min
          (f64x2.splat (f64.const 1.0))
          (f64x2.div (f64x2.sub (local.get $x) (local.get $e0)) (local.get $span)))))
    (f64x2.mul
      (f64x2.mul (local.get $t) (local.get $t))
      (f64x2.sub (f64x2.splat (f64.const 3.0)) (f64x2.mul (f64x2.splat (f64.const 2.0)) (local.get $t)))))

  ;; Exact periodic wrap into [0, period) when period > 0 matching lattice.ts wrap.
  (func $wrapPos (param $x f64) (param $period f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $period) (f64.const 0.0))
      (then (return (f64.add (local.get $x) (f64.const 0.0)))))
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

  ;; Unified cell-span f64x2 SIMD noise accumulator:
  ;;   doDual = 0: macro fbm2 -> BUF_MACRO (offset 65536)
  ;;   doDual = 1: fused local hills fbm2 -> BUF_HILLS (98304) + ridges ridged2 -> BUF_RIDGES (131072)
  (func $accumNoise
    (param $cw i32)
    (param $rh i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $octCount i32)
    (param $doDual i32)

    (local $oct i32)
    (local $col i32)
    (local $row i32)
    (local $amp f64)
    (local $px f64)
    (local $scalePow f64)
    (local $h0A i32)
    (local $h0B i32)
    (local $x f64)
    (local $fx f64)
    (local $tx f64)
    (local $x1 f64)
    (local $fxI i32)
    (local $x1I i32)
    (local $runEnd i32)
    (local $w0 i32)
    (local $w1 i32)
    (local $y f64)
    (local $fy f64)
    (local $ty f64)
    (local $sy f64)
    (local $fyI i32)
    (local $y1I i32)
    (local $rowOff i32)
    (local $isFirst i32)
    (local $spanEnd i32)
    (local $pairEnd i32)
    (local $col4 i32)
    (local $addr0 i32)
    (local $iv v128)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $vgx00A v128)
    (local $vgx10A v128)
    (local $vgx01A v128)
    (local $vgx11A v128)
    (local $vgy00TyA v128)
    (local $vgy10TyA v128)
    (local $vgy01SyA v128)
    (local $vgy11SyA v128)
    (local $vgx00B v128)
    (local $vgx10B v128)
    (local $vgx01B v128)
    (local $vgx11B v128)
    (local $vgy00TyB v128)
    (local $vgy10TyB v128)
    (local $vgy01SyB v128)
    (local $vgy11SyB v128)
    (local $zeroVec v128)
    (local $oneVec v128)
    (local $twoVec v128)
    (local $vVec v128)
    (local $ampVec v128)
    (local $txVec v128)
    (local $sxVec v128)
    (local $uVec v128)
    (local $d0Vec v128)
    (local $d1Vec v128)
    (local $aVec v128)
    (local $bVec v128)
    (local $nVec v128)
    (local $rVec v128)

    (if (i32.le_s (local.get $octCount) (i32.const 0))
      (then (return)))

    (local.set $col (i32.const 0))
    (block $seedDone
      (loop $seedLp
        (br_if $seedDone (i32.ge_s (local.get $col) (local.get $cw)))
        (if (i32.eqz (i32.load8_u offset=30880 (local.get $col)))
          (then
            (local.set $addr0 (i32.shl (local.get $col) (i32.const 3)))
            (f64.store offset=37536 (local.get $addr0)
              (call $wrapPos
                (if (result f64) (local.get $doDual)
                  (then (f64.load offset=10400 (local.get $addr0)))
                  (else (f64.load offset=6304 (local.get $addr0))))
                (local.get $firstPeriodX)))))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $seedLp)))

    (local.set $zeroVec (f64x2.splat (f64.const 0.0)))
    (local.set $oneVec (f64x2.splat (f64.const 1.0)))
    (local.set $twoVec (f64x2.splat (f64.const 2.0)))
    (local.set $amp (f64.const 1.0))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (f64.const 1.0))
    (local.set $oct (i32.const 0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $octCount)))
        (local.set $isFirst (i32.eqz (local.get $oct)))
        (local.set $col4 (i32.shl (local.get $oct) (i32.const 2)))
        (if (local.get $doDual)
          (then
            (local.set $h0A (i32.load offset=4128 (local.get $col4)))
            (local.set $h0B (i32.load offset=4160 (local.get $col4))))
          (else
            (local.set $h0A (i32.load offset=4096 (local.get $col4)))))
        (local.set $ampVec (f64x2.splat (local.get $amp)))

        (local.set $col (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_s (local.get $col) (local.get $cw)))
            (if (i32.eqz (i32.load8_u offset=30880 (local.get $col)))
              (then
                (local.set $addr0 (i32.shl (local.get $col) (i32.const 3)))
                (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                (local.set $x (f64.load offset=37536 (local.get $addr0)))
                (local.set $fx (f64.floor (local.get $x)))
                (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
                (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
                (if (f64.eq (local.get $x1) (local.get $px))
                  (then (local.set $x1 (f64.const 0.0))))
                (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
                (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
                (f64.store offset=41632 (local.get $addr0) (local.get $tx))
                (f64.store offset=45728 (local.get $addr0) (call $fade (local.get $tx)))
                (i32.store offset=49824 (local.get $col4) (local.get $fxI))
                (i32.store offset=53920 (local.get $col4) (call $hashLane (local.get $h0A) (local.get $fxI)))
                (i32.store offset=55968 (local.get $col4) (call $hashLane (local.get $h0A) (local.get $x1I)))
                (if (local.get $doDual)
                  (then
                    (i32.store offset=58016 (local.get $col4) (call $hashLane (local.get $h0B) (local.get $fxI)))
                    (i32.store offset=60064 (local.get $col4) (call $hashLane (local.get $h0B) (local.get $x1I)))))
                (f64.store offset=37536 (local.get $addr0) (f64.mul (local.get $x) (f64.const 2.0)))))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

        ;; Build contiguous cell/window spans SCR_SPAN_END[0..cw-1] once per octave.
        (local.set $col (i32.sub (local.get $cw) (i32.const 1)))
        (local.set $runEnd (local.get $cw))
        (block $spDone
          (loop $spLp
            (br_if $spDone (i32.lt_s (local.get $col) (i32.const 0)))
            (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
            (if (i32.lt_s (i32.add (local.get $col) (i32.const 1)) (local.get $cw))
              (then
                (local.set $w0 (i32.load8_u offset=30880 (local.get $col)))
                (local.set $w1 (i32.load8_u offset=30880 (i32.add (local.get $col) (i32.const 1))))
                (if (i32.ne (local.get $w0) (local.get $w1))
                  (then (local.set $runEnd (i32.add (local.get $col) (i32.const 1))))
                  (else
                    (if (i32.eqz (local.get $w0))
                      (then
                        (if (i32.ne
                              (i32.load offset=49824 (local.get $col4))
                              (i32.load offset=49824 (i32.add (local.get $col4) (i32.const 4))))
                          (then (local.set $runEnd (i32.add (local.get $col) (i32.const 1)))))))))))
            (i32.store offset=51872 (local.get $col4) (local.get $runEnd))
            (local.set $col (i32.sub (local.get $col) (i32.const 1)))
            (br $spLp)))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (local.get $rh)))
            (local.set $addr0 (i32.shl (local.get $row) (i32.const 3)))
            (local.set $y
              (f64.mul
                (if (result f64) (local.get $doDual)
                  (then (f64.load offset=34976 (local.get $addr0)))
                  (else (f64.load offset=34464 (local.get $addr0))))
                (local.get $scalePow)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
            (local.set $vVec (f64x2.splat (call $fade (local.get $ty))))
            (local.set $rowOff (i32.mul (local.get $row) (local.get $cw)))

            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (local.get $cw)))
                (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                (local.set $spanEnd (i32.load offset=51872 (local.get $col4)))
                (if (i32.load8_u offset=30880 (local.get $col))
                  (then
                    (local.set $col (local.get $spanEnd))
                    (br $colLp)))

                ;; Hoist 4-corner gradient hash + splat ONCE for the entire span [col..spanEnd).
                (local.set $iv
                  (call $hash4Grad
                    (i32.load offset=53920 (local.get $col4))
                    (i32.load offset=55968 (local.get $col4))
                    (local.get $fyI)
                    (local.get $y1I)))
                (local.set $i00 (i32x4.extract_lane 0 (local.get $iv)))
                (local.set $i10 (i32x4.extract_lane 1 (local.get $iv)))
                (local.set $i01 (i32x4.extract_lane 2 (local.get $iv)))
                (local.set $i11 (i32x4.extract_lane 3 (local.get $iv)))
                (local.set $vgx00A (f64x2.splat (f64.load (local.get $i00))))
                (local.set $vgx10A (f64x2.splat (f64.load (local.get $i10))))
                (local.set $vgx01A (f64x2.splat (f64.load (local.get $i01))))
                (local.set $vgx11A (f64x2.splat (f64.load (local.get $i11))))
                (local.set $vgy00TyA (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i00)) (local.get $ty))))
                (local.set $vgy10TyA (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i10)) (local.get $ty))))
                (local.set $vgy01SyA (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i01)) (local.get $sy))))
                (local.set $vgy11SyA (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i11)) (local.get $sy))))

                (if (local.get $doDual)
                  (then
                    (local.set $iv
                      (call $hash4Grad
                        (i32.load offset=58016 (local.get $col4))
                        (i32.load offset=60064 (local.get $col4))
                        (local.get $fyI)
                        (local.get $y1I)))
                    (local.set $i00 (i32x4.extract_lane 0 (local.get $iv)))
                    (local.set $i10 (i32x4.extract_lane 1 (local.get $iv)))
                    (local.set $i01 (i32x4.extract_lane 2 (local.get $iv)))
                    (local.set $i11 (i32x4.extract_lane 3 (local.get $iv)))
                    (local.set $vgx00B (f64x2.splat (f64.load (local.get $i00))))
                    (local.set $vgx10B (f64x2.splat (f64.load (local.get $i10))))
                    (local.set $vgx01B (f64x2.splat (f64.load (local.get $i01))))
                    (local.set $vgx11B (f64x2.splat (f64.load (local.get $i11))))
                    (local.set $vgy00TyB (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i00)) (local.get $ty))))
                    (local.set $vgy10TyB (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i10)) (local.get $ty))))
                    (local.set $vgy01SyB (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i01)) (local.get $sy))))
                    (local.set $vgy11SyB (f64x2.splat (f64.mul (f64.load offset=2048 (local.get $i11)) (local.get $sy))))))

                ;; Branchless inner f64x2 loop over [col..spanEnd): pairs first, then <=1 tail col.
                (local.set $pairEnd (i32.sub (local.get $spanEnd) (i32.const 1)))
                (block $spEvalDone
                  (loop $spEvalLp
                    (br_if $spEvalDone (i32.ge_s (local.get $col) (local.get $spanEnd)))
                    (local.set $addr0 (i32.shl (local.get $col) (i32.const 3)))
                    (local.set $txVec (v128.load offset=41632 (local.get $addr0)))
                    (local.set $uVec (v128.load offset=45728 (local.get $addr0)))
                    (local.set $sxVec (f64x2.sub (local.get $txVec) (local.get $oneVec)))

                    (local.set $d0Vec (f64x2.add (f64x2.mul (local.get $vgx00A) (local.get $txVec)) (local.get $vgy00TyA)))
                    (local.set $d1Vec (f64x2.add (f64x2.mul (local.get $vgx10A) (local.get $sxVec)) (local.get $vgy10TyA)))
                    (local.set $aVec (f64x2.add (local.get $d0Vec) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d1Vec) (local.get $d0Vec)))))
                    (local.set $d0Vec (f64x2.add (f64x2.mul (local.get $vgx01A) (local.get $txVec)) (local.get $vgy01SyA)))
                    (local.set $d1Vec (f64x2.add (f64x2.mul (local.get $vgx11A) (local.get $sxVec)) (local.get $vgy11SyA)))
                    (local.set $bVec (f64x2.add (local.get $d0Vec) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d1Vec) (local.get $d0Vec)))))
                    (local.set $nVec
                      (f64x2.mul
                        (local.get $ampVec)
                        (f64x2.add (local.get $aVec) (f64x2.mul (local.get $vVec) (f64x2.sub (local.get $bVec) (local.get $aVec))))))

                    (local.set $addr0 (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3)))
                    (if (i32.lt_s (local.get $col) (local.get $pairEnd))
                      (then
                        (if (local.get $doDual)
                          (then
                            (v128.store offset=98304 (local.get $addr0)
                              (f64x2.add
                                (if (result v128) (local.get $isFirst)
                                  (then (local.get $zeroVec))
                                  (else (v128.load offset=98304 (local.get $addr0))))
                                (local.get $nVec)))
                            (local.set $d0Vec (f64x2.add (f64x2.mul (local.get $vgx00B) (local.get $txVec)) (local.get $vgy00TyB)))
                            (local.set $d1Vec (f64x2.add (f64x2.mul (local.get $vgx10B) (local.get $sxVec)) (local.get $vgy10TyB)))
                            (local.set $aVec (f64x2.add (local.get $d0Vec) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d1Vec) (local.get $d0Vec)))))
                            (local.set $d0Vec (f64x2.add (f64x2.mul (local.get $vgx01B) (local.get $txVec)) (local.get $vgy01SyB)))
                            (local.set $d1Vec (f64x2.add (f64x2.mul (local.get $vgx11B) (local.get $sxVec)) (local.get $vgy11SyB)))
                            (local.set $bVec (f64x2.add (local.get $d0Vec) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d1Vec) (local.get $d0Vec)))))
                            (local.set $rVec
                              (f64x2.sub
                                (local.get $oneVec)
                                (f64x2.abs (f64x2.add (local.get $aVec) (f64x2.mul (local.get $vVec) (f64x2.sub (local.get $bVec) (local.get $aVec)))))))
                            (local.set $nVec
                              (f64x2.mul
                                (local.get $ampVec)
                                (f64x2.sub (f64x2.mul (f64x2.mul (local.get $twoVec) (local.get $rVec)) (local.get $rVec)) (local.get $oneVec))))
                            (v128.store offset=131072 (local.get $addr0)
                              (f64x2.add
                                (if (result v128) (local.get $isFirst)
                                  (then (local.get $zeroVec))
                                  (else (v128.load offset=131072 (local.get $addr0))))
                                (local.get $nVec))))
                          (else
                            (v128.store offset=65536 (local.get $addr0)
                              (f64x2.add
                                (if (result v128) (local.get $isFirst)
                                  (then (local.get $zeroVec))
                                  (else (v128.load offset=65536 (local.get $addr0))))
                                (local.get $nVec)))))
                        (local.set $col (i32.add (local.get $col) (i32.const 2)))
                        (br $spEvalLp))
                      (else
                        (if (local.get $doDual)
                          (then
                            (f64.store offset=98304 (local.get $addr0)
                              (f64.add
                                (if (result f64) (local.get $isFirst)
                                  (then (f64.const 0.0))
                                  (else (f64.load offset=98304 (local.get $addr0))))
                                (f64x2.extract_lane 0 (local.get $nVec))))
                            (local.set $d0Vec (f64x2.add (f64x2.mul (local.get $vgx00B) (local.get $txVec)) (local.get $vgy00TyB)))
                            (local.set $d1Vec (f64x2.add (f64x2.mul (local.get $vgx10B) (local.get $sxVec)) (local.get $vgy10TyB)))
                            (local.set $aVec (f64x2.add (local.get $d0Vec) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d1Vec) (local.get $d0Vec)))))
                            (local.set $d0Vec (f64x2.add (f64x2.mul (local.get $vgx01B) (local.get $txVec)) (local.get $vgy01SyB)))
                            (local.set $d1Vec (f64x2.add (f64x2.mul (local.get $vgx11B) (local.get $sxVec)) (local.get $vgy11SyB)))
                            (local.set $bVec (f64x2.add (local.get $d0Vec) (f64x2.mul (local.get $uVec) (f64x2.sub (local.get $d1Vec) (local.get $d0Vec)))))
                            (local.set $rVec
                              (f64x2.sub
                                (local.get $oneVec)
                                (f64x2.abs (f64x2.add (local.get $aVec) (f64x2.mul (local.get $vVec) (f64x2.sub (local.get $bVec) (local.get $aVec)))))))
                            (local.set $nVec
                              (f64x2.mul
                                (local.get $ampVec)
                                (f64x2.sub (f64x2.mul (f64x2.mul (local.get $twoVec) (local.get $rVec)) (local.get $rVec)) (local.get $oneVec))))
                            (f64.store offset=131072 (local.get $addr0)
                              (f64.add
                                (if (result f64) (local.get $isFirst)
                                  (then (f64.const 0.0))
                                  (else (f64.load offset=131072 (local.get $addr0))))
                                (f64x2.extract_lane 0 (local.get $nVec)))))
                          (else
                            (f64.store offset=65536 (local.get $addr0)
                              (f64.add
                                (if (result f64) (local.get $isFirst)
                                  (then (f64.const 0.0))
                                  (else (f64.load offset=65536 (local.get $addr0))))
                                (f64x2.extract_lane 0 (local.get $nVec))))))
                        (local.set $col (i32.add (local.get $col) (i32.const 1)))))))

                (br $colLp)))

            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  ;; Material RGBA8 classification matching habitat / banded / topopolis bit-for-bit.
  (func $classifyMatRgba
    (param $h f64)
    (param $edgeClass i32)
    (param $isTopopolis i32)
    (param $bandedMatOrder i32)
    (param $absU f64)
    (param $peak f64)
    (param $snowThresh f64)
    (param $rockThresh f64)
    (param $capRockThresh f64)
    (param $waterRgba i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idRock i32)
    (param $idSnow i32)
    (param $idFoundation i32)
    (result i32)
    (local $mat i32)

    (if (f64.le (local.get $h) (f64.const 0.0))
      (then (return (local.get $waterRgba))))
    (if (i32.eq (local.get $edgeClass) (i32.const 1))
      (then (return (i32.load offset=4192 (i32.shl (local.get $idFoundation) (i32.const 2))))))
    (if (i32.eq (local.get $edgeClass) (i32.const 2))
      (then (return (i32.load offset=4192 (i32.shl (local.get $idRock) (i32.const 2))))))
    (if (f64.lt (local.get $h) (f64.const 3.5))
      (then (return (i32.load offset=4192 (i32.shl (local.get $idSand) (i32.const 2))))))

    (if (local.get $isTopopolis)
      (then
        (if (i32.and (f64.gt (local.get $absU) (f64.const 0.9)) (f64.gt (local.get $h) (f64.mul (local.get $peak) (f64.const 0.85))))
          (then (local.set $mat (local.get $idSnow)))
          (else
            (if (i32.or (f64.gt (local.get $absU) (f64.const 0.9)) (f64.gt (local.get $h) (local.get $rockThresh)))
              (then (local.set $mat (local.get $idRock)))
              (else (local.set $mat (local.get $idGrass)))))))
      (else
        (if (local.get $bandedMatOrder)
          (then
            (if (f64.gt (local.get $h) (local.get $snowThresh))
              (then (local.set $mat (local.get $idSnow)))
              (else
                (if (i32.or
                      (i32.and (f64.gt (local.get $absU) (f64.const 0.94)) (f64.gt (local.get $h) (local.get $capRockThresh)))
                      (f64.gt (local.get $h) (local.get $rockThresh)))
                  (then (local.set $mat (local.get $idRock)))
                  (else (local.set $mat (local.get $idGrass)))))))
          (else
            (if (i32.and (f64.gt (local.get $absU) (f64.const 0.94)) (f64.gt (local.get $h) (local.get $capRockThresh)))
              (then (local.set $mat (local.get $idRock)))
              (else
                (if (f64.gt (local.get $h) (local.get $snowThresh))
                  (then (local.set $mat (local.get $idSnow)))
                  (else
                    (if (f64.gt (local.get $h) (local.get $rockThresh))
                      (then (local.set $mat (local.get $idRock)))
                      (else (local.set $mat (local.get $idGrass))))))))))))
    (i32.load offset=4192 (i32.shl (local.get $mat) (i32.const 2))))

  ;; Evaluates a block (cw x rh, cw*rh <= 4,096) into OUT_HEIGHTS (f32 @ 98304) and OUT_ALBEDO (RGBA8 @ 131072).
  (func (export "evalCylinderOverviewBlock")
    (param $isTopopolis i32)
    (param $bandedMatOrder i32)
    (param $cw i32)
    (param $rh i32)
    (param $anyLand i32)
    (param $builderPeriodS f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $builderNorm f64)
    (param $localPeriodS f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $localNorm f64)
    (param $amp f64)
    (param $peak f64)
    (param $macroScale f64)
    (param $waterBias f64)
    (param $edge0 f64)
    (param $edge1 f64)
    (param $cutMul f64)
    (param $cutScale f64)
    (param $localScale f64)
    (param $rockAmpMul f64)
    (param $capRockAmpMul f64)
    (param $waterRgba i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idRock i32)
    (param $idSnow i32)
    (param $idFoundation i32)

    (local $row i32)
    (local $col i32)
    (local $hasNext i32)
    (local $w0 i32)
    (local $w1 i32)
    (local $c0 i32)
    (local $c1 i32)
    (local $pairAddr i32)
    (local $col8_0 i32)
    (local $row8 i32)
    (local $rowOff i32)
    (local $k i32)
    (local $rOff i32)
    (local $outOff i32)
    (local $absU f64)
    (local $rowWinSill f64)
    (local $rowBarrierT f64)
    (local $snowThresh f64)
    (local $rockThresh f64)
    (local $capRockThresh f64)

    (local $zeroVec v128)
    (local $oneVec v128)
    (local $negOneVec v128)
    (local $halfVec v128)
    (local $builderNormVec v128)
    (local $localNormVec v128)
    (local $ampVec v128)
    (local $localScaleVec v128)
    (local $e0Vec v128)
    (local $spanVec v128)
    (local $rowBaseHVec v128)
    (local $rowStreamAVec v128)
    (local $rowWinSillVec v128)
    (local $rowInvBarVec v128)
    (local $rowBarPeakVec v128)
    (local $macroVec v128)
    (local $hillsVec v128)
    (local $ridgesVec v128)
    (local $localHVec v128)
    (local $sNormVec v128)
    (local $distVec v128)
    (local $rvVec v128)
    (local $modVec v128)
    (local $chanVec v128)
    (local $hVec v128)
    (local $shTVec v128)
    (local $shShelfVec v128)
    (local $macroCVec v128)
    (local $h0 f64)
    (local $h1 f64)
    (local $rgba0 i32)
    (local $rgba1 i32)

    (if (local.get $anyLand)
      (then
        (call $accumNoise
          (local.get $cw)
          (local.get $rh)
          (local.get $builderPeriodS)
          (local.get $builderGain)
          (local.get $builderOct)
          (i32.const 0))
        (if (i32.gt_s (local.get $localOct) (i32.const 0))
          (then
            (call $accumNoise
              (local.get $cw)
              (local.get $rh)
              (local.get $localPeriodS)
              (local.get $localGain)
              (local.get $localOct)
              (i32.const 1))))))

    (local.set $snowThresh (f64.mul (local.get $amp) (f64.const 1.55)))
    (local.set $rockThresh (f64.mul (local.get $amp) (local.get $rockAmpMul)))
    (local.set $capRockThresh (f64.mul (local.get $amp) (local.get $capRockAmpMul)))

    (local.set $zeroVec (f64x2.splat (f64.const 0.0)))
    (local.set $oneVec (f64x2.splat (f64.const 1.0)))
    (local.set $negOneVec (f64x2.splat (f64.const -1.0)))
    (local.set $halfVec (f64x2.splat (f64.const 0.5)))
    (local.set $builderNormVec (f64x2.splat (local.get $builderNorm)))
    (local.set $localNormVec (f64x2.splat (local.get $localNorm)))
    (local.set $ampVec (f64x2.splat (local.get $amp)))
    (local.set $localScaleVec (f64x2.splat (local.get $localScale)))
    (local.set $e0Vec (f64x2.splat (local.get $edge0)))
    (local.set $spanVec (f64x2.splat (f64.sub (local.get $edge1) (local.get $edge0))))

    (local.set $row (i32.const 0))
    (block $rowDone
      (loop $rowLp
        (br_if $rowDone (i32.ge_s (local.get $row) (local.get $rh)))
        (local.set $row8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $absU (f64.abs (f64.load offset=33952 (local.get $row8))))
        (local.set $rowBaseHVec (f64x2.splat (f64.load offset=35488 (local.get $row8))))
        (local.set $rowStreamAVec (f64x2.splat (f64.load offset=36000 (local.get $row8))))
        (local.set $rowWinSill (f64.load offset=36512 (local.get $row8)))
        (local.set $rowWinSillVec (f64x2.splat (local.get $rowWinSill)))
        (local.set $rowBarrierT (f64.load offset=37024 (local.get $row8)))
        (local.set $rowInvBarVec (f64x2.splat (f64.sub (f64.const 1.0) (local.get $rowBarrierT))))
        (local.set $rowBarPeakVec (f64x2.splat (f64.mul (local.get $rowBarrierT) (local.get $peak))))
        (local.set $rOff (i32.shl (local.get $row) (i32.const 5)))
        (local.set $rowOff (i32.mul (local.get $row) (local.get $cw)))

        (local.set $col (i32.const 0))
        (block $colDone
          (loop $colLp
            (br_if $colDone (i32.ge_s (local.get $col) (local.get $cw)))
            (local.set $hasNext (i32.lt_s (i32.add (local.get $col) (i32.const 1)) (local.get $cw)))
            (local.set $outOff (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 2)))
            (local.set $w0 (i32.load8_u offset=30880 (local.get $col)))
            (local.set $w1
              (select
                (i32.load8_u offset=30880 (i32.add (local.get $col) (i32.const 1)))
                (i32.const 1)
                (local.get $hasNext)))

            (if (i32.and (local.get $w0) (local.get $w1))
              (then
                (local.set $col8_0 (i32.shl (local.get $col) (i32.const 3)))
                (if (local.get $hasNext)
                  (then
                    (local.set $hVec (f64x2.add (v128.load offset=18592 (local.get $col8_0)) (local.get $rowWinSillVec)))
                    (i64.store offset=98304 (local.get $outOff)
                      (i64x2.extract_lane 0 (f32x4.demote_f64x2_zero (local.get $hVec))))
                    (i64.store offset=131072 (local.get $outOff)
                      (i64.load offset=31904 (i32.shl (local.get $col) (i32.const 2)))))
                  (else
                    (f32.store offset=98304 (local.get $outOff)
                      (f32.demote_f64 (f64.add (f64.load offset=18592 (local.get $col8_0)) (local.get $rowWinSill))))
                    (i32.store offset=131072 (local.get $outOff)
                      (i32.load offset=31904 (i32.shl (local.get $col) (i32.const 2)))))))
              (else
                (local.set $c0 (select (i32.add (local.get $col) (i32.const 1)) (local.get $col) (local.get $w0)))
                (local.set $c1 (select (local.get $c0) (i32.add (local.get $col) (i32.const 1)) (local.get $w1)))
                (local.set $pairAddr (i32.shl (i32.add (local.get $rowOff) (local.get $c0)) (i32.const 3)))
                (local.set $col8_0 (i32.shl (local.get $c0) (i32.const 3)))

                (local.set $macroVec
                  (f64x2.max
                    (local.get $negOneVec)
                    (f64x2.min
                      (local.get $oneVec)
                      (f64x2.div (v128.load offset=65536 (local.get $pairAddr)) (local.get $builderNormVec)))))

                (if (i32.gt_s (local.get $localOct) (i32.const 0))
                  (then
                    (local.set $hillsVec
                      (f64x2.max
                        (local.get $negOneVec)
                        (f64x2.min (local.get $oneVec) (f64x2.div (v128.load offset=98304 (local.get $pairAddr)) (local.get $localNormVec)))))
                    (local.set $ridgesVec
                      (f64x2.sub
                        (f64x2.max
                          (local.get $negOneVec)
                          (f64x2.min (local.get $oneVec) (f64x2.div (v128.load offset=131072 (local.get $pairAddr)) (local.get $localNormVec))))
                        (f64x2.splat (f64.const 0.35))))
                    (local.set $localHVec
                      (f64x2.mul
                        (f64x2.mul
                          (f64x2.add
                            (f64x2.mul (local.get $hillsVec) (f64x2.splat (f64.const 0.72)))
                            (f64x2.mul (local.get $ridgesVec) (f64x2.splat (f64.const 0.28))))
                          (local.get $ampVec))
                        (local.get $localScaleVec))))
                  (else
                    (local.set $localHVec (local.get $zeroVec))))

                (if (local.get $isTopopolis)
                  (then
                    (local.set $hVec
                      (f64x2.mul
                        (f64x2.add (f64x2.splat (f64.const 0.75)) (f64x2.mul (local.get $macroVec) (f64x2.splat (f64.const 0.3))))
                        (local.get $ampVec)))
                    (local.set $sNormVec (v128.load offset=26784 (local.get $col8_0)))
                    (local.set $distVec (local.get $oneVec))
                    (local.set $k (i32.const 0))
                    (block $rvDone
                      (loop $rvLp
                        (br_if $rvDone (i32.ge_s (local.get $k) (i32.const 4)))
                        (local.set $rvVec
                          (f64x2.add
                            (f64x2.sub
                              (local.get $sNormVec)
                              (f64x2.splat (f64.load offset=4256 (i32.add (local.get $rOff) (i32.shl (local.get $k) (i32.const 3))))))
                            (local.get $halfVec)))
                        (local.set $modVec (f64x2.sub (local.get $rvVec) (f64x2.floor (local.get $rvVec))))
                        (local.set $modVec
                          (v128.bitselect (local.get $zeroVec) (local.get $modVec) (f64x2.ge (local.get $modVec) (local.get $oneVec))))
                        (local.set $distVec
                          (f64x2.min (local.get $distVec) (f64x2.abs (f64x2.sub (local.get $modVec) (local.get $halfVec)))))
                        (local.set $k (i32.add (local.get $k) (i32.const 1)))
                        (br $rvLp)))
                    (local.set $chanVec
                      (f64x2.sub
                        (local.get $oneVec)
                        (call $smoothstep2 (local.get $e0Vec) (local.get $spanVec) (local.get $distVec))))
                    (local.set $hVec
                      (f64x2.add
                        (local.get $hVec)
                        (f64x2.mul (local.get $localHVec) (f64x2.sub (local.get $oneVec) (local.get $chanVec)))))
                    (local.set $hVec
                      (f64x2.sub
                        (local.get $hVec)
                        (f64x2.mul
                          (f64x2.mul (f64x2.mul (local.get $chanVec) (local.get $rowInvBarVec)) (f64x2.splat (f64.const 2.0)))
                          (local.get $ampVec))))
                    (local.set $macroCVec
                      (f64x2.max
                        (local.get $zeroVec)
                        (f64x2.min (local.get $oneVec) (f64x2.add (local.get $macroVec) (local.get $halfVec)))))
                    (local.set $hVec
                      (f64x2.add
                        (local.get $hVec)
                        (f64x2.mul
                          (local.get $rowBarPeakVec)
                          (f64x2.add (f64x2.splat (f64.const 0.7)) (f64x2.mul (f64x2.splat (f64.const 0.3)) (local.get $macroCVec)))))))
                  (else
                    (local.set $distVec
                      (f64x2.abs (f64x2.sub (local.get $rowStreamAVec) (v128.load offset=14496 (local.get $col8_0)))))
                    (local.set $chanVec
                      (f64x2.mul
                        (f64x2.sub
                          (local.get $oneVec)
                          (call $smoothstep2 (local.get $e0Vec) (local.get $spanVec) (local.get $distVec)))
                        (f64x2.splat (local.get $cutMul))))
                    (local.set $hVec
                      (f64x2.add
                        (f64x2.add
                          (f64x2.mul
                            (f64x2.sub
                              (f64x2.add
                                (f64x2.mul (local.get $macroVec) (f64x2.splat (local.get $macroScale)))
                                (f64x2.splat (local.get $waterBias)))
                              (f64x2.mul (local.get $chanVec) (f64x2.splat (local.get $cutScale))))
                            (local.get $ampVec))
                          (local.get $localHVec))
                        (local.get $rowBaseHVec)))
                    (local.set $shTVec (v128.load offset=22688 (local.get $col8_0)))
                    (local.set $shShelfVec (f64x2.add (v128.load offset=26784 (local.get $col8_0)) (local.get $rowWinSillVec)))
                    (local.set $hVec
                      (v128.bitselect
                        (f64x2.add
                          (local.get $shShelfVec)
                          (f64x2.mul (f64x2.sub (local.get $hVec) (local.get $shShelfVec)) (local.get $shTVec)))
                        (local.get $hVec)
                        (f64x2.ge (local.get $shTVec) (local.get $zeroVec))))))

                (local.set $h0 (f64x2.extract_lane 0 (local.get $hVec)))
                (local.set $rgba0
                  (call $classifyMatRgba
                    (local.get $h0)
                    (i32.load8_u offset=31392 (local.get $c0))
                    (local.get $isTopopolis)
                    (local.get $bandedMatOrder)
                    (local.get $absU)
                    (local.get $peak)
                    (local.get $snowThresh)
                    (local.get $rockThresh)
                    (local.get $capRockThresh)
                    (local.get $waterRgba)
                    (local.get $idSand)
                    (local.get $idGrass)
                    (local.get $idRock)
                    (local.get $idSnow)
                    (local.get $idFoundation)))

                (if (i32.eqz (i32.or (local.get $w0) (local.get $w1)))
                  (then
                    (local.set $h1 (f64x2.extract_lane 1 (local.get $hVec)))
                    (local.set $rgba1
                      (call $classifyMatRgba
                        (local.get $h1)
                        (i32.load8_u offset=31392 (local.get $c1))
                        (local.get $isTopopolis)
                        (local.get $bandedMatOrder)
                        (local.get $absU)
                        (local.get $peak)
                        (local.get $snowThresh)
                        (local.get $rockThresh)
                        (local.get $capRockThresh)
                        (local.get $waterRgba)
                        (local.get $idSand)
                        (local.get $idGrass)
                        (local.get $idRock)
                        (local.get $idSnow)
                        (local.get $idFoundation)))
                    (i64.store offset=98304 (local.get $outOff)
                      (i64x2.extract_lane 0 (f32x4.demote_f64x2_zero (local.get $hVec))))
                    (i32.store offset=131072 (local.get $outOff) (local.get $rgba0))
                    (i32.store offset=131076 (local.get $outOff) (local.get $rgba1)))
                  (else
                    (if (local.get $w0)
                      (then
                        (f32.store offset=98304 (local.get $outOff)
                          (f32.demote_f64 (f64.add (f64.load offset=18592 (i32.shl (local.get $col) (i32.const 3))) (local.get $rowWinSill))))
                        (i32.store offset=131072 (local.get $outOff)
                          (i32.load offset=31904 (i32.shl (local.get $col) (i32.const 2)))))
                      (else
                        (f32.store offset=98304 (local.get $outOff) (f32.demote_f64 (local.get $h0)))
                        (i32.store offset=131072 (local.get $outOff) (local.get $rgba0))))
                    (if (local.get $hasNext)
                      (then
                        (if (local.get $w1)
                          (then
                            (f32.store offset=98308 (local.get $outOff)
                              (f32.demote_f64 (f64.add (f64.load offset=18592 (i32.shl (i32.add (local.get $col) (i32.const 1)) (i32.const 3))) (local.get $rowWinSill))))
                            (i32.store offset=131076 (local.get $outOff)
                              (i32.load offset=31904 (i32.shl (i32.add (local.get $col) (i32.const 1)) (i32.const 2)))))
                          (else
                            (f32.store offset=98308 (local.get $outOff) (f32.demote_f64 (local.get $h0)))
                            (i32.store offset=131076 (local.get $outOff) (local.get $rgba0))))))))))

            (local.set $col (i32.add (local.get $col) (i32.const 2)))
            (br $colLp)))

        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rowLp))))
)

;; Hand-written WebAssembly Text (WAT) closed-cylinder overview band kernel for @arcward/worldgen
;; (`oneill-habitat-v1`, `oneill-banded-v1`, `topopolis-v1`, issue #5281).
;;
;; Strictly <= 4,096 bytes compiled with zero WASM imports so `new WebAssembly.Module(bytes)`
;; and `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
;; and Node without async public APIs.
;;
;; Evaluates a block `(cw <= 512, rh <= 64, cw * rh <= 8,192)` of overview texels with
;; 0-ULP bit-exact `f32` heights and byte-exact `RGBA8` albedo:
;;   - Separable periodic `fbm2` (`macro` + `local hills`) and `ridged2` (`local ridges`) over
;;     `[0..cw) x [0..rh)` with per-octave column prep amortized across all `rh` rows and
;;     per-cell gradient register reuse (`fxI == prevFxI && x1I == prevX1I`).
;;   - Window-column mask (`COL_WIN`) on `oneill-banded-v1` skips all macro + local noise.
;;   - `isTopopolis = 0` handles `oneill-habitat-v1` & `oneill-banded-v1`; `1` handles `topopolis-v1`.
;;
;; Static linear memory layout (6 pages = 393,216 bytes):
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
;;   26784  ..  30879 : COL_SHOULDER_SHELF[512] (f64)
;;   30880  ..  34975 : COL_SNORM[512] (f64)
;;   34976  ..  35487 : COL_WIN[512] (u8)
;;   35488  ..  35999 : COL_EDGE_CLASS[512] (u8)
;;   36000  ..  38047 : COL_WIN_RGBA[512] (u32)
;;   38048  ..  38559 : ROW_UNORM[64] (f64)
;;   38560  ..  39071 : ROW_MACRO_Y[64] (f64)
;;   39072  ..  39583 : ROW_LY[64] (f64)
;;   39584  ..  40095 : ROW_BASE_H[64] (f64)
;;   40096  ..  40607 : ROW_STREAM_A[64] (f64)
;;   40608  ..  41119 : ROW_WIN_SILL[64] (f64)
;;   41120  ..  41631 : ROW_BARRIER_T[64] (f64)
;;   41632  ..  45727 : SCR_X_CUR[512] (f64)
;;   45728  ..  49823 : SCR_TX[512] (f64)
;;   49824  ..  53919 : SCR_U[512] (f64)
;;   53920  ..  55967 : SCR_FX[512] (i32)
;;   55968  ..  58015 : SCR_X1[512] (i32)
;;   58016  ..  60063 : SCR_HX0_A[512] (i32)
;;   60064  ..  62111 : SCR_HX1_A[512] (i32)
;;   62112  ..  64159 : SCR_HX0_B[512] (i32)
;;   64160  ..  66207 : SCR_HX1_B[512] (i32)
;;   69632  .. 135167 : BUF_MACRO[8192] (f64)
;;   135168 .. 200703 : BUF_HILLS[8192] (f64)
;;   200704 .. 266239 : BUF_RIDGES[8192] (f64)
;;   266240 .. 299007 : OUT_HEIGHTS[8192] (f32)
;;   299008 .. 331775 : OUT_ALBEDO[8192] (u32 RGBA8)

(module
  (memory (export "mem") 6 6)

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

  ;; Hermite smoothstep matching @arcward/detmath smoothstep for finite inputs.
  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (f64.div
        (f64.sub (local.get $x) (local.get $e0))
        (f64.sub (local.get $e1) (local.get $e0))))
    (if (f64.lt (local.get $t) (f64.const 0.0))
      (then (local.set $t (f64.const 0.0)))
      (else
        (if (f64.gt (local.get $t) (f64.const 1.0))
          (then (local.set $t (f64.const 1.0))))))
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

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

  ;; Exact match for floorMod(v, 1) on v in (-1, 2).
  (func $floorModUnit (param $v f64) (result f64)
    (local $w f64)
    (if (f64.ge (local.get $v) (f64.const 1.0))
      (then (return (f64.sub (local.get $v) (f64.const 1.0)))))
    (if (f64.gt (local.get $v) (f64.const 0.0))
      (then (return (local.get $v))))
    (if (f64.eq (local.get $v) (f64.const 0.0))
      (then (return (f64.const 0.0))))
    (local.set $w (f64.add (local.get $v) (f64.const 1.0)))
    (if (f64.ge (local.get $w) (f64.const 1.0))
      (then (return (f64.const 0.0))))
    (local.get $w))

  ;; Separable macro 2D periodic gradient fBM accumulator over (cw x rh), skipping COL_WIN != 0.
  (func $accumMacro
    (param $cw i32)
    (param $rh i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $octCount i32)

    (local $oct i32)
    (local $col i32)
    (local $row i32)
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
    (local $hasPrev i32)
    (local $prevFxI i32)
    (local $prevX1I i32)
    (local $u f64)
    (local $v f64)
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
    (local $d00 f64)
    (local $d10 f64)
    (local $d01 f64)
    (local $d11 f64)
    (local $a f64)
    (local $b f64)
    (local $n f64)
    (local $rowOff i32)
    (local $addr i32)
    (local $col4 i32)
    (local $isFirst i32)

    (if (i32.le_s (local.get $octCount) (i32.const 0))
      (then (return)))

    (local.set $col (i32.const 0))
    (block $seedDone
      (loop $seedLp
        (br_if $seedDone (i32.ge_s (local.get $col) (local.get $cw)))
        (if (i32.eqz (i32.load8_u offset=34976 (local.get $col)))
          (then
            (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
            (f64.store offset=41632 (local.get $addr)
              (call $wrapPos
                (f64.load offset=6304 (local.get $addr))
                (local.get $firstPeriodX)))))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $seedLp)))

    (local.set $amp (f64.const 1.0))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (f64.const 1.0))
    (local.set $oct (i32.const 0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $octCount)))
        (local.set $isFirst (i32.eqz (local.get $oct)))
        (local.set $h0
          (i32.load offset=4096 (i32.shl (local.get $oct) (i32.const 2))))

        (local.set $col (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_s (local.get $col) (local.get $cw)))
            (if (i32.eqz (i32.load8_u offset=34976 (local.get $col)))
              (then
                (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                (local.set $x (f64.load offset=41632 (local.get $addr)))
                (local.set $fx (f64.floor (local.get $x)))
                (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
                (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
                (if (f64.eq (local.get $x1) (local.get $px))
                  (then (local.set $x1 (f64.const 0.0))))
                (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
                (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
                (f64.store offset=45728 (local.get $addr) (local.get $tx))
                (f64.store offset=49824 (local.get $addr) (call $fade (local.get $tx)))
                (i32.store offset=53920 (local.get $col4) (local.get $fxI))
                (i32.store offset=55968 (local.get $col4) (local.get $x1I))
                (i32.store offset=58016 (local.get $col4) (call $hashLane (local.get $h0) (local.get $fxI)))
                (i32.store offset=60064 (local.get $col4) (call $hashLane (local.get $h0) (local.get $x1I)))
                (f64.store offset=41632 (local.get $addr) (f64.mul (local.get $x) (f64.const 2.0)))))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (local.get $rh)))
            (local.set $y
              (f64.mul
                (f64.load offset=38560 (i32.shl (local.get $row) (i32.const 3)))
                (local.get $scalePow)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
            (local.set $v (call $fade (local.get $ty)))

            (local.set $rowOff (i32.mul (local.get $row) (local.get $cw)))
            (local.set $hasPrev (i32.const 0))
            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (local.get $cw)))
                (if (i32.eqz (i32.load8_u offset=34976 (local.get $col)))
                  (then
                    (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                    (local.set $fxI (i32.load offset=53920 (local.get $col4)))
                    (local.set $x1I (i32.load offset=55968 (local.get $col4)))
                    (if (i32.or
                          (i32.eqz (local.get $hasPrev))
                          (i32.or
                            (i32.ne (local.get $fxI) (local.get $prevFxI))
                            (i32.ne (local.get $x1I) (local.get $prevX1I))))
                      (then
                        (local.set $hasPrev (i32.const 1))
                        (local.set $prevFxI (local.get $fxI))
                        (local.set $prevX1I (local.get $x1I))
                        (local.set $hx0 (i32.load offset=58016 (local.get $col4)))
                        (local.set $hx1 (i32.load offset=60064 (local.get $col4)))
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

                    (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                    (local.set $tx (f64.load offset=45728 (local.get $addr)))
                    (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
                    (local.set $u (f64.load offset=49824 (local.get $addr)))

                    (local.set $d00 (f64.add (f64.mul (local.get $gx00) (local.get $tx)) (local.get $gy00Ty)))
                    (local.set $d10 (f64.add (f64.mul (local.get $gx10) (local.get $sx)) (local.get $gy10Ty)))
                    (local.set $d01 (f64.add (f64.mul (local.get $gx01) (local.get $tx)) (local.get $gy01Sy)))
                    (local.set $d11 (f64.add (f64.mul (local.get $gx11) (local.get $sx)) (local.get $gy11Sy)))

                    (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
                    (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
                    (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))

                    (local.set $addr (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3)))
                    (f64.store offset=69632 (local.get $addr)
                      (f64.add
                        (if (result f64) (local.get $isFirst)
                          (then (f64.const 0.0))
                          (else (f64.load offset=69632 (local.get $addr))))
                        (f64.mul (local.get $amp) (local.get $n))))))

                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $colLp)))

            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  ;; Fused separable local hills (fbm2 -> BUF_HILLS) + ridges (ridged2 -> BUF_RIDGES).
  (func $accumLocalDual
    (param $cw i32)
    (param $rh i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $octCount i32)

    (local $oct i32)
    (local $col i32)
    (local $row i32)
    (local $amp f64)
    (local $px f64)
    (local $scalePow f64)
    (local $h0A i32)
    (local $h0B i32)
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
    (local $hasPrev i32)
    (local $prevFxI i32)
    (local $prevX1I i32)
    (local $u f64)
    (local $v f64)
    (local $hx0A i32)
    (local $hx1A i32)
    (local $hx0B i32)
    (local $hx1B i32)
    (local $i00 i32)
    (local $i10 i32)
    (local $i01 i32)
    (local $i11 i32)
    (local $gx00A f64)
    (local $gx10A f64)
    (local $gx01A f64)
    (local $gx11A f64)
    (local $gy00TyA f64)
    (local $gy10TyA f64)
    (local $gy01SyA f64)
    (local $gy11SyA f64)
    (local $gx00B f64)
    (local $gx10B f64)
    (local $gx01B f64)
    (local $gx11B f64)
    (local $gy00TyB f64)
    (local $gy10TyB f64)
    (local $gy01SyB f64)
    (local $gy11SyB f64)
    (local $d00 f64)
    (local $d10 f64)
    (local $d01 f64)
    (local $d11 f64)
    (local $a f64)
    (local $b f64)
    (local $n f64)
    (local $r f64)
    (local $rowOff i32)
    (local $addr i32)
    (local $col4 i32)
    (local $isFirst i32)

    (if (i32.le_s (local.get $octCount) (i32.const 0))
      (then (return)))

    (local.set $col (i32.const 0))
    (block $seedDone
      (loop $seedLp
        (br_if $seedDone (i32.ge_s (local.get $col) (local.get $cw)))
        (if (i32.eqz (i32.load8_u offset=34976 (local.get $col)))
          (then
            (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
            (f64.store offset=41632 (local.get $addr)
              (call $wrapPos
                (f64.load offset=10400 (local.get $addr))
                (local.get $firstPeriodX)))))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $seedLp)))

    (local.set $amp (f64.const 1.0))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (f64.const 1.0))
    (local.set $oct (i32.const 0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $octCount)))
        (local.set $isFirst (i32.eqz (local.get $oct)))
        (local.set $col4 (i32.shl (local.get $oct) (i32.const 2)))
        (local.set $h0A (i32.load offset=4128 (local.get $col4)))
        (local.set $h0B (i32.load offset=4160 (local.get $col4)))

        (local.set $col (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_s (local.get $col) (local.get $cw)))
            (if (i32.eqz (i32.load8_u offset=34976 (local.get $col)))
              (then
                (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                (local.set $x (f64.load offset=41632 (local.get $addr)))
                (local.set $fx (f64.floor (local.get $x)))
                (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
                (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
                (if (f64.eq (local.get $x1) (local.get $px))
                  (then (local.set $x1 (f64.const 0.0))))
                (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
                (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
                (f64.store offset=45728 (local.get $addr) (local.get $tx))
                (f64.store offset=49824 (local.get $addr) (call $fade (local.get $tx)))
                (i32.store offset=53920 (local.get $col4) (local.get $fxI))
                (i32.store offset=55968 (local.get $col4) (local.get $x1I))
                (i32.store offset=58016 (local.get $col4) (call $hashLane (local.get $h0A) (local.get $fxI)))
                (i32.store offset=60064 (local.get $col4) (call $hashLane (local.get $h0A) (local.get $x1I)))
                (i32.store offset=62112 (local.get $col4) (call $hashLane (local.get $h0B) (local.get $fxI)))
                (i32.store offset=64160 (local.get $col4) (call $hashLane (local.get $h0B) (local.get $x1I)))
                (f64.store offset=41632 (local.get $addr) (f64.mul (local.get $x) (f64.const 2.0)))))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (local.get $rh)))
            (local.set $y
              (f64.mul
                (f64.load offset=39072 (i32.shl (local.get $row) (i32.const 3)))
                (local.get $scalePow)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
            (local.set $v (call $fade (local.get $ty)))

            (local.set $rowOff (i32.mul (local.get $row) (local.get $cw)))
            (local.set $hasPrev (i32.const 0))
            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (local.get $cw)))
                (if (i32.eqz (i32.load8_u offset=34976 (local.get $col)))
                  (then
                    (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                    (local.set $fxI (i32.load offset=53920 (local.get $col4)))
                    (local.set $x1I (i32.load offset=55968 (local.get $col4)))
                    (if (i32.or
                          (i32.eqz (local.get $hasPrev))
                          (i32.or
                            (i32.ne (local.get $fxI) (local.get $prevFxI))
                            (i32.ne (local.get $x1I) (local.get $prevX1I))))
                      (then
                        (local.set $hasPrev (i32.const 1))
                        (local.set $prevFxI (local.get $fxI))
                        (local.set $prevX1I (local.get $x1I))
                        (local.set $hx0A (i32.load offset=58016 (local.get $col4)))
                        (local.set $hx1A (i32.load offset=60064 (local.get $col4)))
                        (local.set $i00 (i32.shl (i32.shr_u (call $hashY (local.get $hx0A) (local.get $fyI)) (i32.const 24)) (i32.const 3)))
                        (local.set $i10 (i32.shl (i32.shr_u (call $hashY (local.get $hx1A) (local.get $fyI)) (i32.const 24)) (i32.const 3)))
                        (local.set $i01 (i32.shl (i32.shr_u (call $hashY (local.get $hx0A) (local.get $y1I)) (i32.const 24)) (i32.const 3)))
                        (local.set $i11 (i32.shl (i32.shr_u (call $hashY (local.get $hx1A) (local.get $y1I)) (i32.const 24)) (i32.const 3)))
                        (local.set $gx00A (f64.load (local.get $i00)))
                        (local.set $gx10A (f64.load (local.get $i10)))
                        (local.set $gx01A (f64.load (local.get $i01)))
                        (local.set $gx11A (f64.load (local.get $i11)))
                        (local.set $gy00TyA (f64.mul (f64.load offset=2048 (local.get $i00)) (local.get $ty)))
                        (local.set $gy10TyA (f64.mul (f64.load offset=2048 (local.get $i10)) (local.get $ty)))
                        (local.set $gy01SyA (f64.mul (f64.load offset=2048 (local.get $i01)) (local.get $sy)))
                        (local.set $gy11SyA (f64.mul (f64.load offset=2048 (local.get $i11)) (local.get $sy)))

                        (local.set $hx0B (i32.load offset=62112 (local.get $col4)))
                        (local.set $hx1B (i32.load offset=64160 (local.get $col4)))
                        (local.set $i00 (i32.shl (i32.shr_u (call $hashY (local.get $hx0B) (local.get $fyI)) (i32.const 24)) (i32.const 3)))
                        (local.set $i10 (i32.shl (i32.shr_u (call $hashY (local.get $hx1B) (local.get $fyI)) (i32.const 24)) (i32.const 3)))
                        (local.set $i01 (i32.shl (i32.shr_u (call $hashY (local.get $hx0B) (local.get $y1I)) (i32.const 24)) (i32.const 3)))
                        (local.set $i11 (i32.shl (i32.shr_u (call $hashY (local.get $hx1B) (local.get $y1I)) (i32.const 24)) (i32.const 3)))
                        (local.set $gx00B (f64.load (local.get $i00)))
                        (local.set $gx10B (f64.load (local.get $i10)))
                        (local.set $gx01B (f64.load (local.get $i01)))
                        (local.set $gx11B (f64.load (local.get $i11)))
                        (local.set $gy00TyB (f64.mul (f64.load offset=2048 (local.get $i00)) (local.get $ty)))
                        (local.set $gy10TyB (f64.mul (f64.load offset=2048 (local.get $i10)) (local.get $ty)))
                        (local.set $gy01SyB (f64.mul (f64.load offset=2048 (local.get $i01)) (local.get $sy)))
                        (local.set $gy11SyB (f64.mul (f64.load offset=2048 (local.get $i11)) (local.get $sy)))))

                    (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                    (local.set $tx (f64.load offset=45728 (local.get $addr)))
                    (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
                    (local.set $u (f64.load offset=49824 (local.get $addr)))

                    (local.set $d00 (f64.add (f64.mul (local.get $gx00A) (local.get $tx)) (local.get $gy00TyA)))
                    (local.set $d10 (f64.add (f64.mul (local.get $gx10A) (local.get $sx)) (local.get $gy10TyA)))
                    (local.set $d01 (f64.add (f64.mul (local.get $gx01A) (local.get $tx)) (local.get $gy01SyA)))
                    (local.set $d11 (f64.add (f64.mul (local.get $gx11A) (local.get $sx)) (local.get $gy11SyA)))
                    (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
                    (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
                    (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))

                    (local.set $addr (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3)))
                    (f64.store offset=135168 (local.get $addr)
                      (f64.add
                        (if (result f64) (local.get $isFirst)
                          (then (f64.const 0.0))
                          (else (f64.load offset=135168 (local.get $addr))))
                        (f64.mul (local.get $amp) (local.get $n))))

                    (local.set $d00 (f64.add (f64.mul (local.get $gx00B) (local.get $tx)) (local.get $gy00TyB)))
                    (local.set $d10 (f64.add (f64.mul (local.get $gx10B) (local.get $sx)) (local.get $gy10TyB)))
                    (local.set $d01 (f64.add (f64.mul (local.get $gx01B) (local.get $tx)) (local.get $gy01SyB)))
                    (local.set $d11 (f64.add (f64.mul (local.get $gx11B) (local.get $sx)) (local.get $gy11SyB)))
                    (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
                    (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
                    (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))
                    (local.set $r (f64.sub (f64.const 1.0) (f64.abs (local.get $n))))
                    (local.set $n (f64.sub (f64.mul (f64.mul (f64.const 2.0) (local.get $r)) (local.get $r)) (f64.const 1.0)))

                    (f64.store offset=200704 (local.get $addr)
                      (f64.add
                        (if (result f64) (local.get $isFirst)
                          (then (f64.const 0.0))
                          (else (f64.load offset=200704 (local.get $addr))))
                        (f64.mul (local.get $amp) (local.get $n))))))

                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $colLp)))

            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (f64.const 2.0)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (f64.const 2.0)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  ;; Evaluates a block (cw x rh) of overview texels into OUT_HEIGHTS (f32) and OUT_ALBEDO (RGBA8).
  ;; `isTopopolis = 0` covers both `oneill-habitat-v1` (bandedMatOrder=0) and `oneill-banded-v1` (bandedMatOrder=1);
  ;; `isTopopolis = 1` covers `topopolis-v1`.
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
    (local $idx i32)
    (local $addr8 i32)
    (local $col8 i32)
    (local $row8 i32)
    (local $k i32)
    (local $rOff i32)
    (local $uNorm f64)
    (local $absU f64)
    (local $rowBaseH f64)
    (local $rowStreamA f64)
    (local $rowWinSill f64)
    (local $rowBarrierT f64)
    (local $macro f64)
    (local $hills f64)
    (local $ridges f64)
    (local $localH f64)
    (local $dist f64)
    (local $d f64)
    (local $channel f64)
    (local $h f64)
    (local $shT f64)
    (local $shShelf f64)
    (local $macroC f64)
    (local $edgeClass i32)
    (local $mat i32)
    (local $rgba i32)
    (local $snowThresh f64)
    (local $rockThresh f64)
    (local $capRockThresh f64)
    (local $outOff i32)

    (if (local.get $anyLand)
      (then
        (call $accumMacro
          (local.get $cw)
          (local.get $rh)
          (local.get $builderPeriodS)
          (local.get $builderGain)
          (local.get $builderOct))
        (if (i32.gt_s (local.get $localOct) (i32.const 0))
          (then
            (call $accumLocalDual
              (local.get $cw)
              (local.get $rh)
              (local.get $localPeriodS)
              (local.get $localGain)
              (local.get $localOct))))))

    (local.set $snowThresh (f64.mul (local.get $amp) (f64.const 1.55)))
    (local.set $rockThresh (f64.mul (local.get $amp) (local.get $rockAmpMul)))
    (local.set $capRockThresh (f64.mul (local.get $amp) (local.get $capRockAmpMul)))

    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $rowDone
      (loop $rowLp
        (br_if $rowDone (i32.ge_s (local.get $row) (local.get $rh)))
        (local.set $row8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $uNorm (f64.load offset=38048 (local.get $row8)))
        (local.set $absU (f64.abs (local.get $uNorm)))
        (local.set $rowBaseH (f64.load offset=39584 (local.get $row8)))
        (local.set $rowStreamA (f64.load offset=40096 (local.get $row8)))
        (local.set $rowWinSill (f64.load offset=40608 (local.get $row8)))
        (local.set $rowBarrierT (f64.load offset=41120 (local.get $row8)))
        (local.set $rOff (i32.shl (local.get $row) (i32.const 5)))

        (local.set $col (i32.const 0))
        (block $colDone
          (loop $colLp
            (br_if $colDone (i32.ge_s (local.get $col) (local.get $cw)))
            (local.set $col8 (i32.shl (local.get $col) (i32.const 3)))
            (local.set $outOff (i32.shl (local.get $idx) (i32.const 2)))

            (if (i32.load8_u offset=34976 (local.get $col))
              (then
                (local.set $h (f64.add (f64.load offset=18592 (local.get $col8)) (local.get $rowWinSill)))
                (local.set $rgba (i32.load offset=36000 (i32.shl (local.get $col) (i32.const 2)))))
              (else
                (local.set $addr8 (i32.shl (local.get $idx) (i32.const 3)))
                (local.set $macro
                  (call $clampUnit
                    (f64.div (f64.load offset=69632 (local.get $addr8)) (local.get $builderNorm))))
                (if (i32.gt_s (local.get $localOct) (i32.const 0))
                  (then
                    (local.set $hills
                      (call $clampUnit
                        (f64.div (f64.load offset=135168 (local.get $addr8)) (local.get $localNorm))))
                    (local.set $ridges
                      (f64.sub
                        (call $clampUnit
                          (f64.div (f64.load offset=200704 (local.get $addr8)) (local.get $localNorm)))
                        (f64.const 0.35)))
                    (local.set $localH
                      (f64.mul
                        (f64.mul
                          (f64.add
                            (f64.mul (local.get $hills) (f64.const 0.72))
                            (f64.mul (local.get $ridges) (f64.const 0.28)))
                          (local.get $amp))
                        (local.get $localScale))))
                  (else
                    (local.set $localH (f64.const 0.0))))

                (if (local.get $isTopopolis)
                  (then
                    (local.set $h (f64.mul (f64.add (f64.const 0.75) (f64.mul (local.get $macro) (f64.const 0.3))) (local.get $amp)))
                    (local.set $dist (f64.const 1.0))
                    (local.set $k (i32.const 0))
                    (block $rvDone
                      (loop $rvLp
                        (br_if $rvDone (i32.ge_s (local.get $k) (i32.const 4)))
                        (local.set $d
                          (f64.abs
                            (f64.sub
                              (call $floorModUnit
                                (f64.add
                                  (f64.sub
                                    (f64.load offset=30880 (local.get $col8))
                                    (f64.load offset=4256 (i32.add (local.get $rOff) (i32.shl (local.get $k) (i32.const 3)))))
                                  (f64.const 0.5)))
                              (f64.const 0.5))))
                        (if (f64.lt (local.get $d) (local.get $dist))
                          (then (local.set $dist (local.get $d))))
                        (local.set $k (i32.add (local.get $k) (i32.const 1)))
                        (br $rvLp)))
                    (local.set $channel
                      (f64.sub (f64.const 1.0)
                        (call $smoothstep (local.get $edge0) (local.get $edge1) (local.get $dist))))
                    (local.set $h (f64.add (local.get $h) (f64.mul (local.get $localH) (f64.sub (f64.const 1.0) (local.get $channel)))))
                    (local.set $h
                      (f64.sub
                        (local.get $h)
                        (f64.mul
                          (f64.mul (f64.mul (local.get $channel) (f64.sub (f64.const 1.0) (local.get $rowBarrierT))) (f64.const 2.0))
                          (local.get $amp))))
                    (local.set $macroC (f64.add (local.get $macro) (f64.const 0.5)))
                    (if (f64.lt (local.get $macroC) (f64.const 0.0))
                      (then (local.set $macroC (f64.const 0.0)))
                      (else
                        (if (f64.gt (local.get $macroC) (f64.const 1.0))
                          (then (local.set $macroC (f64.const 1.0))))))
                    (local.set $h
                      (f64.add
                        (local.get $h)
                        (f64.mul
                          (f64.mul (local.get $rowBarrierT) (local.get $peak))
                          (f64.add (f64.const 0.7) (f64.mul (f64.const 0.3) (local.get $macroC)))))))
                  (else
                    (local.set $dist (f64.abs (f64.sub (local.get $rowStreamA) (f64.load offset=14496 (local.get $col8)))))
                    (local.set $channel
                      (f64.mul
                        (f64.sub (f64.const 1.0)
                          (call $smoothstep (local.get $edge0) (local.get $edge1) (local.get $dist)))
                        (local.get $cutMul)))
                    (local.set $h
                      (f64.add
                        (f64.add
                          (f64.mul
                            (f64.sub
                              (f64.add (f64.mul (local.get $macro) (local.get $macroScale)) (local.get $waterBias))
                              (f64.mul (local.get $channel) (local.get $cutScale)))
                            (local.get $amp))
                          (local.get $localH))
                        (local.get $rowBaseH)))
                    (local.set $shT (f64.load offset=22688 (local.get $col8)))
                    (if (f64.ge (local.get $shT) (f64.const 0.0))
                      (then
                        (local.set $shShelf (f64.add (f64.load offset=26784 (local.get $col8)) (local.get $rowWinSill)))
                        (local.set $h
                          (f64.add
                            (local.get $shShelf)
                            (f64.mul (f64.sub (local.get $h) (local.get $shShelf)) (local.get $shT))))))))

                (block $matDone
                  (if (f64.le (local.get $h) (f64.const 0.0))
                    (then (local.set $rgba (local.get $waterRgba)) (br $matDone)))
                  (local.set $edgeClass (i32.load8_u offset=35488 (local.get $col)))
                  (if (i32.eq (local.get $edgeClass) (i32.const 1))
                    (then (local.set $mat (local.get $idFoundation)))
                    (else
                      (if (i32.eq (local.get $edgeClass) (i32.const 2))
                        (then (local.set $mat (local.get $idRock)))
                        (else
                          (if (f64.lt (local.get $h) (f64.const 3.5))
                            (then (local.set $mat (local.get $idSand)))
                            (else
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
                                                (else (local.set $mat (local.get $idGrass))))))))))))))))))
                  (local.set $rgba (i32.load offset=4192 (i32.shl (local.get $mat) (i32.const 2)))))))

            (f32.store offset=266240 (local.get $outOff) (f32.demote_f64 (local.get $h)))
            (i32.store offset=299008 (local.get $outOff) (local.get $rgba))
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colLp)))

        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rowLp))))
)

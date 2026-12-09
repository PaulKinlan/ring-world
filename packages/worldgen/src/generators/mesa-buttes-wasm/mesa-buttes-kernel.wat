;; Hand-written WebAssembly Text (WAT) Mesa Buttes tile heightfield & material kernel
;; for @arcward/worldgen (`mesa-buttes-v1`, Paul Request #13, Refs #736, #2219).
;;
;; Strictly <= 4,096 bytes compiled with zero WASM imports and static 2-page linear memory
;; (131,072 bytes, zero memory.grow), so `new WebAssembly.Module(bytes)` and
;; `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
;; and Node without async public APIs.
;;
;; Key bit-exact (0 ULP) accelerations over pure-TS per-cell evaluation:
;;   1. Separable per-octave noise pass (`$accumField`) handling `macroFbm`, `desertRippleH`,
;;      `broadFbm`, and `broadRidge` with 67x column prep and register-cached cell gradients
;;      across same-cell spans.
;;   2. Exact pure-WAT fdlibm `$dcosSmall` (matching @arcward/detmath `dcos` bit-for-bit
;;      for all finite |x| <= 16, covering `uNorm * 6 + macroFbm * 2` in [-8, +8]).
;;   3. Static 2-page memory reuse: `OUT_HEIGHTS` (f32) monotonically overwrites already-read
;;      `BUF_MACRO` (f64) at `16384 + idx*4 <= 16384 + idx*8`, while `OUT_MAT` lives in a
;;      disjoint tail region `126464..130688`.
;;
;; Memory layout (2 pages = 131,072 bytes):
;;   0      ..  2047 : GX[256] (f64)
;;   2048   ..  4095 : GY[256] (f64)
;;   4096   ..  4223 : OCT_H0_BUILDER[32] (i32)
;;   4224   ..  4351 : OCT_H0_LOCAL[32] (i32)
;;   4352   ..  4367 : OCT_H0_MESA_FBM[4] (i32)
;;   4368   ..  4383 : OCT_H0_MESA_RIDGED[4] (i32)
;;   4480   ..  4495 : OUT_MINMAX[2] (f64: [0]=minH, [1]=maxH)
;;   4544   ..  5079 : COL_MACRO_X[67] (f64)
;;   5080   ..  5615 : COL_LX[67] (f64)
;;   5616   ..  6151 : COL_MX[67] (f64)
;;   6152   ..  6687 : COL_WASH_WAVE[67] (f64)
;;   6688   ..  7223 : COL_OASIS_SIN[67] (f64)
;;   7224   ..  7759 : ROW_UNORM[67] (f64)
;;   7760   ..  8295 : ROW_MACRO_Y[67] (f64)
;;   8296   ..  8831 : ROW_LY[67] (f64)
;;   8832   ..  9367 : ROW_MY[67] (f64)
;;   9368   ..  9903 : ROW_RIM_LIFT[67] (f64)
;;   9904   .. 10439 : ROW_OASIS_EDGE[67] (f64)
;;   10440  .. 10975 : ROW_OASIS_U[67] (f64)
;;   11008  .. 11543 : SCR_X_CUR[67] (f64)
;;   11544  .. 12079 : SCR_TX[67] (f64)
;;   12080  .. 12615 : SCR_U[67] (f64)
;;   12616  .. 12883 : SCR_FX[67] (i32)
;;   12884  .. 13151 : SCR_X1[67] (i32)
;;   13152  .. 13419 : SCR_HX0[67] (i32)
;;   13420  .. 13687 : SCR_HX1[67] (i32)
;;   16384  .. 52295 : BUF_MACRO[4489] (f64); OUT_HEIGHTS[4489] (f32) aliases 16384..34339
;;   53248  .. 89159 : BUF_RIPPLE[4489] (f64)
;;   89600  ..125511 : BUF_MESA[4489] (f64)
;;   126464 ..130688 : OUT_MAT[4225] (u8)

(module
  (memory (export "mem") 2)

  ;; xxHash32 lane update matching @arcward/noise bit-for-bit.
  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17))
      (i32.const 668265263)))

  ;; xxHash32 final lane + avalanche matching @arcward/noise bit-for-bit.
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

  ;; Gradient table byte offset `(hashY(hx, y) >>> 24) * 8`.
  (func $gIdx (param $hx i32) (param $y i32) (result i32)
    (i32.shl (i32.shr_u (call $hashY (local.get $hx) (local.get $y)) (i32.const 24)) (i32.const 3)))

  ;; Quintic fade 6t^5 - 15t^4 + 10t^3 matching packages/noise/src/lattice.ts fade.
  (func $fade (param $t f64) (result f64)
    (f64.mul
      (f64.mul (f64.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64.add
        (f64.mul (local.get $t) (f64.sub (f64.mul (local.get $t) (f64.const 6.0)) (f64.const 15.0)))
        (f64.const 10.0))))

  ;; Clamp f64 to [-1, 1] matching packages/noise/src/lattice.ts clampUnit.
  (func $clampUnit (param $v f64) (result f64)
    (if (f64.lt (local.get $v) (f64.const -1.0))
      (then (return (f64.const -1.0))))
    (if (f64.gt (local.get $v) (f64.const 1.0))
      (then (return (f64.const 1.0))))
    (local.get $v))

  ;; Hermite smoothstep matching @arcward/detmath smoothstep for finite inputs (e1 > e0).
  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0))))
    (if (f64.lt (local.get $t) (f64.const 0.0))
      (then (return (f64.const 0.0))))
    (if (f64.gt (local.get $t) (f64.const 1.0))
      (then (return (f64.const 1.0))))
    (f64.mul (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  ;; Exact periodic wrap into [0, period) when period > 0 matching lattice.ts wrap.
  (func $wrapPos (param $x f64) (param $period f64) (result f64)
    (local $r f64)
    (local $zero f64)
    (local.set $zero (f64.const 0.0))
    (if (i32.or
          (f64.eq (local.get $period) (local.get $zero))
          (i32.and (f64.ge (local.get $x) (local.get $zero)) (f64.lt (local.get $x) (local.get $period))))
      (then (return (f64.add (local.get $x) (local.get $zero)))))
    (local.set $r
      (f64.sub (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $period))) (local.get $period))))
    (if (f64.lt (local.get $r) (local.get $zero))
      (then (local.set $r (f64.add (local.get $r) (local.get $period)))))
    (if (f64.ge (local.get $r) (local.get $period))
      (then (local.set $r (f64.sub (local.get $r) (local.get $period)))))
    (f64.add (local.get $r) (local.get $zero)))

  ;; fdlibm kernelCos(x, y) matching @arcward/detmath bit-for-bit.
  (func $kernelCos (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $hz f64)
    (local $one f64)
    (local.set $one (f64.const 1.0))
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.mul (local.get $z)
          (f64.add (f64.const 0.0416666666666666)
            (f64.mul (local.get $z)
              (f64.add (f64.const -0.001388888888887411)
                (f64.mul (local.get $z) (f64.const 0.00002480158728947673))))))
        (f64.mul (f64.mul (local.get $w) (local.get $w))
          (f64.add (f64.const -2.7557314351390663e-7)
            (f64.mul (local.get $z)
              (f64.add (f64.const 2.087572321298175e-9)
                (f64.mul (local.get $z) (f64.const -1.1359647557788195e-11))))))))
    (local.set $hz (f64.mul (f64.const 0.5) (local.get $z)))
    (local.set $w (f64.sub (local.get $one) (local.get $hz)))
    (f64.add (local.get $w)
      (f64.add
        (f64.sub (f64.sub (local.get $one) (local.get $w)) (local.get $hz))
        (f64.sub (f64.mul (local.get $z) (local.get $r)) (f64.mul (local.get $x) (local.get $y))))))

  ;; fdlibm kernelSin(x, y, true) matching @arcward/detmath bit-for-bit.
  (func $kernelSin (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $v f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    (local.set $r
      (f64.add
        (f64.add (f64.const 0.00833333333332249)
          (f64.mul (local.get $z)
            (f64.add (f64.const -0.0001984126982985795)
              (f64.mul (local.get $z) (f64.const 0.0000027557313707070068)))))
        (f64.mul (f64.mul (local.get $z) (local.get $w))
          (f64.add (f64.const -2.5050760253406863e-8)
            (f64.mul (local.get $z) (f64.const 1.58969099521155e-10))))))
    (local.set $v (f64.mul (local.get $z) (local.get $x)))
    (f64.sub (local.get $x)
      (f64.sub
        (f64.sub
          (f64.mul (local.get $z)
            (f64.sub (f64.mul (f64.const 0.5) (local.get $y)) (f64.mul (local.get $v) (local.get $r))))
          (local.get $y))
        (f64.mul (local.get $v) (f64.const -0.16666666666666632)))))

  ;; Exact deterministic cosine matching @arcward/detmath `dcos` bit-for-bit for |x| <= 16.
  (func $dcosSmall (param $x f64) (result f64)
    (local $ix i32)
    (local $j i32)
    (local $i i32)
    (local $q i32)
    (local $nF f64)
    (local $r f64)
    (local $w f64)
    (local $t f64)
    (local $y0 f64)
    (local $y1 f64)
    (local $res f64)

    (local.set $x (f64.abs (local.get $x)))
    (local.set $ix (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32))))
    (if (i32.le_s (local.get $ix) (i32.const 0x3fe921fb))
      (then
        (if (i32.lt_s (local.get $ix) (i32.const 0x3e46a09e))
          (then (return (f64.const 1.0))))
        (return (call $kernelCos (local.get $x) (f64.const 0.0)))))

    ;; 146-bit 3-stage Cody-Waite reduction matching rempio2.ts medium(x, ix) for x > 0.
    (local.set $nF (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 0.6366197723675814)) (f64.const 0.5))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $nF) (f64.const 1.5707963267341256))))
    (local.set $w (f64.mul (local.get $nF) (f64.const 6.077100506506192e-11)))
    (local.set $j (i32.shr_s (local.get $ix) (i32.const 20)))
    (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
    (local.set $i
      (i32.sub (local.get $j)
        (i32.and (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $y0)) (i64.const 52))) (i32.const 0x7ff))))
    (if (i32.gt_s (local.get $i) (i32.const 16))
      (then
        (local.set $t (local.get $r))
        (local.set $w (f64.mul (local.get $nF) (f64.const 6.07710050359346e-11)))
        (local.set $r (f64.sub (local.get $t) (local.get $w)))
        (local.set $w
          (f64.sub
            (f64.mul (local.get $nF) (f64.const 2.912732056093356e-20))
            (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))))
        (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
        (local.set $i
          (i32.sub (local.get $j)
            (i32.and (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $y0)) (i64.const 52))) (i32.const 0x7ff))))
        (if (i32.gt_s (local.get $i) (i32.const 46))
          (then
            (local.set $t (local.get $r))
            (local.set $w (f64.mul (local.get $nF) (f64.const 2.9127320548227e-20)))
            (local.set $r (f64.sub (local.get $t) (local.get $w)))
            (local.set $w
              (f64.sub
                (f64.mul (local.get $nF) (f64.const 1.2706558760139879e-29))
                (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))))
            (local.set $y0 (f64.sub (local.get $r) (local.get $w)))))))
    (local.set $y1 (f64.sub (f64.sub (local.get $r) (local.get $y0)) (local.get $w)))

    (local.set $q (i32.and (i32.trunc_f64_s (local.get $nF)) (i32.const 3)))
    (if (i32.eqz (local.get $q))
      (then (return (call $kernelCos (local.get $y0) (local.get $y1)))))
    (if (i32.eq (local.get $q) (i32.const 1))
      (then (return (f64.neg (call $kernelSin (local.get $y0) (local.get $y1))))))
    (if (i32.eq (local.get $q) (i32.const 2))
      (then (return (f64.neg (call $kernelCos (local.get $y0) (local.get $y1))))))
    (call $kernelSin (local.get $y0) (local.get $y1)))

  ;; Separable 2D periodic gradient noise over 67x67 (colXBase[67], rowYBase[67]) -> outBase[4489].
  ;; mode == 0: multi-octave fbm2 raw sum -> outBase (caller divides by norm & clamps).
  ;; mode == 1: 1-octave broadFbm -> writes `(clampUnit(n) * 0.5 + 0.5) * 0.62` into outBase.
  ;; mode == 2: 1-octave broadRidge -> adds `clampUnit(2*r*r - 1) * 0.38` into outBase.
  (func $accumField
    (param $h0Base i32)
    (param $colXBase i32)
    (param $rowYBase i32)
    (param $outBase i32)
    (param $firstPeriodX f64)
    (param $gain f64)
    (param $octCount i32)
    (param $mode i32)

    (local $oct i32)
    (local $col i32)
    (local $row i32)
    (local $amp f64)
    (local $px f64)
    (local $scalePow f64)
    (local $zero f64)
    (local $one f64)
    (local $two f64)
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
    (local $r f64)
    (local $rowOff i32)
    (local $addr i32)
    (local $col4 i32)
    (local $isFirst i32)

    (if (i32.le_s (local.get $octCount) (i32.const 0))
      (then (return)))

    (local.set $zero (f64.const 0.0))
    (local.set $one (f64.const 1.0))
    (local.set $two (f64.const 2.0))

    (local.set $col (i32.const 0))
    (block $seedDone
      (loop $seedLp
        (br_if $seedDone (i32.ge_s (local.get $col) (i32.const 67)))
        (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
        (f64.store offset=11008 (local.get $addr)
          (call $wrapPos (f64.load (i32.add (local.get $colXBase) (local.get $addr))) (local.get $firstPeriodX)))
        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br $seedLp)))

    (local.set $amp (local.get $one))
    (local.set $px (local.get $firstPeriodX))
    (local.set $scalePow (local.get $one))
    (local.set $oct (i32.const 0))
    (block $octDone
      (loop $octLp
        (br_if $octDone (i32.ge_s (local.get $oct) (local.get $octCount)))
        (local.set $isFirst (i32.eqz (local.get $oct)))
        (local.set $h0 (i32.load (i32.add (local.get $h0Base) (i32.shl (local.get $oct) (i32.const 2)))))

        (local.set $col (i32.const 0))
        (block $colPrepDone
          (loop $colPrepLp
            (br_if $colPrepDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
            (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
            (local.set $x (f64.load offset=11008 (local.get $addr)))
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $x1 (f64.add (local.get $fx) (local.get $one)))
            (if (f64.eq (local.get $x1) (local.get $px))
              (then (local.set $x1 (local.get $zero))))
            (local.set $fxI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx))))
            (local.set $x1I (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1))))
            (f64.store offset=11544 (local.get $addr) (local.get $tx))
            (f64.store offset=12080 (local.get $addr) (call $fade (local.get $tx)))
            (i32.store offset=12616 (local.get $col4) (local.get $fxI))
            (i32.store offset=12884 (local.get $col4) (local.get $x1I))
            (i32.store offset=13152 (local.get $col4) (call $hashLane (local.get $h0) (local.get $fxI)))
            (i32.store offset=13420 (local.get $col4) (call $hashLane (local.get $h0) (local.get $x1I)))
            (f64.store offset=11008 (local.get $addr) (f64.mul (local.get $x) (local.get $two)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $colPrepLp)))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLp
            (br_if $rowDone (i32.ge_s (local.get $row) (i32.const 67)))
            (local.set $y
              (f64.mul
                (f64.load (i32.add (local.get $rowYBase) (i32.shl (local.get $row) (i32.const 3))))
                (local.get $scalePow)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (local.get $one)))
            (local.set $fyI (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
            (local.set $y1I (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (local.get $one)))))
            (local.set $v (call $fade (local.get $ty)))

            (local.set $rowOff (i32.mul (local.get $row) (i32.const 67)))
            (local.set $hasPrev (i32.const 0))
            (local.set $col (i32.const 0))
            (block $colDone
              (loop $colLp
                (br_if $colDone (i32.ge_s (local.get $col) (i32.const 67)))
                (local.set $col4 (i32.shl (local.get $col) (i32.const 2)))
                (local.set $fxI (i32.load offset=12616 (local.get $col4)))
                (local.set $x1I (i32.load offset=12884 (local.get $col4)))
                (if (i32.or (i32.eqz (local.get $hasPrev))
                      (i32.or (i32.ne (local.get $fxI) (local.get $prevFxI))
                        (i32.ne (local.get $x1I) (local.get $prevX1I))))
                  (then
                    (local.set $hasPrev (i32.const 1))
                    (local.set $prevFxI (local.get $fxI))
                    (local.set $prevX1I (local.get $x1I))
                    (local.set $hx0 (i32.load offset=13152 (local.get $col4)))
                    (local.set $hx1 (i32.load offset=13420 (local.get $col4)))
                    (local.set $i00 (call $gIdx (local.get $hx0) (local.get $fyI)))
                    (local.set $i10 (call $gIdx (local.get $hx1) (local.get $fyI)))
                    (local.set $i01 (call $gIdx (local.get $hx0) (local.get $y1I)))
                    (local.set $i11 (call $gIdx (local.get $hx1) (local.get $y1I)))
                    (local.set $gx00 (f64.load (local.get $i00)))
                    (local.set $gx10 (f64.load (local.get $i10)))
                    (local.set $gx01 (f64.load (local.get $i01)))
                    (local.set $gx11 (f64.load (local.get $i11)))
                    (local.set $gy00Ty (f64.mul (f64.load offset=2048 (local.get $i00)) (local.get $ty)))
                    (local.set $gy10Ty (f64.mul (f64.load offset=2048 (local.get $i10)) (local.get $ty)))
                    (local.set $gy01Sy (f64.mul (f64.load offset=2048 (local.get $i01)) (local.get $sy)))
                    (local.set $gy11Sy (f64.mul (f64.load offset=2048 (local.get $i11)) (local.get $sy)))))

                (local.set $addr (i32.shl (local.get $col) (i32.const 3)))
                (local.set $tx (f64.load offset=11544 (local.get $addr)))
                (local.set $sx (f64.sub (local.get $tx) (local.get $one)))
                (local.set $u (f64.load offset=12080 (local.get $addr)))

                (local.set $d00 (f64.add (f64.mul (local.get $gx00) (local.get $tx)) (local.get $gy00Ty)))
                (local.set $d10 (f64.add (f64.mul (local.get $gx10) (local.get $sx)) (local.get $gy10Ty)))
                (local.set $d01 (f64.add (f64.mul (local.get $gx01) (local.get $tx)) (local.get $gy01Sy)))
                (local.set $d11 (f64.add (f64.mul (local.get $gx11) (local.get $sx)) (local.get $gy11Sy)))
                (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
                (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
                (local.set $n (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a)))))

                (local.set $addr
                  (i32.add (local.get $outBase) (i32.shl (i32.add (local.get $rowOff) (local.get $col)) (i32.const 3))))
                (if (i32.eqz (local.get $mode))
                  (then
                    (f64.store (local.get $addr)
                      (f64.add
                        (if (result f64) (local.get $isFirst)
                          (then (local.get $zero))
                          (else (f64.load (local.get $addr))))
                        (f64.mul (local.get $amp) (local.get $n)))))
                  (else
                    (if (i32.eq (local.get $mode) (i32.const 1))
                      (then
                        (f64.store (local.get $addr)
                          (f64.mul
                            (f64.add (f64.mul (call $clampUnit (local.get $n)) (f64.const 0.5)) (f64.const 0.5))
                            (f64.const 0.62))))
                      (else
                        (local.set $r (f64.sub (local.get $one) (f64.abs (local.get $n))))
                        (f64.store (local.get $addr)
                          (f64.add
                            (f64.load (local.get $addr))
                            (f64.mul
                              (call $clampUnit
                                (f64.sub (f64.mul (f64.mul (local.get $two) (local.get $r)) (local.get $r)) (local.get $one)))
                              (f64.const 0.38))))))))

                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $colLp)))

            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLp)))

        (local.set $amp (f64.mul (local.get $amp) (local.get $gain)))
        (local.set $px (f64.mul (local.get $px) (local.get $two)))
        (local.set $scalePow (f64.mul (local.get $scalePow) (local.get $two)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLp))))

  ;; Main exported entry point: evaluates 67x67 heights -> OUT_HEIGHTS (f32 @ 16384),
  ;; 65x65 materials -> OUT_MAT (u8 @ 126464), and minH/maxH -> OUT_MINMAX (f64 @ 4480).
  (func (export "evalMesaTile")
    (param $builderPeriodS f64)
    (param $builderOct i32)
    (param $builderGain f64)
    (param $builderNorm f64)
    (param $localPeriodS f64)
    (param $localOct i32)
    (param $localGain f64)
    (param $localNorm f64)
    (param $mesaPeriod f64)
    (param $amp f64)
    (param $oasisFloorH f64)
    (param $idWater i32)
    (param $idSand i32)
    (param $idGrass i32)
    (param $idRock i32)

    (local $row i32)
    (local $col i32)
    (local $idx i32)
    (local $mRow i32)
    (local $mCol i32)
    (local $mRowOff i32)
    (local $rowAddr i32)
    (local $colAddr i32)
    (local $cellOff8 i32)
    (local $uNorm f64)
    (local $rowRimLift f64)
    (local $rowOasisEdge f64)
    (local $rowOasisU f64)
    (local $macroFbm f64)
    (local $macroPos f64)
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
    (local $arroyoBlend f64)
    (local $landH f64)
    (local $h f64)
    (local $minH f64)
    (local $maxH f64)
    (local $mat i32)
    (local $one f64)

    ;; 1. Macro basin fbm2 -> BUF_MACRO (16384)
    (call $accumField
      (i32.const 4096) (i32.const 4544) (i32.const 7760) (i32.const 16384)
      (local.get $builderPeriodS) (local.get $builderGain) (local.get $builderOct) (i32.const 0))

    ;; 2. Local ripple fbm2 -> BUF_RIPPLE (53248) & 1-oct broadFbm + broadRidge -> BUF_MESA (89600)
    (if (i32.gt_s (local.get $localOct) (i32.const 0))
      (then
        (call $accumField
          (i32.const 4224) (i32.const 5080) (i32.const 8296) (i32.const 53248)
          (local.get $localPeriodS) (local.get $localGain) (local.get $localOct) (i32.const 0))
        (call $accumField
          (i32.const 4352) (i32.const 5616) (i32.const 8832) (i32.const 89600)
          (local.get $mesaPeriod) (f64.const 0.5) (i32.const 1) (i32.const 1))
        (call $accumField
          (i32.const 4368) (i32.const 5616) (i32.const 8832) (i32.const 89600)
          (local.get $mesaPeriod) (f64.const 0.5) (i32.const 1) (i32.const 2))))

    ;; 3. Final heightfield synthesis + material classification (monotonically writes f32 OUT_HEIGHTS @ 16384)
    (local.set $one (f64.const 1.0))
    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))
    (local.set $idx (i32.const 0))
    (local.set $row (i32.const 0))
    (block $rDone
      (loop $rLp
        (br_if $rDone (i32.ge_s (local.get $row) (i32.const 67)))
        (local.set $rowAddr (i32.shl (local.get $row) (i32.const 3)))
        (local.set $uNorm (f64.load offset=7224 (local.get $rowAddr)))
        (local.set $rowRimLift (f64.load offset=9368 (local.get $rowAddr)))
        (local.set $rowOasisEdge (f64.load offset=9904 (local.get $rowAddr)))
        (local.set $rowOasisU (f64.load offset=10440 (local.get $rowAddr)))
        (local.set $mRow (i32.sub (local.get $row) (i32.const 1)))
        (local.set $mRowOff (i32.mul (local.get $mRow) (i32.const 65)))

        (local.set $col (i32.const 0))
        (block $cDone
          (loop $cLp
            (br_if $cDone (i32.ge_s (local.get $col) (i32.const 67)))
            (local.set $colAddr (i32.shl (local.get $col) (i32.const 3)))
            (local.set $cellOff8 (i32.shl (local.get $idx) (i32.const 3)))

            (local.set $macroFbm
              (call $clampUnit
                (f64.div (f64.load offset=16384 (local.get $cellOff8)) (local.get $builderNorm))))
            (local.set $washCenterU
              (f64.add
                (f64.load offset=6152 (local.get $colAddr))
                (f64.mul (local.get $macroFbm) (f64.const 0.24))))
            (local.set $arroyoMask
              (f64.sub (local.get $one)
                (call $smoothstep (f64.const 0.035) (f64.const 0.135)
                  (f64.abs (f64.sub (local.get $uNorm) (local.get $washCenterU))))))

            (if (i32.gt_s (local.get $localOct) (i32.const 0))
              (then
                (local.set $desertRippleH
                  (f64.mul
                    (f64.mul
                      (call $clampUnit
                        (f64.div (f64.load offset=53248 (local.get $cellOff8)) (local.get $localNorm)))
                      (local.get $amp))
                    (f64.const 0.032)))
                (local.set $mesaField (f64.load offset=89600 (local.get $cellOff8))))
              (else
                (local.set $desertRippleH (f64.const 0.0))
                (local.set $mesaField (f64.const 0.4))))

            (local.set $notInWash (f64.sub (local.get $one) (f64.mul (local.get $arroyoMask) (f64.const 0.92))))
            (local.set $benchMask
              (f64.mul (call $smoothstep (f64.const 0.36) (f64.const 0.64) (local.get $mesaField)) (local.get $notInWash)))
            (local.set $caprockMask
              (f64.mul (call $smoothstep (f64.const 0.6) (f64.const 0.88) (local.get $mesaField)) (local.get $notInWash)))
            (local.set $mesaH
              (f64.mul
                (f64.add
                  (f64.mul (local.get $benchMask) (f64.const 0.34))
                  (f64.mul (local.get $caprockMask) (f64.const 0.4)))
                (local.get $amp)))

            (local.set $oasisWave
              (f64.mul
                (f64.load offset=6688 (local.get $colAddr))
                (call $dcosSmall (f64.add (local.get $rowOasisU) (f64.mul (local.get $macroFbm) (f64.const 2.0))))))
            (local.set $oasisMask
              (f64.mul
                (f64.mul (local.get $arroyoMask)
                  (call $smoothstep (f64.const 0.32) (f64.const 0.72) (local.get $oasisWave)))
                (local.get $rowOasisEdge)))

            (local.set $macroPos (f64.add (f64.mul (local.get $macroFbm) (f64.const 0.5)) (f64.const 0.5)))
            (local.set $desertFloorH
              (f64.add
                (f64.mul
                  (f64.add
                    (f64.add (f64.const 0.055) (f64.mul (f64.const 0.045) (local.get $macroPos)))
                    (local.get $rowRimLift))
                  (local.get $amp))
                (local.get $desertRippleH)))
            (local.set $arroyoFloorH
              (f64.add
                (f64.mul
                  (f64.add (f64.const 0.015) (f64.mul (f64.const 0.015) (local.get $macroPos)))
                  (local.get $amp))
                (f64.mul (local.get $desertRippleH) (f64.const 0.4))))

            (local.set $arroyoBlend (f64.mul (local.get $arroyoMask) (f64.const 0.65)))
            (local.set $landH
              (f64.add
                (f64.mul (f64.add (local.get $desertFloorH) (local.get $mesaH))
                  (f64.sub (local.get $one) (local.get $arroyoBlend)))
                (f64.mul (local.get $arroyoFloorH) (local.get $arroyoBlend))))
            (local.set $h
              (f64.add
                (f64.mul (local.get $landH) (f64.sub (local.get $one) (local.get $oasisMask)))
                (f64.mul (local.get $oasisFloorH) (local.get $oasisMask))))

            (f32.store offset=16384 (i32.shl (local.get $idx) (i32.const 2)) (f32.demote_f64 (local.get $h)))
            (if (f64.lt (local.get $h) (local.get $minH))
              (then (local.set $minH (local.get $h))))
            (if (f64.gt (local.get $h) (local.get $maxH))
              (then (local.set $maxH (local.get $h))))

            (local.set $mCol (i32.sub (local.get $col) (i32.const 1)))
            (if (i32.and
                  (i32.and (i32.ge_s (local.get $mRow) (i32.const 0)) (i32.lt_s (local.get $mRow) (i32.const 65)))
                  (i32.and (i32.ge_s (local.get $mCol) (i32.const 0)) (i32.lt_s (local.get $mCol) (i32.const 65))))
              (then
                (if (f64.le (local.get $h) (f64.const 0.0))
                  (then (local.set $mat (local.get $idWater)))
                  (else
                    (if (i32.and (f64.gt (local.get $oasisMask) (f64.const 0.22)) (f64.lt (local.get $h) (f64.const 5.5)))
                      (then (local.set $mat (local.get $idGrass)))
                      (else
                        (if (i32.or (f64.gt (local.get $benchMask) (f64.const 0.28)) (f64.gt (local.get $caprockMask) (f64.const 0.2)))
                          (then (local.set $mat (local.get $idRock)))
                          (else (local.set $mat (local.get $idSand))))))))
                (i32.store8 offset=126464 (i32.add (local.get $mRowOff) (local.get $mCol)) (local.get $mat))))

            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $col (i32.add (local.get $col) (i32.const 1)))
            (br $cLp)))

        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rLp)))

    (f64.store offset=4480 (i32.const 0) (local.get $minH))
    (f64.store offset=4488 (i32.const 0) (local.get $maxH))))

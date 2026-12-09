;; Hand-written WebAssembly Text (WAT) climate grid & field kernel for @arcward/worldgen
;; (issue #1479; decision 2026-12-09-wat-wasm-for-hot-algorithms).
;;
;; Strictly <= 4,096 bytes compiled so `new WebAssembly.Module(bytes)` instantiates synchronously
;; on browser main threads, Web Workers, and Node without async public APIs.
;;
;; Implements bit-identical (0 ULP vs `golden/1-dev/climate.json`) acceleration for:
;;   1. `fillHeightGrid`: separable 3-octave builder fbm2 + band + rim spill across (ns x nu).
;;   2. `marchAndBlurGrid`: cyclic moisture fixed-point row march (`<= 400` laps), cross-ring
;;      onshore column march, and two [1, 2, 1] / 4 row blur passes in linear memory.
;;   3. `evalClimateSample`: bilinear grid interpolation + 2-octave province fbm2 + temperature,
;;      rainfall, and wetness into linear memory output slots.
;;
;; Memory layout (9 pages = 576 KiB, all aligned):
;;   0      ..   2047 : GX[256] (f64)
;;   2048   ..   4095 : GY[256] (f64)
;;   4096   ..   4127 : OCT_START[8] (i32)  ([0..2]=builder octaves, [3..4]=climate octaves)
;;   4128   ..   4327 : ROW_YB[25] (f64)
;;   4328   ..   4527 : ROW_BANDS[25] (f64)
;;   4528   ..   4727 : ROW_RIM_SCALE[25] (f64)
;;   4736   ..   8831 : COL_HX0[1024] (i32)
;;   8832   ..  12927 : COL_HX1[1024] (i32)
;;   12928  ..  21119 : COL_TX[1024] (f64)
;;   21120  ..  29311 : COL_U[1024] (f64)
;;   29312  ..  37503 : LIFT_SCRATCH[1024] (f64)
;;   37504  ..  45695 : Q_CENTRE[1024] (f64)
;;   45728  ..  45759 : OUT_SAMPLE[4] (f64: [0]=rainMm, [1]=tempC, [2]=wetness)
;;   49152  .. 151551 : MEM_HEIGHT[25600] (f32)
;;   151552 .. 253951 : MEM_RAIN[25600] (f32)
;;   253952 .. 356351 : MEM_TMP[25600] (f32)
;;   360448 .. 565247 : BUF_SUM[25600] (f64)

(module
  (import "env" "dexp" (func $dexp (param f64) (result f64)))
  (memory (export "mem") 9)

  (global $stepRain (mut f64) (f64.const 0.0))

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (f64.min (f64.max (local.get $x) (local.get $lo)) (local.get $hi))
  )

  (func $fade (param $t f64) (result f64)
    (f64.mul
      (f64.mul (f64.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64.add
        (f64.mul
          (local.get $t)
          (f64.sub (f64.mul (local.get $t) (f64.const 6.0)) (f64.const 15.0))
        )
        (f64.const 10.0)
      )
    )
  )

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17)
      )
      (i32.const 668265263)
    )
  )

  (func $hashYIdx (param $hx i32) (param $y i32) (result i32)
    (local $acc i32)
    (local.set $acc (call $hashLane (local.get $hx) (local.get $y)))
    (local.set $acc (i32.xor (local.get $acc) (i32.shr_u (local.get $acc) (i32.const 15))))
    (local.set $acc (i32.mul (local.get $acc) (i32.const -2048144777)))
    (local.set $acc (i32.xor (local.get $acc) (i32.shr_u (local.get $acc) (i32.const 13))))
    (local.set $acc (i32.mul (local.get $acc) (i32.const -1028477379)))
    (local.set $acc (i32.xor (local.get $acc) (i32.shr_u (local.get $acc) (i32.const 16))))
    (i32.shl (i32.shr_u (local.get $acc) (i32.const 24)) (i32.const 3))
  )

  ;; Fast periodic wrap matching packages/noise/src/lattice.ts for |x| < 2^52 and period <= 2^31.
  (func $wrap (param $x f64) (param $period i32) (result f64)
    (local $pf f64)
    (local $r f64)
    (if (i32.eqz (local.get $period))
      (then (return (local.get $x)))
    )
    (local.set $pf (f64.convert_i32_s (local.get $period)))
    (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $pf)))
      (then (return (f64.add (local.get $x) (f64.const 0.0))))
    )
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.floor (f64.div (local.get $x) (local.get $pf))) (local.get $pf))
      )
    )
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then (local.set $r (f64.add (local.get $r) (local.get $pf))))
    )
    (if (f64.ge (local.get $r) (local.get $pf))
      (then (local.set $r (f64.sub (local.get $r) (local.get $pf))))
    )
    (f64.add (local.get $r) (f64.const 0.0))
  )

  ;; Shared 4-corner gradient dot-product + quintic bilinear lerp (0-ULP match to fractal.ts).
  (func $gradCell
    (param $hx0 i32)
    (param $hx1 i32)
    (param $y0 i32)
    (param $y1 i32)
    (param $tx f64)
    (param $ty f64)
    (param $u f64)
    (param $v f64)
    (result f64)
    (local $sx f64)
    (local $sy f64)
    (local $o00 i32)
    (local $o10 i32)
    (local $o01 i32)
    (local $o11 i32)
    (local $d00 f64)
    (local $d10 f64)
    (local $d01 f64)
    (local $d11 f64)
    (local $a f64)
    (local $b f64)

    (local.set $o00 (call $hashYIdx (local.get $hx0) (local.get $y0)))
    (local.set $o10 (call $hashYIdx (local.get $hx1) (local.get $y0)))
    (local.set $o01 (call $hashYIdx (local.get $hx0) (local.get $y1)))
    (local.set $o11 (call $hashYIdx (local.get $hx1) (local.get $y1)))
    (local.set $sx (f64.sub (local.get $tx) (f64.const 1.0)))
    (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
    (local.set $d00
      (f64.add
        (f64.mul (f64.load (local.get $o00)) (local.get $tx))
        (f64.mul (f64.load offset=2048 (local.get $o00)) (local.get $ty))
      )
    )
    (local.set $d10
      (f64.add
        (f64.mul (f64.load (local.get $o10)) (local.get $sx))
        (f64.mul (f64.load offset=2048 (local.get $o10)) (local.get $ty))
      )
    )
    (local.set $d01
      (f64.add
        (f64.mul (f64.load (local.get $o01)) (local.get $tx))
        (f64.mul (f64.load offset=2048 (local.get $o01)) (local.get $sy))
      )
    )
    (local.set $d11
      (f64.add
        (f64.mul (f64.load (local.get $o11)) (local.get $sx))
        (f64.mul (f64.load offset=2048 (local.get $o11)) (local.get $sy))
      )
    )
    (local.set $a (f64.add (local.get $d00) (f64.mul (local.get $u) (f64.sub (local.get $d10) (local.get $d00)))))
    (local.set $b (f64.add (local.get $d01) (f64.mul (local.get $u) (f64.sub (local.get $d11) (local.get $d01)))))
    (f64.add (local.get $a) (f64.mul (local.get $v) (f64.sub (local.get $b) (local.get $a))))
  )

  ;; Single gradient noise octave at wrapped (x, y) using hash start state h0.
  (func $gradOctave
    (param $h0 i32)
    (param $x f64)
    (param $y f64)
    (param $px i32)
    (param $py i32)
    (result f64)
    (local $fx f64)
    (local $fy f64)
    (local $tx f64)
    (local $ty f64)
    (local $x0 i32)
    (local $y0 i32)
    (local $x1 i32)
    (local $y1 i32)

    (local.set $fx (f64.floor (local.get $x)))
    (local.set $fy (f64.floor (local.get $y)))
    (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
    (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
    (local.set $x0 (i32.trunc_f64_s (local.get $fx)))
    (local.set $y0 (i32.trunc_f64_s (local.get $fy)))
    (local.set $x1 (i32.add (local.get $x0) (i32.const 1)))
    (local.set $y1 (i32.add (local.get $y0) (i32.const 1)))
    (if (i32.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (i32.const 0))))
    (if (i32.eq (local.get $y1) (local.get $py)) (then (local.set $y1 (i32.const 0))))

    (call $gradCell
      (call $hashLane (local.get $h0) (local.get $x0))
      (call $hashLane (local.get $h0) (local.get $x1))
      (local.get $y0)
      (local.get $y1)
      (local.get $tx)
      (local.get $ty)
      (call $fade (local.get $tx))
      (call $fade (local.get $ty))
    )
  )

  ;; Separable 3-octave builder fbm2 + rim height fill into MEM_HEIGHT[0..ns*nu-1].
  (func (export "fillHeightGrid")
    (param $ns i32)
    (param $nu i32)
    (param $builderPeriodS i32)
    (param $builderSeaOffset f64)
    (local $oct i32)
    (local $px i32)
    (local $h0 i32)
    (local $scale f64)
    (local $amp f64)
    (local $nsF64 f64)
    (local $perF64 f64)
    (local $i i32)
    (local $j i32)
    (local $idx i32)
    (local $x f64)
    (local $fx f64)
    (local $tx f64)
    (local $sx f64)
    (local $x0 i32)
    (local $x1 i32)
    (local $y f64)
    (local $fy f64)
    (local $ty f64)
    (local $sy f64)
    (local $y0 i32)
    (local $y1 i32)
    (local $v f64)
    (local $u f64)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $o00 i32)
    (local $o10 i32)
    (local $o01 i32)
    (local $o11 i32)
    (local $d00 f64)
    (local $d10 f64)
    (local $d01 f64)
    (local $d11 f64)
    (local $a f64)
    (local $b f64)
    (local $nVal f64)
    (local $sumPtr i32)
    (local $raw f64)
    (local $rimScale f64)
    (local $rimH f64)
    (local $bands f64)

    (local.set $nsF64 (f64.convert_i32_s (local.get $ns)))
    (local.set $perF64 (f64.convert_i32_s (local.get $builderPeriodS)))
    (local.set $scale (f64.const 1.0))
    (local.set $amp (f64.const 1.0))
    (local.set $oct (i32.const 0))

    (block $octDone
      (loop $octLoop
        (br_if $octDone (i32.ge_s (local.get $oct) (i32.const 3)))
        (local.set $px (i32.shl (local.get $builderPeriodS) (local.get $oct)))
        (local.set $h0 (i32.load offset=4096 (i32.shl (local.get $oct) (i32.const 2))))

        ;; Precompute wrapped column hash lanes and quintic weights once per column.
        (local.set $i (i32.const 0))
        (block $colDone
          (loop $colLoop
            (br_if $colDone (i32.ge_s (local.get $i) (local.get $ns)))
            (local.set $x
              (call $wrap
                (f64.mul
                  (f64.mul (f64.div (f64.convert_i32_s (local.get $i)) (local.get $nsF64)) (local.get $perF64))
                  (local.get $scale)
                )
                (local.get $px)
              )
            )
            (local.set $fx (f64.floor (local.get $x)))
            (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
            (local.set $x0 (i32.trunc_f64_s (local.get $fx)))
            (local.set $x1 (i32.add (local.get $x0) (i32.const 1)))
            (if (i32.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (i32.const 0))))
            (i32.store offset=4736
              (i32.shl (local.get $i) (i32.const 2))
              (call $hashLane (local.get $h0) (local.get $x0))
            )
            (i32.store offset=8832
              (i32.shl (local.get $i) (i32.const 2))
              (call $hashLane (local.get $h0) (local.get $x1))
            )
            (f64.store offset=12928
              (i32.shl (local.get $i) (i32.const 3))
              (local.get $tx)
            )
            (f64.store offset=21120
              (i32.shl (local.get $i) (i32.const 3))
              (call $fade (local.get $tx))
            )
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $colLoop)
          )
        )

        ;; Sweep rows j = 0..nu-1 computing row y terms once per row.
        (local.set $j (i32.const 0))
        (block $rowDone
          (loop $rowLoop
            (br_if $rowDone (i32.ge_s (local.get $j) (local.get $nu)))
            (local.set $y (f64.mul (f64.load offset=4128 (i32.shl (local.get $j) (i32.const 3))) (local.get $scale)))
            (local.set $fy (f64.floor (local.get $y)))
            (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
            (local.set $sy (f64.sub (local.get $ty) (f64.const 1.0)))
            (local.set $y0 (i32.trunc_f64_s (local.get $fy)))
            (local.set $y1 (i32.add (local.get $y0) (i32.const 1)))
            (local.set $v (call $fade (local.get $ty)))

            (local.set $i (i32.const 0))
            (block $cDone
              (loop $cLoop
                (br_if $cDone (i32.ge_s (local.get $i) (local.get $ns)))
                (local.set $idx (i32.add (i32.mul (local.get $j) (local.get $ns)) (local.get $i)))
                (local.set $nVal
                  (f64.mul
                    (local.get $amp)
                    (call $gradCell
                      (i32.load offset=4736 (i32.shl (local.get $i) (i32.const 2)))
                      (i32.load offset=8832 (i32.shl (local.get $i) (i32.const 2)))
                      (local.get $y0)
                      (local.get $y1)
                      (f64.load offset=12928 (i32.shl (local.get $i) (i32.const 3)))
                      (local.get $ty)
                      (f64.load offset=21120 (i32.shl (local.get $i) (i32.const 3)))
                      (local.get $v)
                    )
                  )
                )
                (local.set $sumPtr (i32.add (i32.const 360448) (i32.shl (local.get $idx) (i32.const 3))))
                (if (i32.eqz (local.get $oct))
                  (then (f64.store (local.get $sumPtr) (f64.add (f64.const 0.0) (local.get $nVal))))
                  (else (f64.store (local.get $sumPtr) (f64.add (f64.load (local.get $sumPtr)) (local.get $nVal))))
                )
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $cLoop)
              )
            )
            (local.set $j (i32.add (local.get $j) (i32.const 1)))
            (br $rowLoop)
          )
        )
        (local.set $scale (f64.mul (local.get $scale) (f64.const 2.0)))
        (local.set $amp (f64.mul (local.get $amp) (f64.const 0.5)))
        (local.set $oct (i32.add (local.get $oct) (i32.const 1)))
        (br $octLoop)
      )
    )

    ;; Finalize coarse heights into MEM_HEIGHT (f32).
    (local.set $j (i32.const 0))
    (block $finRowDone
      (loop $finRowLoop
        (br_if $finRowDone (i32.ge_s (local.get $j) (local.get $nu)))
        (local.set $bands (f64.load offset=4328 (i32.shl (local.get $j) (i32.const 3))))
        (local.set $rimScale (f64.load offset=4528 (i32.shl (local.get $j) (i32.const 3))))
        (local.set $i (i32.const 0))
        (block $finColDone
          (loop $finColLoop
            (br_if $finColDone (i32.ge_s (local.get $i) (local.get $ns)))
            (local.set $idx (i32.add (i32.mul (local.get $j) (local.get $ns)) (local.get $i)))
            (local.set $raw
              (f64.add
                (call $clamp
                  (f64.div
                    (f64.load (i32.add (i32.const 360448) (i32.shl (local.get $idx) (i32.const 3))))
                    (f64.const 1.75)
                  )
                  (f64.const -1.0)
                  (f64.const 1.0)
                )
                (local.get $bands)
              )
            )
            (local.set $rimH
              (if (result f64) (f64.eq (local.get $rimScale) (f64.const 0.0))
                (then (f64.const 0.0))
                (else
                  (f64.mul
                    (local.get $rimScale)
                    (f64.add
                      (f64.const 2600.0)
                      (f64.mul (f64.const 600.0) (call $clamp (local.get $raw) (f64.const -1.0) (f64.const 1.0)))
                    )
                  )
                )
              )
            )
            (f32.store offset=49152
              (i32.shl (local.get $idx) (i32.const 2))
              (f32.demote_f64
                (f64.add
                  (f64.mul
                    (f64.sub (local.get $raw) (local.get $builderSeaOffset))
                    (f64.const 900.0)
                  )
                  (local.get $rimH)
                )
              )
            )
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $finColLoop)
          )
        )
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br $finRowLoop)
      )
    )
  )

  ;; Marches one periodic row in-place from MEM_HEIGHT -> MEM_RAIN (+ optional Q_CENTRE).
  (func $marchRowAt
    (param $ns i32)
    (param $windSign i32)
    (param $waterM f64)
    (param $landKeep f64)
    (param $seaKeep f64)
    (param $landMeanK f64)
    (param $seaMeanK f64)
    (param $perLength f64)
    (param $rowOffset i32)
    (param $saveQ i32)
    (local $n i32)
    (local $i i32)
    (local $iUp i32)
    (local $h f64)
    (local $hUp f64)
    (local $rise f64)
    (local $l f64)
    (local $q f64)
    (local $cur f64)
    (local $lap i32)
    (local $d f64)
    (local $flatMean f64)
    (local $extra f64)
    (local $val f64)

    (local.set $n (i32.const 0))
    (block $prepDone
      (loop $prepLoop
        (br_if $prepDone (i32.ge_s (local.get $n) (local.get $ns)))
        (local.set $i
          (if (result i32) (i32.eq (local.get $windSign) (i32.const 1))
            (then (local.get $n))
            (else (i32.sub (i32.sub (local.get $ns) (i32.const 1)) (local.get $n)))
          )
        )
        (local.set $h
          (f64.promote_f32
            (f32.load offset=49152 (i32.shl (i32.add (local.get $rowOffset) (local.get $i)) (i32.const 2)))
          )
        )
        (if (f64.le (local.get $h) (local.get $waterM))
          (then (local.set $l (f64.const -1.0)))
          (else
            (local.set $iUp
              (if (result i32) (i32.eq (local.get $windSign) (i32.const 1))
                (then
                  (if (result i32) (i32.eqz (local.get $n))
                    (then (i32.sub (local.get $ns) (i32.const 1)))
                    (else (i32.sub (local.get $n) (i32.const 1)))
                  )
                )
                (else
                  (if (result i32) (i32.eqz (local.get $n))
                    (then (i32.const 0))
                    (else (i32.add (local.get $i) (i32.const 1)))
                  )
                )
              )
            )
            (local.set $hUp
              (f64.promote_f32
                (f32.load offset=49152 (i32.shl (i32.add (local.get $rowOffset) (local.get $iUp)) (i32.const 2)))
              )
            )
            (local.set $rise (f64.sub (local.get $h) (f64.max (local.get $hUp) (local.get $waterM))))
            (local.set $l
              (if (result f64) (f64.gt (local.get $rise) (f64.const 0.0))
                (then (call $dexp (f64.div (f64.neg (local.get $rise)) (f64.const 2500.0))))
                (else (f64.const 1.0))
              )
            )
          )
        )
        (f64.store offset=29312 (i32.shl (local.get $n) (i32.const 3)) (local.get $l))
        (local.set $n (i32.add (local.get $n) (i32.const 1)))
        (br $prepLoop)
      )
    )

    ;; Fixed-point cyclic lap convergence (up to 400 laps, tol 1e-12).
    (local.set $q (f64.const 0.5))
    (local.set $lap (i32.const 0))
    (block $lapDone
      (loop $lapLoop
        (br_if $lapDone (i32.ge_s (local.get $lap) (i32.const 400)))
        (local.set $cur (local.get $q))
        (local.set $n (i32.const 0))
        (block $cellDone
          (loop $cellLoop
            (br_if $cellDone (i32.ge_s (local.get $n) (local.get $ns)))
            (local.set $l (f64.load offset=29312 (i32.shl (local.get $n) (i32.const 3))))
            (if (f64.lt (local.get $l) (f64.const 0.0))
              (then
                (local.set $cur
                  (f64.sub (f64.const 1.0) (f64.mul (f64.sub (f64.const 1.0) (local.get $cur)) (local.get $seaKeep)))
                )
              )
              (else
                (local.set $cur
                  (f64.add
                    (f64.const 0.06)
                    (f64.mul
                      (f64.mul (f64.sub (local.get $cur) (f64.const 0.06)) (local.get $landKeep))
                      (local.get $l)
                    )
                  )
                )
              )
            )
            (local.set $n (i32.add (local.get $n) (i32.const 1)))
            (br $cellLoop)
          )
        )
        (local.set $d (f64.sub (local.get $cur) (local.get $q)))
        (local.set $q (local.get $cur))
        (br_if $lapDone (i32.and (f64.lt (local.get $d) (f64.const 1e-12)) (f64.gt (local.get $d) (f64.const -1e-12))))
        (local.set $lap (i32.add (local.get $lap) (i32.const 1)))
        (br $lapLoop)
      )
    )

    ;; Emit rain factor for this row into MEM_RAIN (f32).
    (local.set $cur (local.get $q))
    (local.set $n (i32.const 0))
    (block $outDone
      (loop $outLoop
        (br_if $outDone (i32.ge_s (local.get $n) (local.get $ns)))
        (local.set $i
          (if (result i32) (i32.eq (local.get $windSign) (i32.const 1))
            (then (local.get $n))
            (else (i32.sub (i32.sub (local.get $ns) (i32.const 1)) (local.get $n)))
          )
        )
        (if (local.get $saveQ)
          (then (f64.store offset=37504 (i32.shl (local.get $i) (i32.const 3)) (local.get $cur)))
        )
        (local.set $l (f64.load offset=29312 (i32.shl (local.get $n) (i32.const 3))))
        (if (f64.lt (local.get $l) (f64.const 0.0))
          (then
            (local.set $val
              (f64.mul
                (f64.const 0.5)
                (f64.sub (f64.const 1.0) (f64.mul (f64.sub (f64.const 1.0) (local.get $cur)) (local.get $seaMeanK)))
              )
            )
            (local.set $cur
              (f64.sub (f64.const 1.0) (f64.mul (f64.sub (f64.const 1.0) (local.get $cur)) (local.get $seaKeep)))
            )
          )
          (else
            (local.set $flatMean
              (f64.add
                (f64.const 0.06)
                (f64.mul (f64.sub (local.get $cur) (f64.const 0.06)) (local.get $landMeanK))
              )
            )
            (local.set $extra
              (f64.mul
                (f64.mul
                  (f64.mul (f64.sub (local.get $cur) (f64.const 0.06)) (local.get $landKeep))
                  (f64.sub (f64.const 1.0) (local.get $l))
                )
                (local.get $perLength)
              )
            )
            (local.set $val
              (f64.min
                (f64.mul (f64.const 4.0) (f64.max (local.get $cur) (f64.const 0.06)))
                (f64.add (local.get $flatMean) (local.get $extra))
              )
            )
            (local.set $cur
              (f64.add
                (f64.const 0.06)
                (f64.mul
                  (f64.mul (f64.sub (local.get $cur) (f64.const 0.06)) (local.get $landKeep))
                  (local.get $l)
                )
              )
            )
          )
        )
        (f32.store offset=151552
          (i32.shl (i32.add (local.get $rowOffset) (local.get $i)) (i32.const 2))
          (f32.demote_f64 (local.get $val))
        )
        (local.set $n (i32.add (local.get $n) (i32.const 1)))
        (br $outLoop)
      )
    )
  )

  (func $stepCell
    (param $h f64)
    (param $hUp f64)
    (param $qIn f64)
    (param $waterM f64)
    (param $landKeep f64)
    (param $seaKeep f64)
    (param $landMeanK f64)
    (param $seaMeanK f64)
    (param $perLength f64)
    (result f64)
    (local $rise f64)
    (local $lift f64)
    (local $flatMean f64)
    (local $extra f64)
    (if (f64.le (local.get $h) (local.get $waterM))
      (then
        (global.set $stepRain
          (f64.mul
            (f64.const 0.5)
            (f64.sub (f64.const 1.0) (f64.mul (f64.sub (f64.const 1.0) (local.get $qIn)) (local.get $seaMeanK)))
          )
        )
        (return (f64.sub (f64.const 1.0) (f64.mul (f64.sub (f64.const 1.0) (local.get $qIn)) (local.get $seaKeep))))
      )
    )
    (local.set $rise (f64.sub (local.get $h) (f64.max (local.get $hUp) (local.get $waterM))))
    (local.set $lift
      (if (result f64)
        (i32.and (f64.gt (local.get $rise) (f64.const 0.0)) (f64.gt (local.get $qIn) (f64.const 0.06)))
        (then (call $dexp (f64.div (f64.neg (local.get $rise)) (f64.const 2500.0))))
        (else (f64.const 1.0))
      )
    )
    (local.set $flatMean
      (f64.add (f64.const 0.06) (f64.mul (f64.sub (local.get $qIn) (f64.const 0.06)) (local.get $landMeanK)))
    )
    (local.set $extra
      (f64.mul
        (f64.mul
          (f64.mul (f64.sub (local.get $qIn) (f64.const 0.06)) (local.get $landKeep))
          (f64.sub (f64.const 1.0) (local.get $lift))
        )
        (local.get $perLength)
      )
    )
    (global.set $stepRain
      (f64.min
        (f64.mul (f64.const 4.0) (f64.max (local.get $qIn) (f64.const 0.06)))
        (f64.add (local.get $flatMean) (local.get $extra))
      )
    )
    (f64.add
      (f64.const 0.06)
      (f64.mul (f64.mul (f64.sub (local.get $qIn) (f64.const 0.06)) (local.get $landKeep)) (local.get $lift))
    )
  )

  (func $marchColumnBoth
    (param $col i32)
    (param $ns i32)
    (param $nu i32)
    (param $qCentre f64)
    (param $waterM f64)
    (param $landKeep f64)
    (param $seaKeep f64)
    (param $landMeanK f64)
    (param $seaMeanK f64)
    (param $perLength f64)
    (local $dir i32)
    (local $j i32)
    (local $idx i32)
    (local $prevIdx i32)
    (local $q f64)
    (local $v f64)
    (local $centre i32)

    (local.set $centre (i32.shr_s (i32.sub (local.get $nu) (i32.const 1)) (i32.const 1)))
    (local.set $dir (i32.const -1))
    (block $dirDone
      (loop $dirLoop
        (br_if $dirDone (i32.gt_s (local.get $dir) (i32.const 1)))
        (local.set $q (local.get $qCentre))
        (local.set $j (i32.add (local.get $centre) (local.get $dir)))
        (block $colDone
          (loop $colLoop
            (br_if $colDone (i32.or (i32.lt_s (local.get $j) (i32.const 0)) (i32.ge_s (local.get $j) (local.get $nu))))
            (local.set $idx (i32.add (local.get $col) (i32.mul (local.get $j) (local.get $ns))))
            (local.set $prevIdx (i32.add (local.get $col) (i32.mul (i32.sub (local.get $j) (local.get $dir)) (local.get $ns))))
            (local.set $q
              (call $stepCell
                (f64.promote_f32 (f32.load offset=49152 (i32.shl (local.get $idx) (i32.const 2))))
                (f64.promote_f32 (f32.load offset=49152 (i32.shl (local.get $prevIdx) (i32.const 2))))
                (local.get $q)
                (local.get $waterM)
                (local.get $landKeep)
                (local.get $seaKeep)
                (local.get $landMeanK)
                (local.get $seaMeanK)
                (local.get $perLength)
              )
            )
            (local.set $v (f64.mul (f64.const 0.45) (global.get $stepRain)))
            (if
              (f64.gt
                (local.get $v)
                (f64.promote_f32 (f32.load offset=151552 (i32.shl (local.get $idx) (i32.const 2))))
              )
              (then
                (f32.store offset=151552
                  (i32.shl (local.get $idx) (i32.const 2))
                  (f32.demote_f64 (local.get $v))
                )
              )
            )
            (local.set $j (i32.add (local.get $j) (local.get $dir)))
            (br $colLoop)
          )
        )
        (local.set $dir (i32.add (local.get $dir) (i32.const 2)))
        (br $dirLoop)
      )
    )
  )

  (func $blurRowsOnce
    (param $srcBase i32)
    (param $dstBase i32)
    (param $ns i32)
    (param $nu i32)
    (local $j i32)
    (local $i i32)
    (local $aOff i32)
    (local $bOff i32)
    (local $cOff i32)
    (local $sum f64)

    (local.set $j (i32.const 0))
    (block $rowDone
      (loop $rowLoop
        (br_if $rowDone (i32.ge_s (local.get $j) (local.get $nu)))
        (local.set $aOff
          (i32.mul
            (if (result i32) (i32.gt_s (local.get $j) (i32.const 0))
              (then (i32.sub (local.get $j) (i32.const 1)))
              (else (i32.const 0))
            )
            (local.get $ns)
          )
        )
        (local.set $bOff (i32.mul (local.get $j) (local.get $ns)))
        (local.set $cOff
          (i32.mul
            (if (result i32) (i32.lt_s (local.get $j) (i32.sub (local.get $nu) (i32.const 1)))
              (then (i32.add (local.get $j) (i32.const 1)))
              (else (i32.sub (local.get $nu) (i32.const 1)))
            )
            (local.get $ns)
          )
        )
        (local.set $i (i32.const 0))
        (block $colDone
          (loop $colLoop
            (br_if $colDone (i32.ge_s (local.get $i) (local.get $ns)))
            (local.set $sum
              (f64.add
                (f64.add
                  (f64.promote_f32 (f32.load (i32.add (local.get $srcBase) (i32.shl (i32.add (local.get $aOff) (local.get $i)) (i32.const 2)))))
                  (f64.mul
                    (f64.const 2.0)
                    (f64.promote_f32 (f32.load (i32.add (local.get $srcBase) (i32.shl (i32.add (local.get $bOff) (local.get $i)) (i32.const 2)))))
                  )
                )
                (f64.promote_f32 (f32.load (i32.add (local.get $srcBase) (i32.shl (i32.add (local.get $cOff) (local.get $i)) (i32.const 2)))))
              )
            )
            (f32.store
              (i32.add (local.get $dstBase) (i32.shl (i32.add (local.get $bOff) (local.get $i)) (i32.const 2)))
              (f32.demote_f64 (f64.mul (local.get $sum) (f64.const 0.25)))
            )
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $colLoop)
          )
        )
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br $rowLoop)
      )
    )
  )

  ;; Runs row march, across-ring column march, and two vertical [1, 2, 1]/4 blurs in-place.
  (func (export "marchAndBlurGrid")
    (param $ns i32)
    (param $nu i32)
    (param $windSign i32)
    (param $waterM f64)
    (param $landKeep f64)
    (param $seaKeep f64)
    (param $landMeanK f64)
    (param $seaMeanK f64)
    (param $perLength f64)
    (param $uLandKeep f64)
    (param $uSeaKeep f64)
    (param $uLandMeanK f64)
    (param $uSeaMeanK f64)
    (param $uPerLength f64)
    (local $centre i32)
    (local $j i32)
    (local $i i32)
    (local $qC f64)

    (local.set $centre (i32.shr_s (i32.sub (local.get $nu) (i32.const 1)) (i32.const 1)))
    (local.set $j (i32.const 0))
    (block $rowDone
      (loop $rowLoop
        (br_if $rowDone (i32.ge_s (local.get $j) (local.get $nu)))
        (call $marchRowAt
          (local.get $ns)
          (local.get $windSign)
          (local.get $waterM)
          (local.get $landKeep)
          (local.get $seaKeep)
          (local.get $landMeanK)
          (local.get $seaMeanK)
          (local.get $perLength)
          (i32.mul (local.get $j) (local.get $ns))
          (i32.eq (local.get $j) (local.get $centre))
        )
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br $rowLoop)
      )
    )

    (local.set $i (i32.const 0))
    (block $colDone
      (loop $colLoop
        (br_if $colDone (i32.ge_s (local.get $i) (local.get $ns)))
        (local.set $qC (f64.load offset=37504 (i32.shl (local.get $i) (i32.const 3))))
        (call $marchColumnBoth
          (local.get $i)
          (local.get $ns)
          (local.get $nu)
          (local.get $qC)
          (local.get $waterM)
          (local.get $uLandKeep)
          (local.get $uSeaKeep)
          (local.get $uLandMeanK)
          (local.get $uSeaMeanK)
          (local.get $uPerLength)
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $colLoop)
      )
    )

    (call $blurRowsOnce (i32.const 151552) (i32.const 253952) (local.get $ns) (local.get $nu))
    (call $blurRowsOnce (i32.const 253952) (i32.const 151552) (local.get $ns) (local.get $nu))
  )

  ;; Bilinear lookup into f32 grid stored at byte base (151552=rain, 49152=heightM).
  (func $readGrid (param $base i32) (param $ns i32) (param $nu i32) (param $sNorm f64) (param $uNorm f64) (result f64)
    (local $x f64)
    (local $y f64)
    (local $i0 i32)
    (local $j0 i32)
    (local $fx f64)
    (local $fy f64)
    (local $ia i32)
    (local $ib i32)
    (local $r0 i32)
    (local $r1 i32)
    (local $g00 f64)
    (local $g10 f64)
    (local $g01 f64)
    (local $g11 f64)
    (local $top f64)
    (local $bot f64)

    (local.set $x (f64.mul (local.get $sNorm) (f64.convert_i32_s (local.get $ns))))
    (local.set $y
      (f64.mul
        (f64.mul
          (f64.add (call $clamp (local.get $uNorm) (f64.const -1.0) (f64.const 1.0)) (f64.const 1.0))
          (f64.const 0.5)
        )
        (f64.convert_i32_s (i32.sub (local.get $nu) (i32.const 1)))
      )
    )
    (local.set $i0 (i32.trunc_f64_s (f64.floor (local.get $x))))
    (local.set $j0
      (i32.trunc_f64_s
        (f64.min
          (f64.convert_i32_s (i32.sub (local.get $nu) (i32.const 2)))
          (f64.floor (local.get $y))
        )
      )
    )
    (local.set $fx (f64.sub (local.get $x) (f64.floor (local.get $x))))
    (local.set $fy (f64.sub (local.get $y) (f64.convert_i32_s (local.get $j0))))

    (local.set $ia (i32.rem_s (local.get $i0) (local.get $ns)))
    (if (i32.lt_s (local.get $ia) (i32.const 0))
      (then (local.set $ia (i32.add (local.get $ia) (local.get $ns))))
    )
    (local.set $ib (i32.add (local.get $ia) (i32.const 1)))
    (if (i32.eq (local.get $ib) (local.get $ns)) (then (local.set $ib (i32.const 0))))

    (local.set $r0 (i32.mul (local.get $j0) (local.get $ns)))
    (local.set $r1 (i32.add (local.get $r0) (local.get $ns)))

    (local.set $g00 (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.shl (i32.add (local.get $r0) (local.get $ia)) (i32.const 2))))))
    (local.set $g10 (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.shl (i32.add (local.get $r0) (local.get $ib)) (i32.const 2))))))
    (local.set $g01 (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.shl (i32.add (local.get $r1) (local.get $ia)) (i32.const 2))))))
    (local.set $g11 (f64.promote_f32 (f32.load (i32.add (local.get $base) (i32.shl (i32.add (local.get $r1) (local.get $ib)) (i32.const 2))))))

    (local.set $top (f64.add (f64.mul (local.get $g00) (f64.sub (f64.const 1.0) (local.get $fx))) (f64.mul (local.get $g10) (local.get $fx))))
    (local.set $bot (f64.add (f64.mul (local.get $g01) (f64.sub (f64.const 1.0) (local.get $fx))) (f64.mul (local.get $g11) (local.get $fx))))
    (f64.add (f64.mul (local.get $top) (f64.sub (f64.const 1.0) (local.get $fy))) (f64.mul (local.get $bot) (local.get $fy)))
  )

  ;; Evaluates climateInto(sNorm, uNorm, groundM) using active MEM_HEIGHT/MEM_RAIN & OCT_START[3..4].
  ;; Writes [rainMm, tempC, wetness] into OUT_SAMPLE (byte offset 45728).
  (func (export "evalClimateSample")
    (param $ns i32)
    (param $nu i32)
    (param $waterM f64)
    (param $seaTempC f64)
    (param $firstPeriodX i32)
    (param $sNorm f64)
    (param $uNorm f64)
    (param $groundM f64)
    (param $hasGround i32)
    (local $s f64)
    (local $u f64)
    (local $uAbs f64)
    (local $h f64)
    (local $x f64)
    (local $y f64)
    (local $n0 f64)
    (local $n1 f64)
    (local $sum f64)
    (local $n f64)
    (local $above f64)
    (local $tRim f64)
    (local $tempC f64)
    (local $warm f64)
    (local $rainMm f64)
    (local $demand f64)

    (local.set $s
      (if (result f64)
        (i32.and (f64.ge (local.get $sNorm) (f64.const 0.0)) (f64.lt (local.get $sNorm) (f64.const 1.0)))
        (then (local.get $sNorm))
        (else (call $wrap (local.get $sNorm) (i32.const 1)))
      )
    )
    (local.set $u (call $clamp (local.get $uNorm) (f64.const -1.0) (f64.const 1.0)))
    (local.set $uAbs
      (if (result f64) (f64.lt (local.get $u) (f64.const 0.0))
        (then (f64.neg (local.get $u)))
        (else (local.get $u))
      )
    )
    (local.set $h
      (if (result f64) (local.get $hasGround)
        (then (local.get $groundM))
        (else (call $readGrid (i32.const 49152) (local.get $ns) (local.get $nu) (local.get $s) (local.get $u)))
      )
    )

    ;; 2-octave province noise fbm2 (octaves=2, gain=0.5, firstPeriodX, firstPeriodY=0).
    (local.set $x
      (call $wrap
        (f64.mul (local.get $s) (f64.convert_i32_s (local.get $firstPeriodX)))
        (local.get $firstPeriodX)
      )
    )
    (local.set $y (f64.mul (local.get $u) (f64.const 2.0)))
    (local.set $n0
      (call $gradOctave
        (i32.load offset=4108 (i32.const 0))
        (local.get $x)
        (local.get $y)
        (local.get $firstPeriodX)
        (i32.const 0)
      )
    )
    (local.set $sum (f64.add (f64.const 0.0) (f64.mul (f64.const 1.0) (local.get $n0))))
    (local.set $x (f64.mul (local.get $x) (f64.const 2.0)))
    (local.set $y (f64.mul (local.get $y) (f64.const 2.0)))
    (local.set $n1
      (call $gradOctave
        (i32.load offset=4112 (i32.const 0))
        (local.get $x)
        (local.get $y)
        (i32.shl (local.get $firstPeriodX) (i32.const 1))
        (i32.const 0)
      )
    )
    (local.set $sum (f64.add (local.get $sum) (f64.mul (f64.const 0.5) (local.get $n1))))
    (local.set $n (call $clamp (f64.div (local.get $sum) (f64.const 1.5)) (f64.const -1.0) (f64.const 1.0)))

    (local.set $above
      (if (result f64) (f64.gt (local.get $h) (local.get $waterM))
        (then (f64.sub (local.get $h) (local.get $waterM)))
        (else (f64.const 0.0))
      )
    )
    (local.set $tRim
      (call $clamp
        (f64.div
          (f64.sub (local.get $uAbs) (f64.const 0.8))
          (f64.sub (f64.const 1.0) (f64.const 0.8))
        )
        (f64.const 0.0)
        (f64.const 1.0)
      )
    )
    (local.set $tempC
      (f64.add
        (f64.sub
          (f64.sub (local.get $seaTempC) (f64.mul (f64.const 0.0065) (local.get $above)))
          (f64.mul
            (f64.const 4.0)
            (f64.mul
              (f64.mul (local.get $tRim) (local.get $tRim))
              (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $tRim)))
            )
          )
        )
        (f64.mul (f64.const 1.5) (local.get $n))
      )
    )
    (local.set $warm
      (call $clamp
        (f64.mul (f64.const 0.06) (f64.sub (local.get $tempC) (f64.const 14.0)))
        (f64.const -1.6)
        (f64.const 0.9)
      )
    )
    (local.set $rainMm
      (call $clamp
        (f64.mul
          (f64.mul
            (f64.const 1100.0)
            (call $readGrid (i32.const 151552) (local.get $ns) (local.get $nu) (local.get $s) (local.get $u))
          )
          (call $dexp (f64.add (f64.mul (f64.const 1.1) (local.get $n)) (local.get $warm)))
        )
        (f64.const 15.0)
        (f64.const 6000.0)
      )
    )
    (local.set $demand
      (f64.add (f64.const 350.0) (f64.mul (f64.const 45.0) (f64.max (local.get $tempC) (f64.const 0.0))))
    )
    (f64.store offset=45728 (i32.const 0) (local.get $rainMm))
    (f64.store offset=45728 (i32.const 8) (local.get $tempC))
    (f64.store offset=45728 (i32.const 16) (f64.div (local.get $rainMm) (f64.add (local.get $rainMm) (local.get $demand))))
  )
)
